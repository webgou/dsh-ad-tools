// 创意数据.mjs
// 计划 × 创意 维度的投放数据（含曝光/点击/CTR/注册/创角/创角成本/次留）
// 用法: node tools/ad-tools/创意数据.mjs [起始日 YYYY-MM-DD] [结束日 YYYY-MM-DD]
//   例：node tools/ad-tools/创意数据.mjs 2026-09-12 2026-09-18
//   （脚本自愈路径，任意 cwd 均可运行；凭证在 仓库根/tmp/）
//
// 🔴 口径（详见 skill tencent-adreport-mcp / griffin-game-backend-verify）
//   - 一次 requests 同时按 ["adgroup_id","dynamic_creative_id"] 分组 → 报表**自带**
//     `adgroup_name` 与 `dynamic_creative_name`，不必另调 dynamic_creatives/get。
//   - 创角率 = 创角 ÷ 注册；CTR = 有效点击 ÷ 曝光
//   - ⚠️ 报表里同一素材可能挂在多个计划下 → 本表按「计划」分行，不跨计划合并
//
// 🔴 归属日（2026-12-07 实测钉死）：广告后台按【注册日】归属次日留存，
//    API `retention_d1[D]` 按【留存发生日】回报（D 日行 = D-1 注册队列）。
//    广告后台「次留[D]」= API retention_d1[D+1]。
//    → 本脚本统一按注册日归属：消耗/曝光/点击/注册/创角只统计 [S,E]，
//      次留汇总 [S+1,E+1]（不超过今天），两者是同一批注册队列。
//    验证：后台 12-04 行（注册39→次留5、12→1、2→1、2→2）与 API 12-05 同创意值 5/1/1/2 逐一相等。
//
// 🔴 次留率有【两个口径】，差约 3.3 倍，两个都出、都标清楚：
//     · 注册口径 retRateReg = 次留人数 ÷ 注册人数  ← 广告后台显示的那个数（个位数）
//     · 创角口径 retRate    = 次留人数 ÷ 创角人数  ← 权威（分子分母同一批注册队列）
//     分母不同 ≠ 谁错：广告后台看注册口径，游戏后台看创角口径，本来就是两个指标。
// 🔴 次留成本 = 消耗[S,E] ÷ 次留[S+1,E+1]（同一批人；与广告后台同日行一致）。
//    例：12-04 消耗 220.66、API retention_d1[12-05]=14 → 15.76 元/次留。
// ⚠️ 报表要多取一天到 E+1；若 E+1=今天，末尾队列的次留仍在累积，合计是半成品。
import fs from "node:fs";
import { join as _j, dirname as _dn } from "node:path";
import { fileURLToPath } from "node:url";

// ── 仓库根自动定位（脚本住 tools/ad-tools/，凭证与留痕统一在 仓库根/tmp/）──
const __dir = _dn(fileURLToPath(import.meta.url));
const REPO = (() => {
  let d = __dir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(_j(d, "AGENTS.md")) || (fs.existsSync(_j(d, "tmp")) && fs.existsSync(_j(d, "doc")))) return d;
    const u = _dn(d); if (u === d) break; d = u;
  }
  return __dir;
})();
const TMP = process.env.AD_TOOLS_TMP || _j(REPO, "tmp");
if (!fs.existsSync(TMP)) fs.mkdirSync(TMP, { recursive: true });
const CRED = JSON.parse(fs.readFileSync(_j(TMP, "tencentads_credentials.json"), "utf8").replace(/^\uFEFF/, ""));
/* 广告账户：只认环境变量 MKT_ACCOUNT_ID（插件/命令行都会传）；不再内置默认账户 */
const ACC = /^\d{5,12}$/.test(String(process.env.MKT_ACCOUNT_ID || "").trim())
  ? String(process.env.MKT_ACCOUNT_ID).trim() : "";
if (!ACC) { console.error("未指定广告账户：请设置 MKT_ACCOUNT_ID"); process.exit(1); }

// ── --json：给网页端用的结构化输出（stdout 出 JSON，文本全部静音）──
//    ⚠️ 必须先把 --json 剔掉再取位置参数，否则它会顶掉「起始日」。
const JSON_OUT = process.argv.includes("--json");
let OUT = console.log.bind(console);
if (JSON_OUT) {
  OUT = (s) => { try { fs.writeSync(1, s + "\n"); } catch { } };
  console.log = () => { };
}

// ── 崩溃兜底：顶层 await 的抛错走 uncaughtException（不是 unhandledRejection）──
const die = (e) => {
  const msg = String((e && e.message) || e);
  console.error((e && e.stack) || msg);
  if (JSON_OUT) OUT(JSON.stringify({ kind: "creatives", start: S0, end: E0, error: msg }));
  else console.log("❌ " + msg);
  process.exit(1);
};
process.on("uncaughtException", die);
process.on("unhandledRejection", die);

const ARGS = process.argv.slice(2).filter(a => a !== "--json");
const dft = (n) => new Date(Date.now() + 8 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const S0 = ARGS[0] || dft(-7);
const E0 = ARGS[1] || dft(-1);

const shift = (d, n) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
const todayCST = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());

const qs = (e = {}) => new URLSearchParams({
  access_token: CRED.access_token, timestamp: String(Math.floor(Date.now() / 1000)),
  nonce: Math.random().toString(36).slice(2, 12), ...e,
}).toString();

const METRICS = ["cost", "view_count", "valid_click_count",
  "mini_game_register_users", "mini_game_create_role_users", "mini_game_retention_d1"];

// ── 一次拿「计划 × 创意」全量（带两者的名字）──
//    注册日归属：消耗等取 [S,E]，次留取 [S+1,E+1]（不超过今天）
const TODAY = todayCST();
const RET_START = shift(S0, 1);
const RET_END = shift(E0, 1) <= TODAY ? shift(E0, 1) : TODAY;
const r = await fetch(`https://api.e.qq.com/v3.0/daily_reports/get?${qs({
  account_id: ACC, level: "REPORT_LEVEL_DYNAMIC_CREATIVE",
  date_range: JSON.stringify({ start_date: S0, end_date: RET_END }),
  group_by: JSON.stringify(["adgroup_id", "dynamic_creative_id", "date"]),
  fields: JSON.stringify(["adgroup_id", "adgroup_name", "dynamic_creative_id", "dynamic_creative_name", "date", ...METRICS]),
  page: "1", page_size: "500",
})}`).then(x => x.json());

if (r.code !== 0) die(new Error(`报表查询失败: ${r.code} ${r.message_cn || r.message}`));

const N = (x) => Number(x) || 0;
const allRows = r.data?.list || [];

// ── 聚合：窗口消耗取 [S,E]，次留取 [S+1,E+1]（同一批注册队列）──
//    ⚠️ 消耗过滤必须放在「按创意聚合之后」，不能逐行过滤：按天分组时，
//       整窗有消耗的创意某些天消耗可能为 0，但创角/次留仍归属它。
const rtMap = new Map();      // `${uid}\u0000${cid}` → 注册日归属的次留
const winIdx = new Map();     // 同上 → 窗口量累加器
for (const x of allRows) {
  const d = String(x.date).slice(0, 10);
  const k = `${x.adgroup_id}\u0000${x.dynamic_creative_id}`;
  if (d >= RET_START && d <= RET_END) {
    rtMap.set(k, (rtMap.get(k) || 0) + N(x.mini_game_retention_d1));
  }
  if (d < S0 || d > E0) continue;
  if (!winIdx.has(k)) winIdx.set(k, {
    id: String(x.dynamic_creative_id), name: x.dynamic_creative_name || `（无名 · ${x.dynamic_creative_id}）`,
    uid: String(x.adgroup_id), uname: x.adgroup_name || `（已删 · ${x.adgroup_id}）`,
    cost: 0, imp: 0, clk: 0, reg: 0, cr: 0,
  });
  const c = winIdx.get(k);
  c.cost += N(x.cost) / 100; c.imp += N(x.view_count); c.clk += N(x.valid_click_count);
  c.reg += N(x.mini_game_register_users); c.cr += N(x.mini_game_create_role_users);
}

// 真正要展示的：整窗有消耗的创意（过滤放在聚合之后）
const units = new Map();
for (const c of winIdx.values()) {
  if (c.cost <= 0) continue;
  if (!units.has(c.uid)) units.set(c.uid, { id: c.uid, name: c.uname, creatives: new Map() });
  c.rt = rtMap.get(`${c.uid}\u0000${c.id}`) || 0;
  units.get(c.uid).creatives.set(c.id, c);
}

const fin = (c) => ({
  ...c,
  ctr: c.imp > 0 ? c.clk / c.imp : null,
  crRate: c.reg > 0 ? c.cr / c.reg : null,
  crCost: c.cr > 0 ? c.cost / c.cr : null,
  retRateReg: c.reg > 0 ? c.rt / c.reg : null,        // 注册口径（次留人数÷注册人数，广告后台）
  retRate: c.cr > 0 ? c.rt / c.cr : null,             // ★ 创角口径（次留人数÷创角人数，同队列）
  rtCost: c.rt > 0 ? c.cost / c.rt : null,            // ★ 次留成本（注册日归属）
});

const roll = (list) => {
  const t = list.reduce((a, c) => ({
    cost: a.cost + c.cost, imp: a.imp + c.imp, clk: a.clk + c.clk,
    reg: a.reg + c.reg, cr: a.cr + c.cr, rt: a.rt + c.rt,
  }), { cost: 0, imp: 0, clk: 0, reg: 0, cr: 0, rt: 0 });
  return fin(t);
};

const unitList = [...units.values()].map(u => {
  const cs = [...u.creatives.values()].map(fin).sort((a, b) => b.cost - a.cost);
  return { ...u, creatives: cs, ...roll(cs), n: cs.length };
}).sort((a, b) => b.cost - a.cost);

// 同一批对象引用（不复制）—— 判定结果要能被计划分组一起带出去
const allCreatives = [];
for (const u of unitList) for (const c of u.creatives) { c.unit = u.name; c.unitId = u.id; allCreatives.push(c); }
const total = roll(allCreatives);

// ── 创意投放状态：报表接口不返回 configured_status，单独查一次动态创意 ──
//    状态是「客户设置状态」（开启/暂停），不是系统审核状态；开关按钮写回的也是它。
const statusMap = new Map();
let statusError = null;
const statusLabel = (s) => s === "AD_STATUS_NORMAL" ? "投放中"
  : s === "AD_STATUS_SUSPEND" ? "已暂停" : "状态未知";
try {
  const ids = [...new Set(allCreatives.map(c => String(c.id)))];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const chunk = ids.slice(offset, offset + 100);
    for (let page = 1; page <= 20; page++) {
      const r = await fetch(`https://api.e.qq.com/v3.0/dynamic_creatives/get?${qs({
        account_id: ACC,
        fields: JSON.stringify(["dynamic_creative_id", "configured_status", "system_status"]),
        filtering: JSON.stringify([{ field: "dynamic_creative_id", operator: "IN", values: chunk }]),
        page: String(page), page_size: "100",
      })}`).then(x => x.json());
      if (r.code !== 0) throw new Error(`创意状态查询失败: ${r.code} ${r.message_cn || r.message}`);
      const list = r.data?.list || [];
      for (const x of list) {
        statusMap.set(String(x.dynamic_creative_id), {
          status: x.configured_status || null,
          systemStatus: x.system_status || null,
        });
      }
      if (list.length < 100) break;
    }
  }
} catch (e) {
  statusError = String((e && e.message) || e);
}
for (const c of allCreatives) {
  const st = statusMap.get(String(c.id));
  c.status = st?.status || null;
  c.systemStatus = st?.systemStatus || null;
}

// ── 「继续 / 观察 / 暂停」建议 ──
// 🔴 创意级**没有独立的充值归因**（钱只归到单元），所以不能算 LTV÷CAC。
//    退而用两把可比的尺子，都跟【账户均值】比（绝对保本线 0.23 元/创角在创意级必然达不到，比了全是暂停）：
//      主尺 = 创角成本比：≤1× 继续｜1~2× 观察｜>2× 暂停
//      修正尺 = 次留率比：<0.6× 降一档（便宜但留不住＝买了不来的人）；≥1.5× 升一档（贵但质量好，别误杀）
//    🔑 修正尺用【创角口径】的 retRate，**不用**注册口径的 retRateReg —— 这是刻意的：
//       主尺（创角成本）已经把「创角率低」的成本后果算进去了，修正尺只该回答「留下来的人占创角多少」。
//       若修正尺改用注册口径，等于把创角率再算一遍（重复计），会把「注册多但创角少」的创意误判成高质量。
//       两个率都显示在表里，让人自己看得见；判定只锚一个，避免双重标准。
//    ⚠️ 次留修正必须设样本门槛，否则 5 个创角里 1 个留存就能把比率掀翻。
//    ⚠️ 「样本够不够」不能只看创角数：花 125 元只换 3 个创角，这本身就是最强的暂停信号 ——
//       所以**消耗花够了也算样本够**（MIN_COST），并存单独一档「花了钱、0 创角」。
const MIN_CR = 5;        // 创角数门槛
const MIN_COST = 20;     // 消耗门槛（元）：钱花到这个数还没结论，就不再算「样本不足」
const RET_MIN_CR = 20;   // 次留修正的样本门槛
const LVL = ['✅ 继续', '⚠️ 观察', '⛔ 暂停'];
const TONE = ['ok', 'warn', 'bad'];
for (const c of allCreatives) {
  const byCr = c.cr >= MIN_CR, byCost = c.cost >= MIN_COST;
  if (!byCr && !byCost) {
    c.verdict = '— 样本不足'; c.verdictTone = 'info'; c.crCostRatio = null;
    c.why = `创角 ${c.cr}、消耗 ¥${c.cost.toFixed(2)}，两者都太少（门槛 创角≥${MIN_CR} 或 消耗≥¥${MIN_COST}），先别据此动它`;
    continue;
  }
  if (c.cr === 0) {   // 花了钱一个都没转化 —— 没有比这更明确的信号
    c.verdict = '⛔ 暂停'; c.verdictTone = 'bad'; c.crCostRatio = null;
    c.why = `花 ¥${c.cost.toFixed(2)}、注册 ${c.reg}、创角 0 —— 零转化`;
    continue;
  }
  const ratio = total.crCost > 0 ? c.crCost / total.crCost : 1;
  let lvl = ratio <= 1 ? 0 : ratio <= 2 ? 1 : 2;
  const why = [`创角成本 ¥${c.crCost.toFixed(2)} = 账户均值 ${ratio.toFixed(1)}×`];
  if (!byCr) why.push(`（创角仅 ${c.cr}，但已花 ¥${c.cost.toFixed(2)}）`);
  const rr = (c.cr >= RET_MIN_CR && c.retRate != null && total.retRate > 0) ? c.retRate / total.retRate : null;
  if (rr != null && rr < 0.6 && lvl < 2) { lvl++; why.push(`创角口径次留率 ${(c.retRate * 100).toFixed(1)}% 仅账户 ${rr.toFixed(1)}× → 降一档`); }
  else if (rr != null && rr >= 1.5 && lvl > 0) { lvl--; why.push(`创角口径次留率 ${(c.retRate * 100).toFixed(1)}% = 账户 ${rr.toFixed(1)}× → 升一档`); }
  c.verdict = LVL[lvl]; c.verdictTone = TONE[lvl]; c.crCostRatio = ratio; c.why = why.join('；');
}
const suggest = {
  pause: allCreatives.filter(c => c.verdictTone === 'bad'),
  watch: allCreatives.filter(c => c.verdictTone === 'warn'),
  keep: allCreatives.filter(c => c.verdictTone === 'ok'),
  thin: allCreatives.filter(c => c.verdictTone === 'info'),
};

// ── 文本输出 ──
const out = [];
const L = (s = "") => { out.push(s); console.log(s); };
const dw = (s) => [...String(s)].reduce((a, c) => a + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(c) ? 2 : 1), 0);
const padE = (s, w) => s + " ".repeat(Math.max(0, w - dw(s)));
const padS = (s, w) => " ".repeat(Math.max(0, w - dw(s))) + s;
const m2 = (v) => v == null ? "—" : v.toFixed(2);
const pc = (v, d = 1) => v == null ? "—" : (v * 100).toFixed(d) + "%";

L(`\n📊 创意数据 · ${S0} ~ ${E0}`);
L(`口径：创角率 = 创角÷注册｜创角成本 = 消耗÷创角｜CTR = 有效点击÷曝光｜次留/次留成本按注册日归属（D 日队列的次留在 D+1 回传）`);
L(`🔴 次留率【两个口径都出，别混】（注册人数÷创角人数 = ${(total.reg / (total.cr || 1)).toFixed(2)} 倍）：`);
L(`     · 注册口径 = 次留人数÷注册人数  ← **广告后台显示的那列**（个位数）`);
L(`     · 创角口径 = 次留人数÷创角人数  ← **权威**（分子分母同一批注册队列）`);
L(`       本窗口：注册口径 = ${total.rt}÷${total.reg} = ${pc(total.retRateReg, 2)}；创角口径 = ${total.rt}÷${total.cr} = ${pc(total.retRate, 2)}`);
L(`       次留取 [${RET_START}, ${RET_END}]（注册日归属）；消耗/注册/创角取 [${S0}, ${E0}]。`);
L(`建议：以【账户均值】为基准 —— 创角成本 ≤1× 继续｜1~2× 观察｜>2× 暂停；次留率修正用【创角口径】<0.6× 降一档、≥1.5× 升一档（需 ≥${RET_MIN_CR} 创角）`);
L(`      （修正尺只锚创角口径：主尺已含创角率的成本后果，修正再算一遍注册口径会重复计）`);
L(`      样本门槛：创角 ≥${MIN_CR} **或** 消耗 ≥¥${MIN_COST}（钱花够了也算样本够）；创角 0 直接判暂停`);

const RULE = "─".repeat(147);
L(RULE);

if (!unitList.length) L("窗口内没有创意消耗。");

for (const u of unitList) {
  L(`\n【${u.name}】 消耗 ${m2(u.cost)}｜注册 ${u.reg}｜创角 ${u.cr}（率 ${pc(u.crRate)}）｜创角成本 ${m2(u.crCost)}｜`
    + `次留 ${u.rt} 人｜次留率 注册口径 ${pc(u.retRateReg, 2)}（分母 ${u.reg}）/ 创角口径 ${pc(u.retRate)}（分母 ${u.cr}）`
    + `｜次留成本 ${m2(u.rtCost)}`);
  const W = Math.max(18, ...u.creatives.map(c => dw(c.name)));
  L("  " + padE("创意名", W) + "  " + padS("状态", 8) + padS("消耗", 9) + padS("曝光", 7) + padS("点击", 6)
    + padS("CTR", 7) + padS("注册", 6) + padS("创角", 6) + padS("创角率", 8) + padS("创角成本", 10)
    + padS("次留", 6) + padS("次留率(注册口径)", 18) + padS("次留率(创角口径)", 18) + padS("次留成本", 10) + "  " + padE("建议", 12));
  for (const c of u.creatives) {
    L("  " + padE(c.name, W) + "  " + padS(statusLabel(c.status), 8) + padS(c.cost.toFixed(2), 9) + padS(String(c.imp), 7) + padS(String(c.clk), 6)
      + padS(pc(c.ctr), 7) + padS(String(c.reg), 6) + padS(String(c.cr), 6) + padS(pc(c.crRate), 8)
      + padS(m2(c.crCost), 10) + padS(String(c.rt), 6) + padS(pc(c.retRateReg, 2), 18) + padS(pc(c.retRate), 18)
      + padS(m2(c.rtCost), 10) + "  " + padE(c.verdict, 12));
  }
}

L("\n" + RULE);
if (statusError) L(`⚠️ 创意状态读取失败：${statusError}（状态列显示「状态未知」，开关不可用）`);
L(`账户合计  消耗 ${m2(total.cost)}｜曝光 ${total.imp}｜点击 ${total.clk}｜CTR ${pc(total.ctr)}`
  + `｜注册 ${total.reg}｜创角 ${total.cr}｜创角率 ${pc(total.crRate)}｜创角成本 ${m2(total.crCost)}`);
L(`          次留 ${total.rt} 人｜次留率 注册口径 ${pc(total.retRateReg, 2)}（分母 ${total.reg}）`
  + ` / 创角口径 ${pc(total.retRate, 2)}（分母 ${total.cr}）`
  + `｜次留成本 ${m2(total.rtCost)}`);
L(`          ℹ️ 两个口径相差 ${(total.reg / (total.cr || 1)).toFixed(2)} 倍（注册人数÷创角人数）→ 两个率也差这个倍数；口径不同 ≠ 谁错。`);
L(`          ℹ️ 次留成本 = 消耗[${S0}~${E0}] ÷ 次留[${RET_START}~${RET_END}]（同一批注册队列，与广告后台一致）。`);
L(`${unitList.length} 个计划 / ${allCreatives.length} 条创意在窗口内有消耗。`);

// ── 操作建议汇总（要动手的那几条单独列出来，别让人自己在表里找）──
const sumCost = (l) => m2(l.reduce((a, c) => a + c.cost, 0));
L(`\n【操作建议】  ⛔ 暂停 ${suggest.pause.length} 条（${sumCost(suggest.pause)} 元）`
  + `｜⚠️ 观察 ${suggest.watch.length} 条（${sumCost(suggest.watch)} 元）`
  + `｜✅ 继续 ${suggest.keep.length} 条（${sumCost(suggest.keep)} 元）`
  + `｜— 样本不足 ${suggest.thin.length} 条`);
if (suggest.pause.length) {
  L(`\n  ⛔ 建议暂停（创角成本 > 账户均值 2×）：`);
  for (const c of suggest.pause.sort((a, b) => b.cost - a.cost))
    L(`     · ${padE(c.name, 26)} 消耗 ${padS(m2(c.cost), 8)}｜注册 ${padS(String(c.reg), 5)}｜创角 ${padS(String(c.cr), 4)}｜`
      + `${padS(m2(c.crCost), 7)} 元/创角（${padS(c.crCostRatio == null ? "—" : c.crCostRatio.toFixed(1), 4)}×）｜次留率 注册口径 ${padS(pc(c.retRateReg, 2), 8)} / 创角口径 ${padS(pc(c.retRate), 8)}  ─ ${c.unit}`);
  L(`       （次留率按「注册口径 / 创角口径」顺序；前者＝次留人数÷注册人数，与广告后台一致）`);
} else L(`\n  ⛔ 没有需要暂停的创意。`);
if (suggest.keep.length) {
  L(`\n  ✅ 建议继续（创角成本 ≤ 账户均值）：`);
  for (const c of suggest.keep.sort((a, b) => a.crCost - b.crCost))
    L(`     · ${padE(c.name, 26)} 消耗 ${padS(m2(c.cost), 8)}｜注册 ${padS(String(c.reg), 5)}｜创角 ${padS(String(c.cr), 4)}｜`
      + `${padS(m2(c.crCost), 7)} 元/创角（${padS(c.crCostRatio == null ? "—" : c.crCostRatio.toFixed(1), 4)}×）｜次留率 注册口径 ${padS(pc(c.retRateReg, 2), 8)} / 创角口径 ${padS(pc(c.retRate), 8)}  ─ ${c.unit}`);
}
L(`\n  ⚠️ 提醒：创意级没有独立充值归因（钱只归到单元），所以这里比的是【账户均值】而非绝对保本线；`);
L(`     要判断整个计划值不值得投，仍应看「单元LTV判定」的 LTV÷CAC。`);

// 择优榜：样本门槛复用上面判定的门槛，避免同一份文件里出现两个「5」
const rankCost = allCreatives.filter(c => c.cr >= MIN_CR).sort((a, b) => a.crCost - b.crCost);
const rankRet = allCreatives.filter(c => c.cr >= MIN_CR).sort((a, b) => (b.retRate ?? 0) - (a.retRate ?? 0));
// 次留成本榜：样本门槛看【次留人数】而不是创角数 —— 只有 1 个次留时，成本会被这一个人撬动
const rankRtCost = allCreatives.filter(c => c.rt >= 3).sort((a, b) => (a.rtCost ?? Infinity) - (b.rtCost ?? Infinity));
if (rankCost.length) {
  L(`\n【创角成本最优（样本 ≥${MIN_CR} 创角）】`);
  rankCost.slice(0, 8).forEach((c, i) => L(`  ${String(i + 1).padStart(2)}. ${m2(c.crCost).padStart(7)} 元/创角 | 创角 ${String(c.cr).padStart(4)} | 次留率 注册口径 ${pc(c.retRateReg, 2)}/创角口径 ${pc(c.retRate)} | ${c.verdict} | ${c.name}`));
  L(`【创角成本最差（样本 ≥${MIN_CR} 创角）】`);
  rankCost.slice(-5).reverse().forEach((c, i) => L(`  ${String(i + 1).padStart(2)}. ${m2(c.crCost).padStart(7)} 元/创角 | 创角 ${String(c.cr).padStart(4)} | 次留率 注册口径 ${pc(c.retRateReg, 2)}/创角口径 ${pc(c.retRate)} | ${c.verdict} | ${c.name}`));
}
if (rankRet.length) {
  L(`\n【次留率最优（样本 ≥${MIN_CR} 创角）｜按创角口径排序（权威）】`);
  rankRet.slice(0, 8).forEach((c, i) => L(`  ${String(i + 1).padStart(2)}. 创角口径 ${pc(c.retRate).padStart(6)} | 注册口径 ${pc(c.retRateReg, 2).padStart(6)} | 创角 ${String(c.cr).padStart(4)} | ${m2(c.crCost)} 元/创角 | 次留成本 ${m2(c.rtCost)} | ${c.name}`));
}
if (rankRtCost.length) {
  L(`\n【次留成本最低（样本 ≥3 次留人数）｜「买到一个次留用户多少钱」，越低越值】`);
  rankRtCost.slice(0, 8).forEach((c, i) => L(`  ${String(i + 1).padStart(2)}. ${m2(c.rtCost).padStart(7)} 元/次留 | 次留 ${String(c.rt).padStart(3)} 人 | 消耗 ${m2(c.cost).padStart(8)} | 创角 ${String(c.cr).padStart(4)} | 次留率 注册口径 ${pc(c.retRateReg, 2)}/创角口径 ${pc(c.retRate)} | ${c.name}`));
}

const tailIsToday = RET_END >= TODAY;
if (tailIsToday) L(`\n⚠️ 窗口末尾 ${E0} 的次留仍在 ${RET_END} 累积（注册日归属）→ 窗口合计已含半成品，做结论请把结束日改到前天。`);

fs.writeFileSync(_j(TMP, `adgroup_creatives_${S0}_${E0}.txt`), out.join("\n"));

const brief = (c) => ({
  id: c.id, name: c.name, unit: c.unit, unitId: c.unitId, cost: c.cost,
  reg: c.reg, cr: c.cr, rt: c.rt,
  status: c.status, systemStatus: c.systemStatus,
  crCost: c.crCost, crCostRatio: c.crCostRatio ?? null,
  retRateReg: c.retRateReg,   // 注册口径（次留人数÷注册人数，广告后台）
  retRate: c.retRate,         // ★ 创角口径（次留人数÷创角人数，同队列）
  rtCost: c.rtCost,           // 次留成本（注册日归属）
  verdict: c.verdict, verdictTone: c.verdictTone, why: c.why,
});

if (JSON_OUT) OUT(JSON.stringify({
  kind: "creatives", start: S0, end: E0, retStart: RET_START, retEnd: RET_END,
  units: unitList,
  total,
  statusError,
  denomRatio: total.reg / (total.cr || 1),   // 注册÷创角：解释两个次留率为何差这么多
  caliber: "次留按注册日归属（D 日队列的次留在 D+1 回传，与广告后台同日行一致）；retRateReg=次留人数÷注册人数（注册口径，后台）；retRate=次留人数÷创角人数（创角口径，权威）；rtCost=消耗[S,E]÷次留[S+1,E+1]",
  tailIsToday,
  thresholds: { minCr: MIN_CR, minCost: MIN_COST, retMinCr: RET_MIN_CR, rtRankMin: 3 },
  suggest: {
    pause: suggest.pause.map(brief), watch: suggest.watch.map(brief),
    keep: suggest.keep.map(brief), thin: suggest.thin.map(brief),
  },
  ranked: {
    byCrCost: rankCost.map(brief), byRetRate: rankRet.map(brief), byRtCost: rankRtCost.map(brief),
    minSample: MIN_CR, rtMinSample: 3,
  },
}));

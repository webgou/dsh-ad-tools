// 注册留存.mjs
// 广告平台「注册」口径面板：逐日 注册 / 注册成本 / 创角 / 次留 / 次留成本 + 窗口合计
// 用法: node tools/ad-tools/注册留存.mjs <起> <止>
//   （脚本自愈路径，任意 cwd 均可运行；凭证与留痕在 仓库根/tmp/）
//
// 🔴 口径（与 创角次留.mjs 完全同源，两边数字必须一致）
//   注册   = mini_game_register_users       （平台口径的「注册」）
//   创角   = mini_game_create_role_users
//   次留人数 = mini_game_retention_d1        （【次日留存的创角人数】，整数，不是百分比）
//
//   🔴🔴【归属日】广告后台按【注册日】归属次日留存（2026-12-07 行级对账钉死）：
//     后台 次留[D] = API mini_game_retention_d1[D+1]
//     （API 该字段按【留存发生日】回报：D 日行 = D-1 注册队列的留存）
//     例：12-04 注册队列的 14 个次留发生在 12-05，广告后台 12-04 行显示 14；
//         API 12-04 行是 12-03 队列的 0 → 旧脚本照抄 API 日期，才出现「12-04 次留=0」。
//
//   🔴 次留率【两个口径】都按注册日归属，差 ~3.3 倍，都出、都标清楚：
//     · 注册口径 retRateReg = 次留人数[D+1] ÷ 注册人数[D]  ← 广告后台「次留%」列（个位数）
//     · 创角口径 retRate    = 次留人数[D+1] ÷ 创角人数[D]  ← 权威（分子分母同一批注册队列）
//     分母不同 ≠ 谁错：广告后台看注册口径，游戏后台看创角口径，本来就是两个指标。
//
//   🔴 次留成本同样按注册日归属：
//     rtCost[D] = 消耗[D] ÷ 次留[D+1]；窗口合计 = Σ消耗[S..E] ÷ Σ次留[D+1]
//     12-04 例：220.66 ÷ 14 = 15.76 元，与广告后台 12-04 行完全一致。
//
//   ⚠️ 数据窗口：主表 [S,E]，次留要多取到 E+1（不超过今天）。
//     E 的次留在 E+1 全天累积；若 E+1=今天，末行是半成品，做结论请把结束日改到前天。
//
//   🔴 平台报表【没有 3留 / 7留】：实测 26 个候选字段名只有 d1 有值；
//      单独传 mini_game_retention_d3 直接报 1801145「未选择指标」（该字段不被识别）。
//      3留/7留 唯一来源是游戏后台（byDayNum=3 / =7），见 tools/griffin-data-tool。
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

const CRED = JSON.parse(fs.readFileSync(_j(TMP, "tencentads_credentials.json"), "utf8"));
const ACC = /^\d{5,12}$/.test(String(process.env.MKT_ACCOUNT_ID || "").trim())
  ? String(process.env.MKT_ACCOUNT_ID).trim() : "";
if (!ACC) { console.error("未指定广告账户：请设置 MKT_ACCOUNT_ID"); process.exit(1); }

// ── --json：给网页端用的结构化输出（stdout 出 JSON，文本全部静音）──
const JSON_OUT = process.argv.includes("--json");
let OUT = console.log.bind(console);
if (JSON_OUT) {
  OUT = (s) => { try { fs.writeSync(1, s + "\n"); } catch { } };
  console.log = () => { };
}
const [S, E] = process.argv.slice(2).filter(a => a !== "--json");

if (!S || !E) { console.log("用法: node tools/ad-tools/注册留存.mjs 2026-09-01 2026-09-18"); process.exit(1); }
if (S > E) { console.error("起始日不能晚于结束日"); process.exit(1); }

const shift = (d, n) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const E1 = shift(E, 1);                                     // 注册日归属：D 日队列的次留在 D+1 显现
const PULL_END = E1 <= TODAY ? E1 : TODAY;                  // 不能查未来日期

const qs = (e = {}) => new URLSearchParams({
  access_token: CRED.access_token, timestamp: String(Math.floor(Date.now() / 1000)),
  nonce: Math.random().toString(36).slice(2, 12), ...e,
}).toString();

const F = ["date", "cost", "mini_game_register_users", "mini_game_create_role_users", "mini_game_retention_d1"];

const r = await fetch(`https://api.e.qq.com/v3.0/daily_reports/get?${qs({
  account_id: ACC, level: "REPORT_LEVEL_ADGROUP",
  date_range: JSON.stringify({ start_date: S, end_date: PULL_END }),
  group_by: JSON.stringify(["date"]),
  fields: JSON.stringify(F),
  page: "1", page_size: "500",
})}`).then(x => x.json());

const out = [];
const L = s => { out.push(s); console.log(s); };
const N = x => Number(x || 0);

if (r.code !== 0) {
  const msg = "ERR " + r.code + " " + (r.message_cn || r.message || "");
  L(msg);
  console.error(msg);
  process.exit(1);
}

/* 🔴 字段名拼错会被静默丢弃（不报错），会得出「全 0」的假结论 → 显式自检一次 */
const rowsRaw = r.data?.list || [];
if (rowsRaw.length && !("mini_game_register_users" in rowsRaw[0])) {
  const msg = "ERR 返回行里没有 mini_game_register_users 字段 —— 字段名可能失效，请先核对口径";
  L(msg); console.error(msg); process.exit(1);
}

const m = {};
for (const x of rowsRaw) m[x.date] = x;
const dates = Object.keys(m).sort();

L(`窗口 ${S} ~ ${E}｜维度 逐日｜账户 ${ACC}`);
L("日期 | 消耗 | 注册 | 注册成本 | 创角 | 创角率 | 次留人数(注册日) | 次留率(注册口径/后台) | 次留率(创角口径/同队列) | 次留成本(注册日)");

let C = 0, RG = 0, CR = 0, RT = 0;
const jsonRows = [];
for (const d of dates) {
  if (d < S) continue;
  if (d > E) continue;
  const x = m[d], n = m[shift(d, 1)];
  const c = N(x.cost) / 100, reg = N(x.mini_game_register_users), cr = N(x.mini_game_create_role_users);
  // ★ 注册日归属：D 日注册队列的次留在 D+1 显现（= 广告后台 D 日行的「次日留存人数」）
  const rtRaw = n ? n.mini_game_retention_d1 : undefined;
  const rt = rtRaw === undefined ? null : Number(rtRaw);
  const rtPartial = shift(d, 1) === TODAY;   // 次日=今天 → 仍在累积
  const rtOccur = N(x.mini_game_retention_d1); // 对照：留存发生日口径（属前一日队列）

  C += c; RG += reg; CR += cr;
  if (rt !== null) RT += rt;

  const retRateReg = rt !== null && reg > 0 ? rt / reg : null;   // 广告后台口径：次留 ÷ 注册（同注册日）
  const retRate = rt !== null && cr > 0 ? rt / cr : null;        // 权威：次留 ÷ 创角（同队列）
  const rtCost = rt > 0 ? c / rt : null;                         // 广告后台口径：当日消耗 ÷ 该队列次留
  jsonRows.push({
    date: d, cost: c, reg, cr,
    regCost: reg > 0 ? c / reg : null,                 // 注册成本
    crRate: reg > 0 ? cr / reg : null,                 // 创角 ÷ 注册
    rt, rtOccur, rtPartial,
    rtCost,                                            // 次留成本：当日消耗 ÷ 当日队列次留（与广告后台一致）
    retRateReg, retRate,
  });

  const f = (v, n = 2) => (v == null ? "-" : v.toFixed(n));
  const pc = (v, n = 1) => (v == null ? "-" : (v * 100).toFixed(n) + "%");
  L(`${d} | ${c.toFixed(2).padStart(9)} | ${String(reg).padStart(5)} | ${f(reg > 0 ? c / reg : null).padStart(8)} | ${String(cr).padStart(5)} | ${(reg ? (cr / reg * 100).toFixed(1) + "%" : "-").padStart(7)} | ${String(rt ?? "-").padStart(5)} | ${pc(retRateReg, 2).padStart(8)} | ${pc(retRate).padStart(8)} | ${f(rtCost).padStart(8)}`);
}

L(`\n合计 | 消耗 ${C.toFixed(2)} | 注册 ${RG} | 注册成本 ${(C / (RG || 1)).toFixed(2)} | 创角 ${CR} | 创角率 ${(CR / (RG || 1) * 100).toFixed(1)}% | 次留 ${RT} | 次留成本 ${(C / (RT || 1)).toFixed(2)}`);
L(`次留率（注册口径，分母 ${RG}）= 次留人数÷注册人数 = ${(RT / (RG || 1) * 100).toFixed(2)}%   ← 广告后台显示的那个数（注册日归属）`);
L(`次留率（创角口径，同队列，分母 ${CR}）= 次留人数÷创角人数 = ${(RT / (CR || 1) * 100).toFixed(2)}%   ← 权威（分子分母同一批人）`);
L(`次留成本（广告后台口径）= ${(C / (RT || 1)).toFixed(2)} 元 = Σ消耗[S..E] ÷ Σ次留(注册日)[S..E]`);
L(`ℹ️ 两个分母差 ${(RG / (CR || 1)).toFixed(2)} 倍（注册/创角）→ 率也差这个倍数；分母不同 ≠ 谁错。`);

/* 口径自检：注册日归属下「次留人数 > 同日创角」的天数 */
let bad = 0, worst = 0;
for (const row of jsonRows) {
  if (row.rt !== null && row.cr > 0 && row.rt > row.cr) { bad++; worst = Math.max(worst, row.rt / row.cr); }
}
if (bad) L(`\n【口径自检】有 ${bad} 天「注册日归属次留 > 同日创角」（最大 ${(worst * 100).toFixed(1)}%）→ 数据异常，需核对回传。`);

/* 末行半成品警示 */
const tailIsToday = E1 >= TODAY;   // 注册日归属：E 的次留在 E+1（今天）累积，仍是半成品
if (tailIsToday) {
  L(`\n⚠️ 窗口末尾 ${E} 的次留仍在 ${E1 <= TODAY ? E1 : "次日"} 累积（广告后台刚开盘时同此）→ 末行是【半成品】`);
  L(`   （注册日归属口径：D 日注册队列的次留要到 D+1 全天结束才完整）。合计已含末行半成品；做结论请把结束日改到【前天】。`);
}

/* 缺口警示：窗口内有没有「有消耗但零注册」的天（多为数据未回传，不是真没量） */
const zeroDays = jsonRows.filter(x => x.cost > 0 && x.reg === 0).map(x => x.date);
if (zeroDays.length) L(`\n⚠️ 有 ${zeroDays.length} 天「有消耗但注册为 0」：${zeroDays.join(", ")} —— 先怀疑回传未到，再当真实 0。`);

/* 🔴 12-04 次留=0 复盘（2026-12-07 解决）：
   API retention_d1 按【留存发生日】回报（12-04 行 = 12-03 队列的 0）；
   广告后台按【注册日】归属（12-04 行 = 12-04 队列在 12-05 的 14 个）。
   本脚本已改为注册日归属（rt[D] = retention_d1[D+1]），12-04 应显示 14，与广告后台一致。
   仅当「注册日队列有创角但次留=0」时警示 —— 这是真缺口（平台该队列确实没回传留存）。 */
const rtGapDays = jsonRows.filter((x) => x.rt !== null && x.rt === 0 && x.cr > 0)
  .map(x => ({ date: x.date, cr: x.cr }));
if (rtGapDays.length) {
  L(`\n⚠️ ${rtGapDays.length} 天「注册日有创角但该队列次留=0」：${rtGapDays.map(x => `${x.date}(创角${x.cr})`).join("、")}`);
  L(`   —— 平台该队列确实没回传留存（或真 0）；可到广告后台同日行核对「次日留存人数」。`);
}

fs.writeFileSync(_j(TMP, `register_retention_${S}_${E}.txt`), out.join("\n"));

const PAYLOAD = {
  kind: "register", start: S, end: E,
  rows: jsonRows,
  total: {
    cost: C, reg: RG, cr: CR, rt: RT,
    regCost: RG > 0 ? C / RG : null,
    crRate: RG > 0 ? CR / RG : null,
    crCost: CR > 0 ? C / CR : null,
    rtCost: RT > 0 ? C / RT : null,            // ★ 广告后台口径：Σ当日消耗[S..E] ÷ Σ次留(注册日)
    retRateReg: RG > 0 ? RT / RG : null,       // 广告后台口径：÷ 注册（同注册日）
    retRate: CR > 0 ? RT / CR : null,          // 权威：÷ 创角（同队列）
  },
  denomRatio: CR > 0 ? RG / CR : null,         // 注册/创角 倍数（解释两个率为何差这么多）
  selfCheck: { badDays: bad, worst, zeroRegDays: zeroDays, rtGapDays: rtGapDays.map(x => x.date) },
  tailIsToday,
  note: "次留按注册日归属（rt[D]=retention_d1[D+1]，与广告后台一致）；平台报表无 3留/7留 字段（已实测）；3留/7留 需走游戏后台 byDayNum=3/=7",
};

if (JSON_OUT) OUT(JSON.stringify({ generatedAt: new Date().toISOString(), ...PAYLOAD }));

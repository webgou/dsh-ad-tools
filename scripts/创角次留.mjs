// 创角次留.mjs（曾用名 creative_retention.mjs）
// 创角次留报表：平台口径，可到素材/版位/日期维度
// 用法: node tools/ad-tools/创角次留.mjs <起> <止> [dim]
//   dim: date(默认) | site_set | dynamic_creative_id
//   （脚本自愈路径，任意 cwd 均可运行；凭证与留痕在 仓库根/tmp/）
//
// 🔴 口径（详见 skill griffin-game-backend-verify）
//   `retention_d1` 是【次日留存的创角人数（整数）】，不是百分比。
//   API 按【留存发生日】回报：retention_d1[D] = D-1 注册队列的次日留存；
//   广告后台按【注册日】归属：后台 次留[D] = API retention_d1[D+1]。
//   → 本脚本统一按【注册日归属】出数，与广告后台同日行逐行一致：
//       · 次留人数[D] = retention_d1[D+1]
//       · 次留率（注册口径）= 次留人数[D+1] ÷ 注册人数[D]（广告后台「次留%」）
//       · 次留率（创角口径）= 次留人数[D+1] ÷ 创角人数[D]（权威，同队列）
//       · 次留成本[D] = 消耗[D] ÷ 次留[D+1]
//       · 区间合计 = Σ消耗[S..E] ÷ Σ次留[S+1..E+1]
//   验证：后台 12-04 行 14 个次留 = API retention_d1[12-05]=14；
//         旧脚本把 API 12-04 的 0 直接当 12-04 行，才出现「12-04 次留=0」。
//   ⚠️ 次留要多取到 E+1（不超过今天）；若 E+1=今天，末行仍是半成品。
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
/* 广告账户：只认环境变量 MKT_ACCOUNT_ID（插件/命令行都会传）；不再内置默认账户 */
const ACC = /^\d{5,12}$/.test(String(process.env.MKT_ACCOUNT_ID || "").trim())
  ? String(process.env.MKT_ACCOUNT_ID).trim() : "";
if (!ACC) { console.error("未指定广告账户：请设置 MKT_ACCOUNT_ID"); process.exit(1); }

// ── --json：给网页端用的结构化输出（stdout 出 JSON，文本全部静音）──
//    ⚠️ 必须先把 --json 从 argv 里剔掉，否则它会占据位置参数的位置，
//       把「起始日」顶到第 3 个参数上 → 日期全错。
const JSON_OUT = process.argv.includes("--json");
let OUT = console.log.bind(console);
if (JSON_OUT) {
  // 同步写：避免 process.exit() 截断管道里的 stdout
  OUT = (s) => { try { fs.writeSync(1, s + "\n"); } catch { } };
  console.log = () => { };
}
const [S, E, DIM = "date"] = process.argv.slice(2).filter(a => a !== "--json");

if (!S || !E) { console.log("用法: node tools/ad-tools/创角次留.mjs 2026-09-01 2026-09-18 [date|site_set|dynamic_creative_id]"); process.exit(1); }

const shift = (d, n) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);

const qs = (e = {}) => new URLSearchParams({
  access_token: CRED.access_token, timestamp: String(Math.floor(Date.now() / 1000)),
  nonce: Math.random().toString(36).slice(2, 12), ...e,
}).toString();

const LEVEL = DIM === "dynamic_creative_id" ? "REPORT_LEVEL_DYNAMIC_CREATIVE" : "REPORT_LEVEL_ADGROUP";
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const E1 = shift(E, 1);                       // 注册日归属：D 日队列的次留在 D+1 显现
const start = S;
const end = DIM === "date" && E1 <= TODAY ? E1 : E;   // 逐日多取一天（不能查未来）
const F = [DIM, "cost", "mini_game_register_users", "mini_game_create_role_users", "mini_game_retention_d1"];
if (DIM !== "date") F.push("date");

const r = await fetch(`https://api.e.qq.com/v3.0/daily_reports/get?${qs({
  account_id: ACC, level: LEVEL,
  date_range: JSON.stringify({ start_date: start, end_date: end }),
  group_by: JSON.stringify(DIM === "date" ? ["date"] : [DIM]),
  fields: JSON.stringify(F),
  page: "1", page_size: "500",
})}`).then(x => x.json());

const out = [];
const L = s => { out.push(s); console.log(s); };
const N = x => x || 0;
let PAYLOAD = null;   // --json 时输出它

if (r.code !== 0) {
  const msg = "ERR " + r.code + " " + r.message_cn;
  L(msg);
  console.error(msg);            // 让 --json 模式（stdout 被静音）也能在 stderr 看到原因
  process.exit(1);
}

const rows = r.data?.list || [];

if (DIM === "date") {
  const m = {};
  for (const x of rows) m[x.date] = x;
  const dates = Object.keys(m).sort();
  L(`窗口 ${S} ~ ${E}｜维度 逐日｜口径 次留按【注册日】归属（rt[D]=retention_d1[D+1]，与广告后台一致）`);
  L("日期 | 消耗 | 注册 | 创角 | 创角率 | 次留人数(注册日) | 次留率(创角口径/同队列) | 次留成本(注册日)");
  let C = 0, RG = 0, CR = 0, RT = 0;
  const jsonRows = [];
  for (const d of dates) {
    if (d < S) continue;
    if (d > E) continue;
    const x = m[d], n = m[shift(d, 1)];
    const c = N(x.cost) / 100, reg = N(x.mini_game_register_users), cr = N(x.mini_game_create_role_users);
    // ★ 注册日归属：D 日创角队列的次留在 D+1 显现（= 广告后台 D 日行的「次日留存人数」）
    const rtRaw = n ? n.mini_game_retention_d1 : undefined;
    const rt = rtRaw === undefined ? null : Number(rtRaw);
    C += c; RG += reg; CR += cr;
    if (rt !== null) RT += rt;
    jsonRows.push({
      date: d, cost: c, reg, cr,
      crRate: reg > 0 ? cr / reg : null,
      rt, rtOccur: N(x.mini_game_retention_d1),          // rt = 注册日归属；rtOccur = 留存发生日（对照）
      retRate: rt !== null && cr > 0 ? rt / cr : null,   // 权威：次留 ÷ 创角（同队列）
      rtCost: rt > 0 ? c / rt : null,                    // 次留成本：当日消耗 ÷ 当日队列次留（与广告后台一致）
    });
    const ok = rt !== null && cr ? (rt / cr * 100).toFixed(1) + "%" : "-";
    const okCost = rt ? (c / rt).toFixed(2) : "-";
    L(`${d} | ${c.toFixed(2).padStart(9)} | ${String(reg).padStart(5)} | ${String(cr).padStart(5)} | ${(reg ? (cr / reg * 100).toFixed(1) : "-").padStart(7)}% | ${String(rt ?? "-").padStart(5)} | ${ok.padStart(8)} | ${okCost.padStart(10)}`);
  }
  L(`\n合计 | 消耗 ${C.toFixed(2)} | 注册 ${RG} | 创角 ${CR} | 创角率 ${(CR / (RG || 1) * 100).toFixed(1)}% | 次留 ${RT} | 次留成本 ${(C / (RT || 1)).toFixed(2)} 元`);
  L(`次留率（创角口径，同队列，分母 ${CR}）= 次留人数÷创角人数 = ${(RT / (CR || 1) * 100).toFixed(2)}%   ← 权威（注册日归属，分子分母同一批人）`);
  L(`创角成本 ${(C / (CR || 1)).toFixed(2)} 元/个｜次留成本 ${(C / (RT || 1)).toFixed(2)} 元/个（广告后台口径）`);

  /* 🔴 12-04 次留=0 复盘（2026-12-07 解决）：API 按留存发生日报（12-04 行=12-03 队列的 0），
     广告后台按注册日归属（12-04 行=12-04 队列在 12-05 的 14）。本脚本已改注册日归属，12-04 应显示 14。 */
  const rtGapDays = jsonRows.filter((x) => x.rt !== null && x.rt === 0 && x.cr > 0)
    .map(x => ({ date: x.date, cr: x.cr }));
  if (rtGapDays.length) {
    L(`\n⚠️ ${rtGapDays.length} 天「注册日有创角但该队列次留=0」：${rtGapDays.map(x => `${x.date}(创角${x.cr})`).join("、")}`);
    L(`   —— 平台该队列确实没回传留存（或真 0）；可到广告后台同日行核对「次日留存人数」。`);
  }

  // 自检：注册日归属下「次留人数 > 同日创角」的天数
  let bad = 0, worst = 0;
  for (const row of jsonRows) {
    if (row.rt !== null && row.cr > 0 && row.rt > row.cr) { bad++; worst = Math.max(worst, row.rt / row.cr); }
  }
  if (bad) L(`\n【口径自检】有 ${bad} 天「注册日归属次留 > 同日创角」（最大 ${(worst * 100).toFixed(1)}%）→ 数据异常，需核对回传。`);

  // 末行半成品警示：注册日归属下 E 的次留在 E+1 累积，E+1 未结束时末行仍是半成品
  const tailIsToday = E1 >= TODAY;
  if (tailIsToday) {
    L(`\n⚠️ 窗口末尾 ${E} 的次留仍在 ${E1 <= TODAY ? E1 : "次日"} 累积 → 末行是【半成品】`);
    L(`   （注册日归属：D 日队列的次留要到 D+1 全天结束才完整）。合计已含末行半成品；做结论请把结束日改到【前天】。`);
  }
  PAYLOAD = {
    kind: "retention", dim: "date", start: S, end: E,
    rows: jsonRows,
    total: {
      cost: C, reg: RG, cr: CR, rt: RT,
      crRate: RG > 0 ? CR / RG : null,
      crCost: CR > 0 ? C / CR : null,
      rtCost: RT > 0 ? C / RT : null,            // ★ 广告后台口径：Σ当日消耗 ÷ Σ次留(注册日)
      retRate: CR > 0 ? RT / CR : null,          // ★ 权威：÷ 同队列创角
    },
    selfCheck: { badDays: bad, worst: worst, rtGapDays: rtGapDays.map(x => x.date.slice(0, 10)) },
    tailIsToday,
  };
} else {
  // ★ 注册日归属：消耗/注册/创角取 [S,E]，次留取 [S+1,E+1]（与广告后台同日行一致）
  const retStart = shift(S, 1);
  const retEnd = shift(E, 1) <= TODAY ? shift(E, 1) : TODAY;
  const tailIsToday = shift(E, 1) >= TODAY;   // 末尾队列的次留仍在回传
  const r2 = await fetch(`https://api.e.qq.com/v3.0/daily_reports/get?${qs({
    account_id: ACC, level: LEVEL,
    date_range: JSON.stringify({ start_date: retStart, end_date: retEnd }),
    group_by: JSON.stringify([DIM]),
    fields: JSON.stringify([DIM, "mini_game_retention_d1"]),
    page: "1", page_size: "500",
  })}`).then(x => x.json());
  const retMap = {};
  for (const x of r2.data?.list || []) retMap[String(x[DIM])] = x.mini_game_retention_d1;

  L(`窗口 ${S} ~ ${E}｜维度 ${DIM}｜口径 次留按【注册日】归属：消耗/创角 [${S},${E}]，次留 [${retStart},${retEnd}]（广告后台口径）`);
  L("维度 | 消耗 | 注册 | 创角 | 创角率 | 次留人数(注册日) | 次留率(创角口径) | 次留成本");
  let C = 0, RG = 0, CR = 0, RT = 0;
  const sorted = rows.sort((a, b) => String(a[DIM]).localeCompare(String(b[DIM])));
  const jsonRows = [];
  for (const x of sorted) {
    const c = N(x.cost) / 100, reg = N(x.mini_game_register_users), cr = N(x.mini_game_create_role_users);
    const rtRaw = retMap[String(x[DIM])];
    const rt = rtRaw === undefined ? null : Number(rtRaw);
    C += c; RG += reg; CR += cr; if (rt !== null) RT += rt;
    jsonRows.push({
      key: String(x[DIM]), cost: c, reg, cr,
      crRate: reg > 0 ? cr / reg : null,
      rt, retRate: rt !== null && cr > 0 ? rt / cr : null,
      crCost: cr > 0 ? c / cr : null,
      rtCost: rt > 0 ? c / rt : null,
    });
    L(`${x[DIM]} | ${c.toFixed(2).padStart(9)} | ${String(reg).padStart(5)} | ${String(cr).padStart(5)} | ${(reg ? (cr / reg * 100).toFixed(1) : "-").padStart(7)}% | ${String(rt ?? "-").padStart(5)} | ${(cr && rt !== null ? (rt / cr * 100).toFixed(1) : "-").padStart(7)}% | ${rt > 0 ? (c / rt).toFixed(2) : "-"}`);
  }
  L(`\n合计 | 消耗 ${C.toFixed(2)} | 注册 ${RG} | 创角 ${CR} | 创角率 ${(CR / (RG || 1) * 100).toFixed(1)}% | 次留 ${RT} | 次留率（创角口径）${(RT / (CR || 1) * 100).toFixed(2)}%`);
  L(`创角成本 ${(C / (CR || 1)).toFixed(2)} 元/个｜次留成本 ${(C / (RT || 1)).toFixed(2)} 元/个`);
  L(`ℹ️ 分维次留合计可能略低于账户总额：最新一天的回传可能尚未完成分维归因。`);
  if (tailIsToday) L(`⚠️ 窗口末尾队列的次留仍在次日累积；合计已含半成品，做结论请把结束日提前一天。`);

  // 素材维度：按次留率（创角口径）排序（样本 ≥20 创角）
  const ranked = DIM === "dynamic_creative_id"
    ? jsonRows.filter(x => x.cr >= 20).slice().sort((a, b) => (b.retRate ?? 0) - (a.retRate ?? 0))
    : [];
  if (DIM === "dynamic_creative_id") {
    L("\n【按次留率（创角口径）排序（样本 ≥20 创角才纳入）】");
    ranked.forEach((x, i) => L(`${String(i + 1).padStart(2)}. ${x.key} | 创角 ${x.cr} | 次留 ${x.rt} | **${(x.retRate * 100).toFixed(1)}%** | 创角成本 ${x.crCost.toFixed(2)} 元`));
  }
  PAYLOAD = {
    kind: "retention", dim: DIM, start: S, end: E,
    rows: jsonRows, ranked,
    total: {
      cost: C, reg: RG, cr: CR, rt: RT,
      crRate: RG > 0 ? CR / RG : null,
      crCost: CR > 0 ? C / CR : null,
      rtCost: RT > 0 ? C / RT : null,
      retRate: CR > 0 ? RT / CR : null,
    },
    tailIsToday,
  };
}
fs.writeFileSync(_j(TMP, `creative_retention_${DIM}_${S}_${E}.txt`), out.join("\n"));

if (JSON_OUT) OUT(JSON.stringify({ generatedAt: new Date().toISOString(), ...PAYLOAD }));

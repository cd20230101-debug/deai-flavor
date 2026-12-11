(function () {
"use strict";

/**
 * AI 味检测 · JavaScript 版（与 engine/detect.py 逐条对齐）
 *
 * 输出 0-100 的「人味指数」，越高越像人写。八个维度加权，全部可复算。
 *
 * 短文本保护：句数 < 8 时句长类指标取中性值 0.45（样本太少，方差不可靠）。
 * 五字组重复率扣除中文固有基线 0.03 后再计。
 */

const CLICHE = [
  "首先", "其次", "再次", "最后", "值得注意的是", "需要指出的是", "值得关注的是",
  "不难发现", "可以看出", "综上所述", "总而言之", "总的来说", "在当今",
  "不可否认", "显而易见", "毋庸置疑", "众所周知", "在此基础上",
  "从某种程度上", "具有重要意义", "起到了", "与此同时", "另一方面", "旨在",
  "随着", "背景下", "新时代",
];

const ABSTRACT = [
  "企业", "体系", "能力", "维度", "层面", "链路", "闭环", "生态", "架构",
  "机制", "流程", "标准", "价值", "效率", "质量", "发展", "建设", "推进",
  "优化", "赋能", "抓手", "打法", "颗粒度", "沉淀", "复用", "对齐", "场景",
  "模式", "策略", "路径", "举措", "支撑", "保障", "驱动", "融合", "协同",
  "壁垒", "护城河", "顶层设计", "数字化转型", "高质量",
];

const IDIOM = [
  "至关重要", "举足轻重", "相辅相成", "循序渐进", "层出不穷", "日新月异",
  "方兴未艾", "如火如荼", "独树一帜", "事半功倍", "立竿见影", "潜移默化",
  "一蹴而就", "大有可为", "不可或缺", "与时俱进", "一目了然", "游刃有余",
  "错综复杂", "水到渠成", "有的放矢", "势在必行", "深入人心", "百花齐放",
];

const SPOKEN = [
  "啊", "呢", "吧", "嘛", "呀", "哦", "呗", "其实", "反正", "大概",
  "有点", "挺", "特别", "说白了", "说真的", "老实说",
  "后来", "结果", "所以", "可是", "倒是", "居然", "竟然", "反而",
];

const CONNECT = [
  "但是", "然而", "因此", "所以", "此外", "同时", "并且", "而且",
  "不仅", "另外", "综上", "总之", "其次", "首先", "与此同时", "另一方面",
];

const PATTERNS = [
  [/不仅.{0,30}而且/g, 3.0],
  [/一方面.{0,40}另一方面/g, 3.0],
  [/通过.{1,14}(?:实现|完成|达到)/g, 2.0],
  [/为了.{1,14}(?:实现|完成|达成)/g, 2.0],
  [/进行.{0,6}(?:分析|优化|调整|评估|管理|维护|推广)/g, 2.0],
  [/具有.{0,8}(?:重要|深远).{0,4}(?:意义|价值)/g, 2.5],
  [/为.{1,10}提供.{0,6}(?:支撑|保障|基础|助力)/g, 2.5],
  [/在.{2,12}(?:方面|层面|维度)(?:上|中)/g, 1.5],
  [/旨在/g, 2.0],
  [/赋能|抓手|闭环|打法|颗粒度|对齐|沉淀|复用/g, 2.0],
  [/奠定.{0,6}(?:基础|基石)/g, 2.0],
  [/推动.{0,10}(?:高质量|持续)发展/g, 2.0],
  [/为.{1,10}奠定/g, 1.5],
];

const WEIGHTS = { S: 0.24, K: 0.18, A: 0.16, D: 0.08, V: 0.14, C: 0.08, L: 0.06, R: 0.06 };
const R_BASE = 0.03;
const MIN_SENTS_FOR_SD = 8;

const SENT_RE = /[^。！？；…!?;\n]+[。！？；…!?;]?/g;

function sentences(text) {
  const out = [];
  let m;
  SENT_RE.lastIndex = 0;
  while ((m = SENT_RE.exec(text)) !== null) {
    const s = m[0].trim();
    if (s) out.push(s);
  }
  return out;
}

function countOccurrences(text, word) {
  if (!word) return 0;
  let n = 0, i = 0;
  while ((i = text.indexOf(word, i)) !== -1) { n++; i += word.length; }
  return n;
}

/** 统计 5-gram 重复率（重复出现的 gram 占比） */
function dupRate(text, n = 5) {
  if (text.length < n) return 0;
  const seen = new Map();
  const total = text.length - n + 1;
  for (let i = 0; i < total; i++) {
    const g = text.slice(i, i + n);
    seen.set(g, (seen.get(g) || 0) + 1);
  }
  let dup = 0;
  for (const c of seen.values()) if (c > 1) dup += c - 1;
  return dup / total;
}

/** 四连汉字块（用前后字符判断，不用 lookbehind，兼容老浏览器） */
function fourCharRuns(text) {
  let n = 0;
  const re = /[\u4e00-\u9fa5]{4}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const end = start + 4;
    const before = start > 0 ? text[start - 1] : "";
    const after = end < text.length ? text[end] : "";
    const isHan = (ch) => ch && /[\u4e00-\u9fa5]/.test(ch);
    if (!isHan(before) && !isHan(after)) n++;
    re.lastIndex = start + 1; // 允许重叠扫描
  }
  return n;
}

function analyze(text) {
  const n = Math.max(1, text.length);
  const sents = sentences(text);
  const ns = Math.max(1, sents.length);
  const k = 1000.0 / n;

  const S = CLICHE.reduce((a, w) => a + countOccurrences(text, w), 0) * k;
  const A_d = ABSTRACT.reduce((a, w) => a + countOccurrences(text, w), 0) * k;
  const d_hits = IDIOM.reduce((a, w) => a + countOccurrences(text, w), 0);
  const four = fourCharRuns(text);
  const D = (d_hits * 1.0 + Math.max(0, four - d_hits) * 0.12) * k;
  const Q = SPOKEN.reduce((a, w) => a + countOccurrences(text, w), 0) * k;

  const lens = sents.length ? sents.map((s) => s.length) : [0];
  const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
  const varSum = lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length;
  const sd = Math.sqrt(varSum);
  const V = mean ? sd / mean : 0;

  const R = dupRate(text, 5);

  const lead = sents.filter((s) => CONNECT.some((w) => s.startsWith(w))).length;
  const C = lead / ns;

  let pat = 0;
  for (const [re, w] of PATTERNS) {
    re.lastIndex = 0;
    const hits = (text.match(re) || []).length;
    pat += hits * w;
  }

  // ---- 归一化到 0-1 的 AI 味强度 ----
  const f_S = Math.min(1.0, S / 10.0);
  const f_A = Math.min(1.0, A_d / 22.0);
  const f_D = Math.min(1.0, D / 6.0);
  const f_K = Math.min(1.0, pat / 9.0);
  const f_C = Math.min(1.0, C / 0.30);
  const f_R = Math.min(1.0, Math.max(0.0, (R - R_BASE) / 0.10));
  const f_V = sents.length >= MIN_SENTS_FOR_SD
    ? Math.min(1.0, Math.max(0.0, (0.40 - V) / 0.30))
    : 0.45;

  // 平均句长：22-38 是 AI 最爱的舒适区，越偏越像人
  let f_L;
  if (mean >= 22 && mean <= 38) {
    f_L = Math.min(1.0, (Math.abs(mean - 30) / 8.0) * 0.5 + 0.5);
  } else {
    f_L = Math.max(0.0, 1.0 - Math.min(Math.abs(mean - 30) - 8, 26) / 26.0);
  }

  const aiRaw =
    f_S * WEIGHTS.S + f_A * WEIGHTS.A + f_D * WEIGHTS.D +
    f_K * WEIGHTS.K + f_C * WEIGHTS.C + f_R * WEIGHTS.R +
    f_V * WEIGHTS.V + f_L * WEIGHTS.L;

  // 口语标记抵掉一部分 AI 味（最多 18 分）
  const qBonus = Math.min(18.0, Math.max(0.0, (Q - 4.0) / 20.0) * 18.0);
  const score = Math.max(0.0, Math.min(100.0,
    (1.0 - aiRaw) * 100.0 + qBonus - Math.min(6.0, (aiRaw * qBonus) / 10.0)));

  const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

  return {
    score: round(score, 1),
    sents: sents.length,
    chars: text.length,
    avg_len: round(mean, 1),
    cv: round(V, 3),
    metrics: {
      "套话/千字": round(S, 2),
      "抽象名词/千字": round(A_d, 2),
      "四字格/千字": round(D, 2),
      "AI句式权重": round(pat, 2),
      "句长变异系数": round(V, 3),
      "平均句长": round(mean, 1),
      "连接词开头占比": round(C, 3),
      "五字组重复率": round(R, 4),
      "口语标记/千字": round(Q, 2),
    },
    factors: {
      S: round(f_S), A: round(f_A), D: round(f_D), K: round(f_K),
      V: round(f_V), C: round(f_C), L: round(f_L), R: round(f_R),
    },
    flags: buildFlags(S, A_d, D, pat, V, C, R, Q, mean, sents.length),
  };
}

function buildFlags(S, A, D, pat, V, C, R, Q, mean, ns) {
  const out = [];
  if (S > 5) out.push(`套话密度偏高（${S.toFixed(1)}/千字）：首先/值得注意的是/综上所述这类模板连接词太多`);
  if (A > 18) out.push(`抽象名词密度高（${A.toFixed(1)}/千字）：企业/体系/维度/闭环这类词堆在一起，缺具体东西`);
  if (D > 5) out.push(`四字格密度偏高（${D.toFixed(1)}/千字）：成语堆叠是典型 AI 特征`);
  if (ns >= MIN_SENTS_FOR_SD && V < 0.28) out.push(`句长变异系数过低（${V.toFixed(2)}）：句子长短太齐，人写不会这么均`);
  if (C > 0.30) out.push(`连接词开头占比高（${C.toFixed(2)}）：每句都以但是/因此/此外开头`);
  if (pat > 5) out.push(`AI 句式权重高（${pat.toFixed(1)}）：不仅…而且、为了…实现、旨在… 这类骨架`);
  if (Q < 3) out.push(`口语标记极少（${Q.toFixed(1)}/千字）：几乎没有啊/呢/吧/其实/反正，像公文`);
  if (R > R_BASE + 0.05) out.push(`五字组重复率偏高（${R.toFixed(3)}，基线 ${R_BASE}）：有整段复读`);
  if (mean >= 24 && mean <= 36 && ns >= 8) out.push(`平均句长 ${mean.toFixed(1)} 字，正落在 AI 最爱的 24-36 字舒适区`);
  return out;
}

function compare(before, after) {
  const a = analyze(before), b = analyze(after);
  return { before: a, after: b, delta: Math.round((b.score - a.score) * 10) / 10 };
}

const DeaiDetect = { analyze, compare, sentences, dupRate, fourCharRuns };

var __api = DeaiDetect;
if (typeof globalThis !== "undefined") globalThis.DeaiDetect = __api;


})();

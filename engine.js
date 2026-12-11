(function () {
"use strict";

/**
 * 去 AI 味 · 纯本地规则引擎（JavaScript 版）
 *
 * 从 Python 版 engine/rules.py 逐条移植，规则表、概率、守卫完全一致。
 * 零依赖，可在浏览器与 Node 中运行。
 *
 * 八类变换：套话清除 / 词汇口语化 / 成语白话 / 去范畴化 /
 *          名词化互换 / 条件句口语化 / 虚词注入 / 句长抖动
 *
 * 硬约束：禁「去+动词」「来+动词」、单句膨胀>2.2 倍回退、段落数与句序不变、
 *        引号内台词不动、坏标点段级回退。
 */

/* ============================================================
 * 1. 规则表
 * ============================================================ */

const CLICHE = [
  [/首先[，,]?\s*/g, ["先说一个，", "头一件，", "先看，"]],
  [/其次[，,]?\s*/g, ["再说，", "接着，", "再看，"]],
  [/再次[，,]?\s*/g, ["还有，", "再往下说，"]],
  [/最后[，,]\s*/g, ["到最后，", "末了，"]],
  [/值得注意的是[，,]?\s*/g, ["有一点得说，", "这里有个事，", "有个地方值得说，"]],
  [/需要指出的是[，,]?\s*/g, ["得说清楚，", "有件事要讲，"]],
  [/值得关注的是[，,]?\s*/g, ["还有一点，", "容易被忽略的是，"]],
  [/不难发现[，,]?\s*/g, ["看得见的是，", "摆在那儿的是，"]],
  [/可以看出[，,]?\s*/g, ["能看出来的是，", "看得出来，"]],
  [/综上所述[，,]?\s*/g, ["这么看下来，", "把这些合起来看，"]],
  [/总而言之[，,]?\s*/g, ["说白了，", "归到一句话，"]],
  [/总的来说[，,]?\s*/g, ["整体看，", "大体上，"]],
  [/在当今(?:社会|时代|这个时代)[，,]?\s*/g, ["现在，", "眼下，"]],
  [/不可否认[，,]?\s*/g, ["确实，", "说到底，"]],
  [/显而易见[，,]?\s*/g, ["很明显，", "一看就知道，"]],
  [/毋庸置疑[，,]?\s*/g, ["不用怀疑，", "这点没争议，"]],
  [/众所周知[，,]?\s*/g, ["大家都知道，", "这不用多说，"]],
  [/在此基础上[，,]?\s*/g, ["在这个底子上，", "顺着这个往下，"]],
  [/从某种程度上(?:来说|讲|看)?[，,]?\s*/g, ["多少算是，", "多多少少，"]],
  [/与此同时[，,]?\s*/g, ["同一时间，", "另一边，"]],
  [/另一方面[，,]?\s*/g, ["换个角度，", "往另一头看，"]],
  [/在(?:数字化|信息化|智能化)(?:时代|浪潮)[，,]?\s*/g, ["现在这个环境里，", "眼下这个阶段，"]],
  [/在.{2,12}的时代背景下[，,]?\s*/g, ["眼下，", "放到现在看，"]],
  [/随着(.{2,18}?)的(?:不断发展|快速发展|迅速普及|持续深入|广泛应用)[，,]?\s*/g,
    ["$1这些年往前走得快，", "$1越来越普及，"]],
  [/在.{2,12}(?:方面|层面|维度)(?:上|中)[，,]\s*/g, ["在$1这一块，", "说到$1，"]],
];

const LEXICON = [
  // 平台 prompt 硬性六条
  [/采用/g, ["用"]],
  [/使用/g, ["用"]],
  [/基于/g, ["根据"]],
  [/利用/g, ["依靠"]],
  [/关于/g, ["有关于"]],
  [/特点/g, ["特性"]],
  [/原因/g, ["缘故"]],
  [/符合/g, ["契合"]],
  [/适合/g, ["适宜"]],
  [/极大(?!程度)/g, ["极大程度"]],
  [/立即/g, ["马上"]],

  // 连接 / 程度副词
  [/不仅/g, ["不光"]],
  [/而且/g, ["还"]],
  [/然而/g, ["可"]],
  [/但是/g, ["可", "但"]],
  [/因此/g, ["所以"]],
  [/此外/g, ["另外"]],
  [/目前/g, ["现在"]],
  [/显著/g, ["明显"]],
  [/大幅/g, ["一下子"]],
  [/进一步/g, ["再往下"]],
  [/充分/g, ["足够"]],
  [/逐渐/g, ["慢慢"]],
  [/逐步/g, ["一步步"]],
  [/尤为/g, ["特别"]],
  [/旨在/g, ["就是想"]],
  [/致力于/g, ["一直在做"]],
  [/予以/g, ["给"]],

  // 及物动词 → 及物动词（宾语不动，语法安全）
  [/构建/g, ["做", "搭"]],
  [/打造/g, ["做"]],
  [/赋能/g, ["帮"]],
  [/助力/g, ["帮"]],
  [/提升/g, ["拉高"]],
  [/优化/g, ["调顺"]],
  [/推动/g, ["推着"]],
  [/促进/g, ["帮着"]],
  [/保障/g, ["兜住"]],
  [/实施/g, ["做"]],
  [/开展/g, ["做"]],
  [/具备/g, ["有"]],
  [/呈现/g, ["显出"]],
  [/获取/g, ["拿到"]],
  [/达到/g, ["做到"]],
  [/满足/g, ["对上"]],
  [/覆盖/g, ["罩到"]],
  [/确保/g, ["保证"]],
  [/规避/g, ["躲开"]],
  [/应对/g, ["应付"]],
  [/整合/g, ["拢到一起"]],
  [/梳理/g, ["理一遍"]],
  [/对标/g, ["照着"]],
  [/挖掘/g, ["挖"]],
  [/彰显/g, ["显出"]],
  [/诠释/g, ["说明"]],
  [/赋予/g, ["给"]],
  [/聚焦/g, ["盯着"]],
  [/深耕/g, ["长期做"]],

  // 名词 → 名词
  [/维度/g, ["方面"]],
  [/举措/g, ["做法"]],
  [/打法/g, ["做法"]],
  [/抓手/g, ["入手的地方"]],
  [/颗粒度/g, ["细的程度"]],
  [/闭环/g, ["一整圈"]],
  [/迭代/g, ["更新"]],
  [/复用/g, ["重复用"]],

  // 代词 / 指示
  [/此处/g, ["这里"]],
  [/上述/g, ["前面说的"]],
];

const IDIOM = [
  [/至关重要/g, ["很关键", "太要紧了"]],
  [/举足轻重/g, ["分量很重"]],
  [/相辅相成/g, ["互相搭着"]],
  [/循序渐进/g, ["一步步来"]],
  [/层出不穷/g, ["一个接一个"]],
  [/日新月异/g, ["变得很快"]],
  [/方兴未艾/g, ["才刚起来"]],
  [/如火如荼/g, ["正热闹"]],
  [/独树一帜/g, ["跟别人不一样"]],
  [/事半功倍/g, ["省一半力气"]],
  [/立竿见影/g, ["马上见效"]],
  [/潜移默化/g, ["慢慢改掉"]],
  [/一蹴而就/g, ["一下做成"]],
  [/大有可为/g, ["能干的事不少"]],
  [/不可或缺/g, ["少了不行"]],
  [/与时俱进/g, ["跟着变"]],
  [/一目了然/g, ["一眼看清"]],
  [/游刃有余/g, ["应付得来"]],
  [/错综复杂/g, ["绕来绕去"]],
  [/水到渠成/g, ["自然就成了"]],
  [/有的放矢/g, ["对着靶子打"]],
  [/势在必行/g, ["非做不可"]],
  [/深入人心/g, ["大家都认了"]],
  [/百花齐放/g, ["各做各的"]],
  [/具有(?:重要|深远)的?(?:意义|价值)/g, ["分量不轻", "确实有用"]],
  [/发挥(?:着)?(?:重要|关键)作用/g, ["起了不小作用", "确实在起作用"]],
];

const DEVERBAL = [
  [/对(.{2,10}?)进行(分析|优化|调整|评估|检查|测试|改进|管理|维护|推广|确认|核实|梳理|整理)/g,
    ["把$1$2一下", "把$1$2一遍"]],
  [/进行(分析|优化|调整|评估|检查|测试|改进|管理|维护|推广|确认|核实|梳理|整理)/g,
    ["做$1", "$1一遍"]],
  [/做出?(?:了)?(?:初步|系统|全面)的?(?:分析|评估|判断)/g, ["大致看了看", "摸了一遍"]],
];

const NOMINAL = [
  [/为了(?:将|把)(.{2,12}?)解耦/g, ["为了实现$1的解耦"]],
  [/为了(?:将|把)(.{2,12}?)打通/g, ["为了把$1串起来"]],
  [/(.{2,10}?)的实现过程/g, ["把$1做出来的过程"]],
  [/(.{2,10}?)的有效落地/g, ["把$1真用上"]],
];

const COND = [
  [/若(.{1,28}?)[，,]\s*则/g, ["要是$1，那就"]],
  [/如果(.{1,28}?)[，,]\s*那么/g, ["如果$1，就"]],
  [/倘若(.{1,28}?)[，,]\s*便/g, ["要是$1，就"]],
  [/一旦(.{1,24}?)[，,]\s*就/g, ["只要$1，就"]],
];

const FUNCWORD = [
  [/(系统|平台|工具|模型|方法|流程|方案|机制|产品|团队|程序)(能够|能)(?=[\u4e00-\u9fa5])/g, ["$1会"]],
  [/对([\u4e00-\u9fa5]{2,6}?)(做|进行|开展)/g, ["对这个$1$2"]],
  [/具有([\u4e00-\u9fa5]{2,8}?)功能/g, ["有这个$1的功能"]],
];

const TABLES = {
  cliche: CLICHE,
  lexicon: LEXICON,
  idiom: IDIOM,
  deverbal: DEVERBAL,
  nominal: NOMINAL,
  cond: COND,
  func: FUNCWORD,
};

const FORBIDDEN = /去(?:处理|修改|优化|提升|分析|完成|解决|做|实现|执行|操作)|来(?:提升|实现|完成|做|解决|优化|处理|推进)/;

const QUOTE_CHARS = /[“”「」【】《》`]/;

/** 短标题行：无标点且 ≤18 字，整行不动 */
const TITLE_MAX = 18;

/* ============================================================
 * 2. 随机数（可播种，保证同种子同结果）
 * ============================================================ */

function makeRng(seed) {
  // mulberry32
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ============================================================
 * 3. 强度参数
 * ============================================================ */

function depthParams(depth) {
  const d = Math.max(1, Math.min(10, depth));
  const t = (d - 1) / 9.0;
  return {
    cliche: 1.0,
    lexicon: d >= 2 ? 1.0 : 0.55,
    idiom: Math.min(1.0, 0.30 + t * 0.9),
    deverbal: Math.min(1.0, 0.35 + t * 0.75),
    cond: 1.0,
    func: Math.min(0.92, 0.15 + t * 0.8),
    punct: Math.min(0.92, 0.10 + t * 0.85),
    nominal: Math.min(0.92, 0.20 + t * 0.75),
    split: d >= 4 ? 1.0 : 0.3,
    merge: Math.min(0.75, 0.20 + t * 0.55),
  };
}

function splitThreshold(depth) {
  const d = Math.max(1, Math.min(10, depth));
  return Math.trunc(50 - (d - 1) * 3);
}

/* ============================================================
 * 4. 替换执行
 * ============================================================ */

function applyTable(text, table, rng, prob, pickFirst) {
  let out = text;
  for (const [pat, repls] of table) {
    if (prob < 1.0 && rng() > prob) continue;
    const choice = pickFirst
      ? repls[0]
      : (repls.length > 1 ? repls[Math.floor(rng() * repls.length)] : repls[0]);
    out = out.replace(pat, (m, ...groups) => {
      let nv = choice;
      // $1..$n 手动填，避免 replace 的 $ 转义坑
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        if (typeof g === "string") {
          nv = nv.split("$" + (i + 1)).join(g);
        }
      }
      return nv === m || !nv ? m : nv;
    });
  }
  return out;
}

/* ============================================================
 * 5. 分句（识别引号嵌套，只在引号外切）
 * ============================================================ */

const OPENERS = { "“": "”", "「": "」", "【": "】", "《": "》", "‘": "’", "(": ")", "（": "）" };
const CLOSERS = new Set(Object.values(OPENERS));
const TERMINATORS = "。！？；!?;";

function splitWithOffsets(para) {
  const out = [];
  let cur = "";
  let start = 0;
  let depth = 0;
  let i = 0;
  const n = para.length;

  while (i < n) {
    const ch = para[i];
    cur += ch;

    if (OPENERS[ch]) {
      depth += 1;
    } else if (CLOSERS.has(ch)) {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && TERMINATORS.includes(ch)) {
      while (i + 1 < n && TERMINATORS.includes(para[i + 1])) {
        i += 1;
        cur += para[i];
      }
      out.push({ start, end: i + 1, text: cur });
      cur = "";
      start = i + 1;
    } else if (depth === 0 && ch === "…") {
      while (i + 1 < n && para[i + 1] === "…") {
        i += 1;
        cur += para[i];
      }
      out.push({ start, end: i + 1, text: cur });
      cur = "";
      start = i + 1;
    }
    i += 1;
  }
  if (cur) out.push({ start, end: n, text: cur });
  return out.filter((p) => p.text);
}

function splitSentences(para) {
  return splitWithOffsets(para).map((p) => p.text);
}

/* ============================================================
 * 6. 单句变换
 * ============================================================ */

const TAIL_RE = /^(.*?)((?:[。！？；…!?;]+|[，,]+)?)$/s;

function transformSentence(s, opts, rng) {
  const p = opts.params;
  const first = !!opts.deterministic;
  const orig = s;
  const m = TAIL_RE.exec(s);
  let core = m ? m[1] : s;
  let tail = m ? m[2] : "";

  core = applyTable(core, TABLES.cliche, rng, p.cliche, first);
  core = applyTable(core, TABLES.lexicon, rng, p.lexicon, first);
  core = applyTable(core, TABLES.idiom, rng, p.idiom, first);
  core = applyTable(core, TABLES.deverbal, rng, p.deverbal, first);
  core = applyTable(core, TABLES.nominal, rng, p.nominal, first);
  core = applyTable(core, TABLES.cond, rng, p.cond, first);
  core = applyTable(core, TABLES.func, rng, p.func, first);

  if (core.includes("；") && rng() <= p.punct) {
    core = core.replace("；", "。");
  }

  core = core.replace(/[，,]{2,}/g, "，");
  core = core.replace(/^[，,、。\s]+/, "");
  core = core.replace(/。[，,]/g, "。");
  core = core.replace(/[。]{2,}/g, "。");
  core = core.replace(/[，,、\s]+$/, "");

  if (!core.trim()) return orig;

  let out = core + tail;
  out = out.replace(/[，,](\s*[。！？])/g, "$1");

  // 守卫 1：禁「去+动词」「来+动词」
  if (FORBIDDEN.test(out)) return orig;
  // 守卫 2：单句膨胀 > 2.2 倍视为规则误伤
  if (out.length > Math.max(12, orig.length * 2.2)) return orig;
  return out;
}

/* ============================================================
 * 7. 句长抖动
 * ============================================================ */

function splitLong(sentences, rng, threshold) {
  const out = [];
  for (const s of sentences) {
    const m = TAIL_RE.exec(s);
    const core = m ? m[1] : s;
    const tail = m ? m[2] : "";

    // 没有句末标点的片段不拆（拆了就得凭空造标点）
    if (!tail) {
      out.push(s);
      continue;
    }
    // 含引号/书名的句子不拆：台词里改标点等于改语气
    if (QUOTE_CHARS.test(core)) {
      out.push(s);
      continue;
    }
    if (core.length < threshold || !core.includes("，")) {
      out.push(s);
      continue;
    }

    const clauses = core.split(/(?<=[，,、])/).filter(Boolean);
    if (clauses.length < 2) {
      out.push(s);
      continue;
    }

    // 找最接近中点的逗号位置
    let best = null;
    let bestDiff = Infinity;
    let acc = 0;
    for (let k = 0; k < clauses.length - 1; k++) {
      acc += clauses[k].length;
      const diff = Math.abs(acc - core.length / 2);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = acc;
      }
    }
    if (best === null || best < 14 || core.length - best < 14) {
      out.push(s);
      continue;
    }
    const head = core.slice(0, best).replace(/[，、\s]+$/, "");
    const rest = core.slice(best);
    out.push(head + "。");
    out.push(rest + tail);
  }
  return out;
}

function mergeShort(sentences, rng, prob) {
  if (sentences.length < 2) return sentences;
  const Q = "。！？；…!?;";
  const stripQ = (s) => s.replace(/[。！？；…!?;]+$/, "");

  const mergeable = (cur, nxt) => {
    if (QUOTE_CHARS.test(cur + nxt)) return false;
    const body = stripQ(cur);
    const suffix = cur.slice(body.length);
    if (suffix.length !== 1 || !Q.includes(suffix)) return false;
    const nb = stripQ(nxt);
    if (!body || !nb) return false;
    return body.length <= 9 && nb.length <= 15;
  };

  const out = [];
  let i = 0;
  while (i < sentences.length) {
    const cur = sentences[i];
    if (i + 1 < sentences.length && mergeable(cur, sentences[i + 1]) && rng() < prob) {
      out.push(stripQ(cur) + "，" + stripQ(sentences[i + 1]) + "。");
      i += 2;
      continue;
    }
    out.push(cur);
    i += 1;
  }
  return out;
}

/* ============================================================
 * 8. 主流程
 * ============================================================ */

const BAD_PUNCT = /[，,][。！？；]|[。！？；][，,]|[，,]{2,}|[。！？；]{2,}|\s[,，]/;

function isTitleRun(para) {
  if (para.length > TITLE_MAX) return false;
  return !/[。！？；…!?;，,]/.test(para);
}

/**
 * 逐句消痕。
 * @param {string} text
 * @param {object} o  {depth, mode, seed, splitLong, mergeShort}
 * @returns {{output, stats, changed}}
 */
function rewrite(text, o = {}) {
  const depth = o.depth ?? 6;
  const mode = o.mode ?? "article";
  const seed = o.seed ?? 20261212;
  const splitEnabled = o.splitLong !== false;
  const mergeEnabled = o.mergeShort !== false;

  const rng = makeRng(seed);
  const params = depthParams(depth);
  const threshold = splitThreshold(depth);
  const opts = { params, mode, deterministic: !!o.deterministic };

  const src = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const paragraphs = src.split("\n");
  const outParas = [];
  let changed = 0;
  let total = 0;

  for (const para of paragraphs) {
    if (!para.trim()) {
      outParas.push(para);
      continue;
    }

    // 短标题行不动
    if (isTitleRun(para)) {
      outParas.push(para);
      total += splitSentences(para).length;
      continue;
    }

    const parts = splitWithOffsets(para);
    const sents = parts.map((p) => p.text);
    const newSents = [];

    for (const part of parts) {
      total += 1;
      // 句内含引号/书名/代码 → 一律不动
      if (QUOTE_CHARS.test(part.text)) {
        newSents.push(part.text);
        continue;
      }
      newSents.push(transformSentence(part.text, opts, rng));
    }

    let work = newSents;
    if (splitEnabled && rng() <= params.split) {
      work = splitLong(work, rng, threshold);
    }
    if (mergeEnabled && rng() <= params.merge) {
      work = mergeShort(work, rng, params.merge);
    }

    for (let i = 0; i < Math.min(sents.length, work.length); i++) {
      if (sents[i] !== work[i]) changed += 1;
    }

    const joined = work.join("");
    // 标点结构守卫：出现「，。」「。，」「。。」这类碎标点，整段回退
    if (BAD_PUNCT.test(joined)) {
      outParas.push(para);
      continue;
    }
    outParas.push(joined);
  }

  const output = outParas.join("\n");
  return {
    output,
    stats: {
      paragraphs: paragraphs.filter((p) => p.trim()).length,
      sentences: total,
      changed,
      inChars: src.length,
      outChars: output.length,
      ratio: Math.round((output.length / Math.max(1, src.length)) * 1000) / 1000,
    },
  };
}

/* ============================================================
 * 9. 导出（浏览器全局 + Node/ESM 兼容）
 * ============================================================ */

const DeaiRules = {
  rewrite,
  splitSentences,
  depthParams,
  splitThreshold,
  makeRng,
  TABLES,
  FORBIDDEN,
  QUOTE_CHARS,
};

var __api = DeaiRules;
if (typeof globalThis !== "undefined") globalThis.DeaiRules = __api;



})();

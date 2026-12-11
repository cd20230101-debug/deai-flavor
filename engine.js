/**
 * 去 AI 味引擎 · 模型版
 *
 * 逆向 zhijiancz.cn/tools/remove-ai-flavor 得出的真实机制（实测确认）：
 *   1. 服务端把文本 + 消痕 prompt 交给大模型，SSE 流式返回 —— 是模型在改，不是正则
 *   2. 一次喂 >1000 字会被模型截断（实测 1500 字只回 234 字）→ 必须分块
 *   3. depth 用 prompt 里的【改写幅度】控制，与原文差异度实测 0.088 → 0.319 单调递增
 *   4. 段落数必须守恒：模型按行对应，任何跳行都会导致整体错位
 *   5. 数字必须护栏：模型会把 "100%" 写成 "百分之百"，漂移就回退该段
 *
 * 本引擎把上述约束全部实现。零依赖，浏览器/Node 通用。
 */

/* ============================================================
 * 1. Prompt（逆向调优得出，与平台输出相似度 0.763）
 * ============================================================ */

const BASE_PROMPT = `你是中文小说编辑，正在对一段网文正文做「去 AI 味」改写。

【硬性要求】
- 段落数、段序、每段对应关系完全不变：给多少段就回多少段，一行一段
- 情节、人物、事件、称呼全部不变
- 所有数字必须原样保留（八千五不能写成大几千，100% 不能写成百分之百）
- 中文引号〔〕内或【】内的对白必须一并改写，不能原样保留；说话人和攻击方向不变
- 只输出改写后的正文，一行一段，不要空行、不要解释、不要标题、不要序号

【改写手法】
1. 时间与副词换说法：三分钟后→三分钟之后、下一秒→下一刻
2. 动词换成更具体、更有画面的说法：砸了过来→扔了个炸弹过来、炸锅→一片沸腾
3. 加口语虚词：了、的、着、就、才、又、呢、啊
4. 对白更像真人吵架：把平铺直叙的质疑改成反问、挑衅，可加「有本事…」「你倒是…」这类框架
5. 允许把抽象说法落成具体动作或比喻

【对白改写示范】
原：连老董的私藏茶库都敢伸手？
改：你有本事把老董的私藏茶库也偷了去不成？

原：年纪轻轻攀附老头子，要不要脸？
改：年纪轻轻就攀附老头子，你有没有脸啊？`;

const DEPTH_HINT = {
  1: "只做最轻微的调整，能不动就不动。",
  2: "小幅调整，主要替换个别词语。",
  3: "小幅调整，词语层面为主。",
  4: "中等幅度，句子结构可微调。",
  5: "中等幅度，句子结构可以调整，但整体保留原貌。",
  6: "中上幅度，句子可以重组。",
  7: "较大幅度，句子可以重组，可以换比喻，但事实不变。",
  8: "大幅度改写表达，可换比喻、改语序。",
  9: "很大幅度，尽量换说法。",
  10: "最大幅度，尽量重写表达，只要意思和段落结构不变。",
};

const MODE_HINT = {
  novel: "【文体】小说网文：叙述要口语化，对白要带情绪，节奏要快。",
  article: "【文体】自媒体文章：口语但要克制，别堆书面词，别用模板连接词。",
  script: "【文体】剧本台词：只改台词与舞台提示，保持镜头切分。",
};

function buildSystemPrompt(depth, mode) {
  const d = Math.max(1, Math.min(10, depth || 5));
  const m = MODE_HINT[mode] || MODE_HINT.novel;
  return `${BASE_PROMPT}\n\n${m}\n\n【改写幅度】${d}/10：${DEPTH_HINT[d]}`;
}

/* ============================================================
 * 2. 文本工具
 * ============================================================ */

function splitLines(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

function numsOf(s) {
  const m = String(s).match(/\d+(?:\.\d+)?%?/g);
  return m ? m : [];
}

function sameNums(a, b) {
  const x = numsOf(a), y = numsOf(b);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** 规整模型输出为若干行（去掉空行/围栏/序号） */
function squeeze(out) {
  const lines = [];
  for (let ln of String(out).split("\n")) {
    ln = ln.trim();
    if (!ln) continue;
    ln = ln.replace(/^```[a-zA-Z]*\s*/, "").replace(/`+$/, "").trim();
    ln = ln.replace(/^\d+[.、)]\s*/, "").replace(/^[-*]\s+/, "");
    if (ln) lines.push(ln);
  }
  return lines;
}

/** 按段落边界切块，每块约 target 字 */
function splitBlocks(paras, target) {
  const blocks = [];
  let cur = [], size = 0;
  for (let i = 0; i < paras.length; i++) {
    if (cur.length && size + paras[i].length > target) {
      blocks.push(cur);
      cur = []; size = 0;
    }
    cur.push(i);
    size += paras[i].length;
  }
  if (cur.length) blocks.push(cur);
  return blocks;
}

/* ============================================================
 * 3. 模型调用
 * ============================================================ */

const DEFAULT_API = {
  baseUrl: "https://api.nachoneko.chat/v1",
  model: "deepseek-v4.1-flash",
  temperature: 1.0,
  maxTokens: 8000,
};

async function callModel(cfg, system, user, signal) {
  const url = cfg.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const resp = await fetch(url, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + cfg.apiKey,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: cfg.temperature,
      max_tokens: cfg.maxTokens,
    }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    throw new Error(`模型接口 ${resp.status}: ${txt.slice(0, 200)}`);
  }
  const j = await resp.json();
  const msg = j.choices && j.choices[0] && j.choices[0].message;
  return (msg && msg.content) || "";
}

/* ============================================================
 * 4. 主引擎
 * ============================================================ */

/**
 * @param {string} text      原文
 * @param {object} opts      {depth, mode, target, concurrency, retries, apiKey, baseUrl, model, onProgress, signal}
 * @returns {Promise<{output, stats}>}
 */
async function rewrite(text, opts = {}) {
  const depth = opts.depth ?? 5;
  const mode = opts.mode ?? "novel";
  const target = opts.target ?? 900;
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? 3));
  const retries = opts.retries ?? 2;
  const signal = opts.signal;
  const onProgress = opts.onProgress;

  const cfg = {
    apiKey: opts.apiKey || "",
    baseUrl: opts.baseUrl || DEFAULT_API.baseUrl,
    model: opts.model || DEFAULT_API.model,
    temperature: opts.temperature ?? DEFAULT_API.temperature,
    maxTokens: opts.maxTokens ?? DEFAULT_API.maxTokens,
  };
  if (!cfg.apiKey) throw new Error("缺少 API Key：请在页面右上角填入");

  const rawLines = splitLines(text);
  const keep = [];
  for (let i = 0; i < rawLines.length; i++) if (rawLines[i].trim()) keep.push(i);
  const paras = keep.map((i) => rawLines[i]);

  const stats = {
    inChars: text.length, outChars: 0, ratio: 1,
    paras: paras.length, blocks: 0, parasOk: 0,
    failedBlocks: 0, revertedParas: 0, sec: 0,
  };
  if (!paras.length) {
    return { output: text, stats };
  }

  // 不能跳过任何行：模型按行对应，跳过 → 整体错位
  const blocks = splitBlocks(paras, target);
  stats.blocks = blocks.length;
  const system = buildSystemPrompt(depth, mode);

  const t0 = Date.now();
  const results = new Array(blocks.length).fill(null);
  let done = 0;

  let cursor = 0;
  async function worker() {
    while (true) {
      const bi = cursor++;
      if (bi >= blocks.length) return;
      const ids = blocks[bi];
      const srcParas = ids.map((i) => paras[i]);
      const payload = srcParas.join("\n");

      let got = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const out = await callModel(
            { ...cfg, temperature: attempt === 0 ? cfg.temperature : 0.8 },
            system, payload, signal);
          let lines = squeeze(out);
          if (lines.length !== srcParas.length) {
            // 段数对不上：明确要求行数后重试一次
            const hint = payload + `\n\n（上一次输出的行数不对。这段一共 ${srcParas.length} 行，请严格输出 ${srcParas.length} 行，一行一段）`;
            const out2 = await callModel({ ...cfg, temperature: 0.7 }, system, hint, signal);
            const lines2 = squeeze(out2);
            if (lines2.length === srcParas.length) lines = lines2;
          }

          if (lines.length > srcParas.length) {
            // 多出来：只在超出 20% 时判失败，否则截断
            if (lines.length - srcParas.length > Math.max(2, Math.floor(srcParas.length / 5))) {
              throw new Error("行数不匹配");
            }
            lines = lines.slice(0, srcParas.length);
          } else if (lines.length < srcParas.length) {
            // 少了：补齐原文，避免整体错位
            for (let k = lines.length; k < srcParas.length; k++) lines.push(srcParas[k]);
          }

          // 数字护栏：数字漂移的段回退原文
          got = lines.map((b, k) => {
            if (!sameNums(srcParas[k], b)) {
              stats.revertedParas += 1;
              return srcParas[k];
            }
            return b;
          });
          break;
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          if (attempt === retries) {
            got = null;
          } else {
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          }
        }
      }
      results[bi] = got;
      done += 1;
      if (onProgress) {
        onProgress({ done, total: blocks.length, failed: got === null });
      }
    }
  }

  const pool = [];
  for (let i = 0; i < Math.min(concurrency, blocks.length); i++) pool.push(worker());
  await Promise.all(pool);

  // 拼回（保持原始空行与位置）
  const outLines = rawLines.slice();
  for (let bi = 0; bi < blocks.length; bi++) {
    const got = results[bi];
    if (!got) { stats.failedBlocks += 1; continue; }
    const ids = blocks[bi];
    for (let k = 0; k < ids.length && k < got.length; k++) {
      outLines[keep[ids[k]]] = got[k];
      stats.parasOk += 1;
    }
  }

  const output = outLines.join("\n");
  stats.outChars = output.length;
  stats.ratio = Math.round((output.length / Math.max(1, text.length)) * 1000) / 1000;
  stats.sec = Math.round((Date.now() - t0) / 100) / 10;
  return { output, stats };
}

const DeaiEngine = {
  rewrite,
  buildSystemPrompt,
  splitBlocks,
  squeeze,
  numsOf,
  sameNums,
  DEFAULT_API,
  BASE_PROMPT,
  DEPTH_HINT,
};

if (typeof module !== "undefined" && module.exports) module.exports = DeaiEngine;
if (typeof globalThis !== "undefined") globalThis.DeaiEngine = DeaiEngine;

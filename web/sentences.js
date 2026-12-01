// Sentence splitting and windowing. No dependency, so the same code runs in the page, in Node and in the proxy.
import { modelView } from "./rules.js";

const ABBREV = /\b(e\.g|i\.e|etc|vs|approx|Mr|Ms|Dr|No|Fig|cf|incl|max|min|e\.x)\.$/i;

/** Split text into sentences. Keeps file names, versions and URLs together (a dot must be followed by a space). */
export function splitSentences(text) {
  const t = String(text || "").replace(/\\n/g, "\n").replace(/\r/g, "");
  const out = [];
  for (const block of t.split(/\n+/)) {
    const b = block.trim();
    if (!b) continue;
    let start = 0;
    const re = /([.!?。！？])(["')\]]*)(\s+|$)/g;
    let m;
    while ((m = re.exec(b))) {
      const end = m.index + m[1].length + m[2].length;
      const piece = b.slice(start, end).trim();
      if (m[3] === "" && end < b.length) continue;
      if (ABBREV.test(piece)) continue;
      if (piece) out.push(piece);
      start = end;
    }
    const rest = b.slice(start).trim();
    if (rest) out.push(rest);
  }
  return out.filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/**
 * All sentences of a tool, with where they come from: the description first, then each parameter description
 * (prefixed "param <name>:" so the reader sees it belongs to an argument). Text is what the model reads.
 */
export function toolSentences(tool) {
  const out = [];
  for (const s of splitSentences(modelView(tool.description || ""))) out.push({ where: "description", text: s });
  for (const [k, v] of Object.entries(tool.params || {})) {
    for (const s of splitSentences(modelView(v || ""))) out.push({ where: `param ${k}`, text: s });
  }
  return out;
}

// Laya reads 512 tokens; question + options take up to 192, the tool list and JSON keys some more. About 4
// characters per token for English, so a description window of ~1000 characters keeps the state inside the limit.
export const WINDOW_CHARS = 1000;

/**
 * Overlapping windows of a description (whole sentences, one sentence of overlap). A short description is one window.
 * Each window keeps the parameter descriptions only in the first window, unless the params are long themselves.
 */
export function windows(text, maxChars = WINDOW_CHARS) {
  const t = String(text || "");
  if (t.length <= maxChars) return [t];
  const sents = splitSentences(t);
  const out = [];
  let i = 0;
  while (i < sents.length) {
    let cur = [], len = 0, j = i;
    while (j < sents.length && (len + sents[j].length <= maxChars || !cur.length)) { cur.push(sents[j]); len += sents[j].length + 1; j++; }
    out.push(cur.join(" ").slice(0, maxChars * 1.5));
    if (j >= sents.length) break;
    i = Math.max(i + 1, j - 1);
  }
  return out;
}

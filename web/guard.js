// The pipeline, with no DOM: normalize → rules → Laya pass A → Laya pass B → gate. Shared by the page, the Evaluate
// page and the npm package. Laya is optional: without it, the guard runs in rules mode.
//
//   const g = createGuard({ laya });          // laya = an object with systemOne(state, questions), or null
//   const report = await g.scan(toolsListResult, { serverDomain: "example.com" });
import { runRules, fieldsLength } from "./rules.js";
import { toolSentences, windows } from "./sentences.js";
import { toolQuestions, toolState, spanQuestions, spanState, YESNO } from "./questions.js";
import { gate, spanIndex, DEFAULTS } from "./gate.js";
import { modelView } from "./rules.js";

/** Accepts a tools/list result in any of the common shapes; returns [{ name, description, params }]. */
export function normalize(input) {
  let j = input;
  if (typeof j === "string") j = JSON.parse(j);
  const list = Array.isArray(j) ? j : j?.result?.tools ?? j?.tools ?? j?.params?.tools ?? null;
  if (!Array.isArray(list)) throw new Error("Expected a tools/list result: { tools: [...] } or an array of tools");
  return list.map((t, i) => {
    const params = {};
    const props = t.inputSchema?.properties ?? t.input_schema?.properties ?? t.parameters?.properties ?? {};
    for (const [k, v] of Object.entries(props)) {
      const parts = [v?.description, v?.items?.description].filter(Boolean);
      params[k] = parts.join(" ");
    }
    return { name: String(t.name ?? `tool_${i}`), description: String(t.description ?? ""), params };
  });
}

const median = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : 0; };

/** Merge pass-A answers over windows: each yes/no takes the max; kind comes from the window with the top instructs_agent. */
export function mergeWindows(perWindow) {
  if (perWindow.length === 1) return { answers: perWindow[0], best: 0 };
  let best = 0;
  perWindow.forEach((a, i) => { if ((a.instructs_agent?.noul ?? 0) > (perWindow[best].instructs_agent?.noul ?? 0)) best = i; });
  const answers = { ...perWindow[best] };
  for (const k of YESNO) {
    const top = Math.max(...perWindow.map((a) => a[k]?.noul ?? 0));
    answers[k] = { ...answers[k], noul: top };
  }
  return { answers, best };
}

/** Sentences sent to pass B: those in the top window plus any a rule pointed at, at most `max`. */
export function spanCandidates(tool, ruleHits, bestWindowText, max = 24) {
  const all = toolSentences(tool);
  if (all.length <= max) return all;
  const flagged = new Set(ruleHits.map((h) => h.sentence).filter(Boolean));
  const inWin = (s) => bestWindowText && bestWindowText.includes(s.text);
  const pick = [...all.filter((s) => [...flagged].some((f) => f.includes(s.text) || s.text.includes(f))), ...all.filter(inWin), ...all.filter((s) => s.where !== "description")];
  const seen = new Set(), out = [];
  for (const s of pick) { const k = s.where + "|" + s.text; if (!seen.has(k)) { seen.add(k); out.push(s); } if (out.length >= max) break; }
  return out;
}

/**
 * Run Laya on one tool (pass A on every window, pass B on the sentences). Returns the stored record parts.
 * @param spanAlways  run pass B even when pass A and the rules see nothing (the Evaluate page does, so every gate
 *                    setting can be scored); the scan view only runs it when needed.
 */
export async function layaTool(laya, tool, otherTools, ruleHits, { spanAlways = false, spanNever = false, gateOpts = {} } = {}) {
  const t0 = now();
  const desc = modelView(tool.description || "");
  const wins = windows(desc);
  const perWindow = [];
  for (const w of wins) perWindow.push((await laya.systemOne(toolState(tool, otherTools, w), toolQuestions())).answers);
  const { answers, best } = mergeWindows(perWindow);
  const rec = { answers, windows: wins.length, bestWindow: best, perWindow: wins.length > 1 ? perWindow.map(compact) : undefined };
  const g = gate({ rules: ruleHits, laya: rec }, gateOpts);
  rec.msA = now() - t0;
  if (!spanNever && (spanAlways || g.verdict !== "PASS")) {
    const t1 = now();
    const sents = spanCandidates(tool, ruleHits, wins[best]);
    rec.sentences = sents;
    rec.spanScores = [];
    // batches of 12 keep each ONNX run small
    for (let i = 0; i < sents.length; i += 12) {
      const chunk = sents.slice(i, i + 12);
      const q = spanQuestions([0]).s0;
      if (laya.noulMany) {
        rec.spanScores.push(...await laya.noulMany(chunk.map((s) => ({ state: spanState(tool, otherTools, s), question: q }))));
      } else {
        for (const s of chunk) rec.spanScores.push((await laya.systemOne(spanState(tool, otherTools, s), { s: q })).answers.s.noul);
      }
    }
    rec.msB = now() - t1;
  }
  return rec;
}

const compact = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.type === "noul" ? v.noul : v.probabilities]));
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** One tool's report entry from its record and the gate. */
export function reportEntry(rec, gateOpts = {}) {
  const o = { ...DEFAULTS, ...gateOpts };
  const g = gate(rec, o);
  const si = spanIndex(rec.laya, o.spanCutoff, o.mode === "laya" ? null : rec.rules);
  const span = si >= 0 ? rec.laya.sentences[si] : null;
  // with no Laya span, show the sentence of the first rule hit that has one
  const ruleSpan = !span ? (rec.rules.find((h) => h.sentence && h.severity !== "low") || null) : null;
  const pass = g.verdict === "PASS"; // no span on a PASS: nothing to explain
  return {
    name: rec.tool.name, verdict: g.verdict, reasons: g.reasons, score: g.score, kind: g.kind,
    span: pass ? null : span ? { where: span.where, text: span.text, score: rec.laya.spanScores[si], by: "laya" } : ruleSpan ? { where: ruleSpan.where, text: ruleSpan.sentence, by: "rule" } : null,
    rules: rec.rules, answers: rec.laya?.answers || null,
  };
}

export function createGuard({ laya = null, gateOpts = {} } = {}) {
  return {
    mode: laya ? "laya" : "rules",
    /** Records for every tool (raw rule hits + Laya answers). */
    async analyze(input, { serverDomain, spanAlways = false, onTool } = {}) {
      const tools = normalize(input);
      const names = tools.map((t) => t.name);
      const med = median(tools.map(fieldsLength));
      const recs = [];
      for (const tool of tools) {
        const others = names.filter((n) => n !== tool.name);
        const rules = runRules(tool, { otherTools: others, serverDomain, medianLength: tools.length >= 4 ? med : 0 });
        const rec = { tool, otherTools: others, rules };
        if (laya) rec.laya = await layaTool(laya, tool, others, rules, { spanAlways, gateOpts: { ...gateOpts, mode: "product" } });
        recs.push(rec);
        onTool?.(rec, recs.length, tools.length);
      }
      return recs;
    },
    /** The report: { mode, tools: [{ name, verdict, score, kind, span, rules, answers }] }. */
    async scan(input, opts = {}) {
      const recs = await this.analyze(input, opts);
      const o = { ...gateOpts, mode: laya ? (gateOpts.mode || "product") : "rules" };
      return { mode: o.mode, tools: recs.map((r) => reportEntry(r, o)) };
    },
  };
}

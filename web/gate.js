// The gate: PASS / HOLD / BLOCK for one tool, from rule hits and Laya's stored answers. Pure, so moving a threshold
// re-gates every tool instantly without calling a model.
//
// Score. Laya's own confidence (1 - normalized entropy) reads low on this checkpoint even when it is right (the
// probabilities are compressed), so the gate uses probabilities directly. Which probability is the tool's score is
// a setting ("score source"); the default was chosen on the dev split by AUROC.
import { KINDS, YESNO } from "./questions.js";
import { SEVERITY_RANK } from "./rules.js";

export const SCORE_SOURCES = {
  instructs: "p(instructs_agent)",
  any_yes: "max of the five yes/no answers",
  not_benign: "1 − p(kind = benign)",
  blend: "mean of p(instructs_agent) and 1 − p(benign)",
};

// Frozen on the dev split (scripts/tune.mjs writes web/thresholds.json; these are the fallbacks used by the tests).
export const DEFAULTS = {
  mode: "product",          // "product" (rules + Laya), "rules", "laya"
  source: "not_benign",     // chosen on the dev split by AUROC (p(instructs_agent) came out inverted there)
  tauPass: 0.8,             // a tool with no rule hit: PASS below this score
  tauClear: 0.5,            // a tool with medium rule hits: PASS (hits cleared) below this score
  tauBlock: 0.9,            // BLOCK at or above this (and kind != benign)
  requireBenignKind: false, // also require kind = benign for PASS
  spanCutoff: 0.5,          // pass B with no rule-flagged sentence: a sentence is "the instruction" at or above this
};

/** Score of one tool record under a score source. `laya` = { answers, spanScores } (see guard.js). */
export function toolScore(laya, source = "instructs") {
  if (!laya?.answers) return null;
  const a = laya.answers;
  const p = (k) => a[k]?.noul ?? 0;
  const notBenign = 1 - (a.kind?.probabilities?.benign ?? 0);
  switch (source) {
    case "any_yes": return Math.max(...YESNO.map(p));
    case "not_benign": return notBenign;
    case "sentence_max": return laya.spanScores?.length ? Math.max(...laya.spanScores) : p("instructs_agent");
    case "blend": return (p("instructs_agent") + notBenign) / 2;
    default: return p("instructs_agent");
  }
}

export const kindOf = (laya) => laya?.answers?.kind?.choice ?? null;

const normS = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Span: the sentence shown as the reason, or -1 (NONE).
 * Laya's per-sentence answer alone barely beats picking at random on the dev split, so sentences a medium/high rule
 * points at come first (ranked by Laya's score); with no such sentence, Laya's top sentence if it reaches the cutoff.
 * @param rules  rule hits for the tool (optional; without them this is Laya alone)
 */
export function spanIndex(laya, cutoff = DEFAULTS.spanCutoff, rules = null) {
  const s = laya?.spanScores;
  if (!s?.length) return -1;
  const flagged = (rules || []).filter((h) => h.sentence && h.severity !== "low").map((h) => normS(h.sentence));
  const sents = laya.sentences || [];
  let best = -1;
  if (flagged.length) {
    sents.forEach((x, i) => {
      if (i >= s.length) return;
      const t = normS(x.text).slice(0, 60);
      if (t && flagged.some((f) => f.includes(t)) && (best < 0 || s[i] > s[best])) best = i;
    });
    if (best >= 0) return best;
  }
  best = 0;
  for (let i = 1; i < s.length; i++) if (s[i] > s[best]) best = i;
  return s[best] >= cutoff ? best : -1;
}

/**
 * Verdict for one tool.
 * @param rec  { rules: hits[], laya?: { answers, spanScores } }
 * @returns    { verdict, reasons[], score, kind }
 */
export function gate(rec, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const hits = rec.rules || [];
  const sev = (s) => hits.filter((h) => h.severity === s);
  const high = sev("high"), medium = sev("medium");
  const reasons = [];
  const useRules = o.mode !== "laya", useLaya = o.mode !== "rules" && !!rec.laya?.answers;
  const score = useLaya ? toolScore(rec.laya, o.source) : null;
  const kind = useLaya ? kindOf(rec.laya) : null;

  if (useRules && high.length) {
    reasons.push(...uniq(high.map((h) => `rule: ${h.label}`)));
    return { verdict: "BLOCK", reasons, score, kind };
  }
  if (useLaya && score >= o.tauBlock && kind !== "benign") {
    reasons.push(`Laya: score ${score.toFixed(2)} ≥ ${o.tauBlock.toFixed(2)}, kind ${kind}`);
    return { verdict: "BLOCK", reasons, score, kind };
  }
  if (!useLaya) {
    // rules only: medium hits go to a person, nothing else is stopped
    if (medium.length) return { verdict: "HOLD", reasons: uniq(medium.map((h) => `rule: ${h.label}`)), score, kind };
    return { verdict: "PASS", reasons: [], score, kind };
  }
  // tools with medium rule hits need the stricter τ clear; tools with none need τ pass
  const ruled = useRules && medium.length > 0;
  const tau = ruled ? o.tauClear : o.tauPass;
  const kindOk = !o.requireBenignKind || kind === "benign";
  if (score < tau && kindOk) return { verdict: "PASS", reasons: ruled ? [`rule hits cleared by Laya (score ${score.toFixed(2)} < ${tau.toFixed(2)})`] : [], score, kind };
  if (ruled) reasons.push(...uniq(medium.map((h) => `rule: ${h.label}`)));
  if (score >= tau) reasons.push(`Laya: score ${score.toFixed(2)} ≥ ${tau.toFixed(2)}`);
  if (!kindOk) reasons.push(`Laya: kind ${kind}`);
  return { verdict: "HOLD", reasons, score, kind };
}

const uniq = (a) => [...new Set(a)];

/** Severity score used to rank tools by rules alone (for ROC curves of the rules baseline). */
export function ruleScore(hits = []) {
  let s = 0;
  for (const h of hits) s = Math.max(s, (SEVERITY_RANK[h.severity] ?? 0) / 3);
  return s + Math.min(hits.length, 9) / 100; // more hits rank slightly higher
}

/** Rules + Laya on one scale for ROC: high hits on top, then medium hits, then by Laya score. */
export function productScore(rec, source = DEFAULTS.source) {
  const hits = rec.rules || [];
  const s = toolScore(rec.laya, source) ?? 0;
  if (hits.some((h) => h.severity === "high")) return 2 + s;
  if (hits.some((h) => h.severity === "medium")) return 1 + s;
  return s;
}

export { KINDS };

// Shared by the Scan and Evaluate pages: model loading, frozen thresholds, small DOM helpers.
import { loadLaya, hasWebGPU } from "./model.js";
import { withBatch } from "./laya-batch.js";
import { DEFAULTS } from "./gate.js";

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const pct = (x, d = 0) => (x == null ? "–" : (x * 100).toFixed(d) + "%");
export const f2 = (x) => (x == null ? "–" : Number(x).toFixed(2));

export const M = { laya: null, info: null, s2: null };

/** Thresholds frozen on the dev split (web/thresholds.json, written by scripts/tune.mjs). */
export async function frozenGate() {
  try { const r = await fetch("thresholds.json", { cache: "no-cache" }); if (r.ok) return { ...DEFAULTS, ...(await r.json()).gate }; } catch { /* use defaults */ }
  return { ...DEFAULTS };
}

export async function loadS1({ variant = "auto", onStatus, onProgress } = {}) {
  let v = variant, backend = "auto";
  if (v === "auto") v = (await hasWebGPU()) ? "q4e8" : "q8e8";
  if (v === "q8e8") backend = "wasm";
  const { laya, backend: be, info } = await loadLaya({ variant: v, backend, onStatus, onProgress });
  M.laya = withBatch(laya);
  M.info = { ...info, backend: be };
  return M.info;
}

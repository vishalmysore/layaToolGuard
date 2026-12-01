// Record Laya's answers for the preset servers -> web/recorded.json (the scan view plays them back instantly).
//   node scripts/record_presets.mjs [--variant q4e8]
// (The page's own recorder, window.__ltg.recordPresets() / scripts/drive.py presets, produces the same format.)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLayaNode } from "../pkg/node-model.js";
import { createGuard } from "../web/guard.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const variant = arg("--variant", "q4e8");
const laya = await loadLayaNode({ variant, quiet: true, threads: 16 });
const presets = JSON.parse(fs.readFileSync(path.join(root, "web", "presets", "index.json"), "utf8"));
const compact = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.type === "noul" ? v.noul : v.probabilities]));
const out = { meta: { variant, backend: "onnxruntime-node (CPU)", date: new Date().toISOString().slice(0, 10) }, presets: {} };
for (const p of presets) {
  const input = JSON.parse(fs.readFileSync(path.join(root, "web", "presets", `${p.id}.json`), "utf8"));
  const rs = await createGuard({ laya }).analyze(input, { serverDomain: p.domain || undefined, spanAlways: true });
  out.presets[p.id] = { tools: rs.map((r) => ({ name: r.tool.name, laya: { a: compact(r.laya.answers), ss: r.laya.spanScores, sents: r.laya.sentences, w: r.laya.windows } })) };
  console.error("recorded", p.id);
}
fs.writeFileSync(path.join(root, "web", "recorded.json"), JSON.stringify(out));
console.error("wrote web/recorded.json");

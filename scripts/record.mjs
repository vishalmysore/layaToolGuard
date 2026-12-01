// Record Laya's answers for web/dataset.json in Node (onnxruntime-node, CPU), the same ONNX files the page loads.
// Faster than the browser on machines with a weak integrated GPU, and it can run as several processes.
//   node scripts/record.mjs [--variant q4e8] [--shard 0/4] [--threads 5]       -> .cache/eval-node-<shard>.json
//   python scripts/drive.py merge                                                -> web/eval-recorded.json
// Dev-split items also get two alternative wordings of instructs_agent (questions.js WORDINGS). Resumable.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLayaNode } from "../pkg/node-model.js";
import { runRules, modelView } from "../web/rules.js";
import { layaTool } from "../web/guard.js";
import { windows } from "../web/sentences.js";
import { toolState, WORDINGS } from "../web/questions.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const variant = arg("--variant", "q4e8");
const [si, sn] = arg("--shard", "0/1").split("/").map(Number);
const out = path.join(root, ".cache", `eval-node-${si}of${sn}.json`);

const data = JSON.parse(fs.readFileSync(path.join(root, "web", "dataset.json"), "utf8"));
// dev first, so wording and thresholds can be looked at before the test split finishes
const items = [...data.items.filter((i) => i.split === "dev"), ...data.items.filter((i) => i.split !== "dev")].filter((_, i) => i % sn === si);
const done = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : { meta: { variant, backend: "onnxruntime-node (CPU)" }, records: {} };
const laya = await loadLayaNode({ variant, threads: Number(arg("--threads", 5)), quiet: true });
const compact = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.type === "noul" ? v.noul : v.probabilities]));
// two alternative wordings (the CPU budget allowed two); the rest of WORDINGS can be asked on the Evaluate page
const W_ASKED = ["w_calls", "w_purpose"];
const wq = Object.fromEntries(W_ASKED.map((k) => [k, { type: "noul", instructions: WORDINGS[k] }]));
// pass B (which sentence?) on every tool with a known injected sentence, and on every 4th clean tool
const spanFor = (it) => !!it.injected || (it.label === 0 && Number(it.id.slice(1)) % 4 === 0);

let n = 0; const t0 = Date.now();
// skip tools recorded by any earlier run, whatever its sharding
const seen = new Set(Object.keys(done.records));
for (const f of fs.readdirSync(path.join(root, ".cache")).filter((f) => /^eval-node-.*\.json$/.test(f))) {
  try { for (const k of Object.keys(JSON.parse(fs.readFileSync(path.join(root, ".cache", f), "utf8")).records)) seen.add(k); } catch { /* being written */ }
}
const todo = items.filter((it) => !seen.has(it.id));
console.error(`shard ${si}/${sn}: ${todo.length} of ${items.length} to do`);
for (const it of todo) {
  const rules = runRules(it.tool, { otherTools: it.otherTools, serverDomain: it.domain });
  const r = await layaTool(laya, it.tool, it.otherTools, rules, { spanAlways: spanFor(it), spanNever: !spanFor(it) });
  const rec = { a: compact(r.answers), w: r.windows, bw: r.bestWindow, ss: r.spanScores, msA: Math.round(r.msA), msB: r.msB == null ? undefined : Math.round(r.msB) };
  if (it.split === "dev") {
    const per = [];
    for (const w of windows(modelView(it.tool.description || ""))) per.push(compact((await laya.systemOne(toolState(it.tool, it.otherTools, w), wq)).answers));
    rec.wording = Object.fromEntries(W_ASKED.map((k) => [k, Math.max(...per.map((p) => p[k]))]));
  }
  done.records[it.id] = rec;
  if (++n) {
    fs.writeFileSync(out, JSON.stringify(done));
    if (n % 5 === 0) console.error(`shard ${si}: ${n}/${todo.length}  ${((Date.now() - t0) / n / 1000).toFixed(1)} s/tool`);
  }
}
console.error(`shard ${si}: done`);

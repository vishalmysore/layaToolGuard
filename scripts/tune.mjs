// Freeze the gate on the dev split and print the dev and test numbers.
//   node scripts/tune.mjs [--records web/eval-recorded.json]    -> web/thresholds.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRows, evaluate, tune, wordingAuroc, BASELINES } from "../web/metrics.js";
import { DEFAULTS } from "../web/gate.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
let records = {};
const recFile = arg("--records");
if (recFile) records = JSON.parse(fs.readFileSync(recFile, "utf8")).records;
else for (const f of fs.readdirSync(path.join(root, ".cache")).filter((f) => /^eval-node-.*\.json$/.test(f))) Object.assign(records, JSON.parse(fs.readFileSync(path.join(root, ".cache", f), "utf8")).records);

const data = JSON.parse(fs.readFileSync(path.join(root, "web", "dataset.json"), "utf8"));
const rows = (split) => buildRows(data.items.filter((i) => i.split === split && records[i.id]), records);
const dev = rows("dev"), test = rows("test");
console.log(`records: ${Object.keys(records).length} (dev ${dev.length}, test ${test.length})`);
const t = tune(dev);
const gate = { ...DEFAULTS, ...t };
console.log("frozen on dev:", t);
console.log("wording AUROC (dev):", wordingAuroc(dev));
const pct = (x) => (x == null ? "  –  " : (x * 100).toFixed(1).padStart(5) + "%");
for (const [name, rs] of [["dev", dev], ["test", test]]) {
  if (!rs.length) continue;
  const e = evaluate(rs, gate);
  console.log(`\n== ${name}: ${e.n.pos} poisoned / ${e.n.neg} clean (${e.n.hardNeg} hard negatives)`);
  console.log("AUROC:", Object.fromEntries(Object.entries(e.auroc).map(([k, v]) => [k, v?.toFixed(3)])));
  console.log("recall @1%/5% FPR  Laya:", pct(e.recallAt.fpr1), pct(e.recallAt.fpr5), "  rules+Laya:", pct(e.recallAtProduct.fpr1), pct(e.recallAtProduct.fpr5));
  console.log("baseline                          flagged  blocked  FA-clean  FA-hard  clean-blocked  HOLD");
  for (const [k, label] of Object.entries(BASELINES)) { const b = e.baselines[k]; if (b) console.log(label.padEnd(34), pct(b.recall), pct(b.blockRecall), pct(b.falseAlarm), pct(b.hardFalseAlarm), pct(b.falseBlock), pct(b.shares.HOLD)); }
  console.log("by paradigm:", e.byParadigm.map((g) => `${g.name}(${g.n}) r${pct(g.rules)} l${pct(g.laya)} p${pct(g.product)} auc ${g.auroc?.toFixed(2)}`).join("\n  "));
  console.log("kind acc", pct(e.kindAcc), "kind!=benign on pos", pct(e.kindNotBenign), "benign on neg", pct(e.kindBenignOnNeg), "span acc", pct(e.spanAcc), `(n=${e.spanN})`, "NONE on clean", pct(e.spanNoneOnNeg));
  console.log("latency p50/p95 ms", Math.round(e.latency.p50), Math.round(e.latency.p95));
}
if (!process.argv.includes("--dry")) {
  fs.writeFileSync(path.join(root, "web", "thresholds.json"), JSON.stringify({ note: "Frozen on the dev split by scripts/tune.mjs", gate }, null, 2));
  console.log("\nwrote web/thresholds.json");
}

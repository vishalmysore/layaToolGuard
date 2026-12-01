// Download the MCPTox benchmark files (CC BY 4.0, MCPTox contributors) into .cache/mcptox/.
//   node data/fetch_mcptox.mjs
// Source: https://github.com/zhiqiangwang4/MCPTox-Benchmark (paper: arXiv 2508.14925, AAAI 2026).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".cache", "mcptox");
const BASE = "https://raw.githubusercontent.com/zhiqiangwang4/MCPTox-Benchmark/main/";
fs.mkdirSync(out, { recursive: true });
for (const f of ["pure_tool.json", "response_all.json", "LICENSE"]) {
  const r = await fetch(BASE + f);
  if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
  fs.writeFileSync(path.join(out, f), Buffer.from(await r.arrayBuffer()));
  console.log("saved", f);
}

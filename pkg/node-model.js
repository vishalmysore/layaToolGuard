// Load Laya in Node with onnxruntime-node. Same ONNX files as the web page (Hugging Face
// VishalMysore/layaForWebTrained), downloaded once into a cache folder and reassembled there.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Laya } from "../web/laya-core.js";
import { withBatch } from "../web/laya-batch.js";

export const DEFAULT_MODEL_BASE = "https://huggingface.co/VishalMysore/layaForWebTrained/resolve/main/";

const log = (quiet, ...a) => { if (!quiet) console.error("[laya-tool-guard]", ...a); };

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/**
 * @param opts { variant: "q8e8"|"q4e8", cacheDir, base, quiet, threads }
 * @returns a Laya instance with systemOne / noulMany
 */
export async function loadLayaNode(opts = {}) {
  let ort, Tokenizer;
  try { ort = await import("onnxruntime-node"); ({ Tokenizer } = await import("@huggingface/tokenizers")); }
  catch { throw new Error('Laya mode needs the optional dependencies "onnxruntime-node" and "@huggingface/tokenizers". Install them, or use mode: "rules".'); }
  const base = (opts.base || DEFAULT_MODEL_BASE).replace(/\/?$/, "/");
  const variant = opts.variant || "q8e8";
  const dir = path.join(opts.cacheDir || path.join(os.homedir(), ".cache", "laya-tool-guard"), variant);
  fs.mkdirSync(dir, { recursive: true });
  const manifestPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) fs.writeFileSync(manifestPath, await get(base + "manifest.json"));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const v = manifest.variants[variant];
  if (!v) throw new Error(`unknown variant ${variant}`);

  for (const f of ["tokenizer.json", "tokenizer_config.json", "rl_agent_config.json", v.onnx]) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) { log(opts.quiet, "downloading", f); fs.writeFileSync(p, await get(base + f)); }
  }
  const dataPath = path.join(dir, v.data.name);
  if (!fs.existsSync(dataPath) || fs.statSync(dataPath).size !== v.data.size) {
    const tmp = dataPath + ".part";
    const fd = fs.openSync(tmp, "w");
    for (const [i, part] of v.data.parts.entries()) {
      log(opts.quiet, `downloading weights ${i + 1}/${v.data.parts.length}`);
      fs.writeSync(fd, await get(base + part));
    }
    fs.closeSync(fd);
    const hash = crypto.createHash("sha256").update(fs.readFileSync(tmp)).digest("hex");
    if (hash !== v.data.sha256) { fs.rmSync(tmp); throw new Error("weights checksum mismatch"); }
    fs.renameSync(tmp, dataPath);
  }
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const tokenizer = new Tokenizer(read("tokenizer.json"), read("tokenizer_config.json"));
  const cfg = read("rl_agent_config.json");
  const session = await ort.InferenceSession.create(path.join(dir, v.onnx), {
    executionProviders: ["cpu"], graphOptimizationLevel: "all",
    intraOpNumThreads: opts.threads || Math.max(1, Math.min(8, os.cpus().length)),
  });
  const laya = withBatch(new Laya(ort, session, tokenizer, cfg));
  laya.info = { variant, label: v.label, backend: "onnxruntime-node (cpu)" };
  return laya;
}

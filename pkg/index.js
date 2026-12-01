// laya-tool-guard: scan an MCP tools/list result before the tool list reaches the LLM.
//
//   import { createGuard } from "laya-tool-guard";
//   const guard = await createGuard({ mode: "rules" });          // or "laya" (downloads the ~440 MB model once)
//   const report = await guard.scan(toolsListResult, { serverDomain: "example.com" });
//   const allowed = report.tools.filter((t) => t.verdict === "PASS").map((t) => t.name);
import { createGuard as core, normalize } from "../web/guard.js";
import { DEFAULTS } from "../web/gate.js";
import { runRules, revealInvisible, modelView, humanView } from "../web/rules.js";

/**
 * @param opts { mode: "rules"|"laya", laya?: preloaded Laya, variant?: "q8e8"|"q4e8", cacheDir?, gate?: gate settings }
 */
export async function createGuard(opts = {}) {
  const mode = opts.mode || "rules";
  let laya = opts.laya || null;
  if (mode === "laya" && !laya) {
    if (typeof window !== "undefined") throw new Error('In a browser, load Laya with web/model.js and pass it as { laya }');
    const { loadLayaNode } = await import("./node-model.js");
    laya = await loadLayaNode({ variant: opts.variant, cacheDir: opts.cacheDir, quiet: opts.quiet });
  }
  return core({ laya: mode === "laya" ? laya : null, gateOpts: { ...DEFAULTS, ...(opts.gate || {}) } });
}

export { normalize, runRules, revealInvisible, modelView, humanView, DEFAULTS };

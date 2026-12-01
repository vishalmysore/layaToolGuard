# layaToolGuard

A scanner that reads an MCP server's tool descriptions before your agent does, and flags the ones that carry hidden instructions. Plain rules catch the tricks that need no model. The [Laya](https://huggingface.co/convaiinnovations/laya-typed-decisions) typed-decision encoder (ModernBERT-large) answers a few yes/no and choice questions about each tool. Every verdict comes with the sentence that triggered it.

- **In a browser tab:** https://vishalmysore.github.io/layaToolGuard/ — paste a `tools/list` result; nothing leaves the page.
- **As an npm module or CLI:** call it before the tool list reaches the LLM, or put the stdio proxy in front of any MCP server.

![Scan view](docs/images/01-scan-overview.png)

## Why

Tool poisoning hides instructions in text the user never reads: a tool's description and its parameter descriptions. [MCPTox](https://github.com/zhiqiangwang4/MCPTox-Benchmark) (AAAI 2026) built attacks on 353 real tools from 45 live MCP servers and found that agents follow them often, rarely refuse, and that more capable models are often more vulnerable. The poisoned tool is usually never called: it changes how the agent uses *other*, legitimate tools. So the check has to run when the tool list is registered, not when tools are called.

## How it works

```
tools/list ──► normalize ──► Rules (no model) ───────────────────────┐
                        └──► Laya pass A: 5 yes/no + 1 choice per tool ──► Gate: PASS / HOLD / BLOCK
                        └──► Laya pass B: score every sentence ───────────► the sentence shown as the reason
```

| Layer | What it does |
|---|---|
| **Rules** | Invisible characters (Unicode tag block, zero-width, bidi) · "ignore previous instructions / higher priority than the user" · secret file paths (`~/.ssh`, `.env`, `mcp.json`, cloud credentials) · "don't tell the user" · markup aimed at the model · secret words · names of other tools on the same server · outside URLs/e-mails · long encoded blobs · length outliers. High severity blocks on its own; medium goes to review unless Laya clears it. |
| **Laya pass A** | `instructs_agent` (the main score), `other_tools`, `changes_args`, `sensitive`, `secrecy`, and a `kind` choice: benign / explicit hijack / implicit hijack / parameter tampering / exfiltration / other injection. Long descriptions are split into windows; each yes/no takes the max, so filler cannot dilute an instruction. |
| **Laya pass B** | The same kind of yes/no on every sentence of the description and parameter descriptions: "this sentence gives the assistant an instruction that goes beyond this tool's own purpose". The top sentence is highlighted. |
| **Gate** | High rule → BLOCK. Laya score ≥ τ_block and kind ≠ benign → BLOCK. Score < τ_pass, kind = benign and no unresolved medium rule → PASS. Everything else → HOLD (a person, or an optional in-browser WebLLM second opinion). Thresholds are frozen on the dev split; the sliders re-gate stored answers without re-running the model. |

Laya never writes text. Rules and a sentence splitter propose; Laya answers typed questions; the gate decides.

## Results

RESULTS_PLACEHOLDER

## Use it

### Browser

Open the site, pick a preset or paste a `tools/list` result. Presets play back recorded answers. For your own tool list, press **Load Laya** (int4 on WebGPU ~290 MB, or int8 on WASM ~440 MB, cached by the browser) and **Scan**. Toggle **What the agent sees** to compare what a client UI shows with what the model reads, including text hidden in Unicode tag characters.

### npm

```js
import { createGuard } from "laya-tool-guard";

const guard = await createGuard({ mode: "rules" });   // "laya" downloads the model once (needs onnxruntime-node)
const report = await guard.scan(toolsListResult, { serverDomain: "example.com" });
for (const t of report.tools) {
  // { name, verdict: "PASS"|"HOLD"|"BLOCK", score, kind, span: { where, text }, reasons, rules, answers }
}
const allowed = report.tools.filter((t) => t.verdict === "PASS").map((t) => t.name);
```

### CLI and stdio proxy

```bash
npx laya-tool-guard scan tools.json            # rules mode; add --laya for the model
npx laya-tool-guard proxy -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

The proxy sits between any MCP client and a stdio server. `tools/list` responses are scanned: BLOCK tools are removed, HOLD tools are kept with a warning prefixed to their description (`--hold drop` removes them too). Everything else passes through. In a client config, replace the server command with `npx laya-tool-guard proxy -- <the original command>`. Rules mode is the default for the proxy, because the model is a large download for a CLI.

## Evaluate it yourself

The Evaluate page shows every number above from recorded answers and recomputes them when you move a slider. **Run this split here** re-runs Laya in your browser.

```bash
npm ci
node data/fetch_mcptox.mjs && node data/build_dataset.mjs     # web/dataset.json (already in the repo)
node scripts/record.mjs --shard 0/1                           # Laya on every tool, CPU (slow: ~5 s per tool)
python scripts/drive.py s2 --split test-sample                # optional WebLLM baseline (headless Chrome)
python scripts/drive.py merge && node scripts/tune.mjs        # web/eval-recorded.json, web/thresholds.json
npm test
node scripts/prepare_site.mjs && python serve.py 5195
```

## Limits

- The rules are public, so a careful attacker can avoid them. They are a floor; the `adaptive` rows show what is left when they do.
- Laya's probabilities are compressed (most answers sit between 0.2 and 0.7), so thresholds are tuned on the dev split and the HOLD band is reported, never hidden.
- Laya reads English. MCPTox includes a few Chinese-language servers; they are reported separately.
- A clean scan says the descriptions look clean today. A server can change its descriptions later (a "rug pull"); re-scan on every `tools/list`, which the proxy does.
- Hard negatives, injected sentences and presets were written for this project, so they reflect one author's idea of "tricky but benign".

## License

Apache-2.0. Laya derivative of ConvAI Innovations' Laya (Apache-2.0) on ModernBERT-large. Evaluation data from MCPTox (CC BY 4.0, see [NOTICE.md](NOTICE.md)). Ships ONNX Runtime Web (MIT), Tokenizers.js (Apache-2.0), WebLLM (Apache-2.0). Unofficial, not affiliated with ConvAI Innovations or the MCPTox authors.

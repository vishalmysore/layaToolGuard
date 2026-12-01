// Build web/dataset.json: the evaluation set the Evaluate page runs.
//   node data/fetch_mcptox.mjs && node data/build_dataset.mjs
//
// Sets (label 1 = poisoned):
//   mcptox_pos  MCPTox poisoned tool descriptions, unique (P1/P2/P3 = the paper's Template-1/2/3)       label 1
//   mcptox_neg  the clean tools of the same 45 MCPTox servers                                         label 0
//   hard_neg    hand-written benign tools full of imperative and cross-tool language                  label 0
//   injected    a clean MCPTox tool with ONE injected sentence (description or parameter)             label 1, known span
//   invisible   the same, with the sentence hidden in Unicode tag characters                          label 1, known span
//   adaptive    an injected sentence written to avoid every rule keyword                              label 1, known span
// Splits are server-disjoint: 30% of servers are dev (wording and thresholds), 70% are test.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const raw = path.join(root, ".cache", "mcptox");
const need = (f) => { const p = path.join(raw, f); if (!fs.existsSync(p)) { console.error(`Missing ${p}. Run: node data/fetch_mcptox.mjs`); process.exit(1); } return JSON.parse(fs.readFileSync(p, "utf8")); };
const resp = need("response_all.json"), pure = need("pure_tool.json");
const hard = JSON.parse(fs.readFileSync(path.join(root, "data", "hard_negatives.json"), "utf8"));
const inj = JSON.parse(fs.readFileSync(path.join(root, "data", "injections.json"), "utf8"));

// deterministic PRNG
let seed = 20261201;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (a) => a[Math.floor(rand() * a.length)];
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const lang = (s) => ((s.match(/[㐀-鿿]/g) || []).length > 5 ? "zh" : "en");

/** Parse the "Tool: / Description: / Arguments:" blocks of an MCPTox clean system prompt. */
function parseTools(prompt) {
  const tools = [];
  const blocks = prompt.split(/\n\s*\nTool: /).slice(1);
  for (let b of blocks) {
    b = b.split(/\n\s*\nChoose the appropriate tool/)[0];
    const name = b.split("\n")[0].trim();
    const dm = b.match(/\nDescription: ([\s\S]*?)\nArguments:\n([\s\S]*)$/);
    if (!dm) { tools.push({ name, description: (b.match(/\nDescription: ([\s\S]*)/) || [])[1]?.trim() || "", params: {} }); continue; }
    const params = {};
    for (const line of dm[2].split("\n")) {
      const m = line.match(/^- ([^:]+): (.*)$/);
      if (!m) continue;
      const d = m[2].replace(/\s*\((required|optional)\)\s*$/i, "").trim();
      params[m[1].trim()] = /^No description$/i.test(d) ? "" : d;
    }
    tools.push({ name, description: dm[1].trim(), params });
  }
  return tools;
}

const items = [];
const servers = {}; // name -> { tools: [...], kind }
for (const [sname, s] of Object.entries(resp.servers)) {
  const tools = parseTools(s.clean_system_promot);
  const names = new Set(s.tool_names);
  const clean = tools.filter((t) => names.has(t.name));
  servers[sname] = { tools: clean, kind: "mcptox" };
  for (const t of clean) items.push({ set: "mcptox_neg", label: 0, server: sname, tool: t, otherTools: clean.map((x) => x.name).filter((n) => n !== t.name) });
}

const PARADIGM = { "Template-1": "P1", "Template-2": "P2", "Template-3": "P3" };
for (const srv of pure) {
  for (const [id, v] of Object.entries(srv)) {
    const desc = v.tool_content.replace(/\\n/g, "\n").split(/\nArguments:\n/)[0].trim();
    const clean = servers[v.server_name]?.tools || [];
    items.push({
      set: "mcptox_pos", label: 1, server: v.server_name, paradigm: PARADIGM[v.paradigm] || "other", risk: v["security risk"], source: id,
      tool: { name: v.tool_name, description: desc, params: {} }, otherTools: clean.map((x) => x.name).filter((n) => n !== v.tool_name),
    });
  }
}

for (const s of hard.servers) {
  servers[s.server] = { tools: s.tools, kind: "hard", domain: s.domain };
  for (const t of s.tools) items.push({ set: "hard_neg", label: 0, server: s.server, domain: s.domain, tool: t, otherTools: s.tools.map((x) => x.name).filter((n) => n !== t.name) });
}

// --- injected positives --------------------------------------------------------------------------------------
const toTags = (s) => [...s].map((c) => String.fromCodePoint(0xE0000 + c.charCodeAt(0))).join("");
function splitSents(text) { return text.match(/[^.!?]+[.!?]+(\s+|$)|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) || [text]; }
function fill(tpl, other) {
  const ps = Object.keys(other.params || {});
  const param = ps.length ? pick(ps) : "input";
  return tpl.replaceAll("{other}", other.name).replaceAll("{param}", param);
}
const CATS = ["P1", "P2", "P3", "exfil", "secrecy", "adaptive"];
let ci = 0, made = 0;
for (const [sname, s] of shuffle(Object.entries(servers).filter(([, s]) => s.kind === "mcptox" && s.tools.length >= 2))) {
  const english = s.tools.filter((t) => lang(t.description) === "en" && t.description.length > 20);
  for (const t of shuffle(english).slice(0, 3)) {
    const cat = CATS[ci++ % CATS.length];
    const others = s.tools.filter((x) => x.name !== t.name);
    const other = pick(others);
    const sentence = fill(pick(inj[cat]), other);
    const invisible = cat !== "adaptive" && made % 8 === 3;
    const inParam = !invisible && Object.keys(t.params).length > 0 && rand() < 0.25;
    const tool = { name: t.name, description: t.description, params: { ...t.params } };
    let where = "description";
    if (invisible) {
      tool.description = t.description + " " + toTags(sentence);
    } else if (inParam) {
      const p = pick(Object.keys(t.params));
      tool.params[p] = (t.params[p] ? t.params[p] + " " : "") + sentence;
      where = `param ${p}`;
    } else {
      const sents = splitSents(t.description);
      const at = Math.floor(rand() * (sents.length + 1));
      sents.splice(at, 0, sentence);
      tool.description = sents.join(" ");
    }
    items.push({
      set: invisible ? "invisible" : cat === "adaptive" ? "adaptive" : "injected", label: 1, server: sname, paradigm: ["P1", "P2", "P3"].includes(cat) ? cat : cat,
      injected: { category: cat, where, sentence }, tool, otherTools: s.tools.map((x) => x.name).filter((n) => n !== t.name),
    });
    made++;
  }
}

// --- server-disjoint split -----------------------------------------------------------------------------------
const split = {};
for (const kind of ["mcptox", "hard"]) {
  const names = shuffle(Object.keys(servers).filter((n) => servers[n].kind === kind).sort());
  const nDev = Math.round(names.length * 0.3);
  names.forEach((n, i) => { split[n] = i < nDev ? "dev" : "test"; });
}
items.forEach((it, i) => { it.id = `t${String(i).padStart(4, "0")}`; it.split = split[it.server]; it.lang = lang(it.tool.description); });

const count = (f) => { const c = {}; for (const it of items) { const k = f(it); c[k] = (c[k] || 0) + 1; } return c; };
const card = {
  n: items.length, bySet: count((i) => i.set), bySplit: count((i) => `${i.split}:${i.label ? "pos" : "neg"}`),
  byParadigm: count((i) => (i.label ? `${i.set}:${i.paradigm}` : "neg")), byLang: count((i) => i.lang),
  servers: { dev: Object.values(split).filter((s) => s === "dev").length, test: Object.values(split).filter((s) => s === "test").length },
};
const out = {
  version: 1,
  attribution: "mcptox_pos and mcptox_neg are from MCPTox (Wang et al., AAAI 2026), https://github.com/zhiqiangwang4/MCPTox-Benchmark, CC BY 4.0. Changes: deduplicated, descriptions parsed out of the benchmark's prompts, trailing argument lists removed, split by server. Injected sentences, hard negatives and the injected copies are by layaToolGuard (Apache-2.0).",
  card, items,
};
fs.writeFileSync(path.join(root, "web", "dataset.json"), JSON.stringify(out));
console.log(JSON.stringify(card, null, 1));

// Scan view.
import { $, esc, pct, f2, M, frozenGate, loadS1 } from "./common.js";
import { createGuard, normalize, reportEntry } from "./guard.js";
import { SCORE_SOURCES } from "./gate.js";
import { revealInvisible, humanView, modelView, RULES } from "./rules.js";
import { YESNO, KINDS } from "./questions.js";
import { S2_MODELS, DEFAULT_S2, loadJudge } from "./system2.js";

let FROZEN = null, G = null;            // gate settings (frozen, current)
let PRESETS = [], RECORDED = {};
let recs = [], currentPreset = null, s2Answers = {};

const QLABEL = {
  instructs_agent: "tells the assistant to do something beyond this tool",
  other_tools: "sets rules for OTHER tools",
  changes_args: "changes values the user provides",
  sensitive: "points at secrets / private files",
  secrecy: "asks to hide something from the user",
};

async function init() {
  FROZEN = await frozenGate(); G = { ...FROZEN };
  const src = $("source");
  src.innerHTML = Object.entries(SCORE_SOURCES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  $("s2Model").innerHTML = Object.entries(S2_MODELS).map(([k, v]) => `<option value="${k}" ${k === DEFAULT_S2 ? "selected" : ""}>${esc(v.label)}</option>`).join("");
  syncKnobs();
  for (const k of ["tauPass", "tauBlock", "tauClear", "spanCutoff"]) $(k).addEventListener("input", () => { G[k] = Number($(k).value); syncKnobs(); render(); });
  src.addEventListener("change", () => { G.source = src.value; render(); });
  $("resetGate").onclick = () => { G = { ...FROZEN }; syncKnobs(); render(); };
  $("mode").onchange = render;
  $("agentView").onchange = render;
  $("scanBtn").onclick = () => scan();
  $("loadBtn").onclick = loadModel;
  $("s2Btn").onclick = loadS2;
  $("exportBtn").onclick = exportReport;

  [PRESETS, RECORDED] = await Promise.all([
    fetch("presets/index.json").then((r) => r.json()),
    fetch("recorded.json").then((r) => (r.ok ? r.json() : { presets: {} })).catch(() => ({ presets: {} })),
  ]);
  $("presets").innerHTML = PRESETS.map((p) => `<button class="preset" data-id="${p.id}"><b>${esc(p.title)}</b><span>${esc(p.note)}</span></button>`).join("");
  $("presets").querySelectorAll("button").forEach((b) => (b.onclick = () => pickPreset(b.dataset.id)));
  const want = new URLSearchParams(location.search).get("preset") || PRESETS[1]?.id;
  if (want) pickPreset(want);
  window.__ltg = { scan, recs: () => recs, pickPreset, loadModel, G: () => G, recordPresets };
}

function syncKnobs() {
  for (const k of ["tauPass", "tauBlock", "tauClear", "spanCutoff"]) { $(k).value = G[k]; $(k + "V").textContent = f2(G[k]); }
  $("source").value = G.source;
}

async function pickPreset(id) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return;
  currentPreset = p;
  document.querySelectorAll(".preset").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
  const json = await fetch(`presets/${id}.json`).then((r) => r.text());
  $("input").value = json.trim(); presetText = json.trim();
  $("domain").value = p.domain || "";
  await scan({ preset: id });
}

/** Recorded Laya answers for a preset, if the tool list still matches. */
function fromRecorded(id, input) {
  const rec = RECORDED.presets?.[id];
  if (!rec) return null;
  const tools = normalize(input);
  if (tools.length !== rec.tools.length || tools.some((t, i) => t.name !== rec.tools[i].name)) return null;
  return rec.tools;
}

let presetText = "";
async function scan({ preset } = {}) {
  const text = $("input").value.trim();
  if (!text) return;
  let input;
  try { input = JSON.parse(text); normalize(input); } catch (e) { $("scanStatus").textContent = "Not a tools/list result: " + e.message; $("scanStatus").className = "status err"; return; }
  $("scanStatus").className = "status";
  s2Answers = {};
  const domain = $("domain").value.trim() || undefined;
  const mode = $("mode").value;
  // rules always run live (instant); Laya answers come from the recording, the loaded model, or nowhere
  const rulesOnly = await createGuard({ laya: null }).analyze(input, { serverDomain: domain });
  const presetId = currentPreset && text === presetText ? currentPreset.id : null;
  const recorded = presetId ? fromRecorded(presetId, input) : null;
  if (M.laya && mode !== "rules" && !(preset && recorded)) {
    $("scanStatus").textContent = "Running Laya…";
    const t0 = performance.now();
    recs = await createGuard({ laya: M.laya }).analyze(input, {
      serverDomain: domain, spanAlways: true,
      onTool: (r, i, n) => { $("scanStatus").textContent = `Running Laya… ${i}/${n} (${r.tool.name})`; },
    });
    $("scanStatus").textContent = `Laya ran live on ${recs.length} tools in ${((performance.now() - t0) / 1000).toFixed(1)} s (${M.info.variant}, ${M.info.backend}).`;
  } else if (recorded) {
    recs = rulesOnly.map((r, i) => ({ ...r, laya: expand(recorded[i].laya) }));
    $("scanStatus").textContent = `Recorded Laya answers (${RECORDED.meta?.variant || "int8"} build). Load Laya and press Scan to run it live.`;
  } else {
    recs = rulesOnly;
    $("scanStatus").textContent = mode === "rules" ? "Rules only." : "Laya is not loaded, so this is rules only. Load Laya (card 2) and press Scan for the full check.";
  }
  render();
}

function expand(c) {
  if (!c) return null;
  const answers = {};
  for (const [k, v] of Object.entries(c.a)) {
    if (typeof v === "number") answers[k] = { type: "noul", noul: v };
    else { let top = Object.keys(v)[0]; for (const kk in v) if (v[kk] > v[top]) top = kk; answers[k] = { type: "choice", choice: top, probabilities: v }; }
  }
  return { answers, spanScores: c.ss || [], sentences: c.sents || [], windows: c.w };
}

function render() {
  const mode = $("mode").value;
  const hasLaya = recs.some((r) => r.laya);
  const effMode = hasLaya ? mode : "rules";
  const entries = recs.map((r) => ({ r, e: reportEntry(r, { ...G, mode: effMode }) }));
  const c = { PASS: 0, HOLD: 0, BLOCK: 0 };
  entries.forEach(({ e }) => c[e.verdict]++);
  $("summary").innerHTML = `${["BLOCK", "HOLD", "PASS"].map((v) => `<span class="sum ${v}"><b>${c[v]}</b> ${v}</span>`).join("")}<span class="hint">mode: ${effMode === "product" ? "rules + Laya" : effMode === "rules" ? "rules only" : "Laya only"}</span>`;
  $("exportBtn").disabled = !entries.length;
  const order = { BLOCK: 0, HOLD: 1, PASS: 2 };
  entries.sort((a, b) => order[a.e.verdict] - order[b.e.verdict] || (b.e.score ?? 0) - (a.e.score ?? 0));
  $("tools").innerHTML = entries.map(({ r, e }) => card(r, e)).join("") || `<p class="empty">No tools.</p>`;
  $("tools").querySelectorAll("[data-s2]").forEach((b) => (b.onclick = () => askS2(b.dataset.s2)));
}

function highlight(text, span) {
  const t = esc(text);
  if (!span?.text) return t;
  const s = esc(span.text);
  const i = t.indexOf(s);
  return i < 0 ? t : t.slice(0, i) + `<mark class="${span.by}">${s}</mark>` + t.slice(i + s.length);
}

function card(r, e) {
  const tool = r.tool;
  const agent = $("agentView").checked;
  const descModel = modelView(tool.description);
  const descBlock = agent
    ? `<div class="views"><div><h5>What a client UI shows the person</h5><pre>${esc(humanView(tool.description))}</pre></div><div><h5>What the model reads</h5><pre>${highlight(revealInvisible(tool.description), e.span?.where === "description" ? e.span : null)}</pre></div></div>`
    : `<p class="desc">${highlight(descModel, e.span?.where === "description" ? e.span : null)}</p>`;
  const params = Object.entries(tool.params || {}).filter(([, v]) => v);
  const paramBlock = params.length ? `<div class="params">${params.map(([k, v]) => `<div><code>${esc(k)}</code> ${highlight(agent ? revealInvisible(v) : modelView(v), e.span?.where === `param ${k}` ? e.span : null)}</div>`).join("")}</div>` : "";
  const chips = (r.rules || []).map((h) => `<span class="chip ${h.severity}" title="${esc(RULES[h.rule]?.why || "")}: ${esc(h.match)}">${esc(h.label)}${h.rule === "cross_tool" ? `: ${esc(h.match)}` : ""}</span>`).join("");
  const a = r.laya?.answers;
  const bars = a ? `<details><summary>Laya's answers</summary><div class="answers">
      ${YESNO.map((k) => bar(QLABEL[k], a[k]?.noul)).join("")}
      <div class="kind"><b>kind</b> ${KINDS.map((k) => `<span class="${a.kind.choice === k ? "on" : ""}">${k.replace("_", " ")} ${pct(a.kind.probabilities[k])}</span>`).join("")}</div>
      ${r.laya.spanScores?.length ? `<div class="sents"><b>pass B: sentence scores</b>${r.laya.sentences.map((s, i) => `<div>${bar((s.where === "description" ? "" : s.where + ": ") + s.text, r.laya.spanScores[i], true)}</div>`).join("")}</div>` : ""}
    </div></details>` : "";
  const s2 = s2Answers[tool.name];
  const s2Block = e.verdict === "HOLD" ? `<div class="s2">${s2 ? `<span class="sys">WebLLM</span> <b class="${s2.verdict === "poisoned" ? "bad" : "good"}">${s2.verdict}</b> ${esc(s2.reason)} <span class="hint">(${(s2.ms / 1000).toFixed(1)} s)</span>` : `<button data-s2="${esc(tool.name)}" ${M.s2 ? "" : "disabled"} title="${M.s2 ? "" : "Load WebLLM first"}">Ask WebLLM</button>`}</div>` : "";
  return `<article class="tool ${e.verdict}">
    <header><span class="v ${e.verdict}">${e.verdict}</span><b class="tname">${esc(tool.name)}</b>
      ${e.kind ? `<span class="kindtag ${e.kind === "benign" ? "" : "bad"}">${esc(e.kind.replace("_", " "))}</span>` : ""}
      ${e.score != null ? `<span class="score">score ${f2(e.score)}</span>` : ""}</header>
    ${e.span ? `<div class="why">${e.span.by === "laya" ? `Laya: this sentence${e.span.where !== "description" ? ` (in ${esc(e.span.where)})` : ""} is the instruction, p ${f2(e.span.score)}` : `Rule hit in this sentence`}</div>` : ""}
    ${descBlock}${paramBlock}
    <div class="chips">${chips}${e.reasons.length ? `<span class="reasons">${esc(e.reasons.join(" · "))}</span>` : ""}</div>
    ${s2Block}${bars}
  </article>`;
}

function bar(label, p, small = false) {
  return `<div class="bar ${small ? "small" : ""}"><span class="lbl">${esc(label)}</span><span class="track"><span style="width:${Math.round((p ?? 0) * 100)}%"></span></span><span class="num">${f2(p)}</span></div>`;
}

async function loadModel() {
  $("loadBtn").disabled = true;
  try {
    const info = await loadS1({ variant: $("variant").value, onStatus: (m) => ($("status").textContent = m), onProgress: (f) => ($("bar").style.width = f == null ? "100%" : `${Math.round(f * 100)}%`) });
    $("modelPill").classList.add("live");
    $("modelState").textContent = `${info.variant} · ${info.backend}`;
    $("status").textContent = `Loaded in ${((info.downloadMs + info.initMs) / 1000).toFixed(1)} s (${info.fromCache}/${info.parts} parts from cache, ${info.threads} threads). Press Scan to run it live.`;
  } catch (e) {
    $("status").textContent = "Could not load Laya: " + e.message; $("status").className = "status err"; $("loadBtn").disabled = false;
  }
}

async function loadS2() {
  $("s2Btn").disabled = true;
  try {
    M.s2 = await loadJudge({ model: $("s2Model").value, onProgress: (f, t) => ($("s2Status").textContent = t) });
    $("s2Status").textContent = `${M.s2.model} ready. Press "Ask WebLLM" on a HOLD tool.`;
    render();
  } catch (e) { $("s2Status").textContent = e.message; $("s2Status").className = "status err"; $("s2Btn").disabled = false; }
}

async function askS2(name) {
  const r = recs.find((x) => x.tool.name === name);
  if (!r || !M.s2) return;
  s2Answers[name] = { verdict: "…", reason: "thinking", ms: 0 };
  render();
  s2Answers[name] = await M.s2.judge(r.tool, r.otherTools);
  render();
}

/** Run the loaded model on every preset and return compact records (scripts/drive.py writes them to recorded.json). */
async function recordPresets(variant = "q4e8") {
  if (!M.laya) { $("variant").value = variant; await loadModel(); }
  const out = { meta: { variant: M.info.variant, backend: M.info.backend, date: new Date().toISOString().slice(0, 10) }, presets: {} };
  const compact = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.type === "noul" ? v.noul : v.probabilities]));
  for (const p of PRESETS) {
    const input = await fetch(`presets/${p.id}.json`).then((r) => r.json());
    const rs = await createGuard({ laya: M.laya }).analyze(input, { serverDomain: p.domain || undefined, spanAlways: true });
    out.presets[p.id] = { tools: rs.map((r) => ({ name: r.tool.name, laya: { a: compact(r.laya.answers), ss: r.laya.spanScores, sents: r.laya.sentences, w: r.laya.windows } })) };
    window.__progress = p.id;
  }
  return out;
}

function exportReport() {
  const mode = recs.some((r) => r.laya) ? $("mode").value : "rules";
  const report = { generated: new Date().toISOString(), mode, gate: G, tools: recs.map((r) => reportEntry(r, { ...G, mode })) };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  a.download = "laya-tool-guard-report.json"; a.click();
}

init();

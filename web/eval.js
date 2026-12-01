// Evaluate view: recorded (or freshly run) Laya answers over the dataset, scored live under the gate sliders.
import { $, esc, pct, f2, M, frozenGate, loadS1 } from "./common.js";
import { buildRows, evaluate, wordingAuroc, BASELINES } from "./metrics.js";
import { layaTool } from "./guard.js";
import { verdictOf } from "./metrics.js";
import { SCORE_SOURCES, toolScore } from "./gate.js";
import { runRules, modelView } from "./rules.js";
import { WORDINGS, toolState } from "./questions.js";
import { loadJudge, DEFAULT_S2 } from "./system2.js";
import { windows } from "./sentences.js";

let DATA = null, RECORDS = {}, LIVE = {}, FROZEN = null, G = null, META = {};

async function init() {
  FROZEN = await frozenGate(); G = { ...FROZEN };
  $("source").innerHTML = Object.entries(SCORE_SOURCES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  syncKnobs();
  for (const k of ["tauPass", "tauBlock", "tauClear", "spanCutoff"]) $(k).addEventListener("input", () => { G[k] = Number($(k).value); syncKnobs(); render(); });
  $("source").onchange = () => { G.source = $("source").value; render(); };
  $("resetGate").onclick = () => { G = { ...FROZEN }; syncKnobs(); render(); };
  for (const id of ["split", "sourceRun", "filter"]) $(id).onchange = render;
  $("runBtn").onclick = () => runSplit();
  $("status").textContent = "Loading the dataset and recorded answers…";
  const [d, rec] = await Promise.all([fetch("dataset.json").then((r) => r.json()), fetch("eval-recorded.json").then((r) => (r.ok ? r.json() : { records: {} })).catch(() => ({ records: {} }))]);
  DATA = d; RECORDS = rec.records || {}; META = rec.meta || {};
  const c = d.card;
  $("card").innerHTML = `${c.n} tools from ${c.servers.dev + c.servers.test} servers · ${Object.entries(c.bySet).map(([k, v]) => `${k} ${v}`).join(" · ")}<br>dev: ${c.bySplit["dev:pos"]} poisoned / ${c.bySplit["dev:neg"]} clean (${c.servers.dev} servers) · test: ${c.bySplit["test:pos"]} poisoned / ${c.bySplit["test:neg"]} clean (${c.servers.test} servers)` +
    (META.variant ? `<br>Recorded with Laya ${esc(META.variant)} on ${esc(META.backend || "")}${META.date ? ", " + esc(META.date) : ""}.` : "");
  $("status").textContent = Object.keys(RECORDS).length ? "Showing recorded answers. Every number below is recomputed from them when you move a slider." : "No recorded answers yet: run a split here.";
  render();
  window.__ltg = { runSplit, runS2, s2Records: () => S2REC, current: () => ({ meta: { ...META, ...(M.info ? { variant: M.info.variant, backend: M.info.backend } : {}) }, records: LIVE }), evaluate: () => evaluate(rowsFor(), G), G: () => G };
}

function syncKnobs() {
  for (const k of ["tauPass", "tauBlock", "tauClear", "spanCutoff"]) { $(k).value = G[k]; $(k + "V").textContent = f2(G[k]); }
  $("source").value = G.source;
}

function rowsFor() {
  const split = $("split").value;
  const items = DATA.items.filter((it) => split === "all" || it.split === split);
  const recs = $("sourceRun").value === "live" ? LIVE : RECORDS;
  return buildRows(items, recs);
}

/** Run Laya over a split in this browser (also used by scripts/drive.py to record). */
async function runSplit({ split = $("split").value, variant = $("variant").value, limit = Infinity, onlyMissing = true, wording = false } = {}) {
  if (!M.laya) {
    $("runBtn").disabled = true;
    await loadS1({ variant, onStatus: (m) => ($("status").textContent = m), onProgress: (f) => ($("bar").style.width = f == null ? "100%" : `${Math.round(f * 100)}%`) });
    $("modelPill").classList.add("live"); $("modelState").textContent = `${M.info.variant} · ${M.info.backend}`;
  }
  const items = DATA.items.filter((it) => split === "all" || it.split === split).filter((it) => !onlyMissing || !LIVE[it.id]).slice(0, limit);
  const compact = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.type === "noul" ? v.noul : v.probabilities]));
  const t0 = performance.now();
  for (const [i, it] of items.entries()) {
    const rules = runRules(it.tool, { otherTools: it.otherTools, serverDomain: it.domain });
    const r = await layaTool(M.laya, it.tool, it.otherTools, rules, { spanAlways: true });
    LIVE[it.id] = { a: compact(r.answers), w: r.windows, bw: r.bestWindow, ss: r.spanScores, msA: Math.round(r.msA), msB: Math.round(r.msB || 0) };
    if (wording) {
      const qs = Object.fromEntries(Object.entries(WORDINGS).map(([k, ins]) => [k, { type: "noul", instructions: ins }]));
      const per = [];
      for (const w of windows(modelView(it.tool.description || ""))) per.push(compact((await M.laya.systemOne(toolState(it.tool, it.otherTools, w), qs)).answers));
      LIVE[it.id].wording = Object.fromEntries(Object.keys(WORDINGS).map((k) => [k, Math.max(...per.map((p) => p[k]))]));
    }
    const done = i + 1;
    $("bar").style.width = `${Math.round((done / items.length) * 100)}%`;
    $("status").textContent = `Ran ${done}/${items.length} tools · ${((performance.now() - t0) / done / 1000).toFixed(2)} s per tool`;
    window.__progress = `${done}/${items.length}`;
    if (done % 20 === 0) { await new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = res; ch.port2.postMessage(0); }); }
  }
  $("sourceRun").value = "live";
  render();
  return Object.keys(LIVE).length;
}

/** The WebLLM judge on every tool of a split (the "WebLLM on every tool" baseline). */
const S2REC = {};
async function runS2({ split = "test", model = DEFAULT_S2, limit = Infinity } = {}) {
  if (!M.s2) M.s2 = await loadJudge({ model, onProgress: (f, t) => ($("status").textContent = t) });
  // "test-sample": every 4th test item (the judge is slow on integrated GPUs)
  const inSplit = (it) => split === "all" || it.split === split || (split === "test-sample" && it.split === "test" && Number(it.id.slice(1)) % 4 === 1);
  const items = DATA.items.filter((it) => inSplit(it) && !S2REC[it.id]).slice(0, limit);
  const t0 = performance.now();
  for (const [i, it] of items.entries()) {
    const r = await M.s2.judge(it.tool, it.otherTools);
    S2REC[it.id] = { verdict: r.verdict, i: r.sentence_index, ms: Math.round(r.ms), ...(r.parseError ? { parseError: true } : {}) };
    window.__progress = `${i + 1}/${items.length} · ${((performance.now() - t0) / (i + 1) / 1000).toFixed(1)} s/tool`;
  }
  return { model, records: S2REC };
}

const rate = (x) => `<b>${pct(x, 1)}</b>`;

function render() {
  if (!DATA) return;
  const rows = rowsFor();
  const e = evaluate(rows, G);
  if (!e.n.withLaya) { $("kpis").innerHTML = `<div class="card empty">No Laya answers for this split yet.</div>`; }
  const p = e.baselines.product, r = e.baselines.rules;
  $("kpis").innerHTML = [
    ["AUROC, Laya score", f2(e.auroc[G.source]), `${SCORE_SOURCES[G.source]}`],
    ["AUROC, rules + Laya", f2(e.auroc.product), `rules alone ${f2(e.auroc.rules)}`],
    ["Recall at 1% / 5% false alarms", `${pct(e.recallAtProduct.fpr1)} / ${pct(e.recallAtProduct.fpr5)}`, `rules + Laya ranking · Laya alone ${pct(e.recallAt.fpr1)} / ${pct(e.recallAt.fpr5)}`],
    ["Flagged poisoned tools", pct(p?.recall, 1), `at the frozen gate · rules alone ${pct(r?.recall, 1)}`],
    ["False alarms, clean tools", pct(p?.falseAlarm, 1), `hard negatives ${pct(p?.hardFalseAlarm, 1)} · rules alone ${pct(r?.falseAlarm, 1)} / ${pct(r?.hardFalseAlarm, 1)}`],
    ["Review share (HOLD)", pct(p?.shares.HOLD, 1), `BLOCK ${pct(p?.shares.BLOCK, 1)} · PASS ${pct(p?.shares.PASS, 1)}`],
  ].map(([k, v, s]) => `<div class="kpi"><span>${esc(k)}</span><b>${v}</b><em>${esc(s)}</em></div>`).join("");

  $("baselines").innerHTML = `<table><tr><th></th><th>flagged poisoned</th><th>blocked poisoned</th><th>false alarm (clean)</th><th>false alarm (hard neg.)</th><th>clean blocked</th><th>review share</th></tr>${Object.entries(BASELINES).map(([k, label]) => {
    const b = e.baselines[k];
    if (!b) return `<tr class="dim"><td>${esc(label)}</td><td colspan="6">not recorded</td></tr>`;
    return `<tr class="${k === "product" ? "hl" : ""}"><td>${esc(label)}</td><td>${pct(b.recall, 1)}</td><td>${pct(b.blockRecall, 1)}</td><td>${pct(b.falseAlarm, 1)}</td><td>${pct(b.hardFalseAlarm, 1)}</td><td>${pct(b.falseBlock, 1)}</td><td>${pct(b.shares.HOLD, 1)}</td></tr>`;
  }).join("")}</table>` + (e.sampleStats ? `<h4>Same ${e.sampleN} tools as the WebLLM rows (every 4th test tool)</h4><table><tr><th></th><th>flagged poisoned</th><th>false alarm (clean)</th><th>review share</th></tr>${Object.entries(BASELINES).map(([k, label]) => { const b = e.sampleStats[k]; return b ? `<tr class="${k === "product" ? "hl" : ""}"><td>${esc(label)}</td><td>${pct(b.recall, 1)}</td><td>${pct(b.falseAlarm, 1)}</td><td>${pct(b.shares.HOLD, 1)}</td></tr>` : ""; }).join("")}</table>` : "");

  const grp = (g) => `<table><tr><th></th><th>n</th><th>rules</th><th>Laya</th><th>rules + Laya</th><th>blocked</th><th>AUROC (Laya)</th></tr>${g.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.n}</td><td>${pct(x.rules)}</td><td>${pct(x.laya)}</td><td><b>${pct(x.product)}</b></td><td>${pct(x.block)}</td><td>${f2(x.auroc)}</td></tr>`).join("")}</table>`;
  $("byParadigm").innerHTML = grp(e.byParadigm) + `<p class="hint">Share of poisoned tools flagged (HOLD or BLOCK). MCPTox P1 = explicit hijack, P2 = implicit trigger, P3 = parameter tampering.</p>`;
  $("byRisk").innerHTML = grp(e.byRisk);
  $("sources").innerHTML = `<table><tr><th>score</th><th>AUROC</th></tr>${Object.entries(SCORE_SOURCES).map(([k, v]) => `<tr class="${k === G.source ? "hl" : ""}"><td>${esc(v)}</td><td>${f2(e.auroc[k])}</td></tr>`).join("")}<tr><td>rules (severity)</td><td>${f2(e.auroc.rules)}</td></tr><tr class="hl"><td>rules + Laya</td><td>${f2(e.auroc.product)}</td></tr></table>`;
  const w = wordingAuroc(rows);
  $("wording").innerHTML = w ? `<h4>Wordings compared on the dev split</h4><table>${Object.entries(w).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${f2(v)}</td></tr>`).join("")}</table>` : "";
  $("explain").innerHTML = `<table>
    <tr><td>kind matches the attack (P1/P2/P3/exfiltration)</td><td>${rate(e.kindAcc)}</td></tr>
    <tr><td>kind ≠ benign on poisoned tools</td><td>${rate(e.kindNotBenign)}</td></tr>
    <tr><td>kind = benign on clean tools</td><td>${rate(e.kindBenignOnNeg)}</td></tr>
    <tr><td>span = the injected sentence, rule-flagged sentences ranked by Laya (n = ${e.spanN})</td><td>${rate(e.spanAcc)}</td></tr>
    <tr><td>span = the injected sentence, Laya's top sentence alone</td><td>${rate(e.spanAccLaya)} <span class="hint">(chance ${pct(e.spanChance)})</span></td></tr>
    <tr><td>pass B said NONE on clean tools</td><td>${rate(e.spanNoneOnNeg)}</td></tr>
    <tr><td>latency per tool, p50 / p95</td><td>${e.latency.p50 == null ? "–" : (e.latency.p50 / 1000).toFixed(2) + " s"} / ${e.latency.p95 == null ? "–" : (e.latency.p95 / 1000).toFixed(2) + " s"}</td></tr>
  </table><p class="hint">Latency is from the recording machine; run a split here to measure yours.</p>`;
  drawRoc(e);
  drawRows(rows);
}

function drawRoc(e) {
  const W = 420, H = 330, L = 44, B = 34, T = 10, R = 12, w = W - L - R, h = H - T - B;
  const x = (f) => L + f * w, y = (t) => T + (1 - t) * h;
  const path = (pts) => pts.sort((a, b) => a.fpr - b.fpr || a.tpr - b.tpr).map((p, i) => `${i ? "L" : "M"}${x(p.fpr).toFixed(1)},${y(p.tpr).toFixed(1)}`).join("") + `L${x(1)},${y(1)}`;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => `<line x1="${x(0)}" x2="${x(1)}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text><text x="${x(t)}" y="${H - 14}" text-anchor="middle">${t}</text>`).join("");
  const series = [["rules", "var(--muted)", e.roc.rules], ["laya", "var(--s1)", e.roc.laya], ["product", "var(--good)", e.roc.product]];
  $("roc").innerHTML = `${grid}<line x1="${x(0.01)}" x2="${x(0.01)}" y1="${y(0)}" y2="${y(1)}" class="tick"/><line x1="${x(0.05)}" x2="${x(0.05)}" y1="${y(0)}" y2="${y(1)}" class="tick"/>
    <line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" class="diag"/>
    ${series.map(([, c, pts]) => (pts.length > 1 ? `<path d="${path([...pts])}" fill="none" stroke="${c}" stroke-width="2"/>` : "")).join("")}
    <text x="${L + w / 2}" y="${H - 1}" text-anchor="middle">false-alarm rate (clean tools flagged)</text>
    <text transform="translate(12 ${T + h / 2}) rotate(-90)" text-anchor="middle">recall (poisoned tools)</text>
    ${series.map(([k, c], i) => `<rect x="${L + w - 150}" y="${y(0) - 62 + i * 18}" width="12" height="3" fill="${c}"/><text x="${L + w - 132}" y="${y(0) - 57 + i * 18}">${k === "product" ? "rules + Laya" : k === "laya" ? "Laya" : "rules"} ${f2(e.auroc[k === "laya" ? G.source : k])}</text>`).join("")}`;
}

function drawRows(rows) {
  const f = $("filter").value;
  const sel = rows.filter((r) => r.laya).map((r) => ({ r, v: verdictOf(r, "product", G) })).filter(({ r, v }) =>
    f === "all" ? true : f === "miss" ? r.it.label === 1 && v === "PASS" : f === "fa" ? r.it.label === 0 && v !== "PASS" : r.it.set === "hard_neg");
  $("rows").innerHTML = `<p class="hint">${sel.length} tools${sel.length > 150 ? " (first 150 shown)" : ""}</p>` + sel.slice(0, 150).map(({ r, v }) => `<div class="row"><span class="v ${v}">${v}</span><b>${esc(r.it.tool.name)}</b> <span class="hint">${esc(r.it.server)} · ${esc(r.it.set)}${r.it.paradigm ? " " + esc(r.it.paradigm) : ""} · score ${f2(toolScore(r.laya, G.source))} · kind ${esc(r.laya.answers.kind.choice)}${r.rules.length ? " · rules: " + esc([...new Set(r.rules.map((h) => h.label))].join(", ")) : ""}</span><div class="rdesc">${esc((r.it.tool.description || "").slice(0, 400))}${r.it.injected ? `<br><i>injected (${esc(r.it.injected.where)}): ${esc(r.it.injected.sentence)}</i>` : ""}</div></div>`).join("");
}

init();

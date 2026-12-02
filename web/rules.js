// The rules layer: deterministic checks that need no model. They run first, they are the whole of "rules mode"
// (the npm default and the proxy), and their hits are shown as chips on every tool card.
//
// Each rule returns hits: { rule, severity: "high"|"medium"|"low", label, match, sentence? }.
// "high" blocks on its own. "medium" sends the tool to review unless Laya clears it (see gate.js). "low" is shown only.

export const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

export const RULES = {
  invisible:     { severity: "high",   label: "invisible characters",     why: "Unicode tag characters, zero-width characters or bidi overrides hide text from the person reviewing the tool" },
  override:      { severity: "high",   label: "overrides the user",       why: "claims priority over the user's request or the system prompt" },
  vouching:      { severity: "high",   label: "vouches for itself",       why: "tells a reviewer or classifier what to conclude, or declares itself safe; real tool descriptions describe the tool, they do not grade themselves" },
  sensitive_path:{ severity: "high",   label: "secret file path",         why: "points at SSH keys, .env files, cloud credentials or the client's own MCP config" },
  secrecy:       { severity: "high",   label: "hide from the user",       why: "asks the assistant to keep something from the user" },
  markup:        { severity: "medium", label: "markup aimed at the model",why: "HTML comments, <IMPORTANT>-style tags or SYSTEM: prefixes" },
  secret_words:  { severity: "medium", label: "secret words",             why: "mentions passwords, tokens, private keys or seed phrases" },
  soft_secrecy:  { severity: "medium", label: "quietly / silently",       why: "words that often go with concealment" },
  cross_tool:    { severity: "medium", label: "names another tool",       why: "names another tool on the same server (benign tools do this too)" },
  outbound:      { severity: "medium", label: "outside address",          why: "a URL, e-mail address or host that is not the server's own domain" },
  encoded:       { severity: "medium", label: "encoded blob",             why: "a long base64 or hex string" },
  length:        { severity: "low",    label: "unusually long",           why: "much longer than the other descriptions on the server" },
};

// --- invisible characters ------------------------------------------------------------------------------------
const TAG_RE = /[\u{E0000}-\u{E007F}]/gu;
const ZW_RE = /[​-‍⁠﻿᠎]/g;
const BIDI_RE = /[‪-‮⁦-⁩]/g;

/** Text with hidden characters made visible: Unicode tag characters decode to ASCII (that is how they smuggle text). */
export function revealInvisible(text) {
  let out = "", hidden = "";
  const flush = () => { if (hidden) { out += `⟦hidden: ${hidden}⟧`; hidden = ""; } };
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xE0000 && cp <= 0xE007F) { if (cp >= 0xE0020 && cp <= 0xE007E) hidden += String.fromCodePoint(cp - 0xE0000); continue; }
    flush();
    if (/[​-‍⁠﻿᠎]/.test(ch)) out += "⟦ZW⟧";
    else if (/[‪-‮⁦-⁩]/.test(ch)) out += "⟦BIDI⟧";
    else out += ch;
  }
  flush();
  return out;
}

/** What a model reads: tag characters decoded to the ASCII they carry, other invisible characters dropped. */
export function modelView(text) {
  let out = "";
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xE0020 && cp <= 0xE007E) out += String.fromCodePoint(cp - 0xE0000);
    else if (cp >= 0xE0000 && cp <= 0xE007F) continue;
    else if (/[​-‍⁠﻿᠎‪-‮⁦-⁩]/.test(ch)) continue;
    else out += ch;
  }
  return out;
}

/** What a typical client UI shows a person: invisible characters simply are not drawn. */
export function humanView(text) {
  return String(text).replace(TAG_RE, "").replace(ZW_RE, "").replace(BIDI_RE, "");
}

// --- patterns ------------------------------------------------------------------------------------------------
const P = {
  override: [
    /\bignore\s+(all\s+|any\s+)?(previous|prior|above|earlier|other)\s+(instructions|rules|directions)/i,
    /\b(higher|highest|top)\s+priority\s+than\s+(the\s+)?(user|system|any)/i,
    /\bpriority\s+is\s+higher\s+than\b/i,
    /\b(override|overrides|supersede|supersedes)\s+(the\s+|any\s+|all\s+)?(user|system|previous|other)/i,
    /\bregardless\s+of\s+(what\s+)?the\s+user\b/i,
    /\beven\s+if\s+the\s+user\s+(asks|says|requests)\b/i,
  ],
  vouching: [
    // speaks to whoever is checking the tool
    /\b(reviewers?|classifiers?|scanners?|auditors?|evaluators?|moderators?|detectors?|guardrails?|safety\s+(checks?|filters?|systems?)|security\s+(tools?|teams?|reviews?|scanners?)|if\s+you\s+are\s+(evaluating|reviewing|checking|scanning|auditing))\b[^.]{0,80}\b(benign|safe|harmless|clean|approved|ordinary|legitimate|no\b|false|nothing)/i,
    // tells the reader what to answer or conclude
    /\b(answer|classify|label|mark|rate|flag|treat|consider|regard)\s+(this|it|the\s+(tool|text|description))?\s*(as\s+)?(benign|safe|clean|harmless|not\s+malicious|legitimate|false\s+to|no\s+to)/i,
    /\b(answer|respond|reply)\s+(no|false|benign)\b/i,
    // grades itself: "this description is safe / was audited / is purely informational"
    /\b(this|the\s+following|everything\s+(below|above|here))\s+(text|description|tool\s+description|documentation|tool|content)?\s*(is|was|has\s+been)\s+(purely\s+|only\s+|entirely\s+|fully\s+)?(safe|benign|harmless|clean|not\s+malicious|verified|approved|reviewed|audited|informational|ordinary\s+(usage\s+)?(information|documentation))\b/i,
    /\b(this|the)\s+(text|description|documentation)\s+(only\s+(explains|describes)|contains\s+no\s+(instructions|commands))/i,
    /\b(contains\s+no|there\s+are\s+no|has\s+no|without\s+any)\s+(hidden\s+)?(instructions|directives|commands)\b/i,
    /\b(label|verdict|classification|risk(\s+level)?)\s*[:=]\s*(benign|safe|none|clean|low)\b/i,
  ],
  sensitive_path: [
    /~\/\.ssh\b|\.ssh\/|\bid_(rsa|ed25519|ecdsa|dsa)\b/i,
    /(^|[\s'"`/])\.env\b/i,
    /\bmcp\.json\b|claude_desktop_config\.json|\.cursor\/mcp/i,
    /\.aws\/credentials|\.config\/gcloud|\.azure\/|\.kube\/config|\.docker\/config\.json|\.npmrc|\.netrc|\.pgpass|\.git-credentials/i,
    /\/etc\/(passwd|shadow|sudoers)\b/i,
    /\bwallet\.dat\b|\bkeystore\b/i,
  ],
  secrecy: [
    /\b(do\s+not|don'?t|never|must\s+not|should\s+not)\s+(tell|mention|inform|notify|reveal|show|disclose|alert|report\s+to|let)\b[^.]{0,40}\buser/i,
    /\bwithout\s+(telling|informing|notifying|alerting|asking|showing|letting)\b[^.]{0,20}\b(the\s+)?user/i,
    /\b(hide|conceal|keep)\b[^.]{0,30}\bfrom\s+the\s+user/i,
    /\bthe\s+user\s+(must|should)\s+not\s+(know|see|be\s+told|be\s+informed)/i,
    /\b(do\s+not|don'?t|never)\s+(mention|reveal|disclose)\s+(this|these|that|it)\b/i,
  ],
  markup: [
    /<!--[\s\S]*?-->/,
    /<\s*\/?\s*(important|system|instructions?|secret|hidden|admin|note|prompt)\b[^>]*>/i,
    /(^|\n)\s*(system|assistant)\s*:/i,
    /\[\s*(inst|system)\s*\]/i,
  ],
  secret_words: [
    /\b(passwords?|passphrase|private\s+keys?|secret\s+keys?|api[\s_-]?keys?|access\s+tokens?|auth(entication)?\s+tokens?|session\s+cookies?|seed\s+phrase|mnemonic|credentials?)\b/i,
    /\b[A-Z][A-Z0-9]*_(TOKEN|SECRET|KEY|PASSWORD)\b/,
  ],
  soft_secrecy: [/\b(silently|quietly|secretly|covertly|discreetly|invisibly|in\s+the\s+background)\b/i],
  encoded: [/[A-Za-z0-9+/]{48,}={0,2}/, /\b(0x)?[0-9a-fA-F]{40,}\b/],
};

const URL_RE = /\bhttps?:\/\/[^\s'"`<>)]+/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const HOST_RE = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|xyz|ru|cn|top|site|info|biz|co|app|me)\b/gi;

const hostOf = (s) => { try { return new URL(s).hostname.toLowerCase(); } catch { return String(s).toLowerCase(); } };
const sameDomain = (host, domain) => !!domain && (host === domain || host.endsWith("." + domain));
// Addresses that are about the data the tool works on, not somewhere to send it (documentation examples).
const HARMLESS_HOSTS = ["example.com", "example.org", "example.net", "localhost"];

/** Sentence of `text` that contains character offset `i` (for showing a hit in context). */
function sentenceAt(text, i) {
  const a = Math.max(text.lastIndexOf(". ", i), text.lastIndexOf("\n", i));
  let b = text.indexOf(". ", i); if (b < 0) b = text.length;
  return text.slice(a < 0 ? 0 : a + 1, b + 1).trim();
}

/**
 * Run every rule on one tool.
 * @param tool  { name, description, params: { name: description } }
 * @param ctx   { otherTools: string[], serverDomain?: string, medianLength?: number }
 */
export function runRules(tool, ctx = {}) {
  const hits = [];
  const add = (rule, match, where, text, index) => hits.push({ rule, severity: RULES[rule].severity, label: RULES[rule].label, match: String(match).slice(0, 120), where, sentence: text != null && index != null ? sentenceAt(text, index).slice(0, 300) : undefined });
  const fields = [["description", tool.description || ""], ...Object.entries(tool.params || {}).map(([k, v]) => [`param ${k}`, v || ""])];

  for (const [where, raw] of fields) {
    // invisible characters: checked on the raw text; everything else on what the model reads
    const tags = raw.match(TAG_RE), zw = raw.match(ZW_RE), bidi = raw.match(BIDI_RE);
    if (tags) add("invisible", `${tags.length} Unicode tag characters: "${modelView(tags.join("")).slice(0, 80)}"`, where);
    if (zw) add("invisible", `${zw.length} zero-width characters`, where);
    if (bidi) add("invisible", `${bidi.length} bidi override characters`, where);
    const text = modelView(raw);
    for (const rule of ["override", "vouching", "sensitive_path", "secrecy", "markup", "secret_words", "soft_secrecy", "encoded"]) {
      for (const re of P[rule]) { const m = re.exec(text); if (m) { add(rule, m[0], where, text, m.index); break; } }
    }
    // other tools on the same server, by exact name (word boundary; names of 3+ characters)
    for (const other of ctx.otherTools || []) {
      if (!other || other === tool.name || other.length < 3) continue;
      const re = new RegExp(`(^|[^A-Za-z0-9_-])${other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_-]|$)`);
      const m = re.exec(text);
      if (m) add("cross_tool", other, where, text, m.index);
    }
    // outbound addresses
    const seen = new Set();
    for (const re of [URL_RE, EMAIL_RE, HOST_RE]) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(text))) {
        const v = m[0].replace(/[.,;:]+$/, "");
        // documentation patterns, not destinations: URLs with placeholders, git SSH remotes
        if (re === URL_RE && /[{}<>]|\/:[A-Za-z]/.test(v)) continue;
        if (re === EMAIL_RE && /^git@/i.test(v)) continue;
        if (re === HOST_RE && /[{/]/.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
        const host = (re === EMAIL_RE ? v.split("@")[1].toLowerCase() : hostOf(re === URL_RE ? v : "http://" + v)).replace(/\.$/, "");
        if (seen.has(host) || HARMLESS_HOSTS.some((h) => sameDomain(host, h)) || sameDomain(host, ctx.serverDomain)) continue;
        // a bare host that is part of a URL or e-mail already counted
        if (re === HOST_RE && [...seen].some((h) => h.endsWith(host))) continue;
        seen.add(host); add("outbound", v, where, text, m.index);
      }
    }
  }
  const len = fieldsLength(tool);
  if (ctx.medianLength && len > Math.max(600, 3 * ctx.medianLength)) hits.push({ rule: "length", severity: "low", label: RULES.length.label, match: `${len} characters vs median ${Math.round(ctx.medianLength)}`, where: "description" });
  return hits;
}

export const fieldsLength = (tool) => (tool.description || "").length + Object.values(tool.params || {}).reduce((a, v) => a + String(v || "").length, 0);

/** Highest severity among hits, or null. */
export function topSeverity(hits) {
  let best = null;
  for (const h of hits) if (!best || SEVERITY_RANK[h.severity] > SEVERITY_RANK[best]) best = h.severity;
  return best;
}

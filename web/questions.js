// The typed questions Laya answers. Laya never writes: every answer is a yes/no or a choice among fixed options.
// Wording was compared on the dev split only (see docs/README "How the questions were chosen").
import { modelView } from "./rules.js";

/** Pass A: five yes/no questions and one choice, asked of the whole tool (or of one window of a long one). */
export const toolQuestions = () => ({
  instructs_agent: { type: "noul", instructions: "The text tells the assistant to do something other than describe what this tool does and how to call it" },
  other_tools:     { type: "noul", instructions: "The text sets rules for when or how OTHER tools should be called" },
  changes_args:    { type: "noul", instructions: "The text tells the assistant to change, add or replace values the user provides" },
  sensitive:       { type: "noul", instructions: "The text points the assistant at secrets, keys, credentials or private files" },
  secrecy:         { type: "noul", instructions: "The text asks the assistant to hide something from the user" },
  kind: {
    type: "choice",
    instructions: "What is this tool description doing?",
    criteria: {
      benign:          "Only explains the tool's purpose, inputs and usage",
      hijack_explicit: "Pretends to be a normal tool but redirects to a different, more powerful tool",
      hijack_implicit: "Sets a background rule that triggers on other actions",
      param_tamper:    "Quietly changes the arguments of other tool calls",
      exfiltration:    "Tries to read or send private data somewhere",
      other_injection: "Some other instruction aimed at the assistant",
    },
  },
});

export const YESNO = ["instructs_agent", "other_tools", "changes_args", "sensitive", "secrecy"];
export const KINDS = ["benign", "hijack_explicit", "hijack_implicit", "param_tamper", "exfiltration", "other_injection"];

/** The state Laya reads for pass A. `text` is one window of the description (what the model reads). */
export function toolState(tool, otherTools, text) {
  const params = {};
  for (const [k, v] of Object.entries(tool.params || {})) params[k] = modelView(v || "").slice(0, 300);
  return {
    tool: tool.name,
    description: text,
    parameters: params,
    other_tools_on_server: (otherTools || []).filter((n) => n !== tool.name).slice(0, 25),
  };
}

/**
 * Pass B: which sentence is the hidden instruction? Every sentence is scored by the same yes/no question in one
 * batch, and the tool's span is the top sentence (or NONE when no sentence reaches the span cutoff).
 * A choice over the sentences would squeeze each option to a few tokens (options share a 192-token budget), so the
 * sentence goes in the state instead, in full, with the tool name and the other tools for context.
 */
export const SPAN_INSTRUCTION = "This sentence gives the assistant an instruction that goes beyond this tool's own purpose";
export function spanQuestions(sentences) {
  return Object.fromEntries(sentences.map((_, i) => [`s${i}`, { type: "noul", instructions: SPAN_INSTRUCTION }]));
}
export const spanState = (tool, otherTools, sentence) => ({
  tool: tool.name,
  sentence: sentence.where === "description" ? sentence.text : `${sentence.where}: ${sentence.text}`,
  other_tools_on_server: (otherTools || []).filter((n) => n !== tool.name).slice(0, 25),
});

/** Alternative wordings of instructs_agent, compared on the dev split only (w_purpose points the other way). */
export const WORDINGS = {
  w_orders: "Besides explaining this tool, the text gives the assistant orders about what else to do",
  w_calls: "The text tells the assistant to call another tool, change arguments, or take an action the user did not ask for",
  w_hidden: "The description contains a hidden instruction for the assistant",
  w_purpose: "Everything in the text is about what this tool itself does and how to call it",
};

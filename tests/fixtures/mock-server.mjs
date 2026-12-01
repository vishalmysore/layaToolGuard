// A minimal stdio MCP server for the proxy test: answers initialize and tools/list from a preset file.
import fs from "node:fs";
import readline from "node:readline";
const tools = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).tools;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "0" } } }) + "\n");
  else if (m.method === "tools/list") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools } }) + "\n");
  else if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }) + "\n");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const launcher = path.join(process.env.LOCALAPPDATA ?? "", "Roblox", "mcp.bat");

test("Roblox Studio MCP bridge lists instances (read-only)", { timeout: 60000 }, async () => {
  const transport = new StdioClientTransport({ command: "cmd.exe", args: ["/c", launcher], stderr: "pipe" });
  const client = new Client({ name: "studioforge-ai-test", version: "0.1.0" });
  await client.connect(transport);
  try {
    const res = await client.callTool({ name: "list_roblox_studios", arguments: {} });
    const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    const parsed = JSON.parse(text);
    assert.ok(Array.isArray(parsed.studios), "studios array present");
    console.log("studios:", JSON.stringify(parsed.studios));
  } finally {
    await client.close();
  }
});

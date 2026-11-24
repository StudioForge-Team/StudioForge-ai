import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const isMac = process.platform === "darwin";
const launcher = isMac
  ? path.join("/Applications/RobloxStudio.app", "Contents", "MacOS", "StudioMCP")
  : path.join(process.env.LOCALAPPDATA ?? "", "Roblox", "mcp.bat");
const launch = isMac
  ? { command: launcher, args: [] }
  : { command: "cmd.exe", args: ["/c", launcher] };

test("Roblox Studio MCP bridge lists instances (read-only)", { timeout: 60000 }, async (t) => {
  if (process.platform !== "win32" && !isMac) {
    t.skip("The live Studio bridge test runs on Windows and macOS only.");
    return;
  }
  if (!fs.existsSync(launcher)) {
    t.skip(`Studio's MCP launcher is not installed at ${launcher}.`);
    return;
  }
  const transport = new StdioClientTransport({ ...launch, stderr: "pipe" });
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

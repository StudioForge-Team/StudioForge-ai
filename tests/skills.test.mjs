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
const SKILLS = ["rbx-docs-search", "rbx-debug", "rbx-device-simulator-lua", "rbx-scene-analysis", "rbx-perf-profiling", "rbx-unit-test"];

// Live check against a real Studio. It needs a place open with the MCP server on, so a machine
// without one skips instead of failing: the protocol itself is covered by tests/studio.test.mjs
// against the fake Studio. Every assertion below still runs whenever a Studio does answer.
test("every Studio skill loads with non-empty instructions", { timeout: 120000 }, async (t) => {
  if (process.platform !== "win32" && !isMac) {
    t.skip("The live Studio skills test runs on Windows and macOS only.");
    return;
  }
  if (!fs.existsSync(launcher)) {
    t.skip(`Studio's MCP launcher is not installed at ${launcher}.`);
    return;
  }
  const transport = new StdioClientTransport({ ...launch, stderr: "pipe" });
  const client = new Client({ name: "studioforge-ai-test", version: "0.1.0" });
  try {
    await client.connect(transport);
  } catch (err) {
    t.skip(`Studio's MCP launcher did not start: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  try {
    const list = JSON.parse((await client.callTool({ name: "list_roblox_studios", arguments: {} })).content[0].text);
    if (list.studios.length === 0) {
      t.skip("No Studio window answered; open a place with its MCP server on to run this.");
      return;
    }
    const studio_id = list.studios[0].id;
    for (const skill_name of SKILLS) {
      const res = await client.callTool({ name: "skill", arguments: { skill_name, studio_id } });
      const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
      assert.equal(res.isError, false, `${skill_name} returned an error`);
      assert.ok(text.length > 500, `${skill_name} returned ${text.length} chars`);
      console.log(skill_name, text.length, "chars");
    }
  } finally {
    await client.close();
  }
});

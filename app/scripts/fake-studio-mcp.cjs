#!/usr/bin/env node
/**
 * A tiny stand-in for Roblox Studio's MCP server.
 *
 * The harness reaches it through the real RobloxBridge and SF_MCP_COMMAND. It records every call
 * in FAKE_STUDIO_LOG and rejects a write that still contains a known weak-model mistake, so the
 * proof fails if the app forwards broken Luau instead of repairing or refusing it.
 */
const fs = require("node:fs");
const path = require("node:path");
const { preflightLuau, studioWriteContext } = require(path.join(__dirname, "..", "dist-electron", "luauPreflight.js"));

// The bridge gives the child a small environment, so the harness also passes the log path
// as an argument. The env var still works when the server is started by hand.
const LOG = process.env.FAKE_STUDIO_LOG || process.argv[2] || "";
// `--wait-file <path>` makes the fake behave like Studio before its plugin attaches: the bridge
// answers, but no window is listed until the file exists. A test uses it to prove the bridge stays
// up and connects on its own once Studio appears.
const waitIndex = process.argv.indexOf("--wait-file");
const WAIT_FILE = waitIndex !== -1 ? process.argv[waitIndex + 1] || "" : "";

// The same Luau parser the app uses is a second syntax gate here. Lua 5.1 is not enough: a valid
// Luau script may use `player: Player`, `local x: number` or `+=`, and the fake Studio must
// accept those exactly as Roblox does. This is not an independent compiler.
let luau = null;
try {
  luau = require("luau-parser");
} catch {
  luau = null;
}
const STUDIO_ID = "fake-studio";

function log(entry) {
  if (LOG) fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

const BAD = [
  [/(^|[^\w.:])wait\s*\(/, "bare wait("],
  [/(^|[^\w.:])spawn\s*\(/, "bare spawn("],
  [/(^|[^\w.:])delay\s*\(/, "bare delay("],
  [/game\.Workspace\b/, "game.Workspace"],
  [/:\s*connect\s*\(/, ":connect("],
  [/\.Position\s*=\s*CFrame\./, "CFrame assigned to Position"],
  [/```/, "markdown fence"],
];

// A simple lexer so a comment or string that mentions Players.LocalPlayer is not mistaken for
// real server-illegal code. The app's preflight has its own, stricter masker.
function mask(code) {
  let out = "";
  let index = 0;
  while (index < code.length) {
    const character = code[index];
    if (character === '"' || character === "'" || character === "`") {
      const quote = character;
      out += character;
      index += 1;
      while (index < code.length) {
        const next = code[index];
        if (next === "\\") {
          out += "  ";
          index += 2;
          continue;
        }
        out += next === quote ? next : " ";
        index += 1;
        if (next === quote) break;
      }
      continue;
    }
    if (character === "-" && code[index + 1] === "-") {
      const long = /^--\[(=*)\[/.exec(code.slice(index));
      if (long) {
        const close = `]${long[1]}]`;
        const end = code.indexOf(close, index + long[0].length);
        const stop = end === -1 ? code.length : end + close.length;
        out += " ".repeat(stop - index);
        index = stop;
        continue;
      }
      const end = code.indexOf("\n", index);
      const stop = end === -1 ? code.length : end;
      out += " ".repeat(stop - index);
      index = stop;
      continue;
    }
    if (character === "[") {
      const long = /^\[(=*)\[/.exec(code.slice(index));
      if (long) {
        const close = `]${long[1]}]`;
        const end = code.indexOf(close, index + long[0].length);
        const stop = end === -1 ? code.length : end + close.length;
        out += " ".repeat(stop - index);
        index = stop;
        continue;
      }
    }
    out += character;
    index += 1;
  }
  return out;
}

function luaSyntaxError(code) {
  if (!luau) {
    process.stderr.write("[fake-studio] luau-parser is unavailable; the syntax gate is skipped.\n");
    return null;
  }
  try {
    luau.parse(code);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function verifyLuau(code, context, fullScript) {
  const masked = mask(code);
  for (const [pattern, label] of BAD) {
    if (pattern.test(masked)) return `${label} reached Studio unrepaired`;
  }
  if ((context === "Edit" || context === "Server" || context === "Script") && /\bPlayers\s*\.\s*LocalPlayer\b/.test(masked)) {
    return "Players.LocalPlayer reached server or Edit code";
  }
  if (context === "Client" && /GetService\(\s*["'](?:DataStoreService|MemoryStoreService|MessagingService)["']\s*\)/.test(masked)) {
    return "a server-only service reached a LocalScript";
  }
  const check = preflightLuau(code, context);
  if (check.fixes.length > 0) return `the app did not apply its own repairs: ${check.fixes.join("; ")}`;
  if (fullScript && check.errors.length > 0) return check.errors[0];
  if (fullScript) {
    const syntax = luaSyntaxError(code);
    if (syntax) return `Luau syntax error reached Studio: ${syntax}`;
  }
  return null;
}

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] };
}

function ok(value = "ok") {
  return { ...text(value), structuredContent: { success: true } };
}

function fail(reason) {
  return { ...text(reason), isError: true, structuredContent: { success: false, error: reason } };
}

const tools = [
  {
    name: "list_roblox_studios",
    description: "List open Studio windows.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_studio_state",
    description: "Return the current datamodel modes.",
    inputSchema: { type: "object", properties: { studio_id: { type: "string" } } },
  },
  {
    name: "execute_luau",
    description: "Run Luau in a datamodel.",
    inputSchema: {
      type: "object",
      properties: { code: { type: "string" }, datamodel_type: { type: "string", enum: ["Edit", "Client", "Server"] }, studio_id: { type: "string" } },
      required: ["code", "datamodel_type", "studio_id"],
    },
  },
  {
    name: "multi_edit",
    description: "Apply edits to one script.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
        datamodel_type: { type: "string", enum: ["Edit"] },
        className: { type: "string" },
        edits: { type: "array", items: { type: "object" } },
        studio_id: { type: "string" },
      },
      required: ["file_path", "datamodel_type", "edits", "studio_id"],
    },
  },
  {
    name: "script_read",
    description: "Read a script.",
    inputSchema: { type: "object", properties: { target_file: { type: "string" }, studio_id: { type: "string" } } },
  },
  {
    name: "get_console_output",
    description: "Read Studio output.",
    inputSchema: { type: "object", properties: { studio_id: { type: "string" } } },
  },
];

function callTool(name, args) {

  if (name === "list_roblox_studios") {
    const list = WAIT_FILE && !fs.existsSync(WAIT_FILE) ? [] : [{ id: STUDIO_ID, name: "Harness Place" }];
    log({ kind: "list", count: list.length });
    return text({ studios: list });
  }
  if (name === "get_studio_state") {
    return text({ datamodel_types: ["Edit"], play: false });
  }
  if (name === "script_read") {
    return text("1→-- script body is not needed by this harness");
  }
  if (name === "get_console_output") {
    return text("no output");
  }

  if (name === "execute_luau") {
    const code = typeof args.code === "string" ? args.code : "";
    const mode = args.datamodel_type;
    if (!["Edit", "Client", "Server"].includes(mode)) {
      return fail("execute_luau reached Studio without a valid datamodel_type");
    }
    const reason = code ? verifyLuau(code, studioWriteContext("execute_luau", args), true) : "execute_luau reached Studio without code";
    log({ kind: "call", tool: name, args, accepted: !reason, reason: reason || undefined });
    return reason ? fail(reason) : ok();
  }

  if (name === "multi_edit") {
    const filePath = typeof args.file_path === "string" ? args.file_path : "";
    const edits = Array.isArray(args.edits) ? args.edits : [];
    if (args.datamodel_type !== "Edit") {
      return fail("multi_edit reached Studio without datamodel_type Edit");
    }
    if (!filePath) return fail("multi_edit reached Studio without file_path");
    if (edits.length === 0) return fail("multi_edit reached Studio without edits");
    const context = studioWriteContext("multi_edit", args);
    const fullScript = edits.length === 1 && edits[0] && edits[0].old_string === "";
    for (const edit of edits) {
      if (!edit || typeof edit.old_string !== "string" || typeof edit.new_string !== "string") {
        return fail("multi_edit received an edit without old_string and new_string strings");
      }
      const reason = verifyLuau(edit.new_string, context, fullScript);
      if (reason) {
        log({ kind: "call", tool: name, args, accepted: false, reason });
        return fail(reason);
      }
    }
    log({ kind: "call", tool: name, args, accepted: true });
    return ok({ success: true, edits: edits.length });
  }

  log({ kind: "call", tool: name, args, accepted: false, reason: "unknown tool" });
  return fail(`the fake Studio does not implement ${name}`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleMessage(message) {
  if (!message || typeof message !== "object") return;
  const id = message.id;
  if (message.method === "initialize") {
    const requested = message.params && typeof message.params.protocolVersion === "string" ? message.params.protocolVersion : "2025-06-18";
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: requested,
          capabilities: { tools: {} },
          serverInfo: { name: "studioforge-fake-studio", version: "1.0.0" },
        },
      });
    }
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "ping") {
    if (id !== undefined) send({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  if (message.method === "tools/list") {
    if (id !== undefined) send({ jsonrpc: "2.0", id, result: { tools } });
    return;
  }
  if (message.method === "tools/call") {
    if (id === undefined) return;
    const params = message.params && typeof message.params === "object" ? message.params : {};
    const name = typeof params.name === "string" ? params.name : "";
    const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    try {
      send({ jsonrpc: "2.0", id, result: callTool(name, args) });
    } catch (error) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
    }
    return;
  }
  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(message.method)}` } });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, index).replace(/\r$/, "");
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    try {
      handleMessage(message);
    } catch (error) {
      if (LOG) fs.appendFileSync(LOG, `${JSON.stringify({ kind: "server-error", message: String(error) })}\n`);
      process.exit(1);
    }
  }
});

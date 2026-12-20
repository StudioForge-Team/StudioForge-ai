const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { McpStdioClient } = require("../dist-electron/mcpStdioClient.js");

const SERVER_SOURCE = String.raw`
const fs = require("node:fs");
const logFile = process.argv[2];
let buffer = "";
let pendingPing = null;
let pendingList = null;

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function log(entry) {
  if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + "\n");
}

function handle(message) {
  if (message.id !== undefined && message.method === undefined) {
    log({ kind: "response", id: message.id, result: message.result, error: message.error });
    if (pendingPing !== null && message.id === pendingPing) {
      const reply = pendingList;
      pendingPing = null;
      pendingList = null;
      send(reply);
    }
    return;
  }
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "test-mcp", version: "1.0.0" },
      },
    });
    return;
  }
  if (message.method === "notifications/initialized") {
    log({ kind: "initialized" });
    return;
  }
  if (message.method === "notifications/cancelled") {
    log({ kind: "cancelled", params: message.params });
    return;
  }
  if (message.method === "tools/list") {
    pendingList = {
      jsonrpc: "2.0",
      id: message.id,
      result: { tools: [{ name: "echo", description: "Echo args.", inputSchema: { type: "object", properties: {} } }] },
    };
    pendingPing = "server-ping-1";
    send({ jsonrpc: "2.0", id: pendingPing, method: "ping" });
    return;
  }
  if (message.method === "tools/call") {
    const name = message.params && message.params.name;
    if (name === "echo") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: JSON.stringify(message.params.arguments || {}) }] },
      });
      return;
    }
    if (name === "fail") {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "bad tool" } });
      return;
    }
    if (name === "slow") {
      log({ kind: "slow", id: message.id });
      return;
    }
    if (name === "crash") {
      log({ kind: "crash", id: message.id });
      process.exit(3);
    }
  }
  if (message.id !== undefined) {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  }
}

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
    handle(message);
  }
});
`;

function makeServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mcp-client-"));
  const serverPath = path.join(dir, "server.cjs");
  const logPath = path.join(dir, "log.jsonl");
  fs.writeFileSync(serverPath, SERVER_SOURCE);
  fs.writeFileSync(logPath, "");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { serverPath, logPath };
}

function readLog(logPath) {
  return fs
    .readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitForLog(logPath, kind) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const entry = readLog(logPath).find((item) => item.kind === kind);
    if (entry) return entry;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no ${kind} entry in the fake server log`);
}

test("MCP client initializes, answers a server ping, lists and calls tools", async (t) => {
  const { serverPath, logPath } = makeServer(t);
  const client = new McpStdioClient({ command: process.execPath, args: [serverPath, logPath] });
  t.after(() => client.close());
  await client.connect();

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["echo"]);
  const result = await client.callTool({ name: "echo", arguments: { code: "print(1)" } });
  assert.equal(result.content[0].text, JSON.stringify({ code: "print(1)" }));

  const log = readLog(logPath);
  assert.ok(log.some((entry) => entry.kind === "initialized"), "client sends notifications/initialized");
  const ping = log.find((entry) => entry.kind === "response" && entry.id === "server-ping-1");
  assert.deepEqual(ping.result, {}, "client answers a server ping");
});

test("MCP client rejects a JSON-RPC error with the server message", async (t) => {
  const { serverPath, logPath } = makeServer(t);
  const client = new McpStdioClient({ command: process.execPath, args: [serverPath, logPath] });
  t.after(() => client.close());
  await client.connect();
  await assert.rejects(client.callTool({ name: "fail" }), /MCP error -32602: bad tool/);
});

test("MCP client sends a cancellation notification when the signal aborts", async (t) => {
  const { serverPath, logPath } = makeServer(t);
  const client = new McpStdioClient({ command: process.execPath, args: [serverPath, logPath] });
  t.after(() => client.close());
  await client.connect();
  const controller = new AbortController();
  const pending = client.callTool({ name: "slow" }, { signal: controller.signal });
  await waitForLog(logPath, "slow");
  controller.abort("stop now");
  await assert.rejects(pending, /MCP error -32001: stop now/);
  const cancelled = await waitForLog(logPath, "cancelled");
  assert.equal(cancelled.params.reason, "stop now");
  assert.equal(typeof cancelled.params.requestId, "number");
});

test("MCP client times out a slow call and cancels it", async (t) => {
  const { serverPath, logPath } = makeServer(t);
  const client = new McpStdioClient({ command: process.execPath, args: [serverPath, logPath] });
  t.after(() => client.close());
  await client.connect();
  await assert.rejects(client.callTool({ name: "slow" }, { timeoutMs: 150 }), /MCP error -32001: Request timed out/);
  const cancelled = await waitForLog(logPath, "cancelled");
  assert.equal(cancelled.params.reason, "McpError: MCP error -32001: Request timed out");
});

test("MCP client rejects pending calls and reports onclose when the server exits", async (t) => {
  const { serverPath, logPath } = makeServer(t);
  const client = new McpStdioClient({ command: process.execPath, args: [serverPath, logPath] });
  let closed = 0;
  client.onclose = () => {
    closed += 1;
  };
  t.after(() => client.close());
  await client.connect();
  await assert.rejects(client.callTool({ name: "crash" }), /MCP error -32000: Connection closed/);
  for (let attempt = 0; attempt < 100 && closed === 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(closed, 1);
  await assert.rejects(client.listTools(), /Not connected/);
});

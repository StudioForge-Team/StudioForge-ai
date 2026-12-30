const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { RobloxBridge, studioLaunchFromEnv } = require("../dist-electron/roblox.js");
const { explainError } = require("../dist-electron/errorCause.js");

const fake = path.join(__dirname, "..", "scripts", "fake-studio-mcp.cjs");

function setup(t, extraArgs = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-bridge-"));
  const logPath = path.join(dir, "calls.log");
  const waitFile = path.join(dir, "studio-open");
  const args = `${fake} ${logPath} --wait-file ${waitFile}${extraArgs ? ` ${extraArgs}` : ""}`;
  const bridge = new RobloxBridge(studioLaunchFromEnv({ SF_MCP_COMMAND: process.execPath, SF_MCP_ARGS: args }));
  t.after(async () => {
    await bridge.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, logPath, waitFile, bridge };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, ms = 9000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await sleep(80);
  }
  return null;
}

test("the bridge stays up while Studio has not attached and connects when it appears", async (t) => {
  const { bridge, waitFile } = setup(t);
  const stages = [];
  bridge.onChange((s) => stages.push(`${s.status}:${s.stage ?? ""}`));

  const first = await bridge.connect();
  assert.equal(first.status, "connecting");
  assert.equal(first.stage, "wait");
  assert.match(first.step, /Waiting for Roblox Studio/);

  // Two polls pass with no window, yet the same bridge stays in the wait stage and keeps polling.
  await sleep(3600);
  const waiting = bridge.getState();
  assert.equal(waiting.status, "connecting", "an empty list must not close the bridge");
  assert.equal(waiting.stage, "wait");
  assert.ok(stages.filter((s) => s === "connecting:bridge").length === 1, "the bridge starts once");

  // Studio opens its place: the next poll connects without another connect() call.
  fs.writeFileSync(waitFile, "open");
  const connected = await until(() => (bridge.getState().status === "connected" ? bridge.getState() : null), 7000);
  assert.ok(connected, "the bridge connects on its own once Studio answers");
  assert.equal(connected.instances.length, 1);
  assert.equal(connected.activeId, "fake-studio");
});

test("disconnect stops the wait loop and a deliberate close does not look like a lost connection", async (t) => {
  const { bridge } = setup(t);
  await bridge.connect();
  await bridge.disconnect();
  assert.equal(bridge.getState().status, "idle");
  const states = [];
  bridge.onChange((s) => states.push(s));
  await sleep(1400);
  assert.equal(bridge.getState().status, "idle", "no poll or reconnect runs after disconnect");
  assert.deepEqual(states, []);
});

test("two Connect clicks share one bridge start", async (t) => {
  const { bridge } = setup(t);
  const stages = [];
  bridge.onChange((s) => stages.push(`${s.status}:${s.stage ?? ""}`));
  const [a, b] = await Promise.all([bridge.connect(), bridge.connect()]);
  assert.equal(a, b);
  assert.equal(bridge.getState().stage, "wait");
  assert.equal(stages.filter((s) => s === "connecting:bridge").length, 1);
});

test("a disconnect during a start leaves the bridge idle", async (t) => {
  const { bridge } = setup(t);
  const pending = bridge.connect();
  const stopped = bridge.disconnect();
  const [state] = await Promise.all([pending, stopped]);
  assert.equal(state.status, "idle");
  await sleep(300);
  assert.equal(bridge.getState().status, "idle");
});

test("Studio errors point at Studio and offer the Connect Studio action", () => {
  for (const line of [
    "Studio is not connected.",
    "No Studio instance selected.",
    "Error invoking remote method 'chat:send': Error: Studio is not connected.",
  ]) {
    const cause = explainError(line);
    assert.equal(cause.source, "studio", line);
    assert.equal(cause.connectStudio, true, line);
    assert.match(cause.next, /connect Studio/i, line);
  }
  // A changed Studio window is a Studio error too, but reconnecting does not fix it.
  const changed = explainError("The selected window changed while working on Lava Cavern. The task was stopped to protect your place; check the selected window and retry.");
  assert.equal(changed.source, "studio");
  assert.equal(changed.connectStudio, undefined);
});

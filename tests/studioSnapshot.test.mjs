import { test } from "node:test";
import assert from "node:assert/strict";
import { formatStudioState, StudioSnapshotCache } from "../dist-electron/studioSnapshot.js";
import { RobloxBridge } from "../dist-electron/roblox.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const instances = [
  { id: "a", name: "My Game", placeId: "111" },
  { id: "b", name: "Scratch Place" },
];

test("the active window, its place id, play state and modes are reported", () => {
  const line = formatStudioState(instances, "a", JSON.stringify({ playState: "Editing", datamodelTypes: ["Edit", "Server", "Client"] }));
  assert.equal(line, "My Game (place 111) · Editing · modes Edit, Server, Client");
});

test("a local place is named as unpublished instead of showing a fake id", () => {
  const line = formatStudioState(instances, "b", JSON.stringify({ playState: "Running" }));
  assert.equal(line, "Scratch Place (local place, not published) · Running");
});

test("a window that is not the active one is only used when the active id is unknown", () => {
  assert.match(formatStudioState(instances, "missing", "{}"), /^My Game/);
});

test("unreadable Studio replies still produce the place name", () => {
  const line = formatStudioState(instances, "a", "Loading place…");
  assert.equal(line, "My Game (place 111)");
});

test("unknown fields are omitted rather than guessed", () => {
  const line = formatStudioState(instances, "a", JSON.stringify({ datamodelTypes: [1, null, "Edit"] }));
  assert.equal(line, "My Game (place 111) · modes Edit");
});

test("snapshots follow the captured window and stay valid across a reconnect to it", { timeout: 30000 }, async () => {
  const fakeServer = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-studio.mjs");
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  const cache = new StudioSnapshotCache();
  try {
    assert.equal((await bridge.connect()).status, "connected");
    const first = bridge.captureTarget();
    assert.match(await cache.get(bridge, first), /place 111/);
    bridge.setActive("studio-b");
    assert.equal(await cache.get(bridge, first), "");
    const second = bridge.captureTarget();
    assert.match(await cache.get(bridge, second), /local place/);
    await bridge.disconnect();
    assert.equal((await bridge.connect()).status, "connected");
    // Reconnecting to the same window is the same place. The cache keys on the connection stamp,
    // so this is a fresh read of that window rather than the pre-reconnect text.
    assert.match(await cache.get(bridge, second), /local place/);
    assert.match(await cache.get(bridge, bridge.captureTarget()), /local place/);
  } finally {
    await bridge.disconnect();
  }
});

test("invalidated or switched in-flight snapshots cannot restore stale context", async () => {
  let active = "a";
  let resolveRead;
  const target = { id: "a", name: "My Game", connection: 1 };
  const bridge = {
    getState: () => ({ status: "connected", instances, activeId: active, checkedAt: 0 }),
    assertTarget: (t) => { if (t.id !== active) throw new Error("switched"); },
    callStudioTool: () => new Promise((resolve) => { resolveRead = resolve; }),
  };
  const cache = new StudioSnapshotCache();
  const old = cache.get(bridge, target);
  cache.invalidate();
  resolveRead(JSON.stringify({ playState: "Editing" }));
  assert.equal(await old, "");
  const switched = cache.get(bridge, target);
  active = "b";
  resolveRead(JSON.stringify({ playState: "Editing" }));
  assert.equal(await switched, "");
});

test("timeout falls back to the correct window and cancels the request", async () => {
  let aborted = false;
  const target = { id: "a", name: "My Game", connection: 1 };
  const bridge = {
    getState: () => ({ status: "connected", instances, activeId: "a", checkedAt: 0 }),
    assertTarget: () => {},
    callStudioTool: (_name, _args, signal, receivedTarget) => {
      assert.equal(receivedTarget, target);
      signal.addEventListener("abort", () => { aborted = true; });
      return new Promise(() => {});
    },
  };
  assert.equal(await new StudioSnapshotCache(30000, 10).get(bridge, target), "My Game (place 111)");
  assert.equal(aborted, true);
});

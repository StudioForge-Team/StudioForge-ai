import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RobloxBridge, parseStudioList } from "../dist-electron/roblox.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fakeServer = path.join(here, "fixtures", "fake-studio.mjs");

test("parseStudioList keeps the place id and handles local places", () => {
  const list = parseStudioList(
    JSON.stringify({
      studios: [
        { id: "a", name: "My Game", placeId: 123 },
        { id: "b", name: "My Game" },
        { id: "c", name: "", place_id: "456" },
      ],
    }),
  );
  assert.equal(list.length, 3);
  assert.deepEqual(list[0], { id: "a", name: "My Game", placeId: "123" });
  assert.equal(list[1].placeId, undefined);
  assert.equal(list[2].name, "Place 456");
});

test("parseStudioList splits a place id embedded in the display name", () => {
  const list = parseStudioList(
    JSON.stringify({ studios: [{ id: "x", name: "🧊 +1 speed needoh escape (placeId: 70375807118278)" }] }),
  );
  assert.deepEqual(list[0], { id: "x", name: "🧊 +1 speed needoh escape", placeId: "70375807118278" });
});

test("parseStudioList tolerates junk instead of throwing", () => {
  assert.deepEqual(parseStudioList("not json"), []);
  assert.deepEqual(parseStudioList(""), []);
  assert.deepEqual(parseStudioList(JSON.stringify({ studios: [null, 5, { name: "no id" }] })), []);
});

test("bridge connects, targets a window, refreshes and disconnects", { timeout: 30000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  const state = await bridge.connect();
  assert.equal(state.status, "connected", state.status === "error" ? state.message : "");
  assert.equal(state.instances.length, 2);
  assert.equal(state.instances[0].placeId, "111");
  assert.equal(state.instances[1].placeId, undefined);

  bridge.setActive("studio-b");
  assert.equal(bridge.getState().activeId, "studio-b");

  const text = await bridge.callStudioTool("get_studio_state", {});
  assert.match(text, /Editing/);

  const before = bridge.getState().checkedAt;
  const refreshed = await bridge.refresh();
  assert.equal(refreshed.ok, true);
  assert.ok(bridge.getState().checkedAt >= before);

  await bridge.disconnect();
  assert.equal(bridge.getState().status, "idle");
});

test("write calls reject reported, structured, and empty failures", { timeout: 30000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  try {
    assert.equal((await bridge.connect()).status, "connected");
    await assert.rejects(bridge.callStudioTool("execute_luau", { code: "ordinary-error" }), /Could not find instance/);
    await assert.rejects(bridge.callStudioTool("execute_luau", { code: "structured-error" }), /Execution failed/);
    await assert.rejects(bridge.callStudioTool("execute_luau", { code: "structured-error-without-message" }), /success.:false/);
    await assert.rejects(bridge.callStudioTool("execute_luau", { code: "empty-result" }), /returned no confirmation/);
    assert.equal(await bridge.callStudioTool("execute_luau", { code: "success" }), "Created ReplicatedStorage.Remote.InitData");
  } finally {
    await bridge.disconnect();
  }
});

test("bridge generates a hosted textured mesh in the selected Studio place", { timeout: 30000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  try {
    assert.equal((await bridge.connect()).status, "connected");
    const target = bridge.captureTarget();
    assert.ok(target);
    const result = await bridge.callStudioToolRich("generate_mesh", {
      textPrompt: "a silver low-poly dragon",
      segmentation: "auto",
      maxTriangles: 10000,
    }, undefined, target);
    assert.match(result.text, /Generated textured mesh in Workspace/);
    await assert.rejects(bridge.callStudioTool("generate_mesh", { textPrompt: "mesh-error" }, undefined, target), /Mesh generation failed/);
    await assert.rejects(bridge.callStudioTool("generate_mesh", { textPrompt: "mesh-empty" }, undefined, target), /returned no confirmation/);
  } finally {
    await bridge.disconnect();
  }
});

test("a turn cannot follow a selection change, and survives a reconnect to the same window", { timeout: 30000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  try {
    assert.equal((await bridge.connect()).status, "connected");
    const target = bridge.captureTarget();
    assert.ok(target);
    const first = JSON.parse(await bridge.callStudioTool("get_studio_state", { studio_id: "studio-b" }, undefined, target));
    assert.equal(first.studioId, "studio-a", "model arguments cannot override the bound window");

    bridge.setActive("studio-b");
    await assert.rejects(bridge.callStudioTool("get_studio_state", {}, undefined, target), /selected window changed/);
    const other = bridge.captureTarget();
    assert.equal(other.id, "studio-b");
    assert.equal(JSON.parse(await bridge.callStudioTool("get_studio_state", {}, undefined, other)).studioId, "studio-b");

    await bridge.disconnect();
    assert.equal((await bridge.connect()).status, "connected");
    // The bridge reconnected and still reports the same window, so it is the same place: the
    // target stays valid. Moving to another window is the case that must stop the turn.
    assert.equal(JSON.parse(await bridge.callStudioTool("get_studio_state", {}, undefined, other)).studioId, "studio-b");
    const next = bridge.captureTarget();
    assert.equal(next.id, "studio-b");
    assert.equal(JSON.parse(await bridge.callStudioTool("get_studio_state", {}, undefined, next)).studioId, "studio-b");
  } finally {
    await bridge.disconnect();
  }
});

test("a status check that collides with a running tool does not end the turn", { timeout: 30000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  try {
    assert.equal((await bridge.connect()).status, "connected");
    const target = bridge.captureTarget();
    assert.ok(target);
    // Arm two failed window lists: exactly what the panel's 20-second poll hits while Studio is
    // still busy with a long tool call.
    await bridge.callStudioTool("execute_luau", { code: "busy-list" });
    const polled = await bridge.refresh();
    assert.equal(polled.ok, false);
    assert.equal(bridge.getState().status, "connected", "a failed status check must not drop the session");
    bridge.assertTarget(target);
    // The next check answers again, and the same turn keeps its window.
    assert.equal((await bridge.refresh()).ok, true);
    assert.equal(JSON.parse(await bridge.callStudioTool("get_studio_state", {}, undefined, target)).studioId, "studio-a");
  } finally {
    await bridge.disconnect();
  }
});

test("switching away and back permanently invalidates the original turn", { timeout: 30000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: [fakeServer] });
  try {
    assert.equal((await bridge.connect()).status, "connected");
    const first = bridge.captureTarget();
    bridge.setActive("studio-a");
    bridge.assertTarget(first);
    bridge.setActive("studio-b");
    bridge.setActive("studio-a");
    assert.throws(() => bridge.assertTarget(first), /selected window changed/);
    await assert.rejects(bridge.callStudioTool("get_studio_state", {}, undefined, first), /selected window changed/);
    const next = bridge.captureTarget();
    assert.notEqual(next.selection, first.selection);
    assert.equal(JSON.parse(await bridge.callStudioTool("get_studio_state", {}, undefined, next)).studioId, "studio-a");
  } finally {
    await bridge.disconnect();
  }
});

test("bridge reports a launcher failure and leaves no client behind", { timeout: 20000 }, async () => {
  const bridge = new RobloxBridge({ command: process.execPath, args: ["-e", "process.exit(3)"] });
  const state = await bridge.connect();
  assert.equal(state.status, "error");
  assert.ok(["mcp-disabled", "studio-closed"].includes(state.code), state.code);
  const diag = await bridge.diagnose();
  const bridgeStep = diag.find((s) => s.name === "Bridge running");
  assert.ok(bridgeStep);
  assert.equal(bridgeStep.ok, false);
});

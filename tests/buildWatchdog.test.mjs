import { test } from "node:test";
import assert from "node:assert/strict";
import { watchLocalBuild } from "../dist-electron/buildWatchdog.js";

test("a silent reference stage is abandoned with the stage in the message", { timeout: 5000 }, async () => {
  const guard = watchLocalBuild({
    networkStallMs: 60,
    computeStallMs: 60,
    heartbeatMs: 30,
    pollMs: 10,
    onProgress: () => {},
  });
  guard.report("image", 8, "Painting a reference image from the prompt…");
  await assert.rejects(guard.run(new Promise(() => {})), /stopped responding during image/);
  assert.equal(guard.signal.aborted, true);
});

test("progress resets the stall timer and a heartbeat explains the wait", { timeout: 5000 }, async () => {
  const notes = [];
  const guard = watchLocalBuild({
    networkStallMs: 250,
    computeStallMs: 250,
    heartbeatMs: 20,
    pollMs: 5,
    onProgress: (progress) => notes.push(progress),
  });
  guard.report("image", 8, "Painting a reference image from the prompt…");
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.ok(notes.some((note) => /Still working/.test(note.message)));
  guard.report("image", 12, "The image service is busy; building from the prompt…");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(guard.signal.aborted, false);
  assert.equal(await guard.run(Promise.resolve("built")), "built");
});

test("a parent Stop rejects the build immediately", { timeout: 5000 }, async () => {
  const stop = new AbortController();
  const guard = watchLocalBuild({ signal: stop.signal, pollMs: 1000 });
  const work = new Promise(() => {});
  const result = guard.run(work);
  stop.abort();
  await assert.rejects(result, /Build stopped/);
  assert.equal(guard.signal.aborted, true);
});

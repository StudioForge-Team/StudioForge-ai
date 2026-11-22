import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendCaptureMessage, captureNote, saveCaptures } from "../dist-electron/captures.js";
import { imageDataUrls } from "../dist-electron/roblox.js";

const dir = path.join(os.tmpdir(), `sf-captures-${process.pid}`);

function tinyPng(extra = "") {
  // A real 1x1 PNG, so the base64 is valid, plus optional junk that must be rejected.
  return `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/9R5xAAAAAElFTkSuQmCC${extra}`;
}

test("a Studio capture is written to disk and kept for the model", () => {
  const image = tinyPng();
  const saved = saveCaptures([image], dir);
  assert.equal(saved.length, 1);
  assert.match(saved[0].path, /capture-\d+-\d+\.png$/);
  assert.equal(fs.existsSync(saved[0].path), true, "the file really exists");
  assert.equal(fs.statSync(saved[0].path).size, saved[0].bytes);
  assert.ok(saved[0].bytes > 30, `${saved[0].bytes} bytes`);
  assert.equal(saved[0].dataUrl, image);
  // A jpeg keeps its own extension.
  const jpg = saveCaptures([`data:image/jpeg;base64,${image.split(",")[1]}`], dir);
  assert.match(jpg[0].path, /\.jpg$/);
});

test("junk is dropped rather than reported as a capture", () => {
  assert.deepEqual(saveCaptures([], dir), []);
  assert.deepEqual(saveCaptures(["not a data url"], dir), []);
  assert.deepEqual(saveCaptures(["data:image/png;base64,"], dir), [], "an empty payload is not an image");
  assert.deepEqual(saveCaptures(["data:text/plain;base64,aGk="], dir), [], "only image mime types count");
  // One bad entry never hides a good one next to it.
  const mixed = saveCaptures(["nonsense", tinyPng()], dir);
  assert.equal(mixed.length, 1);
});

test("the model is told whether it can see the capture", () => {
  const capture = { path: "C:/tmp/capture-1-0.png", dataUrl: tinyPng(), bytes: 2048 };
  const seen = captureNote([capture], true);
  assert.match(seen, /attached as an image/);
  assert.match(seen, /C:\/tmp\/capture-1-0\.png/);
  assert.match(seen, /2 KB/);
  const unseen = captureNote([capture], false);
  assert.match(unseen, /not recorded as accepting image input/);
  assert.match(unseen, /could not check visually/);
  assert.doesNotMatch(unseen, /attached as an image/);
});

test("capture messages follow all tool results in the round", () => {
  const shot = { path: "capture.png", dataUrl: tinyPng(), bytes: 69 };
  const convo = [
    { role: "assistant", tool_calls: [{ id: "capture" }, { id: "inspect" }] },
    { role: "tool", tool_call_id: "capture", content: "captured" },
  ];
  assert.throws(() => appendCaptureMessage(convo, [shot], true), /all tool results/);
  assert.equal(convo.length, 2);
  convo.push({ role: "tool", tool_call_id: "inspect", content: "inspected" });
  appendCaptureMessage(convo, [shot], true);
  assert.deepEqual(convo.map((m) => m.role), ["assistant", "tool", "tool", "user"]);
  assert.equal(convo[3].content[1].image_url.url, shot.dataUrl);
});

test("models without vision and empty captures add no image message", () => {
  const convo = [];
  const shot = { path: "capture.png", dataUrl: tinyPng(), bytes: 69 };
  appendCaptureMessage(convo, [shot], false);
  appendCaptureMessage(convo, [], true);
  assert.deepEqual(convo, []);
  assert.throws(() => appendCaptureMessage(convo, [shot], true), /originating tool calls/);
});

test("only real image blocks become model input", () => {
  const result = {
    content: [
      { type: "text", text: "Screen captured" },
      { type: "image", data: "AAAA", mimeType: "image/jpeg" },
      { type: "image", data: "", mimeType: "image/png" },
      { type: "image", mimeType: "image/png" },
      { type: "image", data: "BBBB", mimeType: "image/webp" },
    ],
  };
  assert.deepEqual(imageDataUrls(result), ["data:image/jpeg;base64,AAAA", "data:image/webp;base64,BBBB"]);
  assert.deepEqual(imageDataUrls({ content: [{ type: "text", text: "Missing required argument: capture_id" }] }), []);
  assert.deepEqual(imageDataUrls({}), []);
});

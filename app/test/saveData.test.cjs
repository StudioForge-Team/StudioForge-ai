const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sanitizePayload, stateSignature } = require("../dist-electron/saveData");

test("pinned chats are deduplicated and kept in order", () => {
  const payload = sanitizePayload({
    chats: [],
    pinnedChats: ["sign", "lava", "sign", 42, "", "  camera  "],
  });
  assert.deepEqual(payload.pinnedChats, ["sign", "lava", "camera"]);
});

test("an explicit empty pin list stays distinct from an old save without pins", () => {
  assert.deepEqual(sanitizePayload({ chats: [], pinnedChats: [] }).pinnedChats, []);
  assert.equal(sanitizePayload({ chats: [] }).pinnedChats, undefined);
});

test("pins are part of the cloud state fingerprint", () => {
  const none = stateSignature({ pinnedChats: undefined });
  const empty = stateSignature({ pinnedChats: [] });
  const pinned = stateSignature({ pinnedChats: ["sign"] });
  assert.notEqual(none, empty);
  assert.notEqual(empty, pinned);
});

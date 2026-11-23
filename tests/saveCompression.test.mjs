import assert from "node:assert/strict";
import test from "node:test";

import { encodeMessages, expandMessages } from "../dist-electron/saveCompression.js";

const messages = Array.from({ length: 200 }, (_, index) => ({
  role: index % 2 === 0 ? "user" : "assistant",
  content:
    `Step ${index}: update the shop service.\n` +
    "The server must validate the purchase before granting the item. ".repeat(6) +
    `\nlocal price = ${index}\nprint(price)`,
  ...(index % 2 === 1
    ? {
        reasoning: "Check the balance, then write the receipt. ".repeat(4),
        tools: [
          {
            id: `tool-${index}`,
            name: "apply_patch",
            status: "ok",
            label: "ShopService",
            detail: `Updated ReplicatedStorage/ShopService.lua at line ${index}`,
            startedAt: 1_700_000_000_000 + index,
            endedAt: 1_700_000_000_100 + index,
          },
        ],
      }
    : {}),
}));

test("a compressed transcript round-trips every message and field", async () => {
  const stored = await encodeMessages(messages);

  assert.equal(typeof stored, "string");
  assert.equal(stored.startsWith("sfz1:"), true);
  assert.deepEqual(expandMessages(stored), messages);
});

test("compression makes the stored transcript much smaller", async () => {
  const stored = await encodeMessages(messages);
  const raw = Buffer.byteLength(JSON.stringify(messages));

  assert.ok(stored.length < raw / 4, `${stored.length} bytes should be well under ${raw}`);
});

test("a tiny transcript is stored plainly when compression would be larger", async () => {
  const tiny = [{ role: "user", content: "hi" }];
  const stored = await encodeMessages(tiny);

  assert.deepEqual(stored, tiny);
  assert.deepEqual(expandMessages(stored), tiny);
});

test("legacy uncompressed arrays still read and junk is rejected", () => {
  assert.deepEqual(expandMessages(messages), messages);
  assert.equal(expandMessages(null), null);
  assert.equal(expandMessages({ messages }), null);
  assert.equal(expandMessages("sfz1:not-base64"), null);
  assert.equal(expandMessages("plain text"), null);
});

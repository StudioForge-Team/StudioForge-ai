import { test } from "node:test";
import assert from "node:assert/strict";
import { READ_BATCH_LIMIT, isPlainRead, leadingReadBatch } from "../dist-electron/readBatch.js";

const call = (id, name) => ({ id, function: { name } });
const read = (name) => name !== "multi_edit" && name !== "execute_luau";

test("only the leading run of reads is batched", () => {
  const calls = [call("a", "script_read"), call("b", "search_game_tree"), call("c", "multi_edit"), call("d", "script_read")];
  assert.deepEqual(
    leadingReadBatch(calls, read).map((c) => c.id),
    ["a", "b"],
  );
});

test("a round that starts with a write runs normally", () => {
  assert.deepEqual(leadingReadBatch([call("a", "multi_edit"), call("b", "script_read")], read), []);
});

test("the batch is capped so Studio is never flooded", () => {
  const calls = Array.from({ length: 9 }, (_, i) => call(`c${i}`, "script_read"));
  const batch = leadingReadBatch(calls, read);
  assert.equal(batch.length, READ_BATCH_LIMIT);
  assert.ok(READ_BATCH_LIMIT >= 2 && READ_BATCH_LIMIT <= 6);
});

test("empty and all-read rounds behave", () => {
  assert.deepEqual(leadingReadBatch([], read), []);
  assert.equal(leadingReadBatch([call("a", "script_search"), call("b", "script_read")], read).length, 2);
});

test("unknown tools and writes are not treated as reads", () => {
  const available = new Set(["script_read", "multi_edit"]);
  const writes = new Set(["multi_edit"]);
  assert.equal(isPlainRead("script_read", available, writes), true);
  assert.equal(isPlainRead("multi_edit", available, writes), false);
  assert.equal(isPlainRead("not_a_tool", available, writes), false);
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { monthKey, pendingMonthClose } = require("../dist-electron/leaderboardPeriod.js");

test("month keys are zero-padded and sort by calendar month", () => {
  assert.equal(monthKey(new Date(2026, 10, 25, 23, 59)), "2026-11");
  assert.equal(monthKey(new Date(2027, 0, 1, 0, 0)), "2027-01");
  assert.ok("2026-09" < "2026-10");
});

test("a fresh PC starts the clock without awarding", () => {
  assert.deepEqual(pendingMonthClose(null, new Date(2026, 10, 25)), {
    month: "2026-11",
    baseline: true,
  });
  assert.deepEqual(pendingMonthClose("not-a-month", new Date(2026, 10, 25)), {
    month: "2026-11",
    baseline: true,
  });
});

test("a top-three rank in the middle of the month awards nothing", () => {
  assert.equal(pendingMonthClose("2026-11", new Date(2026, 10, 1)), null);
  assert.equal(pendingMonthClose("2026-11", new Date(2026, 10, 25, 23, 59)), null);
});

test("the first check after a close records the new month", () => {
  assert.deepEqual(pendingMonthClose("2026-10", new Date(2026, 10, 1)), {
    month: "2026-11",
    baseline: false,
  });
  assert.deepEqual(pendingMonthClose("2026-12", new Date(2027, 0, 3)), {
    month: "2027-01",
    baseline: false,
  });
});

test("several missed months close once, not once per month", () => {
  assert.deepEqual(pendingMonthClose("2026-07", new Date(2026, 10, 25)), {
    month: "2026-11",
    baseline: false,
  });
});

test("a clock moved backwards does not award again", () => {
  assert.equal(pendingMonthClose("2026-12", new Date(2026, 10, 25)), null);
});

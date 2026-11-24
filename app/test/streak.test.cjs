const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  cycleProgress,
  dayNumber,
  localDayKey,
  normalizeStreak,
  touchStreak,
} = require("../dist-electron/streak.js");

test("local day keys use the calendar date, not UTC", () => {
  assert.equal(localDayKey(new Date(2026, 10, 24, 23, 59)), "2026-11-24");
  assert.equal(localDayKey(new Date(2026, 10, 25, 0, 1)), "2026-11-25");
  assert.equal(dayNumber("2026-11-24"), 20781);
  assert.equal(dayNumber("2026-02-30"), null);
  assert.equal(dayNumber("not-a-day"), null);
});

test("the first visit starts a one-day streak", () => {
  const update = touchStreak(null, "2026-11-24");
  assert.deepEqual(update.state, { current: 1, best: 1, lastDay: "2026-11-24" });
  assert.equal(update.changed, true);
  assert.equal(update.started, true);
});

test("opening again on the same day does not count twice", () => {
  const update = touchStreak({ current: 4, best: 9, lastDay: "2026-11-24" }, "2026-11-24");
  assert.deepEqual(update.state, { current: 4, best: 9, lastDay: "2026-11-24" });
  assert.equal(update.changed, false);
  assert.equal(update.alreadyToday, true);
});

test("the next calendar day extends the streak and updates the best", () => {
  const update = touchStreak({ current: 6, best: 6, lastDay: "2026-11-23" }, "2026-11-24");
  assert.deepEqual(update.state, { current: 7, best: 7, lastDay: "2026-11-24" });
  assert.equal(update.extended, true);
  assert.equal(update.changed, true);
});

test("a missed day resets the count but keeps the best", () => {
  const update = touchStreak({ current: 12, best: 18, lastDay: "2026-11-20" }, "2026-11-24");
  assert.deepEqual(update.state, { current: 1, best: 18, lastDay: "2026-11-24" });
  assert.equal(update.reset, true);
});

test("a clock moved backwards does not erase the streak", () => {
  const update = touchStreak({ current: 3, best: 5, lastDay: "2026-11-25" }, "2026-11-24");
  assert.deepEqual(update.state, { current: 3, best: 5, lastDay: "2026-11-25" });
  assert.equal(update.changed, false);
  assert.equal(update.reset, false);
});

test("corrupt stored values start a clean streak", () => {
  for (const value of [null, {}, { current: 4, best: 9 }, { current: 4, best: 9, lastDay: "bad" }]) {
    assert.equal(normalizeStreak(value), null);
    const update = touchStreak(value, "2026-11-24");
    assert.deepEqual(update.state, { current: 1, best: 1, lastDay: "2026-11-24" });
  }
});

test("cycle pips wrap every seven days", () => {
  assert.equal(cycleProgress(0), 0);
  assert.equal(cycleProgress(1), 1);
  assert.equal(cycleProgress(7), 7);
  assert.equal(cycleProgress(8), 1);
  assert.equal(cycleProgress(12), 5);
  assert.equal(cycleProgress(14), 7);
});

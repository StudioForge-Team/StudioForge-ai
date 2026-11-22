import { test } from "node:test";
import assert from "node:assert/strict";
import { trainerBudget } from "../dist-electron/trainerBudget.js";

test("a budget spends the requested share as a duty cycle instead of pinned cores", () => {
  const modest = trainerBudget(6, 10);
  assert.equal(modest.threads, 1, "10% of six cores needs one thread, not two");
  assert.equal(modest.duty, 0.6, "one thread works 60% of each step");
  assert.ok(Math.abs(modest.machineShare - 10) < 0.6, `reported ${modest.machineShare}%`);

  const quarter = trainerBudget(6, 25);
  assert.equal(quarter.threads, 2);
  assert.equal(quarter.duty, 0.75);
  assert.ok(Math.abs(quarter.machineShare - 25) < 0.6, `reported ${quarter.machineShare}%`);

  const floorShare = trainerBudget(4, 5);
  assert.equal(floorShare.threads, 1);
  assert.equal(floorShare.duty, 0.2);

  const heavy = trainerBudget(8, 80);
  assert.equal(heavy.threads, 7, "80% of eight cores needs seven threads, never eight at 80% each");
  assert.ok(heavy.duty < 1);
  assert.ok(Math.abs(heavy.machineShare - 80) < 0.6, `reported ${heavy.machineShare}%`);

  // A 6c/12t CPU is faster with eight threads than with ten under the Electron UI; the cap
  // keeps the trainer out of sibling-thread contention on 3D convolutions.
  const smt = trainerBudget(12, 80);
  assert.equal(smt.threads, 8);
  assert.equal(smt.duty, 1);
  assert.ok(Math.abs(smt.machineShare - 66.7) < 0.2, `reported ${smt.machineShare}%`);
});

test("a budget never exceeds the machine and always stays inside the slider", () => {
  for (const cores of [1, 2, 3, 6, 8, 16, 64]) {
    for (const share of [0, 5, 37, 80, 500]) {
      const budget = trainerBudget(cores, share);
      assert.ok(budget.threads >= 1 && budget.threads <= cores, `${cores} cores, ${share}%: ${budget.threads} threads`);
      assert.ok(budget.duty >= 0.05 && budget.duty <= 1, `${cores} cores, ${share}%: duty ${budget.duty}`);
      assert.ok(budget.steps >= 2400, `${cores} cores, ${share}%: ${budget.steps} steps`);
      assert.ok(budget.machineShare <= 80.1, `${cores} cores, ${share}%: ${budget.machineShare}%`);
    }
  }
});

test("a pass still gets a long, useful step budget", () => {
  const small = trainerBudget(6, 5);
  const large = trainerBudget(6, 80);
  assert.ok(small.steps >= 2_400, `${small.steps} steps in the smallest pass`);
  assert.ok(large.steps > small.steps, "a bigger share still does more work per pass");
  assert.match(small.label, /% of this PC/);
});

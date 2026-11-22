import { test } from "node:test";
import assert from "node:assert/strict";
import { gpuTrainerBudget, trainerBudget } from "../dist-electron/trainerBudget.js";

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

  // Auto now scales with the machine: 80% of twelve logical threads needs ten, and the duty
  // cycle keeps the average at the requested share instead of an eight-thread ceiling.
  const smt = trainerBudget(12, 80);
  assert.equal(smt.threads, 10);
  assert.equal(smt.duty, 0.96);
  assert.ok(Math.abs(smt.machineShare - 80) < 0.2, `reported ${smt.machineShare}%`);

  const large = trainerBudget(32, 80);
  assert.equal(large.threads, 26, "a 32-thread PC uses 26 threads for an 80% share");
  assert.ok(Math.abs(large.machineShare - 80) < 0.2, `reported ${large.machineShare}%`);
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

test("an explicit CPU thread count changes the duty without changing the target share", () => {
  const custom = trainerBudget(8, 10, 4);
  assert.equal(custom.threads, 4);
  assert.equal(custom.duty, 0.2);
  assert.ok(Math.abs(custom.machineShare - 10) < 0.2);

  const tooFew = trainerBudget(8, 80, 1);
  assert.equal(tooFew.threads, 1);
  assert.equal(tooFew.duty, 1);
  assert.equal(tooFew.machineShare, 12.5, "the panel must report the real share when one thread cannot reach 80%");

  assert.equal(trainerBudget(8, 10, 0).threads, 1, "zero keeps automatic allocation");
});

test("a GPU budget turns the slider into real GPU duty", () => {
  const light = gpuTrainerBudget(10);
  assert.equal(light.duty, 0.1);
  assert.equal(light.machineShare, 10);
  assert.match(light.label, /10% GPU time/);

  const heavy = gpuTrainerBudget(80);
  assert.equal(heavy.duty, 0.8);
  assert.equal(heavy.machineShare, 80);

  assert.equal(gpuTrainerBudget(0).duty, 0.05, "the slider floor still works");
  assert.equal(gpuTrainerBudget(500).duty, 0.8, "the slider ceiling still works");
  assert.ok(gpuTrainerBudget(5).steps >= 2_400);
});

const test = require("node:test");
const assert = require("node:assert/strict");

const { parseTrainerStepLine } = require("../dist-electron/trainerOutput");

test("the trainer's smooth/block step line yields a loss point", () => {
  const point = parseTrainerStepLine(
    "step 1,400/5,000 smooth 0.421 block 0.512 3.7 it/s (12,800 scenes/s)",
  );
  assert.deepEqual(point, { steps: 1400, target: 5000, loss: 0.421, rate: 3.7 });
});

test("the block head supplies the loss when the smooth head did not train", () => {
  const point = parseTrainerStepLine(
    "step 300/5,000 smooth nan block 0.512 2.4 it/s (1,536 scenes/s)",
  );
  assert.deepEqual(point, { steps: 300, target: 5000, loss: 0.512, rate: 2.4 });
});

test("the legacy single-loss line still parses", () => {
  const point = parseTrainerStepLine("step 800/2,000 loss 0.388 5.1 it/s");
  assert.deepEqual(point, { steps: 800, target: 2000, loss: 0.388, rate: 5.1 });
});

test("banners, validation lines and empty output are ignored", () => {
  assert.equal(parseTrainerStepLine("scenes 12,345 · augmented x8 · loaded in 42s"), null);
  assert.equal(parseTrainerStepLine("  validation loss 0.5120 (best 0.5000 at step 1,000)"), null);
  assert.equal(parseTrainerStepLine(""), null);
});

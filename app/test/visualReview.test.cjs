const test = require("node:test");
const assert = require("node:assert/strict");

const { renderFieldViews, reviewField, reviewAndRepairField } = require("../dist-electron/visualReview");

function buildField(size, fill) {
  const values = new Float32Array(size ** 3);
  fill(values, size);
  return { size, values };
}

function solid(values, size, x, y, z) {
  values[x + y * size + z * size * size] = 0.9;
}

test("the visual review renders six views and fills a pinhole it can see", () => {
  const size = 48;
  const shape = buildField(size, (values, side) => {
    for (let z = 8; z < 40; z += 1) {
      for (let y = 8; y < 40; y += 1) {
        for (let x = 10; x < 38; x += 1) {
          // A three-cell tunnel through the panel: a pinhole from the front and the back.
          const pinhole = x >= 22 && x < 25 && y >= 22 && y < 25;
          if (!pinhole) solid(values, side, x, y, z);
        }
      }
    }
    // Two detached single cells, the kind of speck a weak field leaves behind.
    solid(values, side, 2, 2, 2);
    solid(values, side, 45, 45, 45);
  });

  const before = reviewField(shape);
  assert.equal(before.views.length, 6, "the review does not render six orthographic views");
  assert.deepEqual(before.views.map((view) => view.name), ["front", "back", "left", "right", "top", "bottom"]);
  const front = before.views.find((view) => view.name === "front");
  assert.ok(front, "the review has no front view");
  assert.equal(front.mask[24 * front.side + 24], 0, "the pinhole is not empty in the render");
  assert.ok(before.issues.some((issue) => issue.kind === "holes"), "the pinhole was not reported");

  const repaired = reviewAndRepairField(shape);
  assert.ok(repaired.rounds >= 1, "the review repaired nothing");
  assert.ok(repaired.actions.some((action) => /enclosed hole/.test(action)), repaired.actions.join(" | "));
  assert.ok(repaired.actions.some((action) => /floating speck/.test(action)), repaired.actions.join(" | "));
  assert.ok(repaired.field.values[23 + 23 * size + 20 * size * size] > 0.5, "the pinhole was not filled");
  assert.ok(repaired.field.values[2 + 2 * size + 2 * size * size] < 0.5, "the floating speck survived");
  assert.ok(repaired.after.score >= repaired.before.score, "the repair made the rendered score worse");
  assert.ok(
    !repaired.after.issues.some((issue) => issue.kind === "holes" && issue.view === "front"),
    `the front view still reports its pinhole: ${repaired.after.issues.map((issue) => `${issue.kind}/${issue.view}`).join(", ")}`,
  );

  // A second pass has nothing left to repair.
  const again = reviewAndRepairField(repaired.field);
  assert.equal(again.rounds, 0, "the repaired field was repaired again");
  assert.deepEqual(again.actions, []);
});

test("a deliberate opening wider than a pinhole is kept", () => {
  // A mug handle or a ring: the opening is small relative to the whole object but ten cells
  // across, so the review must report it and leave it alone.
  const size = 64;
  const plate = buildField(size, (values, side) => {
    for (let z = 2; z < 9; z += 1) {
      for (let y = 2; y < 62; y += 1) {
        for (let x = 2; x < 62; x += 1) {
          const opening = x >= 27 && x < 37 && y >= 27 && y < 37;
          if (!opening) solid(values, side, x, y, z);
        }
      }
    }
  });
  const repaired = reviewAndRepairField(plate);
  assert.equal(repaired.rounds, 0, `the review changed a deliberate opening: ${repaired.actions.join(" | ")}`);
  assert.ok(repaired.field.values[32 + 32 * size + 5 * size * size] < 0.5, "the deliberate opening was filled");
});

test("the visual review leaves a clean block alone", () => {
  const size = 40;
  const box = buildField(size, (values, side) => {
    for (let z = 4; z < 36; z += 1) {
      for (let y = 4; y < 36; y += 1) {
        for (let x = 4; x < 36; x += 1) solid(values, side, x, y, z);
      }
    }
  });
  const review = reviewField(box);
  assert.ok(review.score > 0.95, `a clean box scored ${review.score.toFixed(2)}`);
  const repaired = reviewAndRepairField(box);
  assert.equal(repaired.rounds, 0, "a clean box was repaired");
  assert.equal(repaired.actions.length, 0);
});

test("a generated model reports the visual review that ran before meshing", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const made = generateOwnModel(
    "a wooden door", "Balanced", "smooth", undefined, undefined, undefined, undefined,
    undefined, null, 20260101, false,
  );
  assert.ok(made.visualQa, "the build has no visual review");
  assert.equal(typeof made.visualQa.score, "number");
  assert.ok(made.visualQa.score > 0.5, `the planned door scored ${made.visualQa.score}`);
  assert.ok(Array.isArray(made.visualQa.fixed), "the review did not report what it repaired");
  assert.ok(
    made.notes.some((note) => note.startsWith("Visual review:")),
    `the build notes do not mention the visual review: ${made.notes.join(" | ")}`,
  );
  // The renderer must be able to take the same field path without throwing.
  assert.equal(renderFieldViews({ size: 8, values: new Float32Array(8 ** 3) }, 16).length, 6);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPublishedManifest,
  decidePublication,
  nextPublishedVersion,
  sanitizeModelForPublish,
} from "../scripts/publish-trained-data.mjs";

const hash = "a".repeat(64);
const previous = {
  version: "2026.11.22.1",
  files: [
    { name: "own-model.json", sha256: hash, size: 1_000 },
    { name: "text-model.json", sha256: "b".repeat(64), size: 2_000 },
    { name: "own-field.bin", sha256: "c".repeat(64), size: 3_000 },
  ],
};

const model = (overrides = {}) => ({
  arch: "spatial-unet",
  grid: 16,
  colourGrid: 8,
  hidden: 8,
  embed: 8,
  vocab: ["<unk>", "cube"],
  weights: "AAAA",
  weightCount: 4,
  meta: { steps: 1_000, imageIou: 0.75, valLoss: 0.2 },
  ...overrides,
});

test("publishing sanitizes prompts, paths and timestamps but keeps model metrics", () => {
  const sanitized = sanitizeModelForPublish({
    ...model(),
    privateNote: "do not publish",
    meta: {
      steps: 1_500,
      imageIou: 0.77,
      valLoss: 0.19,
      source: "C:\\Users\\someone\\model.json",
      trainedAt: "2026-11-22T15:03:16.047Z",
      focusPrompt: "a private scene request",
      focusIou: 0.9,
    },
  });

  assert.equal(sanitized.meta.focusPrompt, undefined);
  assert.equal(sanitized.meta.trainedAt, undefined);
  assert.equal(sanitized.meta.source, "community contribution");
  assert.equal(sanitized.privateNote, undefined);
  assert.equal(sanitized.meta.steps, 1_500);
  assert.equal(sanitized.meta.imageIou, 0.77);
  assert.equal(sanitized.weights, "AAAA");
  assert.equal(sanitized.weightCount, 4);
});

test("publishing keeps spatial layout flags, residual scale and safe revision metadata", () => {
  const sanitized = sanitizeModelForPublish({
    ...model({ version: 8, textVolume: true, textCoarse: true, textFeat: true, texturePrior: true, coarseScale: 0.9 }),
    meta: { steps: 1_500, imageIou: 0.77, valLoss: 0.19, modelRevision: 3, frame: "legacy" },
  });

  assert.equal(sanitized.version, 8);
  assert.equal(sanitized.textVolume, true);
  assert.equal(sanitized.textCoarse, true);
  assert.equal(sanitized.textFeat, true);
  assert.equal(sanitized.texturePrior, true);
  assert.equal(sanitized.coarseScale, 0.9);
  assert.equal(sanitized.meta.modelRevision, 3);
  assert.equal(sanitized.meta.frame, "legacy");
});

test("versions advance within a UTC day and reset on a new day", () => {
  const sameDay = new Date("2026-11-22T23:59:00.000Z");
  assert.equal(nextPublishedVersion("2026.11.22.1", sameDay), "2026.11.22.2");
  assert.equal(nextPublishedVersion("2026.11.21.9", sameDay), "2026.11.22.1");
  assert.equal(nextPublishedVersion("not-a-version", sameDay), "2026.11.22.1");
});

test("a model needs real progress and no matching weights", () => {
  const remote = model();
  assert.equal(decidePublication(remote, model({ weights: "BBBB", meta: { steps: 1_600, imageIou: 0.76, valLoss: 0.199 } })).allowed, true);
  assert.equal(decidePublication(remote, model({ meta: { steps: 1_600, imageIou: 0.76 } })).allowed, false);
  assert.equal(decidePublication(remote, model({ weights: "BBBB", meta: { steps: 1_100, imageIou: 0.751, valLoss: 0.2 } })).allowed, false);
  assert.equal(decidePublication(remote, model({ weights: "BBBB", meta: { steps: 1_600, imageIou: 0.76, valLoss: 0.21 } })).allowed, false);
});

test("a higher model revision or better text IoU counts as publication progress", () => {
  const remote = model({
    version: 7,
    meta: { steps: 159_764, imageIou: 0.6804, textIou: 0.2961, valLoss: 0.3196, modelRevision: 5 },
  });
  const candidate = model({
    version: 8,
    weights: "BBBB",
    meta: { steps: 154_764, imageIou: 0.6804, textIou: 0.3133, valLoss: 0.3196, modelRevision: 6 },
  });
  assert.equal(decidePublication(remote, candidate).allowed, true);
  const sameRevision = model({
    version: 8,
    weights: "CCCC",
    meta: { steps: 154_764, imageIou: 0.6804, textIou: 0.3133, valLoss: 0.3196, modelRevision: 5 },
  });
  assert.equal(decidePublication(remote, sameRevision).allowed, true);
});

test("a different architecture needs the larger held-out margin", () => {
  const remote = model();
  assert.equal(
    decidePublication(remote, model({ arch: "mlp", weights: "BBBB", meta: { steps: 9_000, imageIou: 0.752 } })).allowed,
    false,
  );
  assert.equal(
    decidePublication(remote, model({ arch: "mlp", weights: "DDDD", meta: { steps: 9_000, imageIou: 0.756 } })).allowed,
    true,
  );
});

test("only own-model.json changes in the published manifest", () => {
  const next = buildPublishedManifest(previous, { sha256: "d".repeat(64), size: 4_000 }, "2026.11.22.2", "2026-11-22T16:00:00.000Z");
  assert.equal(next.version, "2026.11.22.2");
  assert.equal(next.publishedAt, "2026-11-22T16:00:00.000Z");
  assert.deepEqual(next.files[0], { name: "own-model.json", sha256: "d".repeat(64), size: 4_000 });
  assert.deepEqual(next.files.slice(1), previous.files.slice(1));
});

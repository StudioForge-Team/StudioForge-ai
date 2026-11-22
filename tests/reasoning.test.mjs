import { test } from "node:test";
import assert from "node:assert/strict";
import { effortToSend } from "../dist-electron/reasoning.js";

const levels = { supported: true, efforts: ["minimal", "low", "medium", "high"], defaultEffort: "medium" };

test("only a published level is sent", () => {
  assert.equal(effortToSend(levels, "high"), "high");
  assert.equal(effortToSend(levels, "MEDIUM"), "medium");
  // A level from another model must not leak into this request.
  assert.equal(effortToSend(levels, "xhigh"), undefined);
  assert.equal(effortToSend(levels, undefined), undefined);
});

test("automatic and non-reasoning models send no effort", () => {
  assert.equal(effortToSend({ supported: true, mandatory: true }, "medium"), undefined);
  assert.equal(effortToSend({ supported: false }, "high"), undefined);
});

test("the app's Max entry sends the strongest published level", () => {
  const mapped = { supported: true, efforts: ["low", "medium", "high", "max"], maxIsMapped: true };
  assert.equal(effortToSend(mapped, "max"), "high");
  assert.equal(effortToSend(mapped, "medium"), "medium");
  // A real max is sent unchanged.
  assert.equal(effortToSend({ supported: true, efforts: ["high", "max"] }, "max"), "max");
});

test("a provider that publishes nothing is not sent an invented effort", () => {
  assert.equal(effortToSend(undefined, "medium"), undefined);
  assert.equal(effortToSend(undefined, undefined), undefined);
});

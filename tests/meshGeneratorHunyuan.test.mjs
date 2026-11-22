import assert from "node:assert/strict";
import test from "node:test";
import { HUNYUAN_SIGMAS } from "../dist-electron/meshGeneratorHunyuan.js";

test("the Hunyuan flow schedule has five ascending Euler steps ending at the clean shape", () => {
  assert.equal(HUNYUAN_SIGMAS.length, 6);
  assert.equal(HUNYUAN_SIGMAS[0], 0);
  assert.equal(HUNYUAN_SIGMAS.at(-1), 1);
  for (let i = 1; i < HUNYUAN_SIGMAS.length; i += 1) {
    assert.ok(HUNYUAN_SIGMAS[i] > HUNYUAN_SIGMAS[i - 1], `step ${i} must ascend`);
  }
});

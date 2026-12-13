const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const coreUrl = pathToFileURL(path.join(__dirname, "../scripts/freeKeysCore.mjs")).href;

test("the owner key file accepts Z.ai, NVIDIA and Google keys together", async () => {
  const { prepareFreeKeys } = await import(coreUrl);
  const result = prepareFreeKeys({
    zai: "  zai_test_key  ",
    nvidia: "  nvapi-test-key  ",
    google: "  google_test_key  ",
  });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.keys, {
    zai: "zai_test_key",
    nvidia: "nvapi-test-key",
    google: "google_test_key",
  });
});

test("either owner key works alone, so an NVIDIA-only build is valid", async () => {
  const { prepareFreeKeys } = await import(coreUrl);
  const zai = prepareFreeKeys({ zai: "zai_test_key" });
  assert.deepEqual(zai.problems, []);
  assert.deepEqual(zai.keys, { zai: "zai_test_key" });

  const nvidia = prepareFreeKeys({ nvidia: "nvapi-test-key" });
  assert.deepEqual(nvidia.problems, []);
  assert.deepEqual(nvidia.keys, { nvidia: "nvapi-test-key" });

  const google = prepareFreeKeys({ google: "google_test_key" });
  assert.deepEqual(google.problems, []);
  assert.deepEqual(google.keys, { google: "google_test_key" });
});

test("blank, short, spaced and non-string keys stop the build with a clear problem", async () => {
  const { prepareFreeKeys } = await import(coreUrl);
  const empty = prepareFreeKeys({ zai: "", nvidia: "   " });
  assert.match(empty.problems[0], /No key found/);
  assert.deepEqual(empty.keys, {});

  const short = prepareFreeKeys({ nvidia: "short" });
  assert.match(short.problems[0], /NVIDIA: paste one complete key/);
  assert.deepEqual(short.keys, {});

  const spaced = prepareFreeKeys({ nvidia: "nvapi key with spaces" });
  assert.match(spaced.problems[0], /NVIDIA: paste one complete key/);

  const wrong = prepareFreeKeys({ nvidia: 42 });
  assert.match(wrong.problems[0], /NVIDIA: use one string value/);

  const notObject = prepareFreeKeys([]);
  assert.match(notObject.problems[0], /must contain one object/);
});

test("one bad key stops the build even when the other key is good", async () => {
  const { prepareFreeKeys } = await import(coreUrl);
  const result = prepareFreeKeys({ zai: "zai_test_key", nvidia: "bad key" });
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /NVIDIA/);
  assert.deepEqual(result.keys, { zai: "zai_test_key" }, "the caller must not write a partial build");
});

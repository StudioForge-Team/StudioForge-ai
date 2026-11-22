import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TRAINED_DATA_FILE_BYTES,
  parseTrainedDataManifest,
  TRAINED_DATA_FILE_NAMES,
} from "../dist-electron/trainedDataManifest.js";

const hash = "a".repeat(64);
const valid = {
  version: "2026.11.22.1",
  files: TRAINED_DATA_FILE_NAMES.map((name) => ({ name, sha256: hash, size: 1_000 })),
};

test("a complete trained-data manifest is accepted and ordered", () => {
  const manifest = parseTrainedDataManifest(valid);
  assert.equal(manifest.version, "2026.11.22.1");
  assert.deepEqual(manifest.files.map((file) => file.name), [...TRAINED_DATA_FILE_NAMES]);
});

test("training-asset names are refused even when every required model is present", () => {
  assert.throws(
    () => parseTrainedDataManifest({
      ...valid,
      files: [...valid.files, { name: "scenes_cache.npz", sha256: hash, size: 1_000 }],
    }),
    /unexpected file name/,
  );
});

test("path traversal, absolute paths and missing files are refused", () => {
  assert.throws(
    () => parseTrainedDataManifest({ ...valid, files: [{ ...valid.files[0], name: "../own-model.json" }, ...valid.files.slice(1)] }),
    /unexpected file name/,
  );
  assert.throws(
    () => parseTrainedDataManifest({ ...valid, files: valid.files.slice(0, 2) }),
    /missing own-field\.bin/,
  );
});

test("bad checksums, sizes and duplicate entries are refused", () => {
  assert.throws(
    () => parseTrainedDataManifest({ ...valid, files: [{ ...valid.files[0], sha256: "not-a-hash" }, ...valid.files.slice(1)] }),
    /invalid SHA-256/,
  );
  assert.throws(
    () => parseTrainedDataManifest({ ...valid, files: [{ ...valid.files[0], size: 0 }, ...valid.files.slice(1)] }),
    /invalid size/,
  );
  assert.throws(
    () => parseTrainedDataManifest({ ...valid, files: [{ ...valid.files[0], size: MAX_TRAINED_DATA_FILE_BYTES + 1 }, ...valid.files.slice(1)] }),
    /invalid size/,
  );
  assert.throws(
    () => parseTrainedDataManifest({ ...valid, files: [valid.files[0], ...valid.files] }),
    /more than once/,
  );
});

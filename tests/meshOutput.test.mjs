import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { meshSlug, writeMeshOutput } from "../dist-electron/meshOutput.js";

test("a local build writes a GLB and the exact Studio script", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-output-"));
  try {
    const glb = Buffer.from("real mesh bytes, not a preview object");
    const script = "print('create the MeshPart')";
    const now = new Date("2026-01-02T03:04:05.678Z");

    const first = writeMeshOutput({ glb, prompt: "A Red Dragon!", directory, studioCode: script, now });
    assert.equal(meshSlug("A Red Dragon!"), "a-red-dragon");
    assert.equal(first.baseName, "a-red-dragon-2026-01-02T03-04-05-678Z");
    assert.equal(fs.readFileSync(first.glbPath, "utf8"), glb.toString());
    assert.ok(first.scriptPath);
    assert.equal(fs.readFileSync(first.scriptPath, "utf8"), script);

    const second = writeMeshOutput({ glb, prompt: "A Red Dragon!", directory, studioCode: script, now });
    assert.equal(second.baseName, `${first.baseName}-2`);
    assert.notEqual(second.glbPath, first.glbPath);
    assert.ok(fs.existsSync(second.scriptPath));

    const glbOnly = writeMeshOutput({ glb, prompt: "***", directory, now });
    assert.equal(glbOnly.baseName, "model-2026-01-02T03-04-05-678Z");
    assert.equal(glbOnly.scriptPath, undefined);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LOCAL_AI_BASE_URL, LOCAL_MODELS, LocalAI, downloadFile, modelById, pickRuntimeAsset, serverArgs } from "../dist-electron/localAI.js";

const tmp = async () => fsp.mkdtemp(path.join(os.tmpdir(), "sf-localai-"));

const release = (tag, assets) => ({ tag_name: tag, assets });

test("picks the Windows CPU build from the newest real llama.cpp build", () => {
  const releases = [
    release("v0.8.0", [{ name: "nightly-tag.txt", browser_download_url: "https://example.test/nightly", size: 7 }]),
    release("b11988", [
      { name: "llama-b11988-bin-win-cuda-12.4-x64.zip", browser_download_url: "https://example.test/cuda.zip", size: 1 },
      { name: "llama-b11988-bin-win-cpu-x64.zip", browser_download_url: "https://example.test/cpu.zip", size: 24412749, digest: "sha256:" + "a".repeat(64) },
      { name: "llama-b11988-bin-ubuntu-x64.zip", browser_download_url: "https://example.test/linux.zip", size: 1 },
    ]),
    release("b11986", [{ name: "llama-b11986-bin-win-cpu-x64.zip", browser_download_url: "https://example.test/older.zip", size: 1 }]),
  ];
  const asset = pickRuntimeAsset(releases);
  assert.equal(asset.url, "https://example.test/cpu.zip");
  assert.equal(asset.name, "llama-b11988-bin-win-cpu-x64.zip");
  assert.equal(asset.digest, "a".repeat(64));
  assert.equal(pickRuntimeAsset([]), null);
  assert.equal(pickRuntimeAsset({}), null);
  assert.equal(pickRuntimeAsset([release("b1", [])]), null);
});

test("server arguments keep the model on loopback and enable tool templates", () => {
  const args = serverArgs({ modelPath: "C:\\models\\m.gguf", port: 11435, alias: "sf-local", threads: 6, context: 16384 });
  const value = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(value("--host"), "127.0.0.1");
  assert.equal(value("--port"), "11435");
  assert.equal(value("--alias"), "sf-local");
  assert.equal(value("-t"), "6");
  assert.equal(value("-c"), "16384");
  assert.ok(args.includes("--jinja"));
  assert.ok(args.includes("--no-webui"));
  assert.ok(args.includes("--parallel"));
  assert.equal(value("--parallel"), "1");
  assert.equal(value("-ngl"), "0");
  assert.ok(!args.some((arg) => arg === "0.0.0.0"));
});

test("the catalogue points at real GGUF files and has stable aliases", () => {
  assert.equal(LOCAL_MODELS.length, 2);
  assert.equal(LOCAL_AI_BASE_URL, "http://127.0.0.1:11435/v1");
  for (const model of LOCAL_MODELS) {
    assert.match(model.url, /^https:\/\/huggingface\.co\/.+\/resolve\/main\/.+\.gguf$/);
    assert.ok(model.file.endsWith(".gguf"));
    assert.ok(model.bytes > 1_000_000_000);
    assert.match(model.alias, /^studioforge-/);
    assert.equal(modelById(model.id), model);
  }
  assert.equal(modelById("missing"), undefined);
});

function bodyOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
      controller.close();
    },
  });
}

test("downloads to a part file and renames it only after the full length arrives", async () => {
  const dir = await tmp();
  try {
    const dest = path.join(dir, "model.gguf");
    const progress = [];
    const result = await downloadFile("https://example.test/model.gguf", dest, {
      expectedBytes: 11,
      signal: new AbortController().signal,
      fetchImpl: async () => new Response(bodyOf(["hello ", "world"]), { headers: { "content-length": "11" } }),
      onProgress: (received, total) => progress.push([received, total]),
    });
    assert.equal(result.bytes, 11);
    assert.equal(await fsp.readFile(dest, "utf8"), "hello world");
    assert.equal(fs.existsSync(`${dest}.part`), false);
    assert.deepEqual(progress.at(-1), [11, 11]);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("resumes an interrupted download with a range request", async () => {
  const dir = await tmp();
  try {
    const dest = path.join(dir, "model.gguf");
    await fsp.writeFile(`${dest}.part`, "hello ");
    let sawRange = "";
    await downloadFile("https://example.test/model.gguf", dest, {
      expectedBytes: 11,
      signal: new AbortController().signal,
      fetchImpl: async (_url, init) => {
        sawRange = init.headers.Range;
        return new Response(bodyOf(["world"]), { status: 206, headers: { "content-length": "5" } });
      },
    });
    assert.equal(sawRange, "bytes=6-");
    assert.equal(await fsp.readFile(dest, "utf8"), "hello world");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("a short download is not renamed and can be resumed later", async () => {
  const dir = await tmp();
  try {
    const dest = path.join(dir, "model.gguf");
    await assert.rejects(
      downloadFile("https://example.test/model.gguf", dest, {
        expectedBytes: 20,
        signal: new AbortController().signal,
        fetchImpl: async () => new Response(bodyOf(["short"]), { headers: { "content-length": "5" } }),
      }),
      /Retry to resume/,
    );
    assert.equal(fs.existsSync(dest), false);
    assert.equal(await fsp.readFile(`${dest}.part`, "utf8"), "short");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("refuses to install on a platform without a downloadable runtime", async () => {
  const ai = new LocalAI({ root: await tmp(), platform: "darwin", arch: "arm64" });
  assert.equal(ai.status().supported, false);
  await assert.rejects(ai.install("qwen3b"), /Windows x64 only/);
});

test("reports not installed before any files exist", async () => {
  const root = await tmp();
  try {
    const ai = new LocalAI({ root });
    const status = ai.status();
    assert.equal(status.installed, false);
    assert.equal(status.running, false);
    assert.equal(status.modelId, null);
    assert.equal(status.baseUrl, LOCAL_AI_BASE_URL);
    assert.equal(status.dir, path.resolve(root));
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

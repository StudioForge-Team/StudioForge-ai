import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  buildPublishedManifest,
  decidePublication,
  nextPublishedVersion,
  publishReleaseAssets,
  retryDelayMs,
  retryableStatus,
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

test("GitHub retries cover network hiccups and honor Retry-After within a cap", () => {
  assert.equal(retryableStatus(408), true);
  assert.equal(retryableStatus(429), true);
  assert.equal(retryableStatus(500), true);
  assert.equal(retryableStatus(502), true);
  assert.equal(retryableStatus(503), true);
  assert.equal(retryableStatus(404), false);
  assert.equal(retryableStatus(422), false);
  assert.equal(retryableStatus(401), false);

  assert.equal(retryDelayMs(1), 1_500);
  assert.equal(retryDelayMs(2), 3_000);
  assert.equal(retryDelayMs(3), 6_000);
  assert.equal(retryDelayMs(1, "4"), 4_000);
  assert.equal(retryDelayMs(3, "1"), 6_000);
  assert.equal(retryDelayMs(1, "600"), 30_000);
  const now = Date.parse("2026-12-31T00:00:00Z");
  assert.equal(retryDelayMs(1, "Thu, 31 Dec 2026 00:00:05 GMT", now), 5_000);
  assert.equal(retryDelayMs(1, "Thu, 31 Dec 2026 00:10:00 GMT", now), 30_000);
  assert.equal(retryDelayMs(9), 30_000);
});

const sha256Hex = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

/** Minimal in-memory GitHub release: latest release, asset upload, delete, rename and download. */
function fakeRelease(initialAssets) {
  const assets = new Map();
  let nextId = 100;
  let failNextUpload = "";
  let failNextRename = false;
  let dropNextResponse = "";
  const requests = [];
  const uploadUrl = "https://uploads.test/repos/O/R/releases/1/assets{?name,label}";
  const assetJson = (asset) => ({
    id: asset.id,
    name: asset.name,
    size: asset.bytes.length,
    digest: `sha256:${sha256Hex(asset.bytes)}`,
    url: `https://api.github.com/repos/StudioForge-Team/studioforge-trained-data/releases/assets/${asset.id}`,
    browser_download_url: `https://download.test/${asset.id}/${asset.name}`,
  });
  for (const asset of initialAssets) {
    const stored = { id: nextId++, name: asset.name, bytes: Buffer.from(asset.bytes) };
    assets.set(stored.name, stored);
  }
  const release = () => ({ id: 1, tag_name: "trained-data", upload_url: uploadUrl, assets: [...assets.values()].map(assetJson) });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = String(init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url.host}${url.pathname}${url.search}`);
    if (url.hostname === "uploads.test" && method === "POST") {
      const name = url.searchParams.get("name");
      if (failNextUpload && name === failNextUpload) {
        failNextUpload = "";
        return Response.json({ message: "validation failed" }, { status: 422 });
      }
      if (assets.has(name)) return Response.json({ message: "already_exists" }, { status: 422 });
      const stored = { id: nextId++, name, bytes: Buffer.from(init.body) };
      assets.set(name, stored);
      if (dropNextResponse && name === dropNextResponse) {
        dropNextResponse = "";
        throw new TypeError("fetch failed");
      }
      return Response.json(assetJson(stored), { status: 201 });
    }
    if (url.hostname === "api.github.com") {
      if (method === "GET" && url.pathname.endsWith("/releases/latest")) return Response.json(release());
      const match = /\/releases\/assets\/(\d+)$/.exec(url.pathname);
      if (match) {
        const found = [...assets.values()].find((asset) => asset.id === Number(match[1]));
        if (!found) return Response.json({ message: "Not Found" }, { status: 404 });
        if (method === "DELETE") {
          assets.delete(found.name);
          return new Response(null, { status: 204 });
        }
        if (method === "PATCH") {
          if (failNextRename) {
            failNextRename = false;
            return Response.json({ message: "rename failed" }, { status: 422 });
          }
          const nextName = String(JSON.parse(String(init.body)).name);
          if (assets.has(nextName) && assets.get(nextName) !== found) {
            return Response.json({ message: "already_exists" }, { status: 422 });
          }
          assets.delete(found.name);
          found.name = nextName;
          assets.set(nextName, found);
          return Response.json(assetJson(found));
        }
        if (method === "GET") {
          return new Response(found.bytes, { status: 200, headers: { "content-length": String(found.bytes.length) } });
        }
      }
    }
    return Response.json({ message: `unexpected ${method} ${url.href}` }, { status: 404 });
  };
  return {
    assets,
    release,
    requests,
    fetchImpl,
    failUpload: (name) => { failNextUpload = name; },
    failRename: () => { failNextRename = true; },
    dropResponse: (name) => { dropNextResponse = name; },
  };
}

function publishFixture() {
  const oldModel = Buffer.from(JSON.stringify({ trained: true, weights: "old-weight-bytes" }));
  const newModel = Buffer.from(JSON.stringify({ trained: true, weights: "new-weight-bytes" }));
  const text = Buffer.from(JSON.stringify({ text: "unchanged" }));
  const field = Buffer.from("field-bytes");
  const oldManifest = {
    version: "2026.12.30.2",
    publishedAt: "2026-12-30T00:00:00.000Z",
    files: [
      { name: "own-model.json", sha256: sha256Hex(oldModel), size: oldModel.length },
      { name: "text-model.json", sha256: sha256Hex(text), size: text.length },
      { name: "own-field.bin", sha256: sha256Hex(field), size: field.length },
    ],
  };
  const newManifest = {
    version: "2026.12.31.1",
    publishedAt: "2026-12-31T00:00:00.000Z",
    files: [
      { name: "own-model.json", sha256: sha256Hex(newModel), size: newModel.length },
      { name: "text-model.json", sha256: sha256Hex(text), size: text.length },
      { name: "own-field.bin", sha256: sha256Hex(field), size: field.length },
    ],
  };
  const oldManifestBuffer = Buffer.from(JSON.stringify(oldManifest));
  const nextManifestBuffer = Buffer.from(`${JSON.stringify(newManifest, null, 2)}\n`);
  const fake = fakeRelease([
    { name: "own-model.json", bytes: oldModel },
    { name: "text-model.json", bytes: text },
    { name: "own-field.bin", bytes: field },
    { name: "manifest.json", bytes: oldManifestBuffer },
  ]);
  const textId = fake.assets.get("text-model.json").id;
  const fieldId = fake.assets.get("own-field.bin").id;
  const args = {
    release: fake.release(),
    token: "test-token",
    state: { manifest: oldManifest, manifestBuffer: oldManifestBuffer, modelBuffer: oldModel, model: {} },
    manifest: newManifest,
    manifestBuffer: nextManifestBuffer,
    modelBuffer: newModel,
    parseManifest: (value) => value,
    parseModel: (textValue) => JSON.parse(textValue),
    validateModel: (value) => value,
  };
  return { oldModel, newModel, oldManifestBuffer, nextManifestBuffer, fake, args, textId, fieldId };
}

async function withFetch(fetchImpl, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("a release publish stages the model, renames it into place and leaves shared files alone", async () => {
  const fixture = publishFixture();
  const result = await withFetch(fixture.fake.fetchImpl, () => publishReleaseAssets(fixture.args));
  assert.equal(result.manifest.version, "2026.12.31.1");
  assert.equal(fixture.fake.assets.get("own-model.json").bytes.equals(fixture.newModel), true);
  assert.equal(fixture.fake.assets.get("manifest.json").bytes.equals(fixture.nextManifestBuffer), true);
  assert.equal(fixture.fake.assets.has("own-model.json.staging"), false);
  assert.equal(fixture.fake.assets.get("text-model.json").id, fixture.textId);
  assert.equal(fixture.fake.assets.get("own-field.bin").id, fixture.fieldId);
  assert.ok(fixture.fake.requests.some((line) => line.startsWith("PATCH ") && line.includes("/releases/assets/")));
  assert.equal(fixture.fake.requests.some((line) => line.includes(`/releases/assets/${fixture.textId}`)), false);
  assert.equal(fixture.fake.requests.some((line) => line.includes(`/releases/assets/${fixture.fieldId}`)), false);
});

test("a failed rename restores the previous model and leaves the manifest alone", async () => {
  const fixture = publishFixture();
  fixture.fake.failRename();
  await withFetch(fixture.fake.fetchImpl, async () => {
    await assert.rejects(
      () => publishReleaseAssets(fixture.args),
      /previous live release was restored/,
    );
  });
  assert.equal(fixture.fake.assets.get("own-model.json").bytes.equals(fixture.oldModel), true);
  assert.equal(fixture.fake.assets.get("manifest.json").bytes.equals(fixture.oldManifestBuffer), true);
  assert.equal(fixture.fake.assets.has("own-model.json.staging"), false);
  assert.equal(fixture.fake.assets.get("text-model.json").id, fixture.textId);
  assert.equal(fixture.fake.assets.get("own-field.bin").id, fixture.fieldId);
});

test("a timed-out upload that landed is reused instead of uploaded twice", async () => {
  const fixture = publishFixture();
  fixture.fake.dropResponse("own-model.json.staging");
  const result = await withFetch(fixture.fake.fetchImpl, () => publishReleaseAssets(fixture.args));
  assert.equal(result.manifest.version, "2026.12.31.1");
  assert.equal(fixture.fake.assets.get("own-model.json").bytes.equals(fixture.newModel), true);
  const stagingUploads = fixture.fake.requests.filter((line) => line.includes("uploads.test") && line.includes("own-model.json.staging"));
  assert.equal(stagingUploads.length, 1);
});

test("a failed manifest upload puts the previous model and manifest back", async () => {
  const fixture = publishFixture();
  fixture.fake.failUpload("manifest.json");
  let message = "";
  await withFetch(fixture.fake.fetchImpl, async () => {
    await assert.rejects(
      () => publishReleaseAssets(fixture.args),
      (error) => {
        message = error.message;
        return /previous live release was restored/.test(message);
      },
    );
  });
  assert.match(message, /validation failed/i);
  assert.equal(fixture.fake.assets.get("own-model.json").bytes.equals(fixture.oldModel), true);
  assert.equal(fixture.fake.assets.get("manifest.json").bytes.equals(fixture.oldManifestBuffer), true);
  assert.equal(fixture.fake.assets.has("own-model.json.staging"), false);
  assert.equal(fixture.fake.assets.get("text-model.json").id, fixture.textId);
  assert.equal(fixture.fake.assets.get("own-field.bin").id, fixture.fieldId);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodePng } from "../dist-electron/meshTexture.js";
import {
  AI_IMAGE_TOOL_DEF,
  featherCutout,
  imageAssetUrl,
  imageNegativePrompt,
  imagePromptFor,
  isBlankImage,
  normalizeImageKind,
  normalizeImageSize,
  normalizeTransparent,
  painterSizeFor,
  runAiImageTool,
} from "../dist-electron/imageTool.js";

function testRgba(size = 64) {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      const center = Math.abs(x - size / 2) < size * 0.22 && Math.abs(y - size / 2) < size * 0.22;
      rgba[at] = center ? 220 : 238;
      rgba[at + 1] = center ? 54 : 238;
      rgba[at + 2] = center ? 32 : 238;
      rgba[at + 3] = 255;
    }
  }
  return rgba;
}

function testPng(size = 64) {
  return encodePng(size, size, Buffer.from(testRgba(size)), 3);
}

test("image assets use StudioForge's own free painter, never Roblox AI", () => {
  const url = imageAssetUrl("cracked neon rune", "decal", 1024, 42);
  const parsed = new URL(url);
  assert.equal(parsed.hostname, "image.pollinations.ai");
  assert.equal(parsed.searchParams.get("seed"), "42");
  assert.doesNotMatch(url, /roblox\.com|roblox\.ai|generate_mesh|generate_material/i);
  assert.match(decodeURIComponent(parsed.pathname), /cracked neon rune/i);
  assert.match(imagePromptFor("texture", "rusted steel"), /Seamless tileable/i);
  assert.match(imagePromptFor("decal", "a fox spirit"), /no text/i);
  assert.equal(AI_IMAGE_TOOL_DEF.function.name, "generate_image");
  assert.ok(AI_IMAGE_TOOL_DEF.function.parameters.properties.kind.enum.includes("texture"));
});

test("image kind and size are normalized to safe supported values", () => {
  assert.equal(normalizeImageKind("texture"), "texture");
  assert.equal(normalizeImageKind("unknown"), "decal");
  assert.equal(normalizeImageSize(undefined, "icon"), 512);
  assert.equal(normalizeImageSize(99999, "decal"), 2048);
  assert.equal(normalizeImageSize(1, "decal"), 256);
  assert.equal(normalizeImageSize(700, "decal"), 704);
});

test("a generated image is decoded, saved as a real PNG and reported honestly", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-image-"));
  let requested = "";
  try {
    const result = await runAiImageTool(
      { prompt: "cracked neon rune", kind: "texture", size: 512 },
      {
        directory,
        seed: 7,
        now: new Date("2026-01-02T03:04:05.000Z"),
        fetchImpl: async (url) => {
          requested = String(url);
          return new Response(testPng(), { status: 200, headers: { "content-type": "image/png" } });
        },
        decodeImageImpl: async () => ({ width: 64, height: 64, data: testRgba() }),
      },
    );
    assert.equal(result.kind, "texture");
    assert.equal(result.width, 64);
    assert.equal(result.height, 64);
    assert.equal(result.provider, "Pollinations free painter");
    assert.equal(result.fallback, false);
    assert.equal(fs.existsSync(result.path), true);
    assert.equal(fs.readFileSync(result.path).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.match(result.path, /texture-cracked-neon-rune-2026-01-02T03-04-05-000Z\.png$/);
    assert.equal(new URL(requested).hostname, "image.pollinations.ai");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("empty prompts fail, while a bad painter response falls back to a real offline asset", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-image-"));
  try {
    await assert.rejects(
      () => runAiImageTool({ prompt: "" }, { directory }),
      /Describe the image/i,
    );
    const result = await runAiImageTool(
      { prompt: "a rune", kind: "icon", size: 256 },
      {
        directory,
        retryDelaysMs: [],
        fetchImpl: async () => new Response("not an image", { status: 200, headers: { "content-type": "image/png" } }),
      },
    );
    assert.equal(result.fallback, true);
    assert.match(result.provider, /offline/i);
    assert.equal(fs.existsSync(result.path), true);
    assert.equal(fs.readFileSync(result.path).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a busy painter still produces a deterministic offline image without Roblox AI", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-image-"));
  try {
    const result = await runAiImageTool(
      { prompt: "a cracked neon rune shield", kind: "decal", size: 256 },
      {
        directory,
        retryDelaysMs: [],
        now: new Date("2026-02-03T04:05:06.000Z"),
        fetchImpl: async () => new Response("busy", { status: 503, headers: { "content-type": "text/plain" } }),
      },
    );
    assert.equal(result.fallback, true);
    assert.match(result.fallbackReason, /HTTP 503|free image/i);
    assert.match(result.provider, /StudioForge procedural fallback/);
    assert.equal(result.transparent, true);
    assert.equal(fs.existsSync(result.path), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the requested size is the size that is saved", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-image-"));
  let preferred = 0;
  try {
    const result = await runAiImageTool(
      { prompt: "a rune", kind: "icon", size: 256 },
      {
        directory,
        seed: 5,
        fetchImpl: async () => new Response(testPng(), { status: 200, headers: { "content-type": "image/png" } }),
        decodeImageImpl: async (_bytes, size) => {
          preferred = size;
          return { width: size, height: size, data: testRgba(size) };
        },
      },
    );
    assert.equal(preferred, 256, "the decoder is asked for the requested size, not a minimum");
    assert.equal(result.width, 256);
    assert.equal(result.height, 256);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("small assets are painted larger and shrunk for cleaner edges", () => {
  assert.equal(painterSizeFor(512), 1024);
  assert.equal(painterSizeFor(256), 512);
  assert.equal(painterSizeFor(768), 1536);
  assert.equal(painterSizeFor(1024), 1024);
  assert.equal(painterSizeFor(2048), 2048);
});

test("transparency is chosen per kind and can be overridden", () => {
  assert.equal(normalizeTransparent(undefined, "decal"), true);
  assert.equal(normalizeTransparent(undefined, "icon"), true);
  assert.equal(normalizeTransparent(undefined, "texture"), false);
  assert.equal(normalizeTransparent(undefined, "ui"), false);
  assert.equal(normalizeTransparent(false, "decal"), false);
  assert.equal(normalizeTransparent(true, "texture"), true);
  // A cut-out needs a backdrop with nothing painted on it to cut around.
  assert.match(imagePromptFor("decal", "a cleaver", true), /no shadow/);
  assert.doesNotMatch(imagePromptFor("decal", "a cleaver", false), /no shadow/);
});

test("a texture asked for alpha is cut out, and a decal told to keep its backdrop is not", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-image-"));
  const painter = async () => new Response(testPng(), { status: 200, headers: { "content-type": "image/png" } });
  const decoder = async () => ({ width: 64, height: 64, data: testRgba() });
  try {
    const cut = await runAiImageTool(
      { prompt: "rust flake", kind: "texture", size: 256, transparent: true },
      { directory, seed: 3, fetchImpl: painter, decodeImageImpl: decoder },
    );
    assert.equal(cut.transparent, true, "the grey backdrop should become alpha");
    const kept = await runAiImageTool(
      { prompt: "a fox spirit", kind: "decal", size: 256, transparent: false },
      { directory, seed: 4, fetchImpl: painter, decodeImageImpl: decoder },
    );
    assert.equal(kept.transparent, false, "an explicit false keeps the painted backdrop");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the painter is told what to avoid, and asked for alpha when the asset needs it", () => {
  const alpha = new URL(imageAssetUrl("a cleaver", "decal", 1024, 9, true));
  assert.match(alpha.searchParams.get("negative_prompt"), /watermark/);
  assert.match(alpha.searchParams.get("negative_prompt"), /cast shadow/);
  assert.equal(alpha.searchParams.get("transparent"), "true");
  const opaque = new URL(imageAssetUrl("grass", "texture", 1024, 9, false));
  assert.doesNotMatch(opaque.searchParams.get("negative_prompt"), /cast shadow/);
  assert.equal(opaque.searchParams.get("transparent"), null);
  assert.match(imageNegativePrompt(true), /vignette/);
  assert.doesNotMatch(imageNegativePrompt(false), /vignette/);
});

test("a blank generation is a failure, not an asset", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-image-"));
  try {
    const flat = new Uint8Array(64 * 64 * 4).fill(200);
    assert.equal(isBlankImage({ width: 64, height: 64, data: flat }), true);
    assert.equal(isBlankImage({ width: 64, height: 64, data: testRgba() }), false);
    const result = await runAiImageTool(
      { prompt: "a cracked rune", kind: "decal", size: 256 },
      {
        directory,
        retryDelaysMs: [],
        fetchImpl: async () => new Response(testPng(), { status: 200, headers: { "content-type": "image/png" } }),
        decodeImageImpl: async () => ({ width: 64, height: 64, data: flat }),
      },
    );
    assert.equal(result.fallback, true);
    assert.match(result.fallbackReason, /blank/i);
    assert.equal(fs.existsSync(result.path), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the cut-out edge loses its backdrop fringe instead of keeping a halo", () => {
  const size = 9;
  const data = new Uint8Array(size * size * 4);
  for (let index = 0; index < size * size; index += 1) {
    const at = index * 4;
    data[at] = 238;
    data[at + 1] = 238;
    data[at + 2] = 238;
    data[at + 3] = 0;
  }
  const paint = (x, y, [r, g, b], a) => {
    const at = (y * size + x) * 4;
    data[at] = r;
    data[at + 1] = g;
    data[at + 2] = b;
    data[at + 3] = a;
  };
  paint(4, 4, [220, 54, 32], 255);
  // This subject pixel still carries the backdrop colour: that is the halo.
  paint(3, 4, [236, 236, 236], 255);
  const edged = featherCutout({ width: size, height: size, data });
  assert.equal(edged.data[(4 * size + 3) * 4 + 3], 0, "the fringe pixel becomes transparent");
  assert.equal(edged.data[(4 * size + 4) * 4 + 3], 255, "the subject itself stays opaque");
});
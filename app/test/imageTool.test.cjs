// Image asset generator (generate_image) and the procedural texture engine:
// power-of-two seamless textures, blank-reply seed retry, offline fallback motifs and
// prompt/negative quality.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  normalizeImageKind,
  normalizeImageSize,
  normalizeTransparent,
  imagePromptFor,
  imageNegativePrompt,
  imageAssetUrl,
  makeSeamless,
  seamError,
  isBlankImage,
  runAiImageTool,
  aiImageResultText,
} = require("../dist-electron/imageTool.js");
const { encodePng } = require("../dist-electron/meshTexture.js");
const { generateFallbackImage } = require("../dist-electron/imageFallback.js");
const { resolveTextureStyle, generateTextureImage, TEXTURE_PATTERNS } = require("../dist-electron/textureModel.js");

function busyImage(size, seed = 1) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = (x * 7 + seed * 31) % 256;
      data[at + 1] = (y * 11 + seed * 17) % 256;
      data[at + 2] = ((x ^ y) * 5 + seed * 3) % 256;
      data[at + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

function flatImage(size, colour = [128, 128, 128, 255]) {
  const data = new Uint8Array(size * size * 4);
  for (let at = 0; at < data.length; at += 4) {
    data[at] = colour[0];
    data[at + 1] = colour[1];
    data[at + 2] = colour[2];
    data[at + 3] = colour[3];
  }
  return { width: size, height: size, data };
}

function pngOf(image) {
  return encodePng(image.width, image.height, Buffer.from(image.data), 6);
}

function fakeResponse(bytes, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        if (key === "content-type") return "image/png";
        if (key === "content-length") return String(bytes.length);
        return null;
      },
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    async text() {
      return "";
    },
  };
}

function tempDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sf-image-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Mean colour step between neighbouring pixels across the middle row and column, for a seam
 *  comparison: a periodic texture has a wrap step about as large as a normal inside step. */
function interiorStep(image) {
  const { width, height, data } = image;
  let total = 0;
  let count = 0;
  const row = Math.floor(height / 2);
  for (let x = 1; x < width - 2; x += 1) {
    const a = (row * width + x + 1) * 4;
    const b = (row * width + x) * 4;
    total += Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
    count += 3;
  }
  const column = Math.floor(width / 2);
  for (let y = 1; y < height - 2; y += 1) {
    const a = ((y + 1) * width + column) * 4;
    const b = (y * width + column) * 4;
    total += Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
    count += 3;
  }
  return total / Math.max(1, count);
}

/** Mean RGB step across one wrap edge of the tile: axis "x" is left/right, "y" is top/bottom. */
function wrapStep(image, axis) {
  const { width, height, data } = image;
  let total = 0;
  let count = 0;
  const step = (a, b) => {
    total += Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
    count += 3;
  };
  if (axis === "x") {
    for (let y = 0; y < height; y += 1) step((y * width) * 4, (y * width + width - 1) * 4);
  } else {
    for (let x = 0; x < width; x += 1) step(x * 4, ((height - 1) * width + x) * 4);
  }
  return total / Math.max(1, count);
}

/** Mean RGB step between neighbours along the middle row (axis "x") or middle column (axis "y"). */
function insideAxisStep(image, axis) {
  const { width, height, data } = image;
  let total = 0;
  let count = 0;
  const step = (a, b) => {
    total += Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
    count += 3;
  };
  if (axis === "x") {
    const y = Math.floor(height / 2);
    for (let x = 0; x < width - 1; x += 1) step((y * width + x) * 4, (y * width + x + 1) * 4);
  } else {
    const x = Math.floor(width / 2);
    for (let y = 0; y < height - 1; y += 1) step((y * width + x) * 4, ((y + 1) * width + x) * 4);
  }
  return total / Math.max(1, count);
}

test("image sizes snap textures to power-of-two sides and keep decals on the 64px grid", () => {
  assert.equal(normalizeImageKind("texture"), "texture");
  assert.equal(normalizeImageKind("poster"), "decal");
  assert.equal(normalizeImageSize(700, "texture"), 512);
  assert.equal(normalizeImageSize(768, "texture"), 1024);
  assert.equal(normalizeImageSize(1500, "texture"), 2048);
  assert.equal(normalizeImageSize(300, "texture"), 256);
  assert.equal(normalizeImageSize(undefined, "texture"), 1024);
  assert.equal(normalizeImageSize(undefined, "icon"), 512);
  assert.equal(normalizeImageSize(700, "decal"), 704);
  assert.equal(normalizeImageSize(100, "decal"), 256);
  assert.equal(normalizeTransparent(undefined, "icon"), true);
  assert.equal(normalizeTransparent(undefined, "decal"), true);
  assert.equal(normalizeTransparent(undefined, "texture"), false);
  assert.equal(normalizeTransparent(undefined, "ui"), false);
  assert.equal(normalizeTransparent(false, "icon"), false);
});

test("texture prompts and negative prompts ask for a flat, edge-to-edge, seam-free sample", () => {
  const prompt = imagePromptFor("texture", "lava");
  assert.match(prompt, /Seamless tileable game texture of lava/);
  assert.match(prompt, /filling the frame edge to edge/);
  assert.match(prompt, /no vignette/);
  assert.match(prompt, /no central subject/);
  const negative = imageNegativePrompt(false, "texture");
  assert.match(negative, /vignette/);
  assert.match(negative, /central object/);
  assert.match(negative, /horizon/);
  assert.doesNotMatch(imageNegativePrompt(false, "decal"), /vignette/);
  assert.match(imageNegativePrompt(true, "decal"), /drop shadow/);
  assert.match(imageNegativePrompt(true, "texture"), /drop shadow/);
  const url = new URL(imageAssetUrl("lava", "texture", 1024, 42, false));
  assert.equal(url.searchParams.get("width"), "1024");
  assert.equal(url.searchParams.get("seed"), "42");
  assert.match(url.searchParams.get("negative_prompt"), /vignette/);
  assert.equal(url.searchParams.get("transparent"), null);
  const decalUrl = new URL(imageAssetUrl("lava", "decal", 512, 7, true));
  assert.equal(decalUrl.searchParams.get("transparent"), "true");
  assert.match(decalUrl.searchParams.get("negative_prompt"), /drop shadow/);
});

test("makeSeamless turns a painted gradient into a tile without a visible edge", () => {
  const width = 128;
  const height = 128;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      data[at] = Math.round((255 * x) / (width - 1));
      data[at + 1] = Math.round((255 * y) / (height - 1));
      data[at + 2] = (x * 7 + y * 13) % 256;
      data[at + 3] = 255;
    }
  }
  const gradient = { width, height, data };
  const before = seamError(gradient);
  assert.ok(before > 80, `gradient must start with a hard seam (was ${before})`);
  const healed = makeSeamless(gradient);
  assert.equal(healed.width, width);
  assert.equal(healed.height, height);
  assert.equal(healed.data.length, data.length);
  assert.ok(seamError(healed) < 1.5, `seam after healing was ${seamError(healed)}`);
  assert.equal(seamError(healed) < before / 20, true);
  // A busy image keeps its content and still tiles, and the alpha channel stays intact.
  const busy = makeSeamless(busyImage(96, 5));
  assert.ok(seamError(busy) < 2, `busy seam after healing was ${seamError(busy)}`);
  for (let at = 3; at < busy.data.length; at += 4) assert.equal(busy.data[at], 255);
  // The interior is not flattened: the healed image still varies like the original.
  assert.ok(interiorStep(busy) > 2, `healed interior step was ${interiorStep(busy)}`);
  // A flat image stays flat.
  const flat = makeSeamless(flatImage(32, [40, 80, 120, 255]));
  for (let at = 0; at < flat.data.length; at += 4) {
    assert.deepEqual([flat.data[at], flat.data[at + 1], flat.data[at + 2], flat.data[at + 3]], [40, 80, 120, 255]);
  }
});

test("runAiImageTool paints a texture, saves the PNG and reports the seamless tile", async (t) => {
  const directory = tempDirectory(t);
  const urls = [];
  const painted = busyImage(256, 3);
  const result = await runAiImageTool(
    { prompt: "lava", kind: "texture", size: 768 },
    {
      directory,
      seed: 11,
      fetchImpl: async (url) => {
        urls.push(String(url));
        return fakeResponse(pngOf(painted));
      },
      decodeImageImpl: async () => painted,
    },
  );
  assert.equal(result.fallback, false);
  assert.equal(result.kind, "texture");
  assert.equal(result.provider, "Pollinations free painter");
  assert.equal(result.width, 256);
  assert.equal(result.height, 256);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /width=1024/, "a 768px texture ask is painted at the power-of-two 1024 size");
  assert.match(urls[0], /negative_prompt=/, "texture requests carry the texture negative prompt");
  assert.ok(fs.existsSync(result.path));
  const saved = fs.readFileSync(result.path);
  assert.equal(saved.length, result.bytes);
  assert.deepEqual([...saved.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(typeof result.seam, "number", "a healed texture result reports its measured wrap step");
  assert.ok(result.seam < 2, `healed wrap step was ${result.seam}`);
  assert.equal(result.seam, Math.round(seamError(makeSeamless(painted)) * 10) / 10, "the reported seam is the measured wrap step of the healed image");
  const text = aiImageResultText("lava", result);
  assert.match(text, /Seamless tile/);
  assert.match(text, /power-of-two size/);
  assert.match(text, /measured wrap step/);
  assert.doesNotMatch(aiImageResultText("lava", { ...result, kind: "decal" }), /Seamless tile/);
  assert.doesNotMatch(aiImageResultText("lava", { ...result, transparent: true }), /Seamless tile/);
});

test("a blank painter reply is retried with a new seed before the offline fallback", async (t) => {
  const directory = tempDirectory(t);
  const urls = [];
  const seeds = [];
  let decodeCalls = 0;
  const result = await runAiImageTool(
    { prompt: "lava", kind: "texture", size: 256 },
    {
      directory,
      seed: 100,
      fetchImpl: async (url) => {
        urls.push(String(url));
        seeds.push(new URL(String(url)).searchParams.get("seed"));
        return fakeResponse(pngOf(busyImage(64, 2)));
      },
      decodeImageImpl: async () => {
        decodeCalls += 1;
        return decodeCalls === 1 ? flatImage(64) : busyImage(64, 4);
      },
    },
  );
  assert.equal(result.fallback, false);
  assert.equal(decodeCalls, 2);
  assert.equal(urls.length, 2);
  assert.equal(urls[0] !== urls[1], true);
  assert.equal(seeds[0] !== seeds[1], true, "the retry must use a new seed");
  assert.equal(isBlankImage(flatImage(64)), true);
  assert.equal(isBlankImage(busyImage(64, 4)), false);
});

test("all-blank painter replies fall back to the offline procedural asset with the reason", async (t) => {
  const directory = tempDirectory(t);
  let fetches = 0;
  const result = await runAiImageTool(
    { prompt: "gold coin", kind: "icon", size: 256 },
    {
      directory,
      seed: 5,
      fetchImpl: async () => {
        fetches += 1;
        return fakeResponse(pngOf(flatImage(64)));
      },
      decodeImageImpl: async () => flatImage(64),
    },
  );
  assert.equal(fetches, 2, "one retry with a new seed, then the offline painter");
  assert.equal(result.fallback, true);
  assert.equal(result.kind, "icon");
  assert.match(result.provider, /procedural fallback/);
  assert.match(result.fallbackReason, /nearly blank/);
  assert.ok(fs.existsSync(result.path));
  assert.match(aiImageResultText("gold coin", result), /offline procedural asset/);
});

test("a failed painter request falls back to a tileable offline texture", async (t) => {
  const directory = tempDirectory(t);
  const result = await runAiImageTool(
    { prompt: "grass", kind: "texture", size: 300 },
    {
      directory,
      fetchImpl: async () => {
        throw new Error("offline");
      },
    },
  );
  assert.equal(result.fallback, true);
  assert.equal(result.kind, "texture");
  assert.equal(result.width, 256, "texture fallback keeps the power-of-two size");
  assert.equal(result.height, 256);
  assert.match(result.provider, /procedural fallback/);
  assert.ok(fs.existsSync(result.path));
  assert.equal(typeof result.seam, "number", "the offline texture reports its measured wrap step too");
  assert.match(aiImageResultText("grass", result), /Seamless tile/);
  assert.match(aiImageResultText("grass", result), /measured wrap step/);
});

test("a transparent painter decal is cut out to a real alpha PNG", async (t) => {
  const directory = tempDirectory(t);
  const size = 96;
  const image = flatImage(size, [230, 230, 230, 255]);
  for (let y = 28; y < 68; y += 1) {
    for (let x = 28; x < 68; x += 1) {
      const at = (y * size + x) * 4;
      image.data[at] = 120;
      image.data[at + 1] = 30;
      image.data[at + 2] = 40;
    }
  }
  const result = await runAiImageTool(
    { prompt: "a red gem", kind: "decal", size: 256 },
    {
      directory,
      seed: 3,
      fetchImpl: async () => fakeResponse(pngOf(image)),
      decodeImageImpl: async () => image,
    },
  );
  assert.equal(result.fallback, false);
  assert.equal(result.transparent, true, "the studio backdrop is removed, so the saved PNG has alpha");
  assert.equal(result.seam, undefined, "a cut-out image is not a tile, so it has no wrap measurement");
  assert.match(aiImageResultText("a red gem", result), /transparent background/);
  // A transparent texture is cut out, not healed: the result text must not claim a seamless tile for it.
  const cutTexture = await runAiImageTool(
    { prompt: "lava", kind: "texture", transparent: true, size: 256 },
    {
      directory,
      seed: 4,
      fetchImpl: async () => fakeResponse(pngOf(image)),
      decodeImageImpl: async () => image,
    },
  );
  assert.equal(cutTexture.transparent, true);
  assert.equal(cutTexture.seam, undefined);
  assert.doesNotMatch(aiImageResultText("lava", cutTexture), /Seamless tile/);
});

test("the texture engine resolves the new material styles and patterns", () => {
  const cases = [
    ["grass", "grass", "blades"],
    ["sandy beach", "sand", "dunes"],
    ["snowy mountain", "snow", "dunes"],
    ["ocean water", "water", "waves"],
    ["red brick wall", "brick", "bricks"],
    ["blue denim fabric", "fabric", "weave"],
    ["concrete floor", "concrete", "speckles"],
    ["wood planks", "wood", "planks"],
    ["polished wood", "wood", "wood"],
    ["glowing lava", "lava", "cracks"],
    ["galaxy nebula", "galaxy", "nebula"],
  ];
  for (const [prompt, styleId, pattern] of cases) {
    const style = resolveTextureStyle(prompt);
    assert.equal(style.id, styleId, `${prompt}: style`);
    assert.equal(style.pattern, pattern, `${prompt}: pattern`);
    assert.equal(style.colors.length, 4, `${prompt}: palette`);
  }
  for (const pattern of ["bricks", "planks", "blades", "dunes", "waves", "weave"]) {
    assert.equal(TEXTURE_PATTERNS.includes(pattern), true, `missing pattern ${pattern}`);
  }
  // Colour words still steer the palette: "blue fabric" is blue, not default indigo.
  const blue = resolveTextureStyle("blue fabric");
  assert.equal(blue.id, "fabric");
  assert.ok(blue.colors[1][2] > blue.colors[1][0], "blue fabric should have a blue mid tone");
});

test("procedural textures for the new materials tile without a seam and are not flat", () => {
  const prompts = ["grass", "sand", "snow", "water", "brick", "fabric", "concrete", "wood planks"];
  const seen = new Set();
  for (const prompt of prompts) {
    const image = generateTextureImage(prompt, { size: 128 });
    assert.equal(image.width, 128);
    assert.equal(image.height, 128);
    assert.equal(image.data.length, 128 * 128 * 4);
    const seam = seamError(image);
    const inside = interiorStep(image);
    assert.ok(seam <= inside * 1.6 + 1, `${prompt}: seam ${seam.toFixed(1)} vs interior step ${inside.toFixed(1)}`);
    let low = 255;
    let high = 0;
    for (let at = 0; at < image.data.length; at += 4) {
      const level = image.data[at] + image.data[at + 1] + image.data[at + 2];
      if (level < low) low = level;
      if (level > high) high = level;
    }
    assert.ok(high - low > 80, `${prompt}: texture is nearly flat (range ${high - low})`);
    seen.add(image.method);
  }
  assert.equal(seen.size, prompts.length, "each material resolves to its own method");
  // Per-axis tile check at a real texture size: a seam on one axis only must not pass.
  for (const prompt of prompts) {
    const tiled = generateTextureImage(prompt, { size: 512 });
    for (const axis of ["x", "y"]) {
      const wrap = wrapStep(tiled, axis);
      const inside = insideAxisStep(tiled, axis);
      assert.ok(wrap <= inside * 1.6 + 1, `${prompt} ${axis}: wrap step ${wrap.toFixed(1)} vs inside step ${inside.toFixed(1)} at 512px`);
    }
  }
  // The checker pattern has hard cell edges, so its wrap edge must simply look like one more cell edge:
  // not a merged pair of cells (zero step) and not a doubled cell (step far above the largest inside edge).
  const checker = generateTextureImage("checker tiles", { size: 128 });
  const row = 64;
  let largestInside = 0;
  for (let x = 1; x < 126; x += 1) {
    const a = (row * 128 + x + 1) * 4;
    const b = (row * 128 + x) * 4;
    const step = Math.abs(checker.data[a] - checker.data[b]) + Math.abs(checker.data[a + 1] - checker.data[b + 1]) + Math.abs(checker.data[a + 2] - checker.data[b + 2]);
    if (step > largestInside) largestInside = step;
  }
  const checkerSeam = seamError(checker);
  assert.ok(checkerSeam > 10, `checker wrap edge must alternate cells (step ${checkerSeam.toFixed(1)})`);
  assert.ok(checkerSeam <= largestInside * 1.15 + 1, `checker wrap edge step ${checkerSeam.toFixed(1)} vs largest inside edge ${largestInside}`);
});

test("offline icon fallback paints a visible motif for the new subjects", async (t) => {
  const cases = [
    ["gold coin", "coin"],
    ["red heart", "heart"],
    ["king crown", "crown"],
    ["golden key", "key"],
    ["treasure chest", "chest"],
    ["lightning bolt", "bolt"],
    ["green leaf", "leaf"],
    ["mystic eye", "eye"],
    ["snowflake", "snowflake"],
    ["wolf paw", "paw"],
    ["arrow", "arrow"],
    ["ghost", "ghost"],
  ];
  for (const [prompt, motif] of cases) {
    const fallback = generateFallbackImage("icon", prompt, 96);
    assert.ok(fallback.method.startsWith(`${motif}:`), `${prompt}: expected motif ${motif}, got ${fallback.method}`);
    assert.equal(fallback.image.width, 96);
    let opaque = 0;
    for (let at = 3; at < fallback.image.data.length; at += 4) {
      if (fallback.image.data[at] > 200) opaque += 1;
    }
    const share = opaque / (96 * 96);
    assert.ok(share > 0.04 && share < 0.75, `${prompt}: opaque share ${share.toFixed(2)} is not a readable emblem`);
    assert.equal(fallback.image.data[3], 0, `${prompt}: corner must be transparent for a cut-out icon`);
  }
  const ui = generateFallbackImage("ui", "fantasy shop", 64);
  assert.equal(ui.image.width, 64);
  assert.equal(ui.image.data[3], 255, "UI background stays opaque");
  const texture = generateFallbackImage("texture", "grass", 128);
  assert.match(texture.method, /^grass:blades/);
  assert.ok(seamError(texture.image) <= interiorStep(texture.image) * 1.6 + 1);
});

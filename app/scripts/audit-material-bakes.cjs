/**
 * Audit representative material bakes through the same unwrap + bake path the app's mesh CPU
 * worker uses. This is deliberately an inspection tool, not a unit test: it writes the maps and
 * measurable image statistics so a regression in family identity or detail is visible even when
 * parameter-space assertions still pass.
 *
 * Usage: node scripts/audit-material-bakes.cjs build/material-audit [size]
 */
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const root = path.join(__dirname, "..");
const { generateOwnModel } = require(path.join(root, "dist-electron", "ownVoxelModel.js"));
const { unwrapGlbAtlas } = require(path.join(root, "dist-electron", "meshAtlas.js"));
const { generateSurfaceTexture } = require(path.join(root, "dist-electron", "surfaceTexture.js"));
const {
  explicitSurfaceFamily,
  familyForPrompt,
} = require(path.join(root, "dist-electron", "generatedMaterial.js"));

const OUT = path.resolve(root, process.argv[2] || "build/material-audit");
const SIZE = Number(process.argv[3] || 512);
const COVER_SIDE = 256;
const PROMPTS = [
  { name: "lava", prompt: "lava" },
  { name: "marble", prompt: "white marble" },
  { name: "wood", prompt: "a wooden chair" },
  { name: "metal", prompt: "brushed steel" },
  { name: "fabric", prompt: "woven fabric" },
];
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

function parseGlb(glb) {
  const buffer = Buffer.from(glb);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(buffer.toString("utf8", start, start + length));
    else if (type === 0x004e4942) bin = buffer.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  return { json, bin };
}

function accessor(json, bin, index) {
  const entry = json.accessors[index];
  const view = json.bufferViews[entry.bufferView];
  const channels = COMPONENTS[entry.type];
  const bytes = BYTES[entry.componentType];
  const stride = view.byteStride || channels * bytes;
  const start = (view.byteOffset || 0) + (entry.byteOffset || 0);
  return {
    count: entry.count,
    channels,
    read: (element, channel) => {
      const at = start + element * stride + channel * bytes;
      if (entry.componentType === 5126) return bin.readFloatLE(at);
      if (entry.componentType === 5125) return bin.readUInt32LE(at);
      const value = entry.componentType === 5123 ? bin.readUInt16LE(at) : bin.readUInt8(at);
      return entry.normalized ? value / (entry.componentType === 5123 ? 65535 : 255) : value;
    },
  };
}

function decodePng(buffer) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colourType = 6;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colourType = data[9];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const channels = colourType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const data = Buffer.alloc(width * height * channels);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = data.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      row[x] = value & 255;
    }
    previous = row;
  }
  return { width, height, channels, data };
}

function image(json, bin, imageIndex) {
  const view = json.bufferViews[json.images[imageIndex].bufferView];
  const start = view.byteOffset || 0;
  return decodePng(bin.subarray(start, start + view.byteLength));
}

/** UV coverage at a coarse fixed grid; enough to avoid empty-atlas gutters in the statistics. */
function coverage(uvs, indices) {
  const covered = new Uint8Array(COVER_SIDE * COVER_SIDE);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const au = uvs[a * 2], av = uvs[a * 2 + 1];
    const bu = uvs[b * 2], bv = uvs[b * 2 + 1];
    const cu = uvs[c * 2], cv = uvs[c * 2 + 1];
    const area2 = (bu - au) * (cv - av) - (cu - au) * (bv - av);
    if (Math.abs(area2) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(au, bu, cu) * COVER_SIDE));
    const x1 = Math.min(COVER_SIDE - 1, Math.ceil(Math.max(au, bu, cu) * COVER_SIDE));
    const y0 = Math.max(0, Math.floor((1 - Math.max(av, bv, cv)) * COVER_SIDE));
    const y1 = Math.min(COVER_SIDE - 1, Math.ceil((1 - Math.min(av, bv, cv)) * COVER_SIDE));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const px = (x + 0.5) / COVER_SIDE;
        const py = 1 - (y + 0.5) / COVER_SIDE;
        const w0 = ((bu - px) * (cv - py) - (cu - px) * (bv - py)) / area2;
        const w1 = ((cu - px) * (av - py) - (au - px) * (cv - py)) / area2;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        covered[y * COVER_SIDE + x] = 1;
      }
    }
  }
  return covered;
}

function paintedPixels(map, covered) {
  const pixels = [];
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const cx = Math.min(COVER_SIDE - 1, Math.floor((x / map.width) * COVER_SIDE));
      const cy = Math.min(COVER_SIDE - 1, Math.floor((y / map.height) * COVER_SIDE));
      if (!covered[cy * COVER_SIDE + cx]) continue;
      const at = (y * map.width + x) * map.channels;
      pixels.push([map.data[at], map.data[at + 1], map.data[at + 2]]);
    }
  }
  return pixels;
}

function stats(values) {
  if (!values.length) return { mean: 0, sd: 0, min: 0, max: 0 };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return {
    mean,
    sd: Math.sqrt(variance),
    min,
    max,
  };
}

function mapMetrics(baked, maps) {
  const painted = paintedPixels(maps.base, baked.covered);
  const luminance = painted.map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b);
  const chroma = painted.map(([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b));
  // A small local high-pass (horizontal + vertical neighbour difference) is the observable
  // "detail" signal: an even coat of paint scores near zero even if its mean colour varies.
  let highPass = 0;
  let highPassCount = 0;
  for (let y = 0; y < maps.base.height; y += 1) {
    for (let x = 0; x < maps.base.width; x += 1) {
      const cx = Math.min(COVER_SIDE - 1, Math.floor((x / maps.base.width) * COVER_SIDE));
      const cy = Math.min(COVER_SIDE - 1, Math.floor((y / maps.base.height) * COVER_SIDE));
      if (!baked.covered[cy * COVER_SIDE + cx]) continue;
      const at = (y * maps.base.width + x) * maps.base.channels;
      const right = (y * maps.base.width + Math.min(maps.base.width - 1, x + 1)) * maps.base.channels;
      const down = (Math.min(maps.base.height - 1, y + 1) * maps.base.width + x) * maps.base.channels;
      for (let channel = 0; channel < 3; channel += 1) {
        highPass += Math.abs(maps.base.data[at + channel] - maps.base.data[right + channel]);
        highPass += Math.abs(maps.base.data[at + channel] - maps.base.data[down + channel]);
        highPassCount += 2;
      }
    }
  }

  const normalPainted = paintedPixels(maps.normal, baked.covered);
  const normals = normalPainted.map(([r, g]) => Math.hypot(r / 127.5 - 1, g / 127.5 - 1));
  const normalFlat = normalPainted.filter(([r, g]) => Math.hypot(r / 127.5 - 1, g / 127.5 - 1) < 0.02).length;
  const normalZ = normalPainted.map(([, , b]) => b / 127.5 - 1);

  const ormPainted = paintedPixels(maps.orm, baked.covered);
  const ormChannels = [0, 1, 2].map((channel) => stats(ormPainted.map((pixel) => pixel[channel])));
  const ormVariation = ormChannels.reduce((sum, channel) => sum + channel.sd, 0) / 3;

  const baseStats = [0, 1, 2].map((channel) => stats(painted.map((pixel) => pixel[channel])));
  const emissive = maps.emissive ? paintedPixels(maps.emissive, baked.covered) : null;
  const emissiveLuminance = emissive
    ? emissive.map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b)
    : [];
  const emissiveHot = emissiveLuminance.filter((value) => value > 16).length;
  return {
    paintedPixels: painted.length,
    base: baseStats.map((entry) => ({ mean: round(entry.mean), sd: round(entry.sd) })),
    luminance: round(stats(luminance).mean),
    luminanceSd: round(stats(luminance).sd),
    chroma: round(stats(chroma).mean),
    albedoHighPass: round(highPass / Math.max(1, highPassCount)),
    normalTilt: round(stats(normals).mean),
    normalTiltSd: round(stats(normals).sd),
    normalFlatFraction: round(normalFlat / Math.max(1, normals.length)),
    normalZ: round(stats(normalZ).mean),
    orm: ormChannels.map((entry) => ({ mean: round(entry.mean), sd: round(entry.sd) })),
    ormVariation: round(ormVariation),
    emissive: emissive ? {
      mean: round(stats(emissiveLuminance).mean),
      max: round(stats(emissiveLuminance).max),
      hotFraction: round(emissiveHot / Math.max(1, emissive.length)),
    } : null,
  };
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

async function bake(spec) {
  const seed = 20260101;
  const shape = generateOwnModel(spec.prompt, "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, seed, false);
  const unwrapped = await unwrapGlbAtlas(shape.glb, { resolution: SIZE, padding: 6, splitByMaterial: true });
  const promptFamily = explicitSurfaceFamily(spec.prompt) ?? "plain";
  const texture = generateSurfaceTexture(unwrapped.glb, spec.prompt, {
    size: SIZE,
    supersample: 2,
    materialSeed: seed,
    promptFamily,
  });
  const { json, bin } = parseGlb(texture.glb);
  const material = json.materials[0];
  const primitive = json.meshes[0].primitives[0];
  const uvs = accessor(json, bin, primitive.attributes.TEXCOORD_0);
  const indices = accessor(json, bin, primitive.indices);
  const baked = {
    covered: coverage(
      Array.from({ length: uvs.count * 2 }, (_, i) => uvs.read(Math.floor(i / 2), i % 2)),
      Array.from({ length: indices.count }, (_, i) => indices.read(i, 0)),
    ),
  };
  const maps = {
    base: image(json, bin, material.pbrMetallicRoughness.baseColorTexture.index),
    normal: image(json, bin, material.normalTexture.index),
    orm: image(json, bin, material.occlusionTexture.index),
    emissive: material.emissiveTexture ? image(json, bin, material.emissiveTexture.index) : null,
  };
  for (const [slot, map] of Object.entries(maps)) {
    if (map) fs.writeFileSync(path.join(OUT, `${spec.name}-${slot}.png`), encodePng(map));
  }
  fs.writeFileSync(path.join(OUT, `${spec.name}.glb`), texture.glb);
  return {
    name: spec.name,
    prompt: spec.prompt,
    family: familyForPrompt(spec.prompt),
    promptFamily,
    textureKind: texture.kind,
    method: texture.method,
    emissive: texture.emissive,
    size: [maps.base.width, maps.base.height],
    charts: unwrapped.charts,
    metrics: mapMetrics(baked, maps),
  };
}

function encodePng(map) {
  const channels = map.channels;
  const stride = map.width * channels;
  const raw = Buffer.alloc(map.height * (stride + 1));
  for (let y = 0; y < map.height; y += 1) {
    raw[y * (stride + 1)] = 0;
    map.data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(map.width, 0);
  header.writeUInt32BE(map.height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const chunk = (type, data) => {
    const body = Buffer.alloc(8 + data.length + 4);
    body.writeUInt32BE(data.length, 0);
    body.write(type, 4);
    data.copy(body, 8);
    let crc = 0xffffffff;
    for (const byte of body.subarray(4, 8 + data.length)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    body.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
    return body;
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const report = [];
  for (const spec of PROMPTS) {
    const result = await bake(spec);
    report.push(result);
    console.log(`${result.name}: ${result.family}/${result.promptFamily} ${result.size.join("x")} contrast=${result.metrics.albedoHighPass} normalTilt=${result.metrics.normalTilt} ormSd=${result.metrics.ormVariation} emissive=${result.emissive}`);
  }
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  console.log(`wrote ${path.join(OUT, "report.json")}`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const { generateOwnModel, planColourSampler } = require("../dist-electron/ownVoxelModel");
const { makeVoxelModel, planPromptField, planShapes } = require("../dist-electron/meshMaker");
const { buildSculptPlan } = require("../dist-electron/sculptPlan");
const { generateSurfaceTexture, fillAtlasGutter, medianColourByCode, surfacePromptForFamily } = require("../dist-electron/surfaceTexture");
const { deriveTriplanarTint } = require("../dist-electron/triplanarTint");
const { meshBakeGeometry, meshSurfaceInfo, paintMeshFromViews, simplifyColoredGlbToBudget } = require("../dist-electron/meshTexture");
const { unwrapGlbAtlas } = require("../dist-electron/meshAtlas");
const { verifyTextureGlb, createTexturePreview } = require("../dist-electron/meshTextureQa");
const { bodyFamilyForPrompt, familyForPrompt, generateMaterial, materialForSurface } = require("../dist-electron/generatedMaterial");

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

function buildGlb(json, bin) {
  const jsonBuffer = Buffer.from(JSON.stringify(json));
  const jsonPad = (4 - (jsonBuffer.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jsonBuffer.length + jsonPad + 8 + bin.length + binPad;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBuffer.length + jsonPad, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBuffer.copy(out, 20);
  out.fill(0x20, 20 + jsonBuffer.length, 20 + jsonBuffer.length + jsonPad);
  const binStart = 20 + jsonBuffer.length + jsonPad;
  out.writeUInt32LE(bin.length + binPad, binStart);
  out.writeUInt32LE(0x004e4942, binStart + 4);
  bin.copy(out, binStart + 8);
  return out;
}

/** Split one unwrapped primitive into two index ranges, sharing its vertex attributes. */
function splitPrimitive(glb) {
  const { json, bin } = parseGlb(glb);
  const mesh = json.meshes[0];
  const primitive = mesh.primitives[0];
  const indices = json.accessors[primitive.indices];
  const bytes = indices.componentType === 5125 ? 4 : indices.componentType === 5123 ? 2 : 1;
  const half = Math.max(3, Math.floor(indices.count / 3 / 2) * 3);
  const first = { ...indices, count: half, byteOffset: indices.byteOffset || 0 };
  const second = { ...indices, count: indices.count - half, byteOffset: (indices.byteOffset || 0) + half * bytes };
  json.accessors.push(first, second);
  mesh.primitives = [
    { ...primitive, attributes: { ...primitive.attributes }, indices: json.accessors.length - 2 },
    { ...primitive, attributes: { ...primitive.attributes }, indices: json.accessors.length - 1 },
  ];
  return buildGlb(json, bin);
}

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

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

const SIDE = 256;

/** Which atlas texels a triangle actually paints, at a coarse grid. */
function coverage(uvs, indices) {
  const covered = new Uint8Array(SIDE * SIDE);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const au = uvs[a * 2], av = uvs[a * 2 + 1];
    const bu = uvs[b * 2], bv = uvs[b * 2 + 1];
    const cu = uvs[c * 2], cv = uvs[c * 2 + 1];
    const area2 = (bu - au) * (cv - av) - (cu - au) * (bv - av);
    if (Math.abs(area2) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(au, bu, cu) * SIDE));
    const x1 = Math.min(SIDE - 1, Math.ceil(Math.max(au, bu, cu) * SIDE));
    const y0 = Math.max(0, Math.floor(Math.min(av, bv, cv) * SIDE));
    const y1 = Math.min(SIDE - 1, Math.ceil(Math.max(av, bv, cv) * SIDE));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const px = (x + 0.5) / SIDE;
        // glTF's v=0 is the image's top row; this mask indexes image rows directly.
        const py = (y + 0.5) / SIDE;
        const w0 = ((bu - px) * (cv - py) - (cu - px) * (bv - py)) / area2;
        const w1 = ((cu - px) * (av - py) - (au - px) * (cv - py)) / area2;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        covered[y * SIDE + x] = 1;
      }
    }
  }
  return covered;
}

function bake(prompt, extra = {}) {
  const shape = generateOwnModel(prompt, "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  const texture = generateSurfaceTexture(shape.glb, prompt, { size: 512, supersample: 2, materialSeed: 20260101, ...extra });
  const { json, bin } = parseGlb(texture.glb);
  const material = json.materials[0];
  const primitive = json.meshes[0].primitives[0];
  const uvs = accessor(json, bin, primitive.attributes.TEXCOORD_0);
  const indices = accessor(json, bin, primitive.indices);
  return {
    glb: texture.glb,
    kind: texture.kind,
    method: texture.method,
    base: image(json, bin, material.pbrMetallicRoughness.baseColorTexture.index),
    normal: material.normalTexture ? image(json, bin, material.normalTexture.index) : null,
    orm: material.occlusionTexture ? image(json, bin, material.occlusionTexture.index) : null,
    emissive: material.emissiveTexture ? image(json, bin, material.emissiveTexture.index) : null,
    uvs: Array.from({ length: uvs.count * 2 }, (_, i) => uvs.read(Math.floor(i / 2), i % 2)),
    indices: Array.from({ length: indices.count }, (_, i) => indices.read(i, 0)),
  };
}

/** Normal relief and albedo detail over the whole atlas and over the painted part of it. */
function mapStats(baked) {
  const covered = coverage(baked.uvs, baked.indices);
  const painted = (x, y) => {
    const mx = Math.min(SIDE - 1, Math.floor((x / baked.base.width) * SIDE));
    const my = Math.min(SIDE - 1, Math.floor((y / baked.base.height) * SIDE));
    return covered[my * SIDE + mx] === 1;
  };
  const { width, height, channels, data } = baked.base;
  const luminance = new Float32Array(width * height);
  let chroma = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * channels;
      luminance[y * width + x] = (data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722) / 255;
      chroma += (Math.max(data[at], data[at + 1], data[at + 2]) - Math.min(data[at], data[at + 1], data[at + 2])) / 255;
    }
  }
  let contrast = 0, paintedContrast = 0, contrastCount = 0, paintedCount = 0;
  for (let y = 2; y < height - 2; y += 2) {
    for (let x = 2; x < width - 2; x += 2) {
      let sum = 0;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) sum += luminance[(y + dy) * width + x + dx];
      const value = Math.abs(luminance[y * width + x] - sum / 25);
      contrast += value;
      contrastCount += 1;
      if (painted(x, y)) { paintedContrast += value; paintedCount += 1; }
    }
  }
  let tilt = 0, flat = 0, tiltCount = 0, paintedTilt = 0, paintedTiltCount = 0;
  const normal = baked.normal;
  for (let y = 0; y < normal.height; y += 2) {
    for (let x = 0; x < normal.width; x += 2) {
      const at = (y * normal.width + x) * normal.channels;
      const value = Math.hypot(normal.data[at] / 127.5 - 1, normal.data[at + 1] / 127.5 - 1);
      tilt += value;
      if (value < 0.02) flat += 1;
      tiltCount += 1;
      if (painted(x, y)) { paintedTilt += value; paintedTiltCount += 1; }
    }
  }
  return {
    chroma: chroma / (width * height),
    contrast: contrast / contrastCount,
    paintedContrast: paintedContrast / Math.max(1, paintedCount),
    tilt: tilt / tiltCount,
    flat: flat / tiltCount,
    paintedTilt: paintedTilt / Math.max(1, paintedTiltCount),
    covered,
  };
}

/** How far the first ring of empty atlas space sits from the paint beside it. */
function edgeError(baked, covered) {
  const painted = (x, y) => x >= 0 && y >= 0 && x < SIDE && y < SIDE && covered[y * SIDE + x] === 1;
  let error = 0;
  let count = 0;
  for (let y = 1; y < SIDE - 1; y += 1) {
    for (let x = 1; x < SIDE - 1; x += 1) {
      if (painted(x, y)) continue;
      let red = 0, green = 0, blue = 0, taps = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!painted(x + dx, y + dy)) continue;
          const tx = Math.min(baked.base.width - 1, Math.floor(((x + dx) / SIDE) * baked.base.width));
          const ty = Math.min(baked.base.height - 1, Math.floor(((y + dy) / SIDE) * baked.base.height));
          const at = (ty * baked.base.width + tx) * baked.base.channels;
          red += baked.base.data[at];
          green += baked.base.data[at + 1];
          blue += baked.base.data[at + 2];
          taps += 1;
        }
      }
      if (!taps) continue;
      const tx = Math.min(baked.base.width - 1, Math.floor((x / SIDE) * baked.base.width));
      const ty = Math.min(baked.base.height - 1, Math.floor((y / SIDE) * baked.base.height));
      const at = (ty * baked.base.width + tx) * baked.base.channels;
      error += (Math.abs(baked.base.data[at] - red / taps) + Math.abs(baked.base.data[at + 1] - green / taps) + Math.abs(baked.base.data[at + 2] - blue / taps)) / 3;
      count += 1;
    }
  }
  return error / Math.max(1, count);
}

test("baked maps carry relief and colour instead of an even coat of paint", () => {
  for (const prompt of ["a wooden chair", "a red dragon"]) {
    const baked = bake(prompt);
    assert.equal(baked.base.width, 512 * 1.5, `${prompt}: albedo stays at the requested size`);
    assert.equal(baked.base.height, 512, `${prompt}: albedo stays at the requested size`);
    assert.ok(baked.normal, `${prompt}: normal map exists`);
    assert.ok(baked.orm, `${prompt}: ORM map exists`);
    // Occlusion, roughness and metalness now ship at the albedo's own resolved resolution so
    // edge wear and material breakup are not blurred across neighbouring texels.
    assert.equal(baked.orm.width, baked.base.width, `${prompt}: ORM is not full resolution`);
    assert.equal(baked.orm.height, baked.base.height, `${prompt}: ORM is not full resolution`);

    const stats = mapStats(baked);
    // The atlas has empty space between islands; the surface itself is what has to carry detail.
    assert.ok(stats.paintedTilt > 0.12, `${prompt}: painted relief is real (${stats.paintedTilt.toFixed(4)})`);
    assert.ok(stats.paintedContrast > 0.005, `${prompt}: painted albedo has detail (${stats.paintedContrast.toFixed(4)})`);
    assert.ok(stats.tilt > 0.05, `${prompt}: normal map is not flat overall (${stats.tilt.toFixed(4)})`);
    assert.ok(stats.flat < 0.8, `${prompt}: most texels are not neutral (flat ${stats.flat.toFixed(3)})`);
    assert.ok(stats.chroma > 0.08, `${prompt}: albedo keeps material colour (chroma ${stats.chroma.toFixed(4)})`);
    assert.ok(stats.contrast > 0.0025, `${prompt}: albedo has local detail (contrast ${stats.contrast.toFixed(4)})`);

    const edge = edgeError(baked, stats.covered);
    // The gutter is filled from the island's local average. Grain, weave and cavity detail can
    // make a 3×3 neighborhood differ from that average by a dozen levels even when the exported
    // map has no white fringe; the hard failure is the separate black/white gutter check below.
    assert.ok(edge < 32, `${prompt}: atlas edge continues the island colour (error ${edge.toFixed(2)})`);

    let empty = 0;
    for (let at = 0; at < baked.base.data.length; at += baked.base.channels) {
      if (baked.base.data[at] === 0 && baked.base.data[at + 1] === 0 && baked.base.data[at + 2] === 0) empty += 1;
    }
    const texels = baked.base.width * baked.base.height;
    assert.ok(empty < texels * 0.02, `${prompt}: unpainted black texels stay rare (${empty} of ${texels})`);
  }
});

test("the baked albedo keeps the authored wood colour instead of baking a preview light into it", () => {
  const baked = bake("a wooden door");
  const covered = coverage(baked.uvs, baked.indices);
  const { width, height, channels, data } = baked.base;
  let red = 0, green = 0, blue = 0, count = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const mx = Math.min(SIDE - 1, Math.floor((x / width) * SIDE));
      const my = Math.min(SIDE - 1, Math.floor((y / height) * SIDE));
      if (!covered[my * SIDE + mx]) continue;
      const at = (y * width + x) * channels;
      red += data[at]; green += data[at + 1]; blue += data[at + 2]; count += 1;
    }
  }
  assert.ok(count > 0, "the door atlas has no painted albedo texels");
  const mean = [red / count, green / count, blue / count];
  const luminance = (mean[0] * 0.2126 + mean[1] * 0.7152 + mean[2] * 0.0722) / 255;
  assert.ok(mean[0] > mean[1] && mean[1] > mean[2], `the wood lost its warm order: ${mean.map((v) => Math.round(v)).join(",")}`);
  // The generated wood is a mid-brown, not the near-white wash that a fake key light produced.
  assert.ok(luminance < 0.46, `the baked albedo was lifted toward white: ${luminance.toFixed(3)}`);
});

test("wood bakes as brown timber instead of orange lacquer", () => {
  const baked = bake("a wooden chair");
  const covered = coverage(baked.uvs, baked.indices);
  const { width, height, channels, data } = baked.base;
  let red = 0, green = 0, blue = 0, count = 0;
  let roughness = 0, roughnessCount = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const mx = Math.min(SIDE - 1, Math.floor((x / width) * SIDE));
      const my = Math.min(SIDE - 1, Math.floor((y / height) * SIDE));
      if (!covered[my * SIDE + mx]) continue;
      const at = (y * width + x) * channels;
      red += data[at]; green += data[at + 1]; blue += data[at + 2]; count += 1;
    }
  }
  assert.ok(count > 0, "the chair atlas has no painted albedo texels");
  const mean = [red / count, green / count, blue / count];
  const luminance = (mean[0] * 0.2126 + mean[1] * 0.7152 + mean[2] * 0.0722) / 255;
  assert.ok(mean[0] > mean[1] && mean[1] > mean[2], `the chair lost its warm wood order: ${mean.map((v) => Math.round(v)).join(",")}`);
  // Honey-oak under a key light was #d99a58; real timber is browner and much less red-skewed.
  assert.ok(mean[0] / mean[1] < 1.75, `the wood turned orange, not brown: ${mean.map((v) => Math.round(v)).join(",")}`);
  assert.ok(luminance > 0.16 && luminance < 0.46, `the wood value is not a mid-brown: ${luminance.toFixed(3)}`);
  const stats = mapStats(baked);
  assert.ok(stats.paintedTilt > 0.1 && stats.paintedTilt < 0.5, `wood relief is not grain-sized: ${stats.paintedTilt.toFixed(3)}`);
  // The grain has to reach the colour map, not only the normal map. A flat brown wash passed
  // every old check because the detail field was clamped out of the albedo before it was written.
  assert.ok(stats.paintedContrast > 0.012, `the wood albedo is a flat wash (${stats.paintedContrast.toFixed(4)})`);
  // ORM green is roughness. A lacquered chair sat near 0.5; timber sits above 0.7.
  for (let y = 0; y < baked.orm.height; y += 2) {
    for (let x = 0; x < baked.orm.width; x += 2) {
      const mx = Math.min(SIDE - 1, Math.floor((x / baked.orm.width) * SIDE));
      const my = Math.min(SIDE - 1, Math.floor((y / baked.orm.height) * SIDE));
      if (!covered[my * SIDE + mx]) continue;
      roughness += baked.orm.data[(y * baked.orm.width + x) * baked.orm.channels + 1] / 255;
      roughnessCount += 1;
    }
  }
  assert.ok(roughness / Math.max(1, roughnessCount) > 0.68, "the wood kept a glossy lacquer roughness");
});

test("a prompt can finish different areas with different colours and materials", () => {
  const study = {
    study: {
      query: "wooden door",
      title: "Door",
      extract: "A door is a hinged barrier. Conventionally, it is a panel that fits into the doorway, commonly attached by hinges.",
      materials: [],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planShapes("a red wooden door with brass hinges and a black frame", "Balanced", { generic: true, study, variationSeed: 20260101 });
  assert.ok(planned, "the door prompt produced no plan");
  const named = (pattern) => {
    const shape = planned.shapes.find((entry) => pattern.test(entry.name));
    assert.ok(shape, `the plan has no part named ${pattern}`);
    return shape;
  };
  const panel = named(/^DoorPanel$/);
  const frame = named(/^PostL$/);
  const hinge = named(/^Hinge$/);
  const panelColour = panel.paint([0, 0, 0], [0, 1, 0]);
  const frameColour = frame.paint([0, 0, 0], [0, 1, 0]);
  const hingeColour = hinge.paint([0, 0, 0], [0, 1, 0]);

  assert.equal(panel.surface, "wood", "the door slab lost its wood finish");
  assert.ok(panelColour[0] > panelColour[1] * 2.5, `the red named for the door did not land on the slab: ${panelColour.map(Math.round)}`);
  assert.ok(frameColour[0] < panelColour[0] * 0.6, `the frame took the door's red instead of its own black: ${frameColour.map(Math.round)}`);
  assert.ok(Math.abs(frameColour[0] - frameColour[1]) < 8, `the frame did not take its named black finish: ${frameColour.map(Math.round)}`);
  assert.equal(hinge.surface, "goldMetal", `the brass hinges did not get their own metal finish: ${hinge.surface}`);
  assert.ok(hingeColour[0] > hingeColour[1] && hingeColour[1] > hingeColour[2], `the hinges did not take the brass tone: ${hingeColour.map(Math.round)}`);
});

test("a multi-material prompt scopes each material to its own words", () => {
  const prompt = "a wooden door with brass hinges";
  const wood = surfacePromptForFamily(prompt, "wood");
  const metal = surfacePromptForFamily(prompt, "metal");
  assert.match(wood, /wooden/);
  assert.doesNotMatch(wood, /brass/);
  assert.match(metal, /brass/);
  assert.doesNotMatch(metal, /wooden/);
});

test("an authored surface only covers the parts the prompt names", () => {
  const plain = planPromptField("door", "Balanced", 32, { generic: true });
  const explicit = planPromptField("a red door with brass hinges", "Balanced", 32, { generic: true });
  assert.ok(plain?.authored, "the plan has no authored mask");
  assert.ok(explicit?.authored, "the explicit plan has no authored mask");
  const count = (plan) => {
    let solid = 0, authored = 0;
    for (let i = 0; i < plan.values.length; i += 1) {
      if (plan.values[i] <= 0.5) continue;
      solid += 1;
      if (plan.authored[i]) authored += 1;
    }
    return { solid, authored };
  };
  const bare = count(plain);
  const named = count(explicit);
  assert.equal(bare.authored, 0, "a bare noun should not author a category palette");
  assert.ok(named.authored > 0, "the red door and brass hinges should be authored");
  assert.ok(named.authored < named.solid, "unnamed door parts should fall through to the trained palette");
});

test("a requested door is planned as a door, not the furniture default chair", () => {
  const study = {
    study: {
      query: "wooden door",
      title: "Door",
      extract: "A door is a hinged barrier. Conventionally, it is a panel that fits into the doorway, commonly attached by hinges.",
      materials: [],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planShapes("a wooden door", "Balanced", { generic: true, study });
  assert.ok(planned, "the door prompt produced no plan");
  const names = planned.shapes.map((shape) => shape.name);
  assert.ok(names.includes("DoorPanel"), `the plan has no door slab: ${names.join(", ")}`);
  assert.ok(names.some((name) => /^(PostL|PostR|Lintel|Sill)$/.test(name)), `the plan has no door frame: ${names.join(", ")}`);
  assert.ok(names.some((name) => /^(Stile|Rail|Panel)/.test(name)), `the plan has no panelled face: ${names.join(", ")}`);
  assert.ok(!names.some((name) => /^(Seat|BackPost|BackSlat|Leg|Stretcher)/.test(name)), `the door plan fell through to the chair recipe: ${names.join(", ")}`);

  const made = require("../dist-electron/meshMaker").makeVoxelModel("a wooden door", "Balanced");
  assert.ok(made.triangles > 0, "the local door build produced no triangles");
  assert.ok(made.size.y > made.size.x * 1.2, `the door is not taller than it is wide: ${JSON.stringify(made.size)}`);
});

test("plan colour sampling inherits the nearest part instead of fallback grey", () => {
  const plan = planPromptField("table lamp", "Balanced", 64, { generic: true, variationSeed: 20260101 });
  assert.ok(plan, "the lamp has no plan");
  const sampler = planColourSampler(plan);
  assert.ok(sampler, "the lamp plan has no colour sampler");
  const size = plan.size;
  const solidColours = new Set();
  for (let index = 0; index < plan.values.length; index += 1) {
    if (plan.values[index] <= 0.5) continue;
    solidColours.add([0, 1, 2].map((channel) => Math.round(plan.colours[index * 3 + channel] * 255)).join(","));
  }
  let empty = -1;
  for (let z = 0; z < size && empty < 0; z += 1) {
    for (let y = 0; y < size && empty < 0; y += 1) {
      for (let x = 0; x < size; x += 1) {
        let clear = true;
        for (let dz = -2; dz <= 2 && clear; dz += 1) {
          for (let dy = -2; dy <= 2 && clear; dy += 1) {
            for (let dx = -2; dx <= 2; dx += 1) {
              const nx = x + dx, ny = y + dy, nz = z + dz;
              if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
              if (plan.values[nx + ny * size + nz * size * size] > 0.5) { clear = false; break; }
            }
          }
        }
        if (clear) { empty = x + y * size + z * size * size; break; }
      }
    }
  }
  assert.ok(empty >= 0, "the lamp plan has no cell outside the two-cell search radius");
  const x = (empty % size + 0.5) / size;
  const y = (Math.floor(empty / size) % size + 0.5) / size;
  const z = (Math.floor(empty / (size * size)) + 0.5) / size;
  const rgb = sampler(x, y, z).map((value) => Math.round(value));
  assert.notDeepEqual(rgb, [188, 190, 188], "the old fallback grey is still reachable outside the plan");
  assert.ok(solidColours.has(rgb.join(",")), `the empty cell did not inherit a planned part colour: ${rgb.join(",")}`);
});

test("AI-painted orbit views become the full 360° texture instead of a tiled sheet", () => {
  const makeView = (red, green, blue) => {
    const data = new Uint8Array(32 * 32 * 4);
    for (let at = 0; at < data.length; at += 4) {
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      data[at + 3] = 255;
    }
    return { width: 32, height: 32, data };
  };
  const baked = bake("a wooden chair", {
    views360: {
      front: makeView(220, 30, 30),
      back: makeView(30, 220, 30),
      right: makeView(30, 30, 220),
      left: makeView(220, 220, 30),
    },
    atlasColor: "full",
  });
  assert.match(baked.method, /^ai-360/, "the bake did not use the painted 360° views");
  assert.equal(baked.base.height * 2, baked.base.width, "the 360° atlas is not a full wrap");
  const { width, height, channels, data } = baked.base;
  let red = 0, green = 0, blue = 0, yellow = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const at = (y * width + x) * channels;
      if (data[at] > 150 && data[at + 1] < 100 && data[at + 2] < 100) red += 1;
      if (data[at] < 100 && data[at + 1] > 150 && data[at + 2] < 100) green += 1;
      if (data[at] < 100 && data[at + 1] < 130 && data[at + 2] > 150) blue += 1;
      if (data[at] > 150 && data[at + 1] > 150 && data[at + 2] < 100) yellow += 1;
    }
  }
  assert.ok(red > 0 && green > 0 && blue > 0 && yellow > 0, `the 360° atlas lost painted views: ${red}/${green}/${blue}/${yellow}`);
});

test("the xatlas atlas samples every orbit view instead of only the front", async () => {
  const makeView = (red, green, blue) => {
    const data = new Uint8Array(64 * 64 * 4);
    for (let at = 0; at < data.length; at += 4) {
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      data[at + 3] = 255;
    }
    return { width: 64, height: 64, data };
  };
  const made = makeVoxelModel("a wooden chair", "Balanced");
  const unwrapped = await unwrapGlbAtlas(made.glb, { resolution: 256, padding: 4 });
  const texture = generateSurfaceTexture(unwrapped.glb, "a wooden chair", {
    size: 128,
    supersample: 1,
    views360: {
      front: makeView(220, 30, 30),
      back: makeView(30, 220, 30),
      right: makeView(30, 30, 220),
      left: makeView(220, 220, 30),
    },
  });
  assert.match(texture.method, /^ai-views/, "the xatlas bake did not keep the orbit views");
  const { json, bin } = parseGlb(texture.glb);
  const material = json.materials[0];
  const base = image(json, bin, json.textures[material.pbrMetallicRoughness.baseColorTexture.index].source);
  let red = 0, green = 0, blue = 0, yellow = 0;
  for (let at = 0; at < base.data.length; at += base.channels) {
    const r = base.data[at], g = base.data[at + 1], b = base.data[at + 2];
    if (r > 150 && g < 100 && b < 100) red += 1;
    else if (r < 100 && g > 150 && b < 100) green += 1;
    else if (r < 100 && g < 130 && b > 150) blue += 1;
    else if (r > 150 && g > 150 && b < 100) yellow += 1;
  }
  assert.ok(red > 0 && green > 0 && blue > 0 && yellow > 0, `xatlas lost orbit coverage: ${red}/${green}/${blue}/${yellow}`);
});

test("model-painted views are projected onto the full mesh, not only into a flat atlas", () => {
  const makeView = (red, green, blue) => {
    const data = new Uint8Array(32 * 32 * 4);
    for (let at = 0; at < data.length; at += 4) {
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      data[at + 3] = 255;
    }
    return { width: 32, height: 32, data };
  };
  const shape = generateOwnModel("a ceramic mug", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  const painted = paintMeshFromViews(shape.glb, {
    front: makeView(220, 30, 30),
    back: makeView(30, 220, 30),
    right: makeView(30, 30, 220),
    left: makeView(220, 220, 30),
  }, { baseWeight: 0.9 });
  assert.ok(painted.changed > 0, "the painted views did not reach the mesh vertices");
  const texture = generateSurfaceTexture(painted.glb, "a ceramic mug", { size: 128, supersample: 1, aiViews: true });
  assert.equal(texture.method, "ai-views", "the bake did not identify the projected AI views");
  assert.equal(texture.aiPainted, true, "the bake downgraded painted views to a procedural surface");
});

test("each planned surface gets its own material family", () => {
  assert.equal(familyForPrompt("a wooden chair"), "wood");
  assert.equal(familyForPrompt("a stone well"), "stone");
  assert.equal(familyForPrompt("a red dragon"), "scale");
  assert.equal(familyForPrompt("a plush fox"), "fur");
  assert.equal(familyForPrompt("a spaceship"), "metal");
  assert.equal(familyForPrompt("a pine tree"), "leaf");
  assert.equal(familyForPrompt("a knight's sword"), "metal");

  // The planner's codes: 1 wood, 2 stone, 3 metal. A well has all three, so its bake must too.
  const base = generateMaterial("a stone well", 7);
  const family = familyForPrompt("a stone well");
  const wood = materialForSurface(base, 1, family);
  const stone = materialForSurface(base, 2, family);
  const metal = materialForSurface(base, 3, family);
  assert.ok(stone.plate > wood.plate * 3, "stone has courses where wood has grain");
  assert.ok(wood.flow > stone.flow * 2, "wood is directional, stone is not");
  assert.ok(metal.metalness > 0.3 && stone.metalness < 0.1, "metal reads as metal");
  assert.ok(stone.roughness > 0.75 && metal.roughness < 0.5, "stone is rough, metal is not");
  assert.notEqual(wood.id, stone.id, "the families are distinct materials");

  const glass = materialForSurface(base, 12, family);
  const leather = materialForSurface(base, 13, family);
  const gold = materialForSurface(base, 23, family);
  const brick = materialForSurface(base, 20, family);
  assert.ok(glass.roughness < 0.12 && glass.metalness < 0.1, "glass is smooth and dielectric");
  assert.ok(leather.roughness > 0.4 && leather.roughness < 0.7, "leather has a matte hide finish");
  assert.ok(gold.metalness > 0.9 && gold.roughness < 0.3, "gold is metallic and polished");
  assert.ok(brick.plate > 0.4, "brick keeps its courses after the trained pass");
});

test("explicit material words reach the parts the prompt names", () => {
  const surfaces = (prompt) => planShapes(prompt, "Balanced").shapes.map((shape) => shape.surface);
  assert.ok(surfaces("a plastic chair").every((surface) => surface === "plastic"), "plastic did not cover the chair shell");
  assert.ok(surfaces("a brushed metal chair").every((surface) => surface === "brushedMetal"), "brushed metal did not cover the chair frame");
  assert.ok(surfaces("a walnut table").every((surface) => surface === "darkWood"), "walnut did not reach the tabletop and legs");
  assert.ok(surfaces("a pine table").every((surface) => surface === "paleWood"), "pine did not reach the tabletop and legs");
  assert.ok(surfaces("an oak chair").every((surface) => surface === "darkWood"), "oak did not reach the chair parts");
});

test("a metal subject reaches its whole construction, with metal-door detail", () => {
  const door = planShapes("a metal door", "Balanced");
  assert.ok(door, "the metal door produced no plan");
  const byName = (pattern) => {
    const part = door.shapes.find((shape) => pattern.test(shape.name));
    assert.ok(part, `the metal door has no ${pattern} part`);
    return part;
  };
  assert.equal(byName(/^DoorPanel$/).surface, "metal", "the metal door slab is not metal");
  assert.equal(byName(/^PostL$/).surface, "metal", "the metal door frame is not metal");
  assert.equal(byName(/^MetalBand/).surface, "metal", "the metal door has no metal reinforcement band");
  assert.ok(door.shapes.some((shape) => /^Rivet/.test(shape.name)), "the metal door has no riveted construction detail");

  const mixed = planShapes("a metal door with a wooden frame", "Balanced");
  assert.ok(mixed, "the mixed-material door produced no plan");
  const mixedByName = (pattern) => mixed.shapes.find((shape) => pattern.test(shape.name));
  assert.equal(mixedByName(/^DoorPanel$/).surface, "metal", "the mixed door slab lost its metal finish");
  assert.equal(mixedByName(/^PostL$/).surface, "wood", "the trailing wooden frame did not override the door metal");

  assert.ok(
    planShapes("a metal chair", "Balanced").shapes.every((shape) => shape.surface === "metal"),
    "a metal chair kept non-metal construction parts",
  );
});

test("a researched description cannot replace the prompt's requested finish", () => {
  const woodenResearch = {
    study: {
      query: "metal door",
      title: "Door",
      extract: "A door is a hinged barrier commonly made of wood.",
      materials: [{ part: "door", surface: "wood", evidence: "wood" }],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const metal = planShapes("a metal door", "Balanced", { study: woodenResearch, variationSeed: 20260101 });
  assert.ok(metal, "the researched metal door produced no plan");
  const panel = metal.shapes.find((shape) => shape.name === "DoorPanel");
  assert.ok(panel, "the researched metal door has no slab");
  assert.equal(panel.surface, "metal", "research turned the requested metal slab back to wood");
  assert.ok(
    metal.shapes.filter((shape) => /^(PostL|PostR|Lintel|Sill|Stile|Rail)/.test(shape.name)).every((shape) => shape.surface === "metal"),
    "research left non-metal construction on a requested metal door",
  );

  const mixed = planShapes("a metal door with a wooden frame", "Balanced", { study: woodenResearch, variationSeed: 20260101 });
  assert.ok(mixed, "the mixed researched door produced no plan");
  assert.equal(mixed.shapes.find((shape) => shape.name === "DoorPanel")?.surface, "metal", "the mixed door slab lost its metal finish");
  assert.equal(mixed.shapes.find((shape) => shape.name === "PostL")?.surface, "wood", "the named wooden frame was not kept wooden");
});

test("a research-built object keeps the prompt's material too", () => {
  const study = {
    study: {
      query: "metal telescope",
      title: "Telescope",
      extract: "A telescope is an optical instrument with a long tube mounted on a tripod, with a lens at the front of the tube.",
      materials: [{ part: "tube", surface: "wood", evidence: "wood" }],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planShapes("a metal telescope", "Balanced", { study, variationSeed: 20260101 });
  assert.ok(planned, "the researched telescope produced no plan");
  assert.equal(planned.family, "object", "the telescope lost its research structure");
  assert.equal(planned.shapes.find((shape) => shape.name === "Tube")?.surface, "metal", "research turned the metal tube back to wood");
  assert.ok(
    planned.shapes.filter((shape) => /^TripodLeg/.test(shape.name)).every((shape) => shape.surface === "metal"),
    "the prompt's metal finish did not reach the researched tripod",
  );
});

test("a named research part takes its own material even when the subject material differs", () => {
  const study = {
    study: {
      query: "flibbertigibbet",
      title: "Flibbertigibbet",
      extract: "A flibbertigibbet is a metal shell on a stone base.",
      materials: [],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planShapes("a wooden flibbertigibbet with a metal shell", "Balanced", { study, variationSeed: 20260101 });
  assert.ok(planned, "the researched flibbertigibbet produced no plan");
  assert.equal(planned.shapes.find((shape) => shape.name === "Body")?.surface, "metal", "the named metal shell was lost to the wooden subject");
  assert.equal(planned.shapes.find((shape) => shape.name === "Base")?.surface, "wood", "the unnamed base did not keep the subject's wood");
});

test("the trained field and the sculpt planner carry the metal subject finish", () => {
  const field = planPromptField("a metal door", "Balanced", 32, { variationSeed: 0 });
  assert.ok(field, "the metal door produced no trained-field plan");
  let solid = 0;
  let metal = 0;
  for (let index = 0; index < field.values.length; index += 1) {
    if (field.values[index] <= 0.5) continue;
    solid += 1;
    if (field.materials?.[index] === 3 || field.materials?.[index] === 11) metal += 1;
  }
  assert.ok(solid > 0, "the metal door field is empty");
  assert.equal(metal, solid, "the trained field kept non-metal cells on a metal door");

  const sculpt = buildSculptPlan("a metal door", "Balanced");
  assert.ok(sculpt.skins.length > 0, "the sculpt planner produced no material skins");
  assert.ok(sculpt.skins.every((skin) => skin.material === "metal"), "the sculpt door kept a non-metal shell");
  assert.ok(sculpt.parts.length > 8, "the sculpt door has no reinforcement detail");

  const woodenSculpt = buildSculptPlan("a wooden door with metal hinges", "Balanced");
  const shellSkins = woodenSculpt.skins.filter((_skin, index) => /^(FrameSide|FrameTop|Door|Panel)/.test(woodenSculpt.labels[index]));
  assert.ok(shellSkins.length > 0, "the wooden sculpt door has no shell parts");
  assert.ok(
    shellSkins.every((skin) => skin.material === "wood"),
    "a trailing metal hinge clause turned the wooden sculpt door metal",
  );
});

test("lava bakes as a heat surface with an emissive fracture map", () => {
  const baked = bake("lava", { promptFamily: "lava" });
  assert.match(baked.kind, /lava/, "the lava prompt did not use the trained lava family");
  assert.match(baked.method, /\+emission$/, "the lava bake produced no emissive map");
  assert.ok(baked.emissive, "the exported lava material has no emissive texture");
  let glowing = 0;
  let warm = 0;
  for (let at = 0; at < baked.base.data.length; at += baked.base.channels) {
    if (baked.base.data[at] > baked.base.data[at + 1] * 1.25) warm += 1;
  }
  for (let at = 0; at < baked.emissive.data.length; at += baked.emissive.channels) {
    if (baked.emissive.data[at] > baked.emissive.data[at + 1] * 1.5 && baked.emissive.data[at] > 32) glowing += 1;
  }
  assert.ok(warm > baked.base.width * baked.base.height * 0.2, "the lava albedo is not a warm basalt ramp");
  assert.ok(glowing > baked.emissive.width * baked.emissive.height * 0.01, "the emissive map has no hot fracture network");
});

test("glass bakes a transparent alpha mask into a blended material", () => {
  const baked = bake("a glass window", { size: 128, supersample: 2 });
  const { json } = parseGlb(baked.glb);
  const material = json.materials[0];
  assert.equal(material.alphaMode, "BLEND", "glass did not switch the material to alpha blending");
  let transparent = 0;
  for (let at = 3; at < baked.base.data.length; at += baked.base.channels) {
    if (baked.base.data[at] < 250) transparent += 1;
  }
  assert.ok(transparent > baked.base.width * baked.base.height * 0.05, "glass alpha mask was flattened to opaque during resolve");
});

test("the atlas flood fill removes every white gutter texel", () => {
  const width = 16;
  const height = 8;
  const pixels = width * height;
  const base = Buffer.alloc(pixels * 4, 255);
  const normal = Buffer.alloc(pixels * 4, 255);
  const orm = Buffer.alloc(pixels * 4, 255);
  const emissive = Buffer.alloc(pixels * 4, 0);
  const coverage = new Uint8Array(pixels);
  const source = (3 + 2 * width) * 4;
  base[source] = 128; base[source + 1] = 82; base[source + 2] = 41; base[source + 3] = 255;
  normal[source] = 128; normal[source + 1] = 128; normal[source + 2] = 255; normal[source + 3] = 255;
  orm[source] = 220; orm[source + 1] = 180; orm[source + 2] = 10; orm[source + 3] = 255;
  coverage[3 + 2 * width] = 1;
  fillAtlasGutter(base, normal, orm, emissive, coverage, width, height);
  assert.ok(coverage.every((value) => value === 1), "some atlas texels were left uncovered");
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const at = pixel * 4;
    assert.deepEqual([base[at], base[at + 1], base[at + 2]], [128, 82, 41], `white gutter survived at texel ${pixel}`);
    assert.deepEqual([normal[at], normal[at + 1], normal[at + 2]], [128, 128, 255], `normal gutter survived at texel ${pixel}`);
    assert.deepEqual([orm[at], orm[at + 1], orm[at + 2]], [220, 180, 10], `ORM gutter survived at texel ${pixel}`);
  }
});

test("the triplanar tint comes from the albedo surface, not the white gutter", () => {
  const pixels = new Uint8ClampedArray([
    128, 82, 41, 255,
    148, 102, 61, 255,
    118, 72, 31, 255,
    255, 255, 255, 255,
    0, 0, 0, 0,
  ]);
  const tint = deriveTriplanarTint(pixels);
  assert.ok(tint, "a textured atlas produced no triplanar tint");
  assert.ok(tint[0] > tint[1] && tint[1] > tint[2], `the tint lost the wood hue: ${tint.join(",")}`);
  const luminance = tint[0] * 0.2126 + tint[1] * 0.7152 + tint[2] * 0.0722;
  assert.ok(luminance > 0.20 && luminance < 0.28, `the diagnostic tint is not readable: ${luminance.toFixed(3)}`);
  assert.equal(deriveTriplanarTint(new Uint8ClampedArray([255, 255, 255, 255])), null, "the white gutter invented a tint");
});

test("the exported mesh carries the xatlas layout and every triangle is baked", async () => {
  const made = require("../dist-electron/meshMaker").makeVoxelModel("a wooden door", "Balanced");
  const source = parseGlb(made.glb);
  const sourceMaterials = accessor(source.json, source.bin, source.json.meshes[0].primitives[0].attributes._MATERIAL);
  const sourceCodes = [...new Set(Array.from({ length: sourceMaterials.count }, (_, index) => sourceMaterials.read(index, 0)))];
  assert.ok(sourceCodes.includes(1) && sourceCodes.includes(3), `the plan codes did not reach the GLB: ${sourceCodes}`);

  const unwrapped = await unwrapGlbAtlas(made.glb, { resolution: 512, padding: 4 });
  assert.equal(unwrapped.method, "xatlas");
  assert.ok(unwrapped.charts > 3, `the door should have multiple packed charts, got ${unwrapped.charts}`);
  assert.ok(unwrapped.utilization > 0.4, `atlas utilization is too low: ${unwrapped.utilization}`);
  const atlas = parseGlb(unwrapped.glb);
  const primitive = atlas.json.meshes[0].primitives[0];
  assert.ok(primitive.attributes.TEXCOORD_0 !== undefined, "the unwrap did not write UVs");
  assert.ok(primitive.attributes.TANGENT !== undefined, "the unwrap did not write a tangent basis");
  assert.ok(primitive.attributes._MATERIAL !== undefined, "the unwrap dropped the component codes");
  const tangents = accessor(atlas.json, atlas.bin, primitive.attributes.TANGENT);
  assert.equal(tangents.channels, 4);
  assert.ok([...Array.from({ length: tangents.count }, (_, index) => tangents.read(index, 3))].every((w) => Math.abs(Math.abs(w) - 1) < 1e-5), "tangent handedness was not written");

  const baked = generateSurfaceTexture(unwrapped.glb, "a wooden door", { materialSeed: 7, size: 256, supersample: 1 });
  assert.equal(baked.uv, "preserved", "the bake replaced the xatlas UVs");
  const qa = verifyTextureGlb(baked.glb, 256);
  assert.equal(qa.report.ok, true, `texture QA failed: ${qa.report.issues.join(", ")}`);
  assert.deepEqual(qa.maps.issues, [], `baked map QA failed: ${qa.maps.issues.join(", ")}`);
  assert.ok(qa.maps.albedo && qa.maps.normal && qa.maps.orm, "map QA did not find all three PBR maps");
  assert.equal(qa.maps.albedo.width, 256, "map QA read the wrong albedo width");
  assert.ok(qa.maps.normal.tilt > 0.02, "map QA found a flat normal map");
  assert.ok(qa.maps.orm.roughnessSd > 1, "map QA found a constant ORM map");
  const preview = createTexturePreview(baked.glb);
  assert.ok(preview && preview.startsWith("iVBOR"), "the baked albedo preview is not a PNG");
  assert.equal(qa.report.triangles, qa.report.uvTriangles, "some baked triangles have no UV area");
  assert.ok(qa.report.charts > 3, "the exported atlas lost its chart information");
  assert.ok(qa.report.materials.some((entry) => entry.code === 1) && qa.report.materials.some((entry) => entry.code === 3), "wood and metal did not both survive the bake");
  const textured = parseGlb(baked.glb);
  assert.ok(textured.json.images.length >= 3, "the GLB has no baked base/normal/ORM maps");
});

test("the median helper returns one shade per used surface code", () => {
  const colors = new Float32Array([
    0.2, 0.1, 0.05,
    0.9, 0.8, 0.7,
    0.21, 0.11, 0.06,
    0.4, 0.4, 0.4,
    0.5, 0.5, 0.5,
  ]);
  const codes = new Uint8Array([3, 3, 3, 7, 7]);
  const coverage = new Uint8Array([1, 1, 1, 0, 0]);
  const medians = medianColourByCode(colors, codes, coverage, 5);
  const median = medians.get(3);
  assert.ok(median, "the used code got no authored colour");
  assert.ok(Math.abs(median[0] - 0.21) < 1e-6 && Math.abs(median[1] - 0.11) < 1e-6 && Math.abs(median[2] - 0.06) < 1e-6, `the code did not get its median shade: ${JSON.stringify(median)}`);
  assert.equal(medians.has(7), false, "unused atlas space contributed an authored colour");
});

test("decimation keeps integer surface codes for the texture bake", async () => {
  const made = makeVoxelModel("a wooden door", "Balanced");
  const source = parseGlb(made.glb);
  const primitive = source.json.meshes[0].primitives[0];
  const sourceMaterials = accessor(source.json, source.bin, primitive.attributes._MATERIAL);
  const sourceCodes = new Set(Array.from({ length: sourceMaterials.count }, (_, index) => sourceMaterials.read(index, 0)));
  const sourceTriangles = source.json.accessors[primitive.indices].count / 3;
  const simplified = await simplifyColoredGlbToBudget(made.glb, Math.max(200, Math.floor(sourceTriangles / 2)));
  const after = parseGlb(simplified);
  const afterPrimitive = after.json.meshes[0].primitives[0];
  const afterMaterials = accessor(after.json, after.bin, afterPrimitive.attributes._MATERIAL);
  const afterCodes = new Set(Array.from({ length: afterMaterials.count }, (_, index) => afterMaterials.read(index, 0)));
  for (const code of sourceCodes) {
    assert.ok(afterCodes.has(code), `surface code ${code} was lost during decimation (kept ${[...afterCodes].join(", ")})`);
  }
});

test("an accessory material does not become a character body", () => {
  assert.equal(bodyFamilyForPrompt("a young wizard in a grey coat holding a staff"), "plain");
  assert.equal(bodyFamilyForPrompt("a little student with open arms"), "plain");
  assert.equal(bodyFamilyForPrompt("a wooden chair"), "wood");
  assert.equal(bodyFamilyForPrompt("a sleepy christmas reindeer"), "fur");
  // A material in a "with" attachment describes a part, not the body: the well is stone and
  // the roof is timber. The old first-word check painted the whole well with grain.
  assert.equal(bodyFamilyForPrompt("a stone well with a wooden roof"), "stone");
  assert.equal(bodyFamilyForPrompt("a wooden chair with metal legs"), "wood");
});

test("a multi-primitive unwrap bakes every primitive, not only the first", async () => {
  const made = makeVoxelModel("a wooden door", "Balanced");
  const unwrapped = await unwrapGlbAtlas(made.glb, { resolution: 256, padding: 2 });
  const split = splitPrimitive(unwrapped.glb);
  const { json } = parseGlb(split);
  assert.equal(json.meshes[0].primitives.length, 2, "the fixture did not keep two primitives");
  const totalIndices = json.meshes[0].primitives
    .reduce((total, primitive) => total + json.accessors[primitive.indices].count, 0);
  const geometry = meshBakeGeometry(split);
  assert.ok(geometry, "the merged bake geometry was empty");
  assert.equal(geometry.indices.length, totalIndices, "the second primitive was dropped from the bake");
  assert.equal(geometry.uvs.length, (geometry.positions.length / 3) * 2, "every merged vertex needs a UV");
  assert.equal(geometry.curvature.length, geometry.positions.length / 3, "the bake geometry has no per-vertex curvature");
  assert.ok(Math.max(...geometry.curvature) > 0.3, "the curvature mask found no convex edges");
  const info = meshSurfaceInfo(split);
  assert.ok(info, "the merged surface bounds were empty");
  assert.equal(info.hasAuthoredUvs, true, "a fully unwrapped multi-primitive mesh lost its authored UVs");
});

test("the bake geometry separates convex edges from concave creases", () => {
  const made = generateOwnModel("a wooden chair", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  const geometry = meshBakeGeometry(made.glb);
  assert.ok(geometry?.curvature, "the chair has no curvature mask");
  assert.ok(Math.max(...geometry.curvature) > 0.3, "the chair's convex edges were lost");
  assert.ok(Math.min(...geometry.curvature) < -0.1, "the chair's concave creases were lost");
});

test("mixed UV layouts fall back to one generated layout for every primitive", async () => {
  const made = makeVoxelModel("a wooden door", "Balanced");
  const unwrapped = await unwrapGlbAtlas(made.glb, { resolution: 256, padding: 2 });
  const split = splitPrimitive(unwrapped.glb);
  const { json, bin } = parseGlb(split);
  delete json.meshes[0].primitives[1].attributes.TEXCOORD_0;
  const mixed = buildGlb(json, bin);
  const info = meshSurfaceInfo(mixed);
  assert.ok(info);
  assert.equal(info.hasAuthoredUvs, false, "a primitive without UVs was counted as authored");
  const baked = generateSurfaceTexture(mixed, "a wooden door", { size: 256, supersample: 1 });
  assert.equal(baked.uv, "box", "the exporter kept one UV layout while the bake used another");
  assert.equal(verifyTextureGlb(baked.glb, 256).report.uvTriangles, verifyTextureGlb(baked.glb, 256).report.triangles, "the box layout covered only part of the mesh");
});

test("baked atlas rows match glTF's top-left texture coordinates", () => {
  // A vertical quad whose colours identify its ends. glTF stores v=0 at the image top, so a
  // conforming bake must put the red top edge in the upper half of the atlas. The old flip put
  // it at the bottom, which made the viewport sample a different island than the one baked.
  const positions = Buffer.from(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]).buffer);
  const normals = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer);
  const uvs = Buffer.from(new Float32Array([0, 0.75, 1, 0.75, 1, 0.25, 0, 0.25]).buffer);
  const colours = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0]).buffer);
  const indices = Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer);
  const parts = [positions, normals, uvs, colours, indices];
  const views = [];
  let offset = 0;
  for (const part of parts) {
    views.push({ buffer: 0, byteOffset: offset, byteLength: part.length });
    offset += Math.ceil(part.length / 4) * 4;
  }
  const bin = Buffer.alloc(offset);
  parts.forEach((part, index) => part.copy(bin, views[index].byteOffset));
  const quad = buildGlb({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{
      attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, COLOR_0: 3 },
      indices: 4,
      material: 0,
    }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-1, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 3, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 4, componentType: 5123, count: 6, type: "SCALAR" },
    ],
  }, bin);
  const baked = generateSurfaceTexture(quad, "a plain quad", { size: 64, supersample: 1, materialSeed: 3 });
  assert.equal(baked.uv, "preserved");
  const { json, bin: bakedBin } = parseGlb(baked.glb);
  const base = image(json, bakedBin, json.textures[json.materials[0].pbrMetallicRoughness.baseColorTexture.index].source);
  const pixel = (v) => {
    const at = (Math.round(base.height * v) * base.width + Math.round(base.width / 2)) * base.channels;
    return [base.data[at], base.data[at + 1], base.data[at + 2]];
  };
  const top = pixel(0.25);
  const bottom = pixel(0.75);
  assert.ok(top[0] > top[2], `the image top holds the bottom edge: ${top.join(",")}`);
  assert.ok(bottom[2] > bottom[0], `the image bottom holds the top edge: ${bottom.join(",")}`);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const { generateOwnModel, planColourSampler } = require("../dist-electron/ownVoxelModel");
const { planPromptField, planShapes } = require("../dist-electron/meshMaker");
const { generateSurfaceTexture, fillAtlasGutter, surfacePromptForFamily } = require("../dist-electron/surfaceTexture");
const { deriveTriplanarTint } = require("../dist-electron/triplanarTint");
const { paintMeshFromViews } = require("../dist-electron/meshTexture");
const { unwrapGlbAtlas } = require("../dist-electron/meshAtlas");
const { verifyTextureGlb } = require("../dist-electron/meshTextureQa");
const { familyForPrompt, generateMaterial, materialForSurface } = require("../dist-electron/generatedMaterial");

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
    const y0 = Math.max(0, Math.floor((1 - Math.max(av, bv, cv)) * SIDE));
    const y1 = Math.min(SIDE - 1, Math.ceil((1 - Math.min(av, bv, cv)) * SIDE));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const px = (x + 0.5) / SIDE;
        const py = 1 - (y + 0.5) / SIDE;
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
    kind: texture.kind,
    method: texture.method,
    base: image(json, bin, material.pbrMetallicRoughness.baseColorTexture.index),
    normal: material.normalTexture ? image(json, bin, material.normalTexture.index) : null,
    orm: material.occlusionTexture ? image(json, bin, material.occlusionTexture.index) : null,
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
    // Occlusion, roughness and metalness are masks; a quarter of the albedo keeps the file small.
    assert.equal(baked.orm.width * 4, baked.base.width, `${prompt}: ORM is a quarter-resolution mask`);
    assert.equal(baked.orm.height * 4, baked.base.height, `${prompt}: ORM is a quarter-resolution mask`);

    const stats = mapStats(baked);
    // The atlas has empty space between islands; the surface itself is what has to carry detail.
    assert.ok(stats.paintedTilt > 0.12, `${prompt}: painted relief is real (${stats.paintedTilt.toFixed(4)})`);
    assert.ok(stats.paintedContrast > 0.005, `${prompt}: painted albedo has detail (${stats.paintedContrast.toFixed(4)})`);
    assert.ok(stats.tilt > 0.05, `${prompt}: normal map is not flat overall (${stats.tilt.toFixed(4)})`);
    assert.ok(stats.flat < 0.8, `${prompt}: most texels are not neutral (flat ${stats.flat.toFixed(3)})`);
    assert.ok(stats.chroma > 0.08, `${prompt}: albedo keeps material colour (chroma ${stats.chroma.toFixed(4)})`);
    assert.ok(stats.contrast > 0.0025, `${prompt}: albedo has local detail (contrast ${stats.contrast.toFixed(4)})`);

    const edge = edgeError(baked, stats.covered);
    assert.ok(edge < 12, `${prompt}: atlas edge continues the island colour (error ${edge.toFixed(2)})`);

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
  assert.equal(qa.report.triangles, qa.report.uvTriangles, "some baked triangles have no UV area");
  assert.ok(qa.report.charts > 3, "the exported atlas lost its chart information");
  assert.ok(qa.report.materials.some((entry) => entry.code === 1) && qa.report.materials.some((entry) => entry.code === 3), "wood and metal did not both survive the bake");
  const textured = parseGlb(baked.glb);
  assert.ok(textured.json.images.length >= 3, "the GLB has no baked base/normal/ORM maps");
});

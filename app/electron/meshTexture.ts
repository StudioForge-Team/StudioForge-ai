/**
 * Texture work for sculpted GLBs.
 *
 * A generated mesh stores colour per vertex, which is low-resolution and hard to edit. The
 * reference image used to build the mesh is much sharper, so its colours are projected back onto the
 * vertices (front and mirrored back). The same projection is used to retexture an existing
 * mesh from a new image, while a prompt palette keeps retexturing usable when the image
 * service is busy.
 */

import { deflateSync } from "node:zlib";
import webp from "webp-wasm";
import { encodeGlb } from "./meshMaker";
import { simplifyMeshToBudget } from "./meshSimplify";

export type RgbaImage = { width: number; height: number; data: Uint8Array };

/**
 * Fine, deterministic grain for the side the camera never saw. It is deliberately quiet: it
 * supplies normal-map relief and a little albedo variation without inventing a face or logo.
 */
function rearGrain(x: number, y: number): number {
  const hash = (a: number, b: number): number => {
    const value = Math.sin(a * 12.9898 + b * 78.233) * 43_758.5453;
    return value - Math.floor(value) - 0.5;
  };
  return hash(x, y) * 0.035 + hash(Math.floor(x / 4), Math.floor(y / 4)) * 0.05;
}

export type GlbChunks = { json: any; bin: Buffer };

export function parseGlb(glb: Buffer): GlbChunks {
  if (glb.length < 20 || glb.readUInt32LE(0) !== 0x46546c67) throw new Error("That file is not a binary glTF mesh.");
  let offset = 12;
  let json: any = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= glb.length) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > glb.length) throw new Error("That mesh file is truncated.");
    if (type === 0x4e4f534a) json = JSON.parse(glb.toString("utf8", start, start + length));
    else if (type === 0x004e4942) bin = glb.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json || !bin) throw new Error("That mesh has no geometry data.");
  return { json, bin };
}

export function writeGlb(json: any, bin: Buffer): Buffer {
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += " ";
  const padded = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + padded.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(text.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(padded.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, Buffer.from(text, "utf8"), binHeader, padded]);
}

export type AccessorInfo = {
  accessor: any;
  view: any;
  base: number;
  stride: number;
  components: number;
  size: number;
  componentType: number;
};

export function accessorInfo(json: any, bin: Buffer, index: number): AccessorInfo | null {
  const accessor = json.accessors?.[index];
  if (!accessor || accessor.bufferView === undefined) return null;
  const view = json.bufferViews?.[accessor.bufferView];
  if (!view) return null;
  const components = accessor.type === "VEC4" ? 4 : accessor.type === "VEC3" ? 3 : accessor.type === "VEC2" ? 2 : 1;
  const size = accessor.componentType === 5126 ? 4 : accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 ? 2 : 1;
  const stride = view.byteStride ?? size * components;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  if (base + accessor.count * stride > bin.length) return null;
  return { accessor, view, base, stride, components, size, componentType: accessor.componentType };
}

export function readValue(bin: Buffer, info: AccessorInfo, vertex: number, channel: number): number {
  const at = info.base + vertex * info.stride + channel * info.size;
  if (at + info.size > bin.length) return 0;
  if (info.componentType === 5126) return bin.readFloatLE(at);
  if (info.componentType === 5125) return bin.readUInt32LE(at);
  if (info.componentType === 5123) return bin.readUInt16LE(at) / 65535;
  return bin.readUInt8(at) / 255;
}

/**
 * Reads an integer attribute without normalising it. `readValue` divides 8- and 16-bit values by
 * their full range, which is right for colours and wrong for `_MATERIAL`: every surface code came
 * back as 0.004 and rounded to "plain", so all parts baked as one material.
 */
export function readInteger(bin: Buffer, info: AccessorInfo, element: number): number {
  const at = info.base + element * info.stride;
  if (at + info.size > bin.length) return 0;
  if (info.componentType === 5126) return bin.readFloatLE(at);
  if (info.componentType === 5125) return bin.readUInt32LE(at);
  if (info.componentType === 5123) return bin.readUInt16LE(at);
  return bin.readUInt8(at);
}

export function readIndex(bin: Buffer, info: AccessorInfo, vertex: number): number {
  const at = info.base + vertex * info.stride;
  if (at + info.size > bin.length) return 0;
  if (info.componentType === 5125) return bin.readUInt32LE(at);
  if (info.componentType === 5123) return bin.readUInt16LE(at);
  if (info.componentType === 5121) return bin.readUInt8(at);
  return Math.max(0, Math.round(bin.readFloatLE(at)));
}

function writeValue(bin: Buffer, info: AccessorInfo, vertex: number, channel: number, value: number): void {
  const clamped = Math.min(1, Math.max(0, value));
  const at = info.base + vertex * info.stride + channel * info.size;
  if (at + info.size > bin.length) return;
  if (info.componentType === 5126) bin.writeFloatLE(clamped, at);
  else if (info.componentType === 5125) bin.writeUInt32LE(Math.round(clamped * 4294967295), at);
  else if (info.componentType === 5123) bin.writeUInt16LE(Math.round(clamped * 65535), at);
  else bin.writeUInt8(Math.round(clamped * 255), at);
}

/** Electron's image decoder is used lazily, so the mesh tests can import this module in Node. */
export async function decodeImage(bytes: Buffer, preferredSize = 512): Promise<RgbaImage | null> {
  try {
    // The reference painter can return WebP; decode it explicitly instead of relying on the
    // platform image codecs behind nativeImage.
    if (bytes.length > 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
      // webp-wasm only offers a callback API, and it reads `buffer.buffer`, so hand it an exact copy.
      const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const decoded = await new Promise<{ width: number; height: number; data: Uint8ClampedArray }>((resolve, reject) => {
        webp.decode(Buffer.from(exact), (error, imageData) => {
          if (error || !imageData) reject(error ?? new Error("WebP decode returned no pixels."));
          else resolve(imageData as { width: number; height: number; data: Uint8ClampedArray });
        });
      });
      return { width: decoded.width, height: decoded.height, data: new Uint8Array(decoded.data) };
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require("electron") as typeof import("electron");
    if (!electron?.nativeImage) return null;
    const source = electron.nativeImage.createFromBuffer(bytes);
    if (source.isEmpty()) return null;
    const size = Math.max(64, Math.min(2048, Math.round(preferredSize)));
    const resized = source.resize({ width: size, height: size, quality: "best" });
    const bitmap = resized.toBitmap();
    if (!bitmap?.length) return null;
    const data = new Uint8Array(size * size * 4);
    // Chromium's native image bitmap is BGRA on little-endian platforms (Windows and macOS);
    // normalise it to RGBA for sampling.
    for (let index = 0; index < data.length; index += 4) {
      data[index] = bitmap[index + 2];
      data[index + 1] = bitmap[index + 1];
      data[index + 2] = bitmap[index];
      data[index + 3] = bitmap[index + 3];
    }
    return { width: size, height: size, data };
  } catch {
    return null;
  }
}

/**
 * The preprocess Space returns a flattened gray WebP instead of an alpha cutout, so the
 * background is removed here by growing a colour match inward from the border. This keeps
 * the subject silhouette without needing a second model.
 */
export function removeImageBackground(image: RgbaImage): RgbaImage {
  const { width, height } = image;
  const data = new Uint8Array(image.data);
  const corners: Array<[number, number, number]> = [];
  for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]) {
    const at = (y * width + x) * 4;
    if (data[at + 3] >= 16) corners.push([data[at], data[at + 1], data[at + 2]]);
  }
  if (!corners.length) return image;
  const nearBorderColour = (at: number) => {
    for (const corner of corners) {
      const dr = data[at] - corner[0];
      const dg = data[at + 1] - corner[1];
      const db = data[at + 2] - corner[2];
      // A tight tolerance keeps a light subject's shaded fur from joining the backdrop.
      // Flat studio backgrounds sit within a few levels of the corner colour, so this still
      // clears the whole backdrop; gradients are handled by the adaptive pass below.
      if (dr * dr + dg * dg + db * db <= 24 * 24) return true;
    }
    return false;
  };
  const mask = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const seed = (x: number, y: number) => {
    const index = y * width + x;
    if (mask[index]) return;
    const at = index * 4;
    if (data[at + 3] < 16 || !nearBorderColour(at)) return;
    mask[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x += 1) { seed(x, 0); seed(x, height - 1); }
  for (let y = 0; y < height; y += 1) { seed(0, y); seed(width - 1, y); }
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = (index / width) | 0;
    const visit = (nx: number, ny: number) => {
      const next = ny * width + nx;
      if (mask[next]) return;
      const at = next * 4;
      if (data[at + 3] < 16 || !nearBorderColour(at)) return;
      mask[next] = 1;
      queue[tail++] = next;
    };
    if (x > 0) visit(x - 1, y);
    if (x + 1 < width) visit(x + 1, y);
    if (y > 0) visit(x, y - 1);
    if (y + 1 < height) visit(x, y + 1);
  }
  // A painter's studio backdrop is often a smooth vignette, not a flat colour. The fixed corner
  // tolerance above can stop after a few rows and leave most of that background opaque, which
  // makes a bust look like a full-body subject to the reference scorer. Continue from the border
  // with a local-gradient flood: it follows the gentle backdrop but stops at the subject's edge.
  // Only continue when the strict pass left most of the image behind. On a flat studio
  // backdrop it has already removed the background, and running the adaptive flood there
  // walks through soft subject edges and punches holes in light fur or clothing.
  if (tail < width * height * 0.55) {
    const borderColours: Array<[number, number, number]> = [];
    const collect = (x: number, y: number) => {
      const at = (y * width + x) * 4;
      if (data[at + 3] >= 16) borderColours.push([data[at], data[at + 1], data[at + 2]]);
    };
    for (let x = 0; x < width; x += 1) { collect(x, 0); collect(x, height - 1); }
    for (let y = 1; y < height - 1; y += 1) { collect(0, y); collect(width - 1, y); }
    if (borderColours.length) {
      const median = [0, 1, 2].map((channel) => {
        const values = borderColours.map((colour) => colour[channel]).sort((a, b) => a - b);
        return values[Math.floor(values.length / 2)] ?? 0;
      });
      const distance = (at: number): number => {
        const dr = data[at] - median[0];
        const dg = data[at + 1] - median[1];
        const db = data[at + 2] - median[2];
        return Math.sqrt(dr * dr + dg * dg + db * db);
      };
      const seedAdaptive = (x: number, y: number) => {
        const index = y * width + x;
        if (mask[index]) return;
        const at = index * 4;
        if (data[at + 3] < 16 || distance(at) > 120) return;
        mask[index] = 1;
        queue[tail++] = index;
      };
      for (let x = 0; x < width; x += 1) { seedAdaptive(x, 0); seedAdaptive(x, height - 1); }
      for (let y = 1; y < height - 1; y += 1) { seedAdaptive(0, y); seedAdaptive(width - 1, y); }
      while (head < tail) {
        const index = queue[head++];
        const x = index % width;
        const y = (index / width) | 0;
        const current = index * 4;
        const visit = (nx: number, ny: number) => {
          const next = ny * width + nx;
          if (mask[next]) return;
          const at = next * 4;
          if (data[at + 3] < 16 || distance(at) > 150) return;
          const step = Math.max(
            Math.abs(data[at] - data[current]),
            Math.abs(data[at + 1] - data[current + 1]),
            Math.abs(data[at + 2] - data[current + 2]),
          );
          if (step > 18) return;
          mask[next] = 1;
          queue[tail++] = next;
        };
        if (x > 0) visit(x - 1, y);
        if (x + 1 < width) visit(x + 1, y);
        if (y > 0) visit(x, y - 1);
        if (y + 1 < height) visit(x, y + 1);
      }
    }
  }
  // If almost nothing matched, the border is not a flat backdrop; keep the original image.
  if (tail < width * height * 0.02) return image;
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index]) data[index * 4 + 3] = 0;
  }
  return { width, height, data };
}

/**
 * Removes the small bright watermark that the keyless painter overlays on the bottom-right.
 * It has to run only on painted references: a user's own image must never be retouched. The
 * mask is based on local contrast, so a smooth white shirt is left alone while thin white
 * lettering is found and filled from the surrounding pixels.
 */
export function removeWatermark(image: RgbaImage): RgbaImage {
  const { width, height } = image;
  if (width < 64 || height < 64) return image;
  const data = new Uint8Array(image.data);
  const luma = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      luma[y * width + x] = data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722;
    }
  }
  const xStart = Math.floor(width * 0.62);
  const yStart = Math.floor(height * 0.86);
  const directions: Array<[number, number]> = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];
  let mask = new Uint8Array(width * height);
  let found = 0;
  for (let y = yStart; y < height; y += 1) {
    for (let x = xStart; x < width; x += 1) {
      const index = y * width + x;
      const at = index * 4;
      if (data[at + 3] < 32) continue;
      const value = luma[index];
      if (value < 135 || data[at] < 185 || data[at + 1] < 185 || data[at + 2] < 185) continue;
      let local = 255;
      for (const [dx, dy] of directions) {
        const sx = x + dx * 5;
        const sy = y + dy * 5;
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        local = Math.min(local, luma[sy * width + sx]);
      }
      if (value - local < 22) continue;
      mask[index] = 1;
      found += 1;
    }
  }
  // A few isolated bright pixels are probably clothing detail, not the overlay.
  if (found < 12) return image;
  // Grow the mask so the antialiased edge of the lettering is removed too.
  for (let pass = 0; pass < 2; pass += 1) {
    const next = new Uint8Array(mask);
    for (let y = yStart; y < height; y += 1) {
      for (let x = xStart; x < width; x += 1) {
        const index = y * width + x;
        if (mask[index]) continue;
        if (directions.some(([dx, dy]) => {
          const sx = x + dx;
          const sy = y + dy;
          return sx >= 0 && sy >= 0 && sx < width && sy < height && mask[sy * width + sx] === 1;
        })) next[index] = 1;
      }
    }
    mask = next;
  }

  const filled = new Uint8Array(width * height);
  for (let pass = 0; pass < 4; pass += 1) {
    for (let y = yStart; y < height; y += 1) {
      for (let x = xStart; x < width; x += 1) {
        const index = y * width + x;
        if (!mask[index]) continue;
        let red = 0;
        let green = 0;
        let blue = 0;
        let count = 0;
        for (let radius = 1; radius <= 12 && count === 0; radius += 1) {
          for (const [dx, dy] of directions) {
            const sx = x + dx * radius;
            const sy = y + dy * radius;
            if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
            const source = sy * width + sx;
            if (mask[source]) continue;
            const at = source * 4;
            red += data[at];
            green += data[at + 1];
            blue += data[at + 2];
            count += 1;
          }
        }
        if (count === 0) continue;
        const at = index * 4;
        data[at] = Math.round(red / count);
        data[at + 1] = Math.round(green / count);
        data[at + 2] = Math.round(blue / count);
        data[at + 3] = 255;
        mask[index] = 0;
        filled[index] = 1;
      }
    }
  }

  // Soften the filled patch into the surrounding fabric or backdrop.
  const source = new Uint8Array(data);
  for (let y = yStart; y < height; y += 1) {
    for (let x = xStart; x < width; x += 1) {
      const index = y * width + x;
      if (!filled[index]) continue;
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const sx = x + ox;
          const sy = y + oy;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const at = (sy * width + sx) * 4;
          red += source[at];
          green += source[at + 1];
          blue += source[at + 2];
          count += 1;
        }
      }
      if (!count) continue;
      const at = index * 4;
      data[at] = Math.round(red / count);
      data[at + 1] = Math.round(green / count);
      data[at + 2] = Math.round(blue / count);
    }
  }
  return { width, height, data };
}

function imageBounds(image: RgbaImage): { minX: number; maxX: number; minY: number; maxY: number; average: [number, number, number] } {
  let minX = image.width - 1;
  let maxX = 0;
  let minY = image.height - 1;
  let maxY = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  let samples = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      if (image.data[at + 3] < 16) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      red += image.data[at];
      green += image.data[at + 1];
      blue += image.data[at + 2];
      samples += 1;
    }
  }
  if (samples === 0) return { minX: 0, maxX: image.width - 1, minY: 0, maxY: image.height - 1, average: [0.65, 0.65, 0.65] };
  return { minX, maxX, minY, maxY, average: [red / samples / 255, green / samples / 255, blue / samples / 255] };
}

/**
 * Finds the dominant RGB cluster on one row. Independent per-channel medians can combine a red
 * body with a blue silhouette into a colour that is not in the photo; the unseen back then
 * looks striped and muddy. A small joint histogram keeps the actual body colour instead.
 */
function dominantRowColour(
  width: number,
  y: number,
  pixel: (x: number, y: number) => [number, number, number, number],
  fallback: [number, number, number],
): [number, number, number] {
  const bins = new Uint32Array(16 * 16 * 16);
  let count = 0;
  for (let x = 0; x < width; x += 1) {
    const colour = pixel(x, y);
    if (colour[3] < 160) continue;
    bins[((colour[0] >> 4) << 8) | ((colour[1] >> 4) << 4) | (colour[2] >> 4)] += 1;
    count += 1;
  }
  if (!count) return fallback;
  let best = 0;
  let bestCount = -1;
  for (let index = 0; index < bins.length; index += 1) {
    if (bins[index] > bestCount) {
      best = index;
      bestCount = bins[index];
    }
  }
  let red = 0;
  let green = 0;
  let blue = 0;
  let matched = 0;
  for (let x = 0; x < width; x += 1) {
    const colour = pixel(x, y);
    if (colour[3] < 160) continue;
    const key = ((colour[0] >> 4) << 8) | ((colour[1] >> 4) << 4) | (colour[2] >> 4);
    if (key !== best) continue;
    red += colour[0];
    green += colour[1];
    blue += colour[2];
    matched += 1;
  }
  return matched ? [red / matched, green / matched, blue / matched] : fallback;
}

function dominantColour(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
  fallback: [number, number, number],
): [number, number, number] {
  const bins = new Uint32Array(16 * 16 * 16);
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const colour = pixel(x, y);
      if (colour[3] < 160) continue;
      bins[((colour[0] >> 4) << 8) | ((colour[1] >> 4) << 4) | (colour[2] >> 4)] += 1;
      count += 1;
    }
  }
  if (!count) return fallback;
  let best = 0;
  let bestCount = -1;
  for (let index = 0; index < bins.length; index += 1) {
    if (bins[index] > bestCount) {
      best = index;
      bestCount = bins[index];
    }
  }
  let red = 0;
  let green = 0;
  let blue = 0;
  let matched = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const colour = pixel(x, y);
      if (colour[3] < 160) continue;
      const key = ((colour[0] >> 4) << 8) | ((colour[1] >> 4) << 4) | (colour[2] >> 4);
      if (key !== best) continue;
      red += colour[0];
      green += colour[1];
      blue += colour[2];
      matched += 1;
    }
  }
  return matched ? [red / matched, green / matched, blue / matched] : fallback;
}

/**
 * A plush's hands, feet and tail are often near-black islands that a flat front camera
 * projection can drop onto the shoulders or torso when the sculpt's pose differs even slightly
 * from the reference. Keep face, horn and tiny intentional marks; replace other dark islands
 * with the body colour before the atlas is sampled.
 */
function cleanPlushDetails(
  image: RgbaImage,
  bounds: ReturnType<typeof imageBounds>,
  cropWidth: number,
  cropHeight: number,
  pixel: (x: number, y: number) => [number, number, number, number],
  body: [number, number, number],
  cleanBody = true,
): Uint8Array | null {
  const dark = new Uint8Array(cropWidth * cropHeight);
  let darkCount = 0;
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      const colour = pixel(x, y);
      if (colour[3] < 160 || Math.max(colour[0], colour[1], colour[2]) >= 92) continue;
      dark[y * cropWidth + x] = 1;
      darkCount += 1;
    }
  }
  if (!darkCount) return null;

  const visited = new Uint8Array(dark.length);
  const dropped = new Uint8Array(dark.length);
  const faceBottom = cropHeight * 0.55;
  const faceHalfWidth = cropWidth * 0.24;
  const tiny = Math.max(12, Math.round(cropWidth * cropHeight * 0.00005));
  let removed = 0;
  for (let start = 0; start < dark.length; start += 1) {
    if (!dark[start] || visited[start]) continue;
    const queue: number[] = [start];
    const pixels: number[] = [];
    visited[start] = 1;
    let sumX = 0;
    let sumY = 0;
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      pixels.push(index);
      const x = index % cropWidth;
      const y = Math.floor(index / cropWidth);
      sumX += x;
      sumY += y;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cropWidth || ny >= cropHeight) continue;
          const next = ny * cropWidth + nx;
          if (!dark[next] || visited[next]) continue;
          visited[next] = 1;
          queue.push(next);
        }
      }
    }
    const centreX = sumX / pixels.length;
    const centreY = sumY / pixels.length;
    const inFace = centreY < faceBottom && Math.abs(centreX - cropWidth / 2) < faceHalfWidth;
    // The face guard protects eyes, mouth and cheek marks, not dark horns that reach into the
    // top of the face crop. A horn island centred right at the brow line used to survive the
    // guard and then project as a black crown across the sculpted forehead.
    const protectedFace = inFace && centreY > cropHeight * 0.18;
    if (protectedFace || pixels.length < tiny) continue;
    if (!cleanBody) continue;
    for (const index of pixels) dropped[index] = 1;
    removed += pixels.length;
  }
  if (!removed) return null;

  // Include one pixel of anti-aliased fringe around each removed island.
  const expanded = new Uint8Array(dropped);
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      if (!dropped[y * cropWidth + x]) continue;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < cropWidth && ny < cropHeight) expanded[ny * cropWidth + nx] = 1;
        }
      }
    }
  }

  const output = new Uint8Array(image.data);
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      if (!expanded[y * cropWidth + x]) continue;
      const at = ((bounds.minY + y) * image.width + bounds.minX + x) * 4;
      output[at] = body[0];
      output[at + 1] = body[1];
      output[at + 2] = body[2];
      output[at + 3] = 255;
    }
  }
  return output;
}

/** Body cleanup is for soft toys, where detached dark islands are usually misplaced limbs. */
/**
 * Bounds and UV state of a GLB's first primitive.
 *
 * A bake needs this before any texture is attached: a generated cylindrical unwrap maps every
 * texel to a unique point around the model, so a material can be evaluated in world space,
 * while an authored layout has islands that must be tiled instead.
 */
/**
 * Six-sided box unwrap layout.
 *
 * A cylindrical unwrap maps height to v and angle to u, so every horizontal face — a well's rim,
 * a car's roof — collapses onto a single texel row. Patterns on those faces baked into horizontal
 * streaks no matter how detailed the material was. A box unwrap gives each axis direction its own
 * square tile, so a flat top gets the same texel density as a wall.
 */
export const BOX_UV = { columns: 3, rows: 2, gutter: 0.012 } as const;

/** Tiles in atlas order: +X, -X, +Y, -Y, +Z, -Z. */
const BOX_FACES: Array<{ u: [number, number, number]; v: [number, number, number] }> = [
  { u: [0, 0, -1], v: [0, 1, 0] },
  { u: [0, 0, 1], v: [0, 1, 0] },
  { u: [1, 0, 0], v: [0, 0, -1] },
  { u: [1, 0, 0], v: [0, 0, 1] },
  { u: [1, 0, 0], v: [0, 1, 0] },
  { u: [-1, 0, 0], v: [0, 1, 0] },
];

/** The tile a face normal belongs to. */
export function boxFaceOf(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  if (ay >= ax && ay >= az) return ny >= 0 ? 2 : 3;
  if (ax >= az) return nx >= 0 ? 0 : 1;
  return nz >= 0 ? 4 : 5;
}

/** A rectangle in atlas UV space, with the projection bounds that fill it. */
export type UvRect = {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  /** Tight source coordinates in the face projection; absent means the whole cube face. */
  su0?: number;
  su1?: number;
  sv0?: number;
  sv1?: number;
};

/** The whole tile a face owns. */
function tileRect(face: number): UvRect {
  const tileW = 1 / BOX_UV.columns;
  const tileH = 1 / BOX_UV.rows;
  const col = face % BOX_UV.columns;
  const row = Math.floor(face / BOX_UV.columns);
  return { u0: col * tileW, v0: row * tileH, u1: (col + 1) * tileW, v1: (row + 1) * tileH };
}

/** A centred square inside `rect`, with a gutter so bilinear taps cannot reach a neighbour. */
function insetSquare(rect: UvRect): UvRect {
  const side = Math.max(0.01, Math.min(rect.u1 - rect.u0, rect.v1 - rect.v0) - BOX_UV.gutter * 2);
  const cu = (rect.u0 + rect.u1) / 2;
  const cv = (rect.v0 + rect.v1) / 2;
  return { u0: cu - side / 2, u1: cu + side / 2, v0: cv - side / 2, v1: cv + side / 2 };
}

type SlotEntry = {
  box: { su0: number; su1: number; sv0: number; sv1: number };
};

/**
 * Packs one face tile's materials.
 *
 * Every surface of a model projects into one of six tiles, so a roof and the rim underneath it
 * land in the same tile and the nearer surface wins the texel. That is how wooden stain appeared
 * on a stone well's rim: the roof's texels were reused by the ring, and the ring's fragments then
 * sampled wood. One slot per material per face means two parts never share a texel, so neither a
 * ramp nor a colour can leak between them. A single-material model still gets the whole tile.
 *
 * The old layout cut each tile into a fixed grid and then forced a *square* inside every cell, so
 * a face with two materials used a quarter of its tile and one with eight used a sixteenth; the
 * parts also received texel densities that differed by up to 3×. These rectangles are packed
 * instead: each slot keeps the aspect of its projected bounds and its area is proportional to
 * them, so every surface gets the same texels per unit area and nearly the whole tile is used.
 */
function faceSlots(face: number, entries: SlotEntry[]): UvRect[] {
  const tile = tileRect(face);
  if (entries.length <= 1) return [insetSquare(tile)];
  const gap = BOX_UV.gutter;
  const uSpan = tile.u1 - tile.u0 - gap * 2;
  const vSpan = tile.v1 - tile.v0 - gap * 2;
  const sizes = entries.map(({ box }) => ({
    w: Math.max(1e-3, box.su1 - box.su0),
    h: Math.max(1e-3, box.sv1 - box.sv0),
  }));
  // Shelf packing inside the tile, in tile-normalised units. The tile is square in texel space,
  // so equal normalised scales mean isotropic texel density; one scale for every part means the
  // same density on all of them.
  const place = (scale: number): Array<{ u: number; v: number; w: number; h: number }> | null => {
    const order = sizes
      .map((size, index) => ({ index, w: Math.min(1, size.w * scale), h: Math.min(1, size.h * scale) }))
      .sort((left, right) => right.h - left.h || right.w - left.w);
    const placed: Array<{ u: number; v: number; w: number; h: number }> = new Array(order.length);
    let x = 0, y = 0, rowHeight = 0;
    for (const item of order) {
      if (x + item.w > 1 - gap && x > 0) { x = 0; y += rowHeight + gap; rowHeight = 0; }
      if (y + item.h > 1 - gap) return null;
      placed[item.index] = { u: x, v: y, w: item.w, h: item.h };
      x += item.w + gap;
      rowHeight = Math.max(rowHeight, item.h);
    }
    return placed;
  };
  // Largest scale that still packs: binary search, so small parts fill the tile and large ones
  // are not shrunk further than they must be.
  let low = 0.01, high = 4, best: Array<{ u: number; v: number; w: number; h: number }> | null = place(low);
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const middle = (low + high) / 2;
    const trial = place(middle);
    if (trial) { best = trial; low = middle; } else high = middle;
  }
  if (!best) return entries.map(() => insetSquare(tile));
  return best.map((rect) => ({
    u0: tile.u0 + gap + rect.u * uSpan,
    u1: tile.u0 + gap + (rect.u + rect.w) * uSpan,
    v0: tile.v0 + gap + rect.v * vSpan,
    v1: tile.v0 + gap + (rect.v + rect.h) * vSpan,
  }));
}

export type BoxAtlas = {
  centre: [number, number, number];
  extent: number;
  /** Face index -> material code -> the UV square that face uses for that material. */
  slots: Array<Map<number, UvRect>>;
};

/** The material a triangle belongs to: the code most of its vertices carry. */
export function materialOfTriangle(materials: ArrayLike<number>, a: number, b: number, c: number): number {
  const ca = materials[a] | 0;
  const cb = materials[b] | 0;
  const cc = materials[c] | 0;
  return ca === cb || ca === cc ? ca : cb === cc ? cb : ca;
}

/**
 * The box layout the UV writer and the bake must share: projection centre and extent, plus the
 * per-face, per-material slot rectangles.
 */
export function boxAtlas(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  materials: ArrayLike<number> | null,
  min: [number, number, number],
  max: [number, number, number],
): BoxAtlas {
  const centre: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const extent = Math.max(1e-6, max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const area: Array<Map<number, number>> = Array.from({ length: 6 }, () => new Map<number, number>());
  const bounds: Array<Map<number, { su0: number; su1: number; sv0: number; sv1: number }>> = Array.from(
    { length: 6 },
    () => new Map<number, { su0: number; su1: number; sv0: number; sv1: number }>(),
  );
  const projected = (x: number, y: number, z: number, face: number): [number, number] => {
    const { u, v } = BOX_FACES[face];
    return [
      ((x - centre[0]) * u[0] + (y - centre[1]) * u[1] + (z - centre[2]) * u[2]) / extent + 0.5,
      ((x - centre[0]) * v[0] + (y - centre[1]) * v[1] + (z - centre[2]) * v[2]) / extent + 0.5,
    ];
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const face = boxFaceOf(nx, ny, nz);
    const code = materials ? materialOfTriangle(materials, a, b, c) : 0;
    area[face].set(code, (area[face].get(code) ?? 0) + Math.hypot(nx, ny, nz));
    // The global cube face leaves most of its square empty when a small part projects into it.
    // Track this material's actual silhouette so its slot can be filled instead of mostly
    // baked as background colour.
    let box = bounds[face].get(code);
    if (!box) {
      box = { su0: Infinity, su1: -Infinity, sv0: Infinity, sv1: -Infinity };
      bounds[face].set(code, box);
    }
    for (const vertex of [a, b, c]) {
      const [su, sv] = projected(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2], face);
      if (su < box.su0) box.su0 = su;
      if (su > box.su1) box.su1 = su;
      if (sv < box.sv0) box.sv0 = sv;
      if (sv > box.sv1) box.sv1 = sv;
    }
  }
  const slots = area.map((byCode, face) => {
    const ordered = [...byCode.entries()].sort((left, right) => right[1] - left[1]).map(([code]) => code);
    const entries = ordered.map((code) => {
      const found = bounds[face].get(code);
      const usable = found && Number.isFinite(found.su0) && found.su1 - found.su0 > 1e-6 && found.sv1 - found.sv0 > 1e-6;
      return { box: usable ? found! : { su0: 0, su1: 1, sv0: 0, sv1: 1 } };
    });
    const rects = faceSlots(face, entries);
    const map = new Map<number, UvRect>();
    ordered.forEach((code, index) => {
      map.set(code, { ...rects[index], ...entries[index].box });
    });
    return map;
  });
  return { centre, extent, slots };
}

/** Atlas UV of a surface point inside one slot of one face. */
export function boxSlotUv(
  x: number, y: number, z: number,
  face: number,
  rect: UvRect,
  centre: [number, number, number],
  extent: number,
): [number, number] {
  const { u, v } = BOX_FACES[Math.max(0, Math.min(5, face))];
  const du = (x - centre[0]) * u[0] + (y - centre[1]) * u[1] + (z - centre[2]) * u[2];
  const dv = (x - centre[0]) * v[0] + (y - centre[1]) * v[1] + (z - centre[2]) * v[2];
  let su = du / extent + 0.5;
  let sv = dv / extent + 0.5;
  if (rect.su0 !== undefined && rect.su1 !== undefined && rect.sv0 !== undefined && rect.sv1 !== undefined) {
    su = (su - rect.su0) / Math.max(1e-6, rect.su1 - rect.su0);
    sv = (sv - rect.sv0) / Math.max(1e-6, rect.sv1 - rect.sv0);
  }
  su = Math.max(0, Math.min(1, su));
  sv = Math.max(0, Math.min(1, sv));
  return [rect.u0 + su * (rect.u1 - rect.u0), rect.v0 + (1 - sv) * (rect.v1 - rect.v0)];
}

/** Atlas UV on the face's whole tile, for meshes without per-part materials. */
export function boxUv(
  x: number, y: number, z: number,
  face: number,
  centre: [number, number, number],
  extent: number,
): [number, number] {
  return boxSlotUv(x, y, z, face, insetSquare(tileRect(face)), centre, extent);
}

/**
 * Whether a primitive carries the same usable authored UV layout the bake expects. Every
 * primitive in the mesh must pass: preserving UVs on some primitives while box-projecting the
 * rest would sample a texture laid out for a different primitive.
 */
export function primitiveHasUsableUvs(json: any, bin: Buffer, primitive: any): boolean {
  if (typeof primitive?.attributes?.POSITION !== "number") return false;
  const positions = accessorInfo(json, bin, primitive.attributes.POSITION);
  if (!positions) return false;
  const authored = primitive.attributes.TEXCOORD_0 !== undefined
    ? accessorInfo(json, bin, primitive.attributes.TEXCOORD_0)
    : null;
  if (!authored || authored.accessor.count !== positions.accessor.count) return false;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let vertex = 0; vertex < authored.accessor.count; vertex += 1) {
    const u = readValue(bin, authored, vertex, 0);
    const v = readValue(bin, authored, vertex, 1);
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  return [minU, maxU, minV, maxV].every(Number.isFinite)
    && Math.abs(minU) <= 16 && Math.abs(maxU) <= 16
    && Math.abs(minV) <= 16 && Math.abs(maxV) <= 16
    && maxU - minU > 1e-5 && maxV - minV > 1e-5;
}

export function meshSurfaceInfo(
  glb: Buffer,
): { min: [number, number, number]; max: [number, number, number]; hasAuthoredUvs: boolean } | null {
  let parsed: GlbChunks;
  try {
    parsed = parseGlb(glb);
  } catch {
    return null;
  }
  const { json, bin } = parsed;
  const primitives: any[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (typeof primitive?.attributes?.POSITION === "number") primitives.push(primitive);
    }
  }
  if (!primitives.length) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let hasAuthoredUvs = true;
  for (const primitive of primitives) {
    const positions = accessorInfo(json, bin, primitive.attributes.POSITION);
    if (!positions) {
      hasAuthoredUvs = false;
      continue;
    }
    for (let vertex = 0; vertex < positions.accessor.count; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = readValue(bin, positions, vertex, axis);
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
    if (!primitiveHasUsableUvs(json, bin, primitive)) hasAuthoredUvs = false;
  }
  if (!Number.isFinite(min[0])) return null;
  return { min, max, hasAuthoredUvs };
}

/**
 * Positions, normals and indices of a GLB's first primitive, for a bake that needs the real
 * surface rather than a bounding box.
 *
 * The generated unwrap is computed from positions alone, so a baker can rebuild the same texel →
 * surface mapping without the mesh having any UVs yet.
 */
export type MeshBakeGeometry = {
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array;
  /** Per-vertex surface code written by the planner; null on meshes without one. */
  materials: Uint8Array | null;
  /** Authored CLOTH/part colours, so the bake can be a complete albedo map. */
  colors: Float32Array | null;
  /** Authored UVs, when the mesh has a real unwrap (xatlas or the source asset). */
  uvs: Float32Array | null;
  /**
   * Signed local curvature per vertex: positive on convex edges, negative in concave creases.
   * The bake uses this for geometry-aware edge wear and crevice grime, which a height field
   * sampled in texture space cannot see.
   */
  curvature: Float32Array | null;
  /** Geometric ambient occlusion per vertex: dark under an arm, inside a skirt or under a hem. */
  ao: Float32Array | null;
};

/**
 * Estimates a signed edge/crease mask from the mesh itself.
 *
 * Vertices that share a position are merged first, because generated parts and xatlas seams
 * duplicate vertices with different UVs. For every edge, the direction to its neighbour is
 * compared with the vertex normal: a convex edge points below the tangent plane (the neighbour
 * is behind it), a concave crease points above. Taking the sharpest incident edge keeps the mask
 * local to the corner instead of blurring it across the whole part.
 */
function vertexCurvature(positions: Float32Array, normals: Float32Array, indices: Uint32Array): Float32Array | null {
  const count = positions.length / 3;
  if (!count || !indices.length) return null;
  const canonical = new Int32Array(count);
  const byPosition = new Map<string, number>();
  const points: number[] = [];
  const sums: number[] = [];
  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const key = `${Math.round(x * 100000)},${Math.round(y * 100000)},${Math.round(z * 100000)}`;
    let merged = byPosition.get(key);
    if (merged === undefined) {
      merged = points.length / 3;
      byPosition.set(key, merged);
      points.push(x, y, z);
      sums.push(0, 0, 0);
    }
    canonical[vertex] = merged;
    sums[merged * 3] += normals[vertex * 3];
    sums[merged * 3 + 1] += normals[vertex * 3 + 1];
    sums[merged * 3 + 2] += normals[vertex * 3 + 2];
  }
  const mergedCount = points.length / 3;
  const mergedNormals = new Float32Array(mergedCount * 3);
  for (let vertex = 0; vertex < mergedCount; vertex += 1) {
    const length = Math.hypot(sums[vertex * 3], sums[vertex * 3 + 1], sums[vertex * 3 + 2]);
    if (length < 1e-8) continue;
    mergedNormals[vertex * 3] = sums[vertex * 3] / length;
    mergedNormals[vertex * 3 + 1] = sums[vertex * 3 + 1] / length;
    mergedNormals[vertex * 3 + 2] = sums[vertex * 3 + 2] / length;
  }
  const convex = new Float32Array(mergedCount);
  const concave = new Float32Array(mergedCount);
  const edge = (a: number, b: number): void => {
    if (a === b) return;
    const dx = points[b * 3] - points[a * 3];
    const dy = points[b * 3 + 1] - points[a * 3 + 1];
    const dz = points[b * 3 + 2] - points[a * 3 + 2];
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-8) return;
    const ux = dx / length, uy = dy / length, uz = dz / length;
    const forward = mergedNormals[a * 3] * ux + mergedNormals[a * 3 + 1] * uy + mergedNormals[a * 3 + 2] * uz;
    if (forward < 0) convex[a] = Math.max(convex[a], -forward);
    else concave[a] = Math.max(concave[a], forward);
    const backward = -(mergedNormals[b * 3] * ux + mergedNormals[b * 3 + 1] * uy + mergedNormals[b * 3 + 2] * uz);
    if (backward < 0) convex[b] = Math.max(convex[b], -backward);
    else concave[b] = Math.max(concave[b], backward);
  };
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const ia = indices[index], ib = indices[index + 1], ic = indices[index + 2];
    if (ia >= count || ib >= count || ic >= count) continue;
    const a = canonical[ia];
    const b = canonical[ib];
    const c = canonical[ic];
    edge(a, b);
    edge(b, c);
    edge(c, a);
  }
  const result = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const merged = canonical[vertex];
    result[vertex] = convex[merged] - concave[merged];
  }
  return result;
}

/**
 * Geometric ambient occlusion, baked per vertex from the finished surface.
 *
 * Texture-space cavity shading only knows the height pattern; it cannot see that the space under
 * an arm, between two legs or inside an open coat is actually occluded. Those broad shadows are
 * most of what separates a rendered character from a flat painted mannequin. The mesh is voxelised
 * at a modest resolution and a small hemisphere of short rays is traced from each vertex. The
 * result is interpolated onto the UV atlas and multiplied into the ORM occlusion channel.
 */
function vertexOcclusion(positions: Float32Array, normals: Float32Array, indices: Uint32Array): Float32Array | null {
  const count = positions.length / 3;
  if (!count || !indices.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let vertex = 0; vertex < count; vertex += 1) {
    minX = Math.min(minX, positions[vertex * 3]);
    minY = Math.min(minY, positions[vertex * 3 + 1]);
    minZ = Math.min(minZ, positions[vertex * 3 + 2]);
    maxX = Math.max(maxX, positions[vertex * 3]);
    maxY = Math.max(maxY, positions[vertex * 3 + 1]);
    maxZ = Math.max(maxZ, positions[vertex * 3 + 2]);
  }
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);
  const resolution = 56;
  const cell = span / (resolution - 1);
  const originX = minX - cell;
  const originY = minY - cell;
  const originZ = minZ - cell;
  const cells = resolution + 2;
  const surface = new Uint8Array(cells * cells * cells);
  const toCell = (value: number, origin: number): number => Math.round((value - origin) / cell);
  const occupied = (x: number, y: number, z: number): boolean => {
    const ix = toCell(x, originX), iy = toCell(y, originY), iz = toCell(z, originZ);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= cells || iy >= cells || iz >= cells) return false;
    return surface[ix + iy * cells + iz * cells * cells] === 1;
  };
  // Voxelise every triangle, not just its corners: a two-triangle wall would become a dotted line
  // and every ray would slip through the holes between the dots.
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const ia = indices[index], ib = indices[index + 1], ic = indices[index + 2];
    if (ia >= count || ib >= count || ic >= count) continue;
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
    const bx = positions[ib * 3], by = positions[ib * 3 + 1], bz = positions[ib * 3 + 2];
    const cx = positions[ic * 3], cy = positions[ic * 3 + 1], cz = positions[ic * 3 + 2];
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    const lowX = Math.max(0, Math.floor((Math.min(ax, bx, cx) - originX) / cell) - 1);
    const lowY = Math.max(0, Math.floor((Math.min(ay, by, cy) - originY) / cell) - 1);
    const lowZ = Math.max(0, Math.floor((Math.min(az, bz, cz) - originZ) / cell) - 1);
    const highX = Math.min(cells - 1, Math.ceil((Math.max(ax, bx, cx) - originX) / cell) + 1);
    const highY = Math.min(cells - 1, Math.ceil((Math.max(ay, by, cy) - originY) / cell) + 1);
    const highZ = Math.min(cells - 1, Math.ceil((Math.max(az, bz, cz) - originZ) / cell) + 1);
    const v0x = bx - ax, v0y = by - ay, v0z = bz - az;
    const v1x = cx - ax, v1y = cy - ay, v1z = cz - az;
    const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
    const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
    const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
    const denominator = d00 * d11 - d01 * d01;
    if (Math.abs(denominator) < 1e-12) continue;
    for (let iz = lowZ; iz <= highZ; iz += 1) {
      for (let iy = lowY; iy <= highY; iy += 1) {
        for (let ix = lowX; ix <= highX; ix += 1) {
          const px = originX + (ix + 0.5) * cell;
          const py = originY + (iy + 0.5) * cell;
          const pz = originZ + (iz + 0.5) * cell;
          const plane = (px - ax) * nx + (py - ay) * ny + (pz - az) * nz;
          if (Math.abs(plane) > cell * 0.72) continue;
          const v2x = px - ax, v2y = py - ay, v2z = pz - az;
          const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
          const d21 = v2x * v1x + v2y * v1y + v2z * v1z;
          const v = (d11 * d20 - d01 * d21) / denominator;
          const w = (d00 * d21 - d01 * d20) / denominator;
          if (v < -0.02 || w < -0.02 || v + w > 1.02) continue;
          surface[ix + iy * cells + iz * cells * cells] = 1;
        }
      }
    }
  }
  // A small cosine-ish hemisphere: two rings of six rays plus the normal. Three distances keep
  // the test local enough to catch a skirt hem or an armpit without turning the whole torso dark.
  const rayDirections: Array<[number, number, number]> = [];
  for (let ring = 0; ring < 2; ring += 1) {
    const elevation = 0.28 + ring * 0.38;
    const radius = Math.sqrt(Math.max(0, 1 - elevation * elevation));
    for (let ray = 0; ray < 6; ray += 1) {
      const angle = (ray / 6) * Math.PI * 2 + ring * 0.52;
      rayDirections.push([Math.cos(angle) * radius, elevation, Math.sin(angle) * radius]);
    }
  }
  rayDirections.push([0, 1, 0]);
  const distances = [1.4, 3.0, 5.2];
  const result = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const nx = normals[vertex * 3], ny = normals[vertex * 3 + 1], nz = normals[vertex * 3 + 2];
    const length = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / length, uy = ny / length, uz = nz / length;
    const helperX = Math.abs(uy) < 0.9 ? 0 : 1;
    const helperY = Math.abs(uy) < 0.9 ? 1 : 0;
    let tx = uy * helperX - uz * helperY;
    let ty = uz * helperX - ux * 0;
    let tz = ux * helperY - uy * helperX;
    const tLength = Math.hypot(tx, ty, tz) || 1;
    tx /= tLength; ty /= tLength; tz /= tLength;
    const bx = uy * tz - uz * ty;
    const by = uz * tx - ux * tz;
    const bz = ux * ty - uy * tx;
    const px = positions[vertex * 3], py = positions[vertex * 3 + 1], pz = positions[vertex * 3 + 2];
    let hits = 0;
    for (const [dx, dy, dz] of rayDirections) {
      const rx = tx * dx + bx * dy + ux * dz;
      const ry = ty * dx + by * dy + uy * dz;
      const rz = tz * dx + bz * dy + uz * dz;
      for (const distance of distances) {
        if (occupied(px + rx * distance * cell, py + ry * distance * cell, pz + rz * distance * cell)) hits += 1;
      }
    }
    // The surface itself must not count as an occluder, and a fully open ray fan should stay
    // near white. The 0.9 factor lets the deepest armpit reach roughly 0.2 instead of black.
    result[vertex] = Math.max(0.18, Math.min(1, 1 - (hits / (rayDirections.length * distances.length)) * 0.9));
  }
  // One light smoothing pass over shared positions removes the dot pattern from the voxel test.
  const canonical = new Int32Array(count);
  const byPosition = new Map<string, number>();
  const sums = new Float32Array(count);
  const totals = new Uint16Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const key = `${Math.round(positions[vertex * 3] * 100000)},${Math.round(positions[vertex * 3 + 1] * 100000)},${Math.round(positions[vertex * 3 + 2] * 100000)}`;
    let merged = byPosition.get(key);
    if (merged === undefined) {
      merged = vertex;
      byPosition.set(key, merged);
    }
    canonical[vertex] = merged;
    sums[merged] += result[vertex];
    totals[merged] += 1;
  }
  for (let vertex = 0; vertex < count; vertex += 1) {
    const merged = canonical[vertex];
    result[vertex] = totals[merged] ? sums[merged] / totals[merged] : result[vertex];
  }
  return result;
}

export function meshBakeGeometry(glb: Buffer): MeshBakeGeometry | null {
  let parsed: GlbChunks;
  try {
    parsed = parseGlb(glb);
  } catch {
    return null;
  }
  const { json, bin } = parsed;
  type BakePart = {
    positions: AccessorInfo;
    normals: AccessorInfo | null;
    indices: Uint32Array;
    uvs: AccessorInfo | null;
    colors: AccessorInfo | null;
    baseColour: [number, number, number];
    materials: AccessorInfo | null;
  };
  const parts: BakePart[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (typeof primitive?.attributes?.POSITION !== "number") continue;
      const positions = accessorInfo(json, bin, primitive.attributes.POSITION);
      if (!positions) continue;
      const count = positions.accessor.count;
      const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
      const indices = indexInfo
        ? Uint32Array.from({ length: indexInfo.accessor.count }, (_, index) => readIndex(bin, indexInfo, index))
        : Uint32Array.from({ length: count }, (_, index) => index);
      const material = Array.isArray(json.materials) && typeof primitive.material === "number"
        ? json.materials[primitive.material]
        : null;
      const factor = material?.pbrMetallicRoughness?.baseColorFactor;
      const baseColour: [number, number, number] = Array.isArray(factor) && factor.length >= 3
        ? [Number(factor[0]), Number(factor[1]), Number(factor[2])]
        : [1, 1, 1];
      parts.push({
        positions,
        normals: primitive.attributes.NORMAL !== undefined ? accessorInfo(json, bin, primitive.attributes.NORMAL) : null,
        indices,
        uvs: primitive.attributes.TEXCOORD_0 !== undefined ? accessorInfo(json, bin, primitive.attributes.TEXCOORD_0) : null,
        colors: primitive.attributes.COLOR_0 !== undefined ? accessorInfo(json, bin, primitive.attributes.COLOR_0) : null,
        baseColour,
        materials: primitive.attributes._MATERIAL !== undefined ? accessorInfo(json, bin, primitive.attributes._MATERIAL) : null,
      });
    }
  }
  if (!parts.length) return null;
  const vertexCount = parts.reduce((total, part) => total + part.positions.accessor.count, 0);
  const indexCount = parts.reduce((total, part) => total + part.indices.length, 0);
  const out = new Float32Array(vertexCount * 3);
  const outNormals = new Float32Array(vertexCount * 3);
  const outUvs = new Float32Array(vertexCount * 2);
  const outColors = new Float32Array(vertexCount * 3);
  const outMaterials = new Uint8Array(vertexCount);
  const outIndices = new Uint32Array(indexCount);
  let vertexOffset = 0;
  let indexOffset = 0;
  let hasColours = false;
  let hasMaterials = false;
  let hasUvs = true;
  for (const part of parts) {
    const count = part.positions.accessor.count;
    for (let vertex = 0; vertex < count; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        out[(vertexOffset + vertex) * 3 + axis] = readValue(bin, part.positions, vertex, axis);
      }
    }
    let normals: Float32Array;
    if (part.normals && part.normals.accessor.count === count) {
      normals = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let axis = 0; axis < 3; axis += 1) normals[vertex * 3 + axis] = readValue(bin, part.normals, vertex, axis);
      }
    } else {
      // The generated bake needs a normal even when the primitive omitted one; compute the
      // same flat normal the viewer would use instead of leaving the part untextured.
      normals = vertexNormals(json, bin, part.positions, undefined, part.indices);
    }
    outNormals.set(normals, vertexOffset * 3);
    let colours: Float32Array;
    if (part.colors && part.colors.accessor.count === count) {
      colours = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let channel = 0; channel < 3; channel += 1) colours[vertex * 3 + channel] = readValue(bin, part.colors, vertex, channel);
      }
      hasColours = true;
    } else {
      colours = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        colours[vertex * 3] = part.baseColour[0];
        colours[vertex * 3 + 1] = part.baseColour[1];
        colours[vertex * 3 + 2] = part.baseColour[2];
      }
    }
    outColors.set(colours, vertexOffset * 3);
    if (part.materials && part.materials.accessor.count === count) {
      for (let vertex = 0; vertex < count; vertex += 1) {
        outMaterials[vertexOffset + vertex] = Math.max(0, Math.min(255, readInteger(bin, part.materials, vertex)));
      }
      hasMaterials = true;
    }
    if (part.uvs && part.uvs.accessor.count === count) {
      for (let vertex = 0; vertex < count; vertex += 1) {
        outUvs[(vertexOffset + vertex) * 2] = readValue(bin, part.uvs, vertex, 0);
        outUvs[(vertexOffset + vertex) * 2 + 1] = readValue(bin, part.uvs, vertex, 1);
      }
    } else {
      hasUvs = false;
    }
    for (let index = 0; index < part.indices.length; index += 1) {
      outIndices[indexOffset + index] = vertexOffset + part.indices[index];
    }
    vertexOffset += count;
    indexOffset += part.indices.length;
  }
  return {
    positions: out,
    normals: outNormals,
    indices: outIndices,
    materials: hasMaterials ? outMaterials : null,
    colors: hasColours ? outColors : null,
    uvs: hasUvs ? outUvs : null,
    curvature: vertexCurvature(out, outNormals, outIndices),
    ao: vertexOcclusion(out, outNormals, outIndices),
  };
}

export function wantsCleanBody(text: string): boolean {
  return /\b(?:plush(?:ie)?|stuffed(?:\s+animal)?|soft\s+toy|amigurumi|chibi)\b/i.test(text);
}

function sample(image: RgbaImage, bounds: ReturnType<typeof imageBounds>, u: number, v: number): [number, number, number] {
  const x = Math.max(0, Math.min(image.width - 1, bounds.minX + u * (bounds.maxX - bounds.minX)));
  const y = Math.max(0, Math.min(image.height - 1, bounds.minY + (1 - v) * (bounds.maxY - bounds.minY)));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(image.width - 1, x0 + 1);
  const y1 = Math.min(image.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const channel = (cx: number, cy: number, c: number) => image.data[(cy * image.width + cx) * 4 + c] / 255;
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  // Preprocess removes the background, and bilinear samples at the silhouette can otherwise
  // pull black out of transparent pixels and draw a dark seam around the model.
  const alpha = mix(
    mix(channel(x0, y0, 3), channel(x1, y0, 3), fx),
    mix(channel(x0, y1, 3), channel(x1, y1, 3), fx),
    fy,
  );
  if (alpha < 0.12) return bounds.average;
  return [0, 1, 2].map((c) =>
    mix(mix(channel(x0, y0, c), channel(x1, y0, c), fx), mix(channel(x0, y1, c), channel(x1, y1, c), fx), fy),
  ) as [number, number, number];
}

function vertexNormals(json: any, bin: Buffer, positions: AccessorInfo, normalIndex: number | undefined, indices: Uint32Array): Float32Array {
  const count = positions.accessor.count;
  if (normalIndex !== undefined) {
    const info = accessorInfo(json, bin, normalIndex);
    if (info) {
      const out = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        for (let c = 0; c < 3; c += 1) out[i * 3 + c] = readValue(bin, info, i, c);
      }
      return out;
    }
  }
  const out = new Float32Array(count * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    const p = (v: number, axis: number) => readValue(bin, positions, v, axis);
    const abx = p(b, 0) - p(a, 0);
    const aby = p(b, 1) - p(a, 1);
    const abz = p(b, 2) - p(a, 2);
    const acx = p(c, 0) - p(a, 0);
    const acy = p(c, 1) - p(a, 1);
    const acz = p(c, 2) - p(a, 2);
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const v of [a, b, c]) {
      out[v * 3] += nx;
      out[v * 3 + 1] += ny;
      out[v * 3 + 2] += nz;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const length = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= length;
    out[i + 1] /= length;
    out[i + 2] /= length;
  }
  return out;
}

function updateMaterial(json: any, average: [number, number, number]): void {
  if (!Array.isArray(json.materials) || json.materials.length === 0) return;
  for (const material of json.materials) {
    if (!material.pbrMetallicRoughness) material.pbrMetallicRoughness = {};
    material.pbrMetallicRoughness.baseColorFactor = [average[0], average[1], average[2], 1];
  }
}

/**
 * Replaces per-vertex colour with the matching pixels from the reference image. Vertices that
 * face away from the source view use a mirrored sample; side-facing vertices keep more of the
 * sculpted colour so the projection does not smear around the silhouette.
 */
export function projectTexture(glb: Buffer, image: RgbaImage): { glb: Buffer; changed: number } {
  const { json, bin } = parseGlb(glb);
  const working = Buffer.from(bin);
  const bounds = imageBounds(image);
  const positionRanges: Array<{ accessor: AccessorInfo; primitives: any[] }> = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const index = primitive?.attributes?.POSITION;
      if (typeof index !== "number" || typeof primitive.attributes.COLOR_0 !== "number") continue;
      const positions = accessorInfo(json, working, index);
      if (!positions) continue;
      const color = accessorInfo(json, working, primitive.attributes.COLOR_0);
      if (!color) continue;
      positionRanges.push({ accessor: positions, primitives: [primitive] });
    }
  }
  if (!positionRanges.length) return { glb, changed: 0 };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { accessor } of positionRanges) {
    for (let i = 0; i < accessor.accessor.count; i += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = readValue(working, accessor, i, axis);
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  const spanX = max[0] - min[0] || 1;
  const spanY = max[1] - min[1] || 1;
  let changed = 0;
  let totalRed = 0;
  let totalGreen = 0;
  let totalBlue = 0;
  let total = 0;
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionIndex = primitive?.attributes?.POSITION;
      const colorIndex = primitive?.attributes?.COLOR_0;
      if (typeof positionIndex !== "number" || typeof colorIndex !== "number") continue;
      const positions = accessorInfo(json, working, positionIndex);
      const colors = accessorInfo(json, working, colorIndex);
      if (!positions || !colors) continue;
      const indices = primitive.indices !== undefined ? accessorInfo(json, working, primitive.indices) : null;
      const indexValues = indices
        ? Uint32Array.from({ length: indices.accessor.count }, (_, i) => readIndex(working, indices, i))
        : Uint32Array.from({ length: positions.accessor.count }, (_, i) => i);
      const normals = vertexNormals(json, working, positions, primitive.attributes.NORMAL, indexValues);
      for (let vertex = 0; vertex < positions.accessor.count; vertex += 1) {
        const x = readValue(working, positions, vertex, 0);
        const y = readValue(working, positions, vertex, 1);
        const z = readValue(working, positions, vertex, 2);
        const normalZ = normals[vertex * 3 + 2] || 0;
        let u = (x - min[0]) / spanX;
        if (normalZ < 0) u = 1 - u;
        const v = (y - min[1]) / spanY;
        const projected = sample(image, bounds, u, v);
        const existing = [readValue(working, colors, vertex, 0), readValue(working, colors, vertex, 1), readValue(working, colors, vertex, 2)];
        // Front/back faces take the image almost directly; side faces blend toward the sculpt.
        const weight = Math.min(1, 0.22 + Math.abs(normalZ) * 1.05);
        const next = [0, 1, 2].map((channel) => projected[channel] * weight + existing[channel] * (1 - weight));
        for (let channel = 0; channel < 3; channel += 1) writeValue(working, colors, vertex, channel, next[channel]);
        if (colors.components === 4) writeValue(working, colors, vertex, 3, 1);
        totalRed += next[0];
        totalGreen += next[1];
        totalBlue += next[2];
        total += 1;
        changed += 1;
        void z;
      }
    }
  }
  if (changed === 0) return { glb, changed: 0 };
  updateMaterial(json, [totalRed / total, totalGreen / total, totalBlue / total]);
  return { glb: writeGlb(json, working), changed };
}

/**
 * Paints the model's surface from the front, rear, left and right references without baking a
 * flat atlas. Each vertex takes its colour from the view that actually faces it, so the back is
 * painted by the rear reference and the profiles by the side references. This is intentionally
 * a surface paint: no single-image projection is stretched around the model, and no UV texture
 * is generated from a crop of the reference.
 */
export function paintMeshFromViews(
  glb: Buffer,
  views: Texture360Views,
  options: { baseWeight?: number; wrapMissingFromFront?: boolean } = {},
): { glb: Buffer; changed: number } {
  const { json, bin } = parseGlb(glb);
  const working = Buffer.from(bin);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const positionInfos: AccessorInfo[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const index = primitive?.attributes?.POSITION;
      if (typeof index !== "number") continue;
      const info = accessorInfo(json, working, index);
      if (!info) continue;
      positionInfos.push(info);
      for (let vertex = 0; vertex < info.accessor.count; vertex += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
          const value = readValue(working, info, vertex, axis);
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        }
      }
    }
  }
  if (!positionInfos.length) return { glb, changed: 0 };
  const span = [Math.max(1e-6, max[0] - min[0]), Math.max(1e-6, max[1] - min[1]), Math.max(1e-6, max[2] - min[2])];
  // A generated 360 set normally has all four views. If the free view stage is unavailable we
  // still have the front reference; for planned subjects that image is wrapped across the missing
  // angles so the paint does not stop at the silhouette. Unplanned subjects keep their own field
  // on the unseen sides, because copying a face or emblem onto the back would be worse than
  // leaving those sides material-coloured.
  const wrap = options.wrapMissingFromFront ? views.front : undefined;
  const paintedViews: Texture360Views = {
    front: views.front,
    back: views.back ?? wrap,
    left: views.left ?? wrap,
    right: views.right ?? wrap,
  };
  const bounds = {
    front: imageBounds(paintedViews.front),
    back: paintedViews.back ? imageBounds(paintedViews.back) : null,
    left: paintedViews.left ? imageBounds(paintedViews.left) : null,
    right: paintedViews.right ? imageBounds(paintedViews.right) : null,
  };
  const luminanceOf = (rgb: number[]): number => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const frontBody = bounds.front.average;
  const viewMean = {
    front: Math.max(0.05, luminanceOf(frontBody)),
    back: bounds.back ? Math.max(0.05, luminanceOf(bounds.back.average)) : 1,
    left: bounds.left ? Math.max(0.05, luminanceOf(bounds.left.average)) : 1,
    right: bounds.right ? Math.max(0.05, luminanceOf(bounds.right.average)) : 1,
  };
  let changed = 0;
  let totalRed = 0;
  let totalGreen = 0;
  let totalBlue = 0;
  let total = 0;
  // Planned subjects already carry deliberate part materials. Keep most of them under the
  // reference paint so a dark or badly aligned generated view cannot erase a face or turn the
  // whole model into one muddy colour; unplanned subjects still use the reference almost alone.
  const baseWeight = Math.max(0, Math.min(0.9, options.baseWeight ?? 0.1));
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionIndex = primitive?.attributes?.POSITION;
      const colorIndex = primitive?.attributes?.COLOR_0;
      if (typeof positionIndex !== "number" || typeof colorIndex !== "number") continue;
      const positions = accessorInfo(json, working, positionIndex);
      const colors = accessorInfo(json, working, colorIndex);
      if (!positions || !colors) continue;
      const indices = primitive.indices !== undefined ? accessorInfo(json, working, primitive.indices) : null;
      const indexValues = indices
        ? Uint32Array.from({ length: indices.accessor.count }, (_, i) => readIndex(working, indices, i))
        : Uint32Array.from({ length: positions.accessor.count }, (_, i) => i);
      const normals = vertexNormals(json, working, positions, primitive.attributes.NORMAL, indexValues);
      for (let vertex = 0; vertex < positions.accessor.count; vertex += 1) {
        const x = (readValue(working, positions, vertex, 0) - min[0]) / span[0];
        const y = (readValue(working, positions, vertex, 1) - min[1]) / span[1];
        const z = (readValue(working, positions, vertex, 2) - min[2]) / span[2];
        const nx = normals[vertex * 3] ?? 0;
        const nz = normals[vertex * 3 + 2] ?? 0;
        // Normal-facing weight for each camera. A top/bottom surface has no strong horizontal
        // normal; blend the front and rear there instead of leaving it unpainted.
        const weights: Record<"front" | "back" | "right" | "left", number> = {
          front: Math.max(0, nz),
          back: Math.max(0, -nz),
          right: Math.max(0, nx),
          left: Math.max(0, -nx),
        };
        if (weights.front + weights.back + weights.right + weights.left < 0.05) {
          const fallback: "front" | "back" = z >= 0.5 ? "front" : "back";
          weights[fallback] = 0.5;
          weights[fallback === "front" ? "back" : "front"] = 0.5;
        }
        const existing = [
          readValue(working, colors, vertex, 0),
          readValue(working, colors, vertex, 1),
          readValue(working, colors, vertex, 2),
        ];
        let red = 0;
        let green = 0;
        let blue = 0;
        let weightSum = 0;
        const add = (
          view: "front" | "back" | "right" | "left",
          image: RgbaImage | undefined,
          boundsValue: ReturnType<typeof imageBounds> | null,
          u: number,
          v: number,
          weight: number,
        ) => {
          if (!image || !boundsValue || weight <= 0) return;
          let colour = sample(image, boundsValue, Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v)));
          if (view !== "front") {
            // The locally painted rear/profile can be darker than the lit front reference. Keep
            // its folds and highlights, but carry the front's body colour through them so the
            // finished model is painted material, not a black rear panel.
            const sourceLum = Math.max(0.01, luminanceOf(colour));
            const shade = Math.max(0.55, Math.min(1.6, sourceLum / viewMean[view]));
            // A generated side view carries real fabric, fur and armour detail, so keep most of
            // it. When only a front reference exists the same photo is wrapped around, and a
            // strong side contribution would repeat the face/logo; those fallback views stay
            // mostly body-coloured.
            const sourceWeight = views[view] ? 0.55 : 0.15;
            colour = [
              Math.max(0, Math.min(1, frontBody[0] * shade * (1 - sourceWeight) + colour[0] * sourceWeight)),
              Math.max(0, Math.min(1, frontBody[1] * shade * (1 - sourceWeight) + colour[1] * sourceWeight)),
              Math.max(0, Math.min(1, frontBody[2] * shade * (1 - sourceWeight) + colour[2] * sourceWeight)),
            ];
          }
          red += colour[0] * weight;
          green += colour[1] * weight;
          blue += colour[2] * weight;
          weightSum += weight;
        };
        add("front", paintedViews.front, bounds.front, x, y, weights.front);
        add("back", paintedViews.back, bounds.back, 1 - x, y, weights.back);
        add("right", paintedViews.right, bounds.right, 1 - z, y, weights.right);
        add("left", paintedViews.left, bounds.left, z, y, weights.left);
        if (weightSum <= 0) continue;
        // Keep part of the base colour field so edges do not turn into a flat sticker.
        const paint = [red / weightSum, green / weightSum, blue / weightSum];
        // Reference photos are lit from one direction; the model is viewed from every direction.
        // Bake the same three-quarter key used by the mesher into the painted contribution so a
        // rear or underside vertex does not read as brightly as the photographed front.
        const light = 0.72 + Math.max(0, nx * 0.36 + normals[vertex * 3 + 1] * 0.82 + nz * 0.44) * 0.3
          + Math.max(0, normals[vertex * 3 + 1]) * 0.05;
        const next = [0, 1, 2].map((channel) => Math.min(1, paint[channel] * light) * (1 - baseWeight) + existing[channel] * baseWeight);
        for (let channel = 0; channel < 3; channel += 1) writeValue(working, colors, vertex, channel, Math.max(0, Math.min(1, next[channel])));
        if (colors.components === 4) writeValue(working, colors, vertex, 3, 1);
        totalRed += next[0];
        totalGreen += next[1];
        totalBlue += next[2];
        total += 1;
        changed += 1;
      }
    }
  }
  if (changed === 0) return { glb, changed: 0 };
  // COLOR_0 is the paint. A non-white baseColorFactor would multiply it down and make every
  // rear/side surface read as near black, so the material stays neutral for painted vertices.
  updateMaterial(json, [1, 1, 1]);
  return { glb: writeGlb(json, working), changed };
}

const PALETTE: Array<{ words: RegExp; rgb: [number, number, number] }> = [
  { words: /\bpink\b/i, rgb: [1, 0.45, 0.62] },
  { words: /\b(magenta|fuchsia)\b/i, rgb: [0.86, 0.18, 0.62] },
  { words: /\bred\b/i, rgb: [0.85, 0.12, 0.12] },
  { words: /\borange\b/i, rgb: [0.95, 0.45, 0.08] },
  { words: /\bgold(en)?\b/i, rgb: [1, 0.72, 0.18] },
  { words: /\byellow\b/i, rgb: [0.95, 0.85, 0.15] },
  { words: /\bgreen\b/i, rgb: [0.22, 0.6, 0.22] },
  { words: /\bteal\b/i, rgb: [0.1, 0.62, 0.58] },
  { words: /\bcyan\b/i, rgb: [0.16, 0.78, 0.9] },
  { words: /\bblue\b/i, rgb: [0.18, 0.38, 0.9] },
  { words: /\bpurple\b/i, rgb: [0.48, 0.22, 0.75] },
  { words: /\b(violet|lilac)\b/i, rgb: [0.62, 0.42, 0.85] },
  { words: /\bblack\b/i, rgb: [0.08, 0.08, 0.09] },
  { words: /\bwhite\b/i, rgb: [0.94, 0.94, 0.92] },
  { words: /\b(silver|chrome|metal)\b/i, rgb: [0.72, 0.75, 0.8] },
  { words: /\bbrown\b/i, rgb: [0.4, 0.25, 0.12] },
  { words: /\b(wood|wooden)\b/i, rgb: [0.45, 0.28, 0.14] },
  { words: /\b(stone|rock)\b/i, rgb: [0.45, 0.46, 0.44] },
];

export function paletteFromPrompt(prompt: string): { base: [number, number, number]; accent: [number, number, number] | null; pattern: "speckle" | "stripe" | "solid" } {
  const found = PALETTE.filter((entry) => entry.words.test(prompt)).map((entry) => entry.rgb);
  const base = found[0] ?? [0.7, 0.7, 0.7];
  const accent = found[1] ?? (found[0] ? [Math.min(1, found[0][0] + 0.25), Math.min(1, found[0][1] + 0.25), Math.min(1, found[0][2] + 0.25)] : null);
  const pattern = /\b(speckles?|speckled|spots?|freckles?|dots?)\b/i.test(prompt)
    ? "speckle"
    : /\b(stripe|striped|banded|bands)\b/i.test(prompt)
      ? "stripe"
      : "solid";
  return { base, accent, pattern };
}

/**
 * Encodes the cropped, opaque reference as a PNG. The crop matches the model bounds, so the
 * same image can be used as a real UV texture rather than a smear of vertex colours.
 */
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

/** A small dependency-free PNG writer, so texture baking does not depend on nativeImage. */
export function encodePng(width: number, height: number, rgba: Buffer, level = 9): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const rows = Buffer.alloc(height * (1 + width * 4));
  const stride = width * 4;
  // Up rows (PNG filter 2). Every decoder in the project already reverses filters, and predicting
  // each row from the one above turns a baked map's plateaus and vertical gradients into near-zero
  // bytes, so the same pixels deflate markedly smaller. Lossless: only the codestream changes.
  const source = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const target = new Uint8Array(rows.buffer, rows.byteOffset, rows.byteLength);
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + stride);
    target[row] = 2;
    const at = y * stride;
    if (y === 0) {
      target.set(source.subarray(0, stride), row + 1);
      continue;
    }
    for (let x = 0; x < stride; x += 1) {
      target[row + 1 + x] = source[at + x] - source[at - stride + x];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows, { level })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Rounds a yaw into (-π, π]. */
function wrapAngle(angle: number): number {
  let value = angle % (Math.PI * 2);
  if (value <= -Math.PI) value += Math.PI * 2;
  if (value > Math.PI) value -= Math.PI * 2;
  return value;
}

type MeshSample = {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  colour: [number, number, number] | null;
};

function meshSamples(json: any, bin: Buffer, limit: number): { samples: MeshSample[]; min: number[]; max: number[] } | null {
  const entries: Array<{ positions: AccessorInfo; normals: AccessorInfo | null; colours: AccessorInfo | null }> = [];
  let total = 0;
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionIndex = primitive?.attributes?.POSITION;
      if (typeof positionIndex !== "number") continue;
      const positions = accessorInfo(json, bin, positionIndex);
      if (!positions) continue;
      entries.push({
        positions,
        normals: primitive.attributes.NORMAL !== undefined ? accessorInfo(json, bin, primitive.attributes.NORMAL) : null,
        colours: primitive.attributes.COLOR_0 !== undefined ? accessorInfo(json, bin, primitive.attributes.COLOR_0) : null,
      });
      total += positions.accessor.count;
    }
  }
  if (!entries.length) return null;
  const step = Math.max(1, Math.ceil(total / Math.max(1, limit)));
  const samples: MeshSample[] = [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const entry of entries) {
    const count = entry.positions.accessor.count;
    for (let vertex = 0; vertex < count; vertex += step) {
      const x = readValue(bin, entry.positions, vertex, 0);
      const y = readValue(bin, entry.positions, vertex, 1);
      const z = readValue(bin, entry.positions, vertex, 2);
      min[0] = Math.min(min[0], x);
      min[1] = Math.min(min[1], y);
      min[2] = Math.min(min[2], z);
      max[0] = Math.max(max[0], x);
      max[1] = Math.max(max[1], y);
      max[2] = Math.max(max[2], z);
      const nx = entry.normals ? readValue(bin, entry.normals, vertex, 0) : 0;
      const ny = entry.normals ? readValue(bin, entry.normals, vertex, 1) : 1;
      const nz = entry.normals ? readValue(bin, entry.normals, vertex, 2) : 0;
      const colour = entry.colours
        ? [readValue(bin, entry.colours, vertex, 0), readValue(bin, entry.colours, vertex, 1), readValue(bin, entry.colours, vertex, 2)] as [number, number, number]
        : null;
      samples.push({ x, y, z, nx, ny, nz, colour });
    }
  }
  return { samples, min, max };
}

/**
 * Finds the yaw at which the sculpt was seen in the reference image.
 *
 * The projection has to start somewhere, and starting on the wrong side puts the face on the
 * back. The generated view faces +Z, but this is measured rather than assumed: the
 * sculpt's own vertex colours were baked from that view, so the yaw whose front-facing colours
 * agree with the image (and whose silhouette fills the image) is the one the photo was taken
 * from.
 */
export function estimateFrontAngle(glb: Buffer, image: RgbaImage): number {
  let json: any;
  let bin: Buffer;
  try {
    ({ json, bin } = parseGlb(glb));
  } catch {
    return 0;
  }
  const sampled = meshSamples(json, bin, 9000);
  if (!sampled || !sampled.samples.length) return 0;
  const bounds = imageBounds(image);
  const cropWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
  const cropHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
  const spanY = sampled.max[1] - sampled.min[1] || 1;
  const hasColour = sampled.samples.some((sample) => sample.colour !== null);

  // A coarse alpha mask of the reference subject, so the fit can also be judged by silhouette.
  const grid = 32;
  const mask = new Uint8Array(grid * grid);
  for (let gy = 0; gy < grid; gy += 1) {
    for (let gx = 0; gx < grid; gx += 1) {
      const px = bounds.minX + Math.round(((gx + 0.5) / grid) * (cropWidth - 1));
      const py = bounds.minY + Math.round(((gy + 0.5) / grid) * (cropHeight - 1));
      const at = (Math.min(image.height - 1, py) * image.width + Math.min(image.width - 1, px)) * 4;
      mask[gy * grid + gx] = image.data[at + 3] >= 24 ? 1 : 0;
    }
  }

  const score = (angle: number): number => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let left = Infinity;
    let right = -Infinity;
    for (const sample of sampled.samples) {
      const screenX = sample.x * cos - sample.z * sin;
      if (screenX < left) left = screenX;
      if (screenX > right) right = screenX;
    }
    const span = Math.max(1e-6, right - left);
    const occupancy = new Uint8Array(grid * grid);
    let facing = 0;
    let inside = 0;
    let error = 0;
    for (const sample of sampled.samples) {
      const screenX = sample.x * cos - sample.z * sin;
      const u = (screenX - left) / span;
      const v = 1 - (sample.y - sampled.min[1]) / spanY;
      const gx = Math.max(0, Math.min(grid - 1, Math.floor(u * grid)));
      const gy = Math.max(0, Math.min(grid - 1, Math.floor((1 - v) * grid)));
      occupancy[gy * grid + gx] = 1;
      // The camera looks along +Z after the object is turned, so this is front/back facing.
      if (sample.nx * sin + sample.nz * cos <= 0.15) continue;
      facing += 1;
      const px = Math.min(image.width - 1, Math.max(0, Math.round(bounds.minX + u * (cropWidth - 1))));
      const py = Math.min(image.height - 1, Math.max(0, Math.round(bounds.minY + (1 - v) * (cropHeight - 1))));
      const at = (py * image.width + px) * 4;
      if (image.data[at + 3] < 24) continue;
      inside += 1;
      if (sample.colour) {
        error += (Math.abs(sample.colour[0] - image.data[at] / 255)
          + Math.abs(sample.colour[1] - image.data[at + 1] / 255)
          + Math.abs(sample.colour[2] - image.data[at + 2] / 255)) / 3;
      }
    }
    let overlap = 0;
    let union = 0;
    for (let index = 0; index < occupancy.length; index += 1) {
      const covered = occupancy[index] || mask[index];
      if (!covered) continue;
      union += 1;
      if (occupancy[index] && mask[index]) overlap += 1;
    }
    const iou = union ? overlap / union : 0;
    const coverage = facing ? inside / facing : 0;
    const agreement = hasColour && inside ? 1 - Math.min(1, error / inside * 1.8) : coverage;
    return iou * 1.6 + coverage * agreement;
  };

  let best = 0;
  let bestScore = -Infinity;
  for (let step = 0; step < 24; step += 1) {
    const angle = (step / 24) * Math.PI * 2 - Math.PI;
    const value = score(angle);
    if (value > bestScore) {
      bestScore = value;
      best = angle;
    }
  }
  for (const delta of [-Math.PI / 36, -Math.PI / 72, 0, Math.PI / 72, Math.PI / 36]) {
    const value = score(best + delta);
    if (value > bestScore + 1e-6) {
      bestScore = value;
      best += delta;
    }
  }
  // A near-tie means the two sides look the same; keep the sculptor's own convention then.
  if (Math.abs(bestScore - score(0)) < 0.03) return 0;
  return wrapAngle(best);
}

/**
 * Builds a 360° wrap atlas from a single reference view.
 *
 * The front half is a screen-space projection of the reference: it samples the image where the
 * camera saw each angle, rather than stretching the photo linearly around the model. The camera
 * never saw the back, so those texels use only the material sampled from the silhouette's side
 * bands. That avoids copying a face, logo or lighting detail onto a surface that should not have
 * it. A quiet grain is added so the unobserved side still carries real surface detail.
 */
export function buildWrapAtlas(image: RgbaImage, options: { columns?: number; rows?: number; backBody?: boolean } = {}): RgbaImage {
  const width = Math.max(64, Math.round(options.columns ?? 2048));
  const height = Math.max(64, Math.round(options.rows ?? 1024));
  const bounds = imageBounds(image);
  const cropWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
  const cropHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
  const data = new Uint8Array(width * height * 4);

  const pixel = (x: number, y: number): [number, number, number, number] => {
    const sx = Math.min(image.width - 1, Math.max(0, bounds.minX + x));
    const sy = Math.min(image.height - 1, Math.max(0, bounds.minY + y));
    const at = (sy * image.width + sx) * 4;
    return [image.data[at], image.data[at + 1], image.data[at + 2], image.data[at + 3]];
  };

  /** Bilinear, alpha-weighted sample in cropped-image space. */
  const sampleAt = (cx: number, cy: number, fallback: [number, number, number] = bounds.average): [number, number, number] => {
    const x = Math.max(0, Math.min(cropWidth - 1, cx));
    const y = Math.max(0, Math.min(cropHeight - 1, cy));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(cropWidth - 1, x0 + 1);
    const y1 = Math.min(cropHeight - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    const accumulate = (sx: number, sy: number, weight: number) => {
      if (weight <= 0) return;
      const colour = pixel(sx, sy);
      const coverage = (colour[3] / 255) * weight;
      if (coverage <= 0) return;
      red += colour[0] * coverage;
      green += colour[1] * coverage;
      blue += colour[2] * coverage;
      alpha += coverage;
    };
    accumulate(x0, y0, (1 - fx) * (1 - fy));
    accumulate(x1, y0, fx * (1 - fy));
    accumulate(x0, y1, (1 - fx) * fy);
    accumulate(x1, y1, fx * fy);
    if (alpha < 0.25) return fallback;
    return [red / alpha, green / alpha, blue / alpha];
  };

  // Where the subject's silhouette sits on each row; the inner band beside it gives the colour
  // that the wrap continues around the back.
  const leftEdge: number[] = [];
  const rightEdge: number[] = [];
  for (let y = 0; y < cropHeight; y += 1) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < cropWidth; x += 1) {
      if (pixel(x, y)[3] < 160) continue;
      if (left < 0) left = x;
      right = x;
    }
    leftEdge.push(left);
    rightEdge.push(right);
  }
  const nearest = (edges: number[], y: number): number => {
    if (edges[y] >= 0) return edges[y];
    for (let step = 1; step < cropHeight; step += 1) {
      if (y - step >= 0 && edges[y - step] >= 0) return edges[y - step];
      if (y + step < cropHeight && edges[y + step] >= 0) return edges[y + step];
    }
    return 0;
  };
  for (let y = 0; y < cropHeight; y += 1) {
    leftEdge[y] = nearest(leftEdge, y);
    rightEdge[y] = nearest(rightEdge, y);
  }

  // A wider band than the old 5% carries actual material around the back, not just a rim.
  const band = Math.max(2, Math.round(cropWidth * 0.14));
  const inset = Math.max(1, Math.round(band * 0.25));
  const rim = (y: number, side: "left" | "right"): [number, number, number] => {
    let red = 0;
    let green = 0;
    let blue = 0;
    let count = 0;
    for (let row = Math.max(0, y - 3); row <= Math.min(cropHeight - 1, y + 3); row += 1) {
      const edge = side === "left" ? leftEdge[row] : rightEdge[row];
      const from = side === "left" ? edge + inset : edge - band;
      const to = side === "left" ? edge + band : edge - inset;
      for (let offset = from; offset < to; offset += 1) {
        const colour = pixel(offset, row);
        if (colour[3] < 180) continue;
        red += colour[0];
        green += colour[1];
        blue += colour[2];
        count += 1;
      }
    }
    if (!count) return [bounds.average[0] * 255, bounds.average[1] * 255, bounds.average[2] * 255];
    return [red / count, green / count, blue / count];
  };

  // The soft matte keeps a little backdrop in its edge pixels. Sample just inside it, and
  // smooth the side colour along the body so plaid and facial boundaries do not become rings.
  const edgeTrim = Math.max(1, Math.round(cropWidth * 0.006));
  const smoothRadius = Math.max(2, Math.round(cropHeight * 0.08));
  const rawLeft: Array<[number, number, number]> = [];
  const rawRight: Array<[number, number, number]> = [];
  for (let y = 0; y < cropHeight; y += 1) {
    rawLeft.push(rim(y, "left"));
    rawRight.push(rim(y, "right"));
  }
  const smoothProfile = (values: Array<[number, number, number]>): Array<[number, number, number]> =>
    values.map((_, y) => {
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let sampleY = Math.max(0, y - smoothRadius); sampleY <= Math.min(cropHeight - 1, y + smoothRadius); sampleY += 1) {
        red += values[sampleY][0];
        green += values[sampleY][1];
        blue += values[sampleY][2];
        count += 1;
      }
      return [red / count, green / count, blue / count] as [number, number, number];
    });
  const leftProfile = smoothProfile(rawLeft);
  const rightProfile = smoothProfile(rawRight);

  // Below the neck a character's back is torso or legs, not the arms at the silhouette. Use the
  // median colour of that row's observed subject as flat material: it keeps a shirt or trouser
  // colour on the back without reproducing a face, logo or print. Head rows never use this.
  const bodyMaterial: Array<[number, number, number]> = [];
  if (options.backBody === true) {
    const fallback: [number, number, number] = [bounds.average[0] * 255, bounds.average[1] * 255, bounds.average[2] * 255];
    for (let y = 0; y < cropHeight; y += 1) bodyMaterial.push(dominantRowColour(cropWidth, y, pixel, fallback));
  }

  for (let row = 0; row < height; row += 1) {
    const y = Math.min(cropHeight - 1, Math.max(0, Math.round(((row + 0.5) / height) * cropHeight - 0.5)));
    const left = leftProfile[y];
    const right = rightProfile[y];
    const rowLeft = Math.min(leftEdge[y] + edgeTrim, rightEdge[y] - 1);
    const rowRight = Math.max(rowLeft + 1, rightEdge[y] - edgeTrim);
    for (let column = 0; column < width; column += 1) {
      const u = (column + 0.5) / width;
      const rel = (u - 0.5) * Math.PI * 2;
      let colour: [number, number, number];
      if (Math.abs(rel) <= Math.PI / 2) {
        // sin(theta) is the orthographic screen position of a cylinder point, measured
        // against this row's silhouette. Using the full crop would sample the backdrop beside
        // a narrow head and paint those rows onto the sides as flat horizontal bands.
        const rowCentre = (rowLeft + rowRight) / 2;
        const halfWidth = Math.max(1, (rowRight - rowLeft) / 2);
        const along = rowCentre + Math.sin(rel) * halfWidth;
        // Feather the last few columns into the silhouette colour so the rim does not ring.
        const edge = Math.max(0, (Math.abs(rel) / (Math.PI / 2) - 0.86) / 0.14);
        const near = rel < 0 ? left : right;
        const sampled = sampleAt(along, y, near);
        colour = [0, 1, 2].map((channel) => sampled[channel] * (1 - edge) + near[channel] * edge) as [number, number, number];
      } else {
        const t = (Math.abs(rel) - Math.PI / 2) / (Math.PI / 2);
        const smooth = t * t * (3 - 2 * t);
        // There is no observed pixel behind the subject. Continue only the material visible at
        // the silhouette; blending the two sides at the rear centre makes a coherent back
        // without copying the front's face, logo or lighting into a place it never belonged.
        const leftWeight = rel < 0 ? 1 - smooth * 0.5 : smooth * 0.5;
        const rightWeight = 1 - leftWeight;
        const side = [0, 1, 2].map((channel) => left[channel] * leftWeight + right[channel] * rightWeight);
        const body = options.backBody === true && y >= cropHeight * 0.27 ? bodyMaterial[y] : null;
        const bodyWeight = body ? smooth * 0.75 : 0;
        const grain = rearGrain(column, row) * smooth;
        colour = [0, 1, 2].map((channel) =>
          Math.max(0, Math.min(255, (side[channel] * (1 - bodyWeight) + (body?.[channel] ?? 0) * bodyWeight) * (1 + grain))),
        ) as [number, number, number];
      }
      const at = (row * width + column) * 4;
      data[at] = Math.max(0, Math.min(255, Math.round(colour[0])));
      data[at + 1] = Math.max(0, Math.min(255, Math.round(colour[1])));
      data[at + 2] = Math.max(0, Math.min(255, Math.round(colour[2])));
      data[at + 3] = 255;
    }
  }

  // A light unsharp pass restores some of the detail lost when the 512px reference is baked
  // into a texture and then minified by the viewer. The seam is wrapped so it stays continuous.
  const sharpened = new Uint8Array(data);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const leftColumn = (x - 1 + width) % width;
      const rightColumn = (x + 1) % width;
      for (let channel = 0; channel < 3; channel += 1) {
        const at = (y * width + x) * 4 + channel;
        const centre = sharpened[at];
        const surrounding = (
          sharpened[(y * width + leftColumn) * 4 + channel]
          + sharpened[(y * width + rightColumn) * 4 + channel]
          + sharpened[((y - 1) * width + x) * 4 + channel]
          + sharpened[((y + 1) * width + x) * 4 + channel]
        ) / 4;
        data[at] = Math.max(0, Math.min(255, Math.round(centre + (centre - surrounding) * 0.22)));
      }
    }
  }
  return { width, height, data };
}

export type Texture360Views = {
  front: RgbaImage;
  back?: RgbaImage;
  left?: RgbaImage;
  right?: RgbaImage;
};

/**
 * Projects an object-space point onto the available front/rear/profile references and blends the
 * views by the surface normal. Unlike a cylindrical strip, this sampler can paint top faces and
 * the inner side of a leg from the view that actually saw them, and it works directly on an
 * xatlas island instead of inventing a second UV layout.
 */
export function createOrbitSampler(
  views: Texture360Views,
  min: [number, number, number],
  max: [number, number, number],
): (point: [number, number, number], normal: [number, number, number] | null) => [number, number, number] | null {
  const span = [
    Math.max(1e-6, max[0] - min[0]),
    Math.max(1e-6, max[1] - min[1]),
    Math.max(1e-6, max[2] - min[2]),
  ];
  const bounds = {
    front: imageBounds(views.front),
    back: views.back ? imageBounds(views.back) : null,
    left: views.left ? imageBounds(views.left) : null,
    right: views.right ? imageBounds(views.right) : null,
  };
  const frontBody = bounds.front.average;
  const source = [
    ["front", views.front, bounds.front] as const,
    ["back", views.back, bounds.back] as const,
    ["left", views.left, bounds.left] as const,
    ["right", views.right, bounds.right] as const,
  ];
  const meanLuminance = (rgb: [number, number, number]): number => Math.max(0.05, rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722);
  const means = new Map(source.map(([name, image, box]) => [name, image && box ? meanLuminance(box.average) : 1]));
  return (point, normal) => {
    const x = Math.max(0, Math.min(1, (point[0] - min[0]) / span[0]));
    const y = Math.max(0, Math.min(1, (point[1] - min[1]) / span[1]));
    const z = Math.max(0, Math.min(1, (point[2] - min[2]) / span[2]));
    const nx = normal?.[0] ?? 0;
    const nz = normal?.[2] ?? 0;
    const weights: Record<string, number> = {
      front: Math.max(0, nz),
      back: Math.max(0, -nz),
      right: Math.max(0, nx),
      left: Math.max(0, -nx),
    };
    if (weights.front + weights.back + weights.right + weights.left < 0.05) {
      weights.front = 0.5;
      weights.back = 0.5;
    }
    let red = 0;
    let green = 0;
    let blue = 0;
    let total = 0;
    for (const [name, image, box] of source) {
      const weight = weights[name] ?? 0;
      if (!image || !box || weight <= 0) continue;
      const u = name === "front" ? x : name === "back" ? 1 - x : name === "right" ? 1 - z : z;
      const colour = sample(image, box, Math.max(0, Math.min(1, u)), y);
      // Generated rear/profile images can be lit differently from the front. Keep their folds and
      // pattern but bring their body luminance close to the front so the wrap does not turn the
      // back of a chair into a separate, darker object.
      const sourceLum = Math.max(0.01, colour[0] * 0.2126 + colour[1] * 0.7152 + colour[2] * 0.0722);
      const shade = name === "front" ? 1 : Math.max(0.7, Math.min(1.3, meanLuminance(frontBody) / Math.max(0.01, means.get(name) ?? sourceLum)));
      const adjusted = name === "front" ? colour : [
        Math.min(1, frontBody[0] * shade * 0.2 + colour[0] * 0.8),
        Math.min(1, frontBody[1] * shade * 0.2 + colour[1] * 0.8),
        Math.min(1, frontBody[2] * shade * 0.2 + colour[2] * 0.8),
      ];
      red += adjusted[0] * weight;
      green += adjusted[1] * weight;
      blue += adjusted[2] * weight;
      total += weight;
    }
    return total > 0 ? [red / total, green / total, blue / total] : null;
  };
}

type Texture360Source = {
  angle: number;
  sample: (u: number, v: number) => [number, number, number] | null;
};

/**
 * Turns the real front reference and a locally painted rear view into one cylindrical 360°
 * texture. Each available view is sampled where a camera at that angle would have seen the
 * surface, and neighbouring views are feathered in angular space. Missing side views blend
 * continuously between the front and rear instead of leaving a stripe or repeating a face.
 * The finished image wraps around the sculpt, so there is no front/back UV island to meet at
 * the silhouette. Transparent pixels fall back to the subject's dominant material.
 */
export function build360Atlas(
  views: Texture360Views,
  options: { columns?: number; rows?: number; cleanBody?: boolean } = {},
): RgbaImage {
  const width = Math.max(64, Math.round(options.columns ?? 2048));
  const height = Math.max(64, Math.round(options.rows ?? 1024));
  const front = views.front;
  const frontBounds = imageBounds(front);
  const frontWidth = Math.max(1, frontBounds.maxX - frontBounds.minX + 1);
  const frontHeight = Math.max(1, frontBounds.maxY - frontBounds.minY + 1);
  const fallback: [number, number, number] = [
    frontBounds.average[0] * 255,
    frontBounds.average[1] * 255,
    frontBounds.average[2] * 255,
  ];
  const rawFrontPixel = (x: number, y: number): [number, number, number, number] => {
    const sx = Math.min(front.width - 1, Math.max(0, frontBounds.minX + x));
    const sy = Math.min(front.height - 1, Math.max(0, frontBounds.minY + y));
    const at = (sy * front.width + sx) * 4;
    return [front.data[at], front.data[at + 1], front.data[at + 2], front.data[at + 3]];
  };
  const body = dominantColour(frontWidth, frontHeight, rawFrontPixel, fallback);
  const cleanedFront = options.cleanBody === true
    ? cleanPlushDetails(front, frontBounds, frontWidth, frontHeight, rawFrontPixel, body, true)
    : null;
  const frontData = cleanedFront ?? front.data;

  const source = (
    image: RgbaImage | undefined,
    angle: number,
    data = image?.data,
  ): Texture360Source | null => {
    if (!image || !data) return null;
    const bounds = imageBounds(image);
    const cropWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
    const cropHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
    return {
      angle,
      sample: (u, v) => {
        const x = bounds.minX + Math.max(0, Math.min(1, u)) * (cropWidth - 1);
        const y = bounds.minY + Math.max(0, Math.min(1, v)) * (cropHeight - 1);
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const x1 = Math.min(image.width - 1, x0 + 1);
        const y1 = Math.min(image.height - 1, y0 + 1);
        const fx = x - x0;
        const fy = y - y0;
        let red = 0;
        let green = 0;
        let blue = 0;
        let coverage = 0;
        const add = (sx: number, sy: number, weight: number) => {
          if (weight <= 0) return;
          const at = (sy * image.width + sx) * 4;
          const alpha = (data[at + 3] / 255) * weight;
          if (alpha <= 0) return;
          red += data[at] * alpha;
          green += data[at + 1] * alpha;
          blue += data[at + 2] * alpha;
          coverage += alpha;
        };
        add(x0, y0, (1 - fx) * (1 - fy));
        add(x1, y0, fx * (1 - fy));
        add(x0, y1, (1 - fx) * fy);
        add(x1, y1, fx * fy);
        if (coverage < 0.24) return null;
        return [red / coverage, green / coverage, blue / coverage];
      },
    };
  };

  const sources = [
    source(front, 0, frontData),
    source(views.right, Math.PI / 2),
    source(views.back, Math.PI),
    source(views.left, -Math.PI / 2),
  ].filter((entry): entry is Texture360Source => entry !== null);

  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const v = (row + 0.5) / height;
    for (let column = 0; column < width; column += 1) {
      const theta = ((column + 0.5) / width - 0.5) * Math.PI * 2;
      let red = 0;
      let green = 0;
      let blue = 0;
      let total = 0;
      for (const view of sources) {
        const delta = wrapAngle(theta - view.angle);
        const facing = Math.max(0, Math.cos(delta));
        // A small floor keeps the texture closed on a card-like subject whose silhouettes are
        // narrow: missing views then blend rather than leaving a transparent stripe.
        const weight = 0.02 + facing * facing * facing;
        const colour = view.sample(0.5 + Math.sin(delta) * 0.5, v);
        if (!colour) continue;
        red += colour[0] * weight;
        green += colour[1] * weight;
        blue += colour[2] * weight;
        total += weight;
      }
      const colour: [number, number, number] = total > 0
        ? [red / total, green / total, blue / total]
        : body;
      const at = (row * width + column) * 4;
      data[at] = Math.max(0, Math.min(255, Math.round(colour[0])));
      data[at + 1] = Math.max(0, Math.min(255, Math.round(colour[1])));
      data[at + 2] = Math.max(0, Math.min(255, Math.round(colour[2])));
      data[at + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * The visible front of the atlas maps the reference photograph directly, left to right. The
 * remaining strip is a clean material panel: the median body colour for that row, joined to the
 * photographed silhouette at both edges. Keeping these regions separate lets a flat card and a
 * round character use the same camera projection without squeezing the front into a panorama.
 *
 * The camera never saw the back. Sampling deeper into the side bands used to preserve some fur or
 * fabric detail, but it also dragged ears, eyes and logos around the rear as vertical smears. The
 * back therefore carries the row's surface colour, a gentle curvature shade and a quiet grain for
 * normal-map relief rather than a stretched copy of the front.
 */
export const PROJECTED_FRONT_UV_MAX = 0.898;
export const PROJECTED_BACK_UV_START = 0.9;
export const PROJECTED_BACK_UV_END = 0.96;
export const PROJECTED_FRONT_ATLAS_FRACTION = 0.9;

export function buildFrontAtlas(image: RgbaImage, options: { columns?: number; rows?: number; backBody?: boolean; smoothHidden?: boolean; cleanBody?: boolean; backView?: RgbaImage } = {}): RgbaImage {
  const width = Math.max(64, Math.round(options.columns ?? 2048));
  const height = Math.max(64, Math.round(options.rows ?? 1024));
  const bounds = imageBounds(image);
  const cropWidth = Math.max(1, bounds.maxX - bounds.minX + 1);
  const cropHeight = Math.max(1, bounds.maxY - bounds.minY + 1);
  const frontWidth = Math.max(1, Math.round(width * PROJECTED_FRONT_ATLAS_FRACTION));
  const data = new Uint8Array(width * height * 4);
  const fallback: [number, number, number] = [bounds.average[0] * 255, bounds.average[1] * 255, bounds.average[2] * 255];

  const sourcePixel = (x: number, y: number): [number, number, number, number] => {
    const sx = Math.min(image.width - 1, Math.max(0, bounds.minX + x));
    const sy = Math.min(image.height - 1, Math.max(0, bounds.minY + y));
    const at = (sy * image.width + sx) * 4;
    return [image.data[at], image.data[at + 1], image.data[at + 2], image.data[at + 3]];
  };
  const bodyColour = dominantColour(cropWidth, cropHeight, sourcePixel, fallback);
  // References are cut out with a soft matte, whose outer pixels can carry a dark or pale rim.
  // Projecting that rim onto the side turns it into a hard vertical seam. Keep it out of the
  // front samples and use the first interior pixel as the silhouette colour instead.
  const edgeTrim = cropWidth > 8 ? Math.min(3, Math.max(1, Math.round(cropWidth * 0.006))) : 0;
  const cleanedData = options.cleanBody === true
    ? cleanPlushDetails(image, bounds, cropWidth, cropHeight, sourcePixel, bodyColour, true)
    : null;

  const pixel = (x: number, y: number): [number, number, number, number] => {
    const sx = Math.min(image.width - 1, Math.max(0, bounds.minX + x));
    const sy = Math.min(image.height - 1, Math.max(0, bounds.minY + y));
    const at = (sy * image.width + sx) * 4;
    const source = cleanedData ?? image.data;
    return [source[at], source[at + 1], source[at + 2], source[at + 3]];
  };

  // A generated rear view is mapped across the hidden panel. It is sampled from the back
  // camera, so its left and right are reversed relative to the front camera's screen X.
  const backImage = options.backView;
  const backBounds = backImage ? imageBounds(backImage) : null;
  const backSample = (u: number, v: number): [number, number, number] | null => {
    if (!backImage || !backBounds) return null;
    const width = Math.max(1, backBounds.maxX - backBounds.minX + 1);
    const height = Math.max(1, backBounds.maxY - backBounds.minY + 1);
    const x = Math.max(0, Math.min(backImage.width - 1, backBounds.minX + u * (width - 1)));
    const y = Math.max(0, Math.min(backImage.height - 1, backBounds.minY + v * (height - 1)));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(backImage.width - 1, x0 + 1);
    const y1 = Math.min(backImage.height - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    const add = (sx: number, sy: number, weight: number) => {
      if (weight <= 0) return;
      const at = (sy * backImage.width + sx) * 4;
      const coverage = (backImage.data[at + 3] / 255) * weight;
      if (coverage <= 0) return;
      red += backImage.data[at] * coverage;
      green += backImage.data[at + 1] * coverage;
      blue += backImage.data[at + 2] * coverage;
      alpha += coverage;
    };
    add(x0, y0, (1 - fx) * (1 - fy));
    add(x1, y0, fx * (1 - fy));
    add(x0, y1, (1 - fx) * fy);
    add(x1, y1, fx * fy);
    if (alpha < 0.24) return null;
    return [red / alpha, green / alpha, blue / alpha];
  };

  const sampleAt = (cx: number, cy: number, fallback: [number, number, number], minimumAlpha = 0.25): [number, number, number] => {
    const x = Math.max(0, Math.min(cropWidth - 1, cx));
    const y = Math.max(0, Math.min(cropHeight - 1, cy));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(cropWidth - 1, x0 + 1);
    const y1 = Math.min(cropHeight - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const source = cleanedData ?? image.data;
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    const accumulate = (sx: number, sy: number, weight: number) => {
      if (weight <= 0) return;
      const px = Math.min(image.width - 1, Math.max(0, bounds.minX + sx));
      const py = Math.min(image.height - 1, Math.max(0, bounds.minY + sy));
      const at = (py * image.width + px) * 4;
      const coverage = (source[at + 3] / 255) * weight;
      if (coverage <= 0) return;
      red += source[at] * coverage;
      green += source[at + 1] * coverage;
      blue += source[at + 2] * coverage;
      alpha += coverage;
    };
    accumulate(x0, y0, (1 - fx) * (1 - fy));
    accumulate(x1, y0, fx * (1 - fy));
    accumulate(x0, y1, (1 - fx) * fy);
    accumulate(x1, y1, fx * fy);
    if (alpha < minimumAlpha) return fallback;
    return [red / alpha, green / alpha, blue / alpha];
  };

  // The rear should relate to the front instead of becoming a flat material panel. Build a tiny
  // blurred colour field from the observed front, then mirror it around the model. The low
  // resolution keeps large regions (fur, cloth, panels) while preventing an eye, logo or face
  // from being reproduced as a readable copy on the back.
  const impressionColumns = 8;
  const impressionRows = 12;
  const impression: Array<[number, number, number] | null> = [];
  for (let cellY = 0; cellY < impressionRows; cellY += 1) {
    const fromY = Math.floor((cellY / impressionRows) * cropHeight);
    const toY = Math.max(fromY + 1, Math.floor(((cellY + 1) / impressionRows) * cropHeight));
    for (let cellX = 0; cellX < impressionColumns; cellX += 1) {
      const fromX = Math.floor((cellX / impressionColumns) * cropWidth);
      const toX = Math.max(fromX + 1, Math.floor(((cellX + 1) / impressionColumns) * cropWidth));
      let red = 0;
      let green = 0;
      let blue = 0;
      let weight = 0;
      for (let y = fromY; y < Math.min(cropHeight, toY); y += 2) {
        for (let x = fromX; x < Math.min(cropWidth, toX); x += 2) {
          const colour = pixel(x, y);
          if (colour[3] < 160) continue;
          const coverage = colour[3] / 255;
          red += colour[0] * coverage;
          green += colour[1] * coverage;
          blue += colour[2] * coverage;
          weight += coverage;
        }
      }
      impression.push(weight ? [red / weight, green / weight, blue / weight] : null);
    }
  }
  const impressionAt = (u: number, v: number, fallback: [number, number, number]): [number, number, number] => {
    const x = Math.max(0, Math.min(impressionColumns - 1, u * impressionColumns - 0.5));
    const y = Math.max(0, Math.min(impressionRows - 1, v * impressionRows - 0.5));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(impressionColumns - 1, x0 + 1);
    const y1 = Math.min(impressionRows - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    let red = 0;
    let green = 0;
    let blue = 0;
    let weight = 0;
    const add = (gx: number, gy: number, amount: number): void => {
      if (amount <= 0) return;
      const sample = impression[gy * impressionColumns + gx];
      if (!sample) return;
      red += sample[0] * amount;
      green += sample[1] * amount;
      blue += sample[2] * amount;
      weight += amount;
    };
    add(x0, y0, (1 - fx) * (1 - fy));
    add(x1, y0, fx * (1 - fy));
    add(x0, y1, (1 - fx) * fy);
    add(x1, y1, fx * fy);
    return weight ? [red / weight, green / weight, blue / weight] : fallback;
  };

  const leftEdge: number[] = [];
  const rightEdge: number[] = [];
  for (let y = 0; y < cropHeight; y += 1) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < cropWidth; x += 1) {
      if (pixel(x, y)[3] < 160) continue;
      if (left < 0) left = x;
      right = x;
    }
    leftEdge.push(left);
    rightEdge.push(right);
  }
  const nearest = (edges: number[], y: number): number => {
    if (edges[y] >= 0) return edges[y];
    for (let step = 1; step < cropHeight; step += 1) {
      if (y - step >= 0 && edges[y - step] >= 0) return edges[y - step];
      if (y + step < cropHeight && edges[y + step] >= 0) return edges[y + step];
    }
    return 0;
  };
  for (let y = 0; y < cropHeight; y += 1) {
    leftEdge[y] = nearest(leftEdge, y);
    rightEdge[y] = nearest(rightEdge, y);
  }
  // Stay close to the actual silhouette. Sampling a wide side band picked up facial features
  // that do not belong on the rear of the model.
  const band = Math.max(2, Math.round(cropWidth * 0.035));
  const rim = (y: number, side: "left" | "right"): [number, number, number] => {
    let red = 0;
    let green = 0;
    let blue = 0;
    let count = 0;
    for (let row = Math.max(0, y - 3); row <= Math.min(cropHeight - 1, y + 3); row += 1) {
      const edge = side === "left" ? leftEdge[row] : rightEdge[row];
      const from = side === "left" ? edge + 1 : edge - band;
      const to = side === "left" ? edge + band : edge - 1;
      for (let offset = from; offset < to; offset += 1) {
        const colour = pixel(offset, row);
        if (colour[3] < 180) continue;
        red += colour[0];
        green += colour[1];
        blue += colour[2];
        count += 1;
      }
    }
    if (!count) return [bounds.average[0] * 255, bounds.average[1] * 255, bounds.average[2] * 255];
    return [red / count, green / count, blue / count];
  };

  const smoothRadius = Math.max(2, Math.round(cropHeight * 0.08));
  const rawLeft: Array<[number, number, number]> = [];
  const rawRight: Array<[number, number, number]> = [];
  for (let y = 0; y < cropHeight; y += 1) {
    rawLeft.push(rim(y, "left"));
    rawRight.push(rim(y, "right"));
  }
  const smoothProfile = (values: Array<[number, number, number]>): Array<[number, number, number]> =>
    values.map((_, y) => {
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;
      for (let sampleY = Math.max(0, y - smoothRadius); sampleY <= Math.min(cropHeight - 1, y + smoothRadius); sampleY += 1) {
        red += values[sampleY][0];
        green += values[sampleY][1];
        blue += values[sampleY][2];
        count += 1;
      }
      return [red / count, green / count, blue / count] as [number, number, number];
    });
  const leftProfile = smoothProfile(rawLeft);
  const rightProfile = smoothProfile(rawRight);
  // A garment covers most of a row, while an eye, logo or horn covers only a few pixels. Taking
  // the dominant observed colour per row keeps clothing on the back without dragging a face
  // feature around it. Smoothing the profile prevents fabric boundaries from becoming stripes.
  const torsoMaterial: Array<[number, number, number]> = [];
  if (options.backBody === true) {
    const rawTorso: Array<[number, number, number]> = [];
    for (let y = 0; y < cropHeight; y += 1) rawTorso.push(dominantRowColour(cropWidth, y, pixel, fallback));
    torsoMaterial.push(...smoothProfile(rawTorso));
  } else {
    for (let y = 0; y < cropHeight; y += 1) torsoMaterial.push(bodyColour);
  }

  const smoothstep = (edge0: number, edge1: number, value: number): number => {
    const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  for (let row = 0; row < height; row += 1) {
    const sourceY = Math.min(cropHeight - 1, Math.max(0, ((row + 0.5) / height) * cropHeight - 0.5));
    const sourceRow = Math.min(cropHeight - 1, Math.max(0, Math.round(sourceY)));
    const left = leftProfile[sourceRow];
    const right = rightProfile[sourceRow];
    const sideR = (left[0] + right[0]) / 2;
    const sideG = (left[1] + right[1]) / 2;
    const sideB = (left[2] + right[2]) / 2;
    // The rear follows the torso's row colour so a shirt, jacket or trouser colour wraps around
    // the model instead of appearing as one isolated patch on a body-coloured back. The head
    // stays on the global body material: a dark eye or horn row must not become a horizontal
    // stripe or cap across the back of the head. The transition is softened over the shoulders
    // so a garment hem does not turn into a hard ring.
    const torsoWeight = options.backBody === true ? smoothstep(cropHeight * 0.27, cropHeight * 0.43, sourceY) : 0;
    let rearR: number;
    let rearG: number;
    let rearB: number;
    if (options.backBody === true) {
      const torso = torsoMaterial[sourceRow];
      rearR = bodyColour[0] * (1 - torsoWeight) + torso[0] * torsoWeight;
      rearG = bodyColour[1] * (1 - torsoWeight) + torso[1] * torsoWeight;
      rearB = bodyColour[2] * (1 - torsoWeight) + torso[2] * torsoWeight;
    } else {
      rearR = sideR;
      rearG = sideG;
      rearB = sideB;
    }
    // The front is one global crop of the reference, not a row-by-row stretch. That keeps
    // eyes, cheeks and horns in the same horizontal position the camera saw them instead of
    // dragging a wide ear row across a narrow cheek row. Transparent/pale matte edges fall back
    // to the body, never to the dark horn colour at the top of the reference.
    const leftEdgeColour = sampleAt(edgeTrim, sourceY, bodyColour, 0.45);
    const rightEdgeColour = sampleAt(cropWidth - 1 - edgeTrim, sourceY, bodyColour, 0.45);
    for (let column = 0; column < width; column += 1) {
      let colour: [number, number, number];
      if (column < frontWidth) {
        const sourceX = edgeTrim + (column / Math.max(1, frontWidth - 1)) * (cropWidth - 1 - edgeTrim * 2);
        colour = sampleAt(sourceX, sourceY, bodyColour, 0.5);
      } else {
        // Build a quiet material panel instead of stretching side-band features around the
        // rear. The silhouette pixels keep both seams continuous; the row median carries the
        // fur or fabric colour across the back without repeating a face or logo.
        const across = (column - frontWidth + 0.5) / Math.max(1, width - frontWidth);
        const edgeDistance = Math.min(across, 1 - across);
        // Keep the photographed rim to a narrow seam. A wide blend pulled the bright/dark
        // sides of the subject across most of the rear and read as vertical stripes.
        const edgeWeight = 1 - smoothstep(0.02, 0.09, edgeDistance);
        const edge = across < 0.5 ? leftEdgeColour : rightEdgeColour;
        const shade = 1 + Math.sin(Math.PI * across) * 0.035;
        // Carry the front's broad colour regions across the back. Mirroring keeps the pattern
        // related to the front, while the low-resolution field means it is inspiration rather
        // than a duplicate of the face or a printed logo.
        const materialR = rearR * (1 - edgeWeight) + edge[0] * edgeWeight;
        const materialG = rearG * (1 - edgeWeight) + edge[1] * edgeWeight;
        const materialB = rearB * (1 - edgeWeight) + edge[2] * edgeWeight;
        const inspiration = impressionAt(1 - across, sourceY / cropHeight, [materialR, materialG, materialB]);
        // Keep the photographed seam and the body material dominant near the join. The front
        // influence grows toward the middle of the back, where it reads as a related surface
        // rather than a hard band at the silhouette.
        const inspirationWeight = smoothstep(0.18, 0.36, edgeDistance) * 0.35;
        const inspiredR = materialR * (1 - inspirationWeight) + inspiration[0] * inspirationWeight;
        const inspiredG = materialG * (1 - inspirationWeight) + inspiration[1] * inspirationWeight;
        const inspiredB = materialB * (1 - inspirationWeight) + inspiration[2] * inspirationWeight;
        // The camera never saw this side. A quiet grain gives it real surface variation for
        // the normal map without copying a face, logo or lighting detail around the back.
        const grain = rearGrain(column, row) * (1 - edgeWeight);
        let baseR = inspiredR;
        let baseG = inspiredG;
        let baseB = inspiredB;
        if (backImage && backBounds) {
          // Feather into the generated view so the silhouette seam stays continuous. The
          // generated image fills the middle of the rear, not the narrow photographed rim.
          const generated = backSample(1 - across, sourceY / Math.max(1, cropHeight - 1));
          if (generated) {
            const generatedWeight = smoothstep(0.1, 0.24, edgeDistance) * 0.94;
            baseR = inspiredR * (1 - generatedWeight) + generated[0] * generatedWeight;
            baseG = inspiredG * (1 - generatedWeight) + generated[1] * generatedWeight;
            baseB = inspiredB * (1 - generatedWeight) + generated[2] * generatedWeight;
          }
        }
        colour = [baseR * shade * (1 + grain), baseG * shade * (1 + grain), baseB * shade * (1 + grain)];
      }
      const at = (row * width + column) * 4;
      data[at] = Math.max(0, Math.min(255, Math.round(colour[0])));
      data[at + 1] = Math.max(0, Math.min(255, Math.round(colour[1])));
      data[at + 2] = Math.max(0, Math.min(255, Math.round(colour[2])));
      data[at + 3] = 255;
    }
  }
  // The atlas is close to source resolution, but the viewer still minifies it. A gentle
  // unsharp pass restores the fabric and eye detail without introducing halos at the seams.
  const sharpenedFront = new Uint8Array(data);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < frontWidth - 1; x += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        const at = (y * width + x) * 4 + channel;
        const centre = sharpenedFront[at];
        const surrounding = (
          sharpenedFront[(y * width + x - 1) * 4 + channel]
          + sharpenedFront[(y * width + x + 1) * 4 + channel]
          + sharpenedFront[((y - 1) * width + x) * 4 + channel]
          + sharpenedFront[((y + 1) * width + x) * 4 + channel]
        ) / 4;
        data[at] = Math.max(0, Math.min(255, Math.round(centre + (centre - surrounding) * 0.18)));
      }
    }
  }
  // The back is low-frequency now, so a light vertical blend only removes source banding.
  // The sharpened front never receives this vertical blur.
  if (options.smoothHidden === true) {
    const source = new Uint8Array(data);
    const radius = Math.max(1, Math.round(height * 0.012));
    const guard = Math.max(2, Math.round(width * 0.006));
    for (let column = frontWidth; column < width; column += 1) {
      // Do not blur the outer pixels: they are the seam against the unblurred front.
      const seamBlend = Math.min(1, Math.min(column - frontWidth, width - 1 - column) / guard) * 0.3;
      for (let row = 0; row < height; row += 1) {
        let red = 0;
        let green = 0;
        let blue = 0;
        let count = 0;
        const from = Math.max(0, row - radius);
        const to = Math.min(height - 1, row + radius);
        for (let sample = from; sample <= to; sample += 1) {
          const at = (sample * width + column) * 4;
          red += source[at];
          green += source[at + 1];
          blue += source[at + 2];
          count += 1;
        }
        const at = (row * width + column) * 4;
        data[at] = Math.round(source[at] * (1 - seamBlend) + (red / count) * seamBlend);
        data[at + 1] = Math.round(source[at + 1] * (1 - seamBlend) + (green / count) * seamBlend);
        data[at + 2] = Math.round(source[at + 2] * (1 - seamBlend) + (blue / count) * seamBlend);
      }
    }
  }
  return { width, height, data };
}

/** Separable box blur for the broad-lighting estimate; clamped edges keep the atlas border stable. */
function boxBlurHeights(source: Float32Array, width: number, height: number, radius: number): Float32Array {
  const span = radius * 2 + 1;
  const horizontal = new Float32Array(source.length);
  const output = new Float32Array(source.length);
  const clampX = (x: number) => Math.max(0, Math.min(width - 1, x));
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx += 1) sum += source[y * width + clampX(dx)];
    for (let x = 0; x < width; x += 1) {
      horizontal[y * width + x] = sum / span;
      sum += source[y * width + clampX(x + radius + 1)] - source[y * width + clampX(x - radius)];
    }
  }
  const clampY = (y: number) => Math.max(0, Math.min(height - 1, y));
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let dy = -radius; dy <= radius; dy += 1) sum += horizontal[clampY(dy) * width + x];
    for (let y = 0; y < height; y += 1) {
      output[y * width + x] = sum / span;
      sum += horizontal[clampY(y + radius + 1) * width + x] - horizontal[clampY(y - radius) * width + x];
    }
  }
  return output;
}

/** Builds a tangent-space normal map from the finished wrap atlas, aligned to its UVs. */
function buildNormalAtlas(image: RgbaImage, strength: number): RgbaImage {
  const { width, height, data } = image;
  const heights = new Float32Array(width * height);
  for (let index = 0; index < heights.length; index += 1) {
    const at = index * 4;
    heights[index] = (data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722) / 255;
  }
  // The reference is a lit photograph, not a height field. Subtract a broad luminance blur so
  // muscle shading and studio gradients do not become fake ridges; keep only surface detail.
  const broad = boxBlurHeights(heights, width, height, Math.max(2, Math.round(Math.min(width, height) * 0.015)));
  for (let index = 0; index < heights.length; index += 1) {
    heights[index] = Math.max(0, Math.min(1, 0.5 + (heights[index] - broad[index]) * 2.2));
  }
  // A one-pixel blur suppresses the atlas grain without erasing fabric or skin detail.
  const blurred = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const sy = Math.min(height - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx += 1) {
          const sx = (x + dx + width) % width;
          sum += heights[sy * width + sx];
          count += 1;
        }
      }
      blurred[y * width + x] = sum / count;
    }
  }
  const normal = new Uint8Array(width * height * 4);
  const slope = Math.max(0.05, Math.min(4, strength)) * 3;
  for (let y = 0; y < height; y += 1) {
    const up = blurred[Math.max(0, y - 1) * width];
    const down = blurred[Math.min(height - 1, y + 1) * width];
    for (let x = 0; x < width; x += 1) {
      const left = blurred[y * width + ((x - 1 + width) % width)];
      const right = blurred[y * width + ((x + 1) % width)];
      const dx = (right - left) * slope;
      const dy = (down - up) * slope;
      const length = Math.hypot(dx, dy, 1);
      const at = (y * width + x) * 4;
      normal[at] = Math.round(((-dx / length) * 0.5 + 0.5) * 255);
      normal[at + 1] = Math.round(((-dy / length) * 0.5 + 0.5) * 255);
      normal[at + 2] = Math.round(((1 / length) * 0.5 + 0.5) * 255);
      normal[at + 3] = 255;
    }
  }
  return { width, height, data: normal };
}

/** Encodes the base colour and a matching tangent-space normal map for the sculpted mesh. */
export function encodeTextureMaps(
  image: RgbaImage,
  options: { columns?: number; rows?: number; backBody?: boolean; smoothHidden?: boolean; cleanBody?: boolean; normalStrength?: number; projection?: "front" | "cylindrical"; backView?: RgbaImage; views360?: Texture360Views } = {},
): { base: Buffer; normal: Buffer } | null {
  try {
    const atlas = options.views360
      ? build360Atlas(options.views360, options)
      : options.projection === "cylindrical" ? buildWrapAtlas(image, options) : buildFrontAtlas(image, options);
    const base = encodePng(atlas.width, atlas.height, Buffer.from(atlas.data.buffer, atlas.data.byteOffset, atlas.data.byteLength), 6);
    if (!base) return null;
    const normalAtlas = buildNormalAtlas(atlas, options.normalStrength ?? 1.2);
    const normal = encodePng(normalAtlas.width, normalAtlas.height, Buffer.from(normalAtlas.data.buffer, normalAtlas.data.byteOffset, normalAtlas.data.byteLength), 6);
    return normal ? { base, normal } : null;
  } catch {
    return null;
  }
}

/** Encodes the 360° wrap for the sculpted mesh. */
export function encodeTexturePng(image: RgbaImage, options: { columns?: number; rows?: number; backBody?: boolean; smoothHidden?: boolean; cleanBody?: boolean; projection?: "front" | "cylindrical"; backView?: RgbaImage; views360?: Texture360Views } = {}): Buffer | null {
  try {
    const atlas = options.views360
      ? build360Atlas(options.views360, options)
      : options.projection === "cylindrical" ? buildWrapAtlas(image, options) : buildFrontAtlas(image, options);
    return encodePng(atlas.width, atlas.height, Buffer.from(atlas.data.buffer, atlas.data.byteOffset, atlas.data.byteLength), 6);
  } catch {
    return null;
  }
}

/** Reads the wrap angle stored on a mesh's material, so a retexture keeps its orientation. */
export function storedFrontAngle(glb: Buffer): number | null {
  try {
    const { json } = parseGlb(glb);
    for (const material of json.materials ?? []) {
      const value = material?.extras?.sfWrap?.frontAngle;
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  } catch {
    // Not a GLB, or it carries no extras.
  }
  return null;
}

/**
 * Reduces a reconstructed GLB to Roblox's hard triangle budget before texturing. The cloud
 * sculptor returns very dense surfaces (often 100k triangles); a MeshPart cannot hold them.
 * Feature-preserving decimation keeps the silhouette instead of dropping the sample density.
 */
export async function simplifyGlbToBudget(glb: Buffer, maxTriangles: number): Promise<Buffer> {
  const { json, bin } = parseGlb(glb);
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionIndex = primitive?.attributes?.POSITION;
      if (typeof positionIndex !== "number") continue;
      const info = accessorInfo(json, bin, positionIndex);
      if (!info) continue;
      const base = positions.length / 3;
      for (let vertex = 0; vertex < info.accessor.count; vertex += 1) {
        positions.push(readValue(bin, info, vertex, 0), readValue(bin, info, vertex, 1), readValue(bin, info, vertex, 2));
      }
      const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
      if (indexInfo) {
        for (let i = 0; i < indexInfo.accessor.count; i += 1) indices.push(base + readIndex(bin, indexInfo, i));
      } else {
        for (let i = 0; i < info.accessor.count; i += 1) indices.push(base + i);
      }
    }
  }
  if (indices.length < 3) throw new Error("That mesh has no triangles to simplify.");
  if (indices.length / 3 <= maxTriangles) return glb;

  const simplified = await simplifyMeshToBudget({ positions, indices }, maxTriangles);
  const pos = simplified.positions instanceof Float32Array ? simplified.positions : new Float32Array(simplified.positions);
  const index = simplified.indices instanceof Uint32Array ? simplified.indices : new Uint32Array(simplified.indices);
  const vertexCount = pos.length / 3;
  const normals = new Float32Array(pos.length);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3;
    const b = index[i + 1] * 3;
    const c = index[i + 2] * 3;
    const abx = pos[b] - pos[a];
    const aby = pos[b + 1] - pos[a + 1];
    const abz = pos[b + 2] - pos[a + 2];
    const acx = pos[c] - pos[a];
    const acy = pos[c + 1] - pos[a + 1];
    const acz = pos[c + 2] - pos[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const vertex of [a, b, c]) {
      normals[vertex] += nx;
      normals[vertex + 1] += ny;
      normals[vertex + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], pos[i + axis]);
      max[axis] = Math.max(max[axis], pos[i + axis]);
    }
  }
  const pad4 = (value: number) => (value + 3) & ~3;
  const posBytes = Buffer.from(pos.buffer, 0, pos.byteLength);
  const normBytes = Buffer.from(normals.buffer, 0, normals.byteLength);
  const indexBytes = Buffer.from(index.buffer, 0, index.byteLength);
  const normOffset = pad4(posBytes.length);
  const indexOffset = normOffset + pad4(normBytes.length);
  const binary = Buffer.concat([
    posBytes, Buffer.alloc(normOffset - posBytes.length),
    normBytes, Buffer.alloc(pad4(normBytes.length) - normBytes.length),
    indexBytes, Buffer.alloc(pad4(indexBytes.length) - indexBytes.length),
  ]);
  const document = {
    asset: { version: "2.0", generator: "StudioForge AI" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.85, 0.85, 0.87, 1], metallicFactor: 0.05, roughnessFactor: 0.72 } }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length, target: 34962 },
      { buffer: 0, byteOffset: normOffset, byteLength: normBytes.length, target: 34962 },
      { buffer: 0, byteOffset: indexOffset, byteLength: indexBytes.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: vertexCount, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: index.length, type: "SCALAR" },
    ],
  };
  return writeGlb(document, binary);
}

/**
 * Decimates a dense shape while keeping its vertex colours and per-vertex material codes. The
 * cloud-mesh helper above intentionally drops them for a later texture bake; a Detailed build
 * is already coloured and must stay coloured when it is brought back inside the Studio budget.
 */
export async function simplifyColoredGlbToBudget(glb: Buffer, maxTriangles: number): Promise<Buffer> {
  const { json, bin } = parseGlb(glb);
  const positions: number[] = [];
  const colours: number[] = [];
  const materials: number[] = [];
  const indices: number[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionIndex = primitive?.attributes?.POSITION;
      if (typeof positionIndex !== "number") continue;
      const info = accessorInfo(json, bin, positionIndex);
      if (!info) continue;
      const base = positions.length / 3;
      const colourIndex = primitive?.attributes?.COLOR_0;
      const colourInfo = typeof colourIndex === "number" ? accessorInfo(json, bin, colourIndex) : null;
      const materialIndex = primitive?.attributes?._MATERIAL;
      const materialInfo = typeof materialIndex === "number" ? accessorInfo(json, bin, materialIndex) : null;
      for (let vertex = 0; vertex < info.accessor.count; vertex += 1) {
        positions.push(readValue(bin, info, vertex, 0), readValue(bin, info, vertex, 1), readValue(bin, info, vertex, 2));
        if (colourInfo) {
          colours.push(
            readValue(bin, colourInfo, vertex, 0),
            readValue(bin, colourInfo, vertex, 1),
            readValue(bin, colourInfo, vertex, 2),
          );
        } else {
          colours.push(0.78, 0.78, 0.8);
        }
        // Surface codes are integers. readValue normalises 8-bit accessors to 0–1, which would
        // turn every code except 0 into a rounded-down zero and collapse all part materials.
        materials.push(materialInfo ? readInteger(bin, materialInfo, vertex) : 0);
      }
      const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
      if (indexInfo) {
        for (let i = 0; i < indexInfo.accessor.count; i += 1) indices.push(base + readIndex(bin, indexInfo, i));
      } else {
        for (let i = 0; i < info.accessor.count; i += 1) indices.push(base + i);
      }
    }
  }
  if (indices.length < 3) throw new Error("That shape has no triangles to simplify.");
  if (indices.length / 3 <= maxTriangles) return glb;
  const simplified = await simplifyMeshToBudget({ positions, indices, colours, materials }, maxTriangles);
  const pos = simplified.positions instanceof Float32Array ? simplified.positions : new Float32Array(simplified.positions);
  const index = simplified.indices instanceof Uint32Array ? simplified.indices : new Uint32Array(simplified.indices);
  const colour = simplified.colours instanceof Float32Array ? simplified.colours : new Float32Array(simplified.colours ?? colours);
  const material = simplified.materials instanceof Uint8Array ? simplified.materials : new Uint8Array(simplified.materials ?? materials);
  const normals = new Float32Array(pos.length);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
    const nx = (pos[b + 1] - pos[a + 1]) * (pos[c + 2] - pos[a + 2]) - (pos[b + 2] - pos[a + 2]) * (pos[c + 1] - pos[a + 1]);
    const ny = (pos[b + 2] - pos[a + 2]) * (pos[c] - pos[a]) - (pos[b] - pos[a]) * (pos[c + 2] - pos[a + 2]);
    const nz = (pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[b + 1] - pos[a + 1]) * (pos[c] - pos[a]);
    for (const vertex of [a, b, c]) {
      normals[vertex] += nx;
      normals[vertex + 1] += ny;
      normals[vertex + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }
  return encodeGlb(pos, normals, colour, index, material);
}

/**
 * Adds a UV map and embeds the atlas as the base-colour texture.
 *
 * By default every vertex is unwrapped around the model's vertical axis, so each part of the
 * surface reads its own column of the atlas. Triangles that straddle the seam get duplicated
 * vertices with a shifted u, which keeps them from interpolating backwards across the whole map.
 * With `uvMode: "auto"`, a mesh that already carries a usable full UV layout keeps it instead;
 * only missing or degenerate UVs are generated.
 */
export function addTextureToGlb(
  glb: Buffer,
  png: Buffer,
  options: {
    frontAngle?: number;
    metallic?: number;
    roughness?: number;
    normalPng?: Buffer;
    ormPng?: Buffer;
    emissivePng?: Buffer;
    normalScale?: number;
    /** Set when the atlas includes a transparent material such as glass. */
    transparent?: boolean;
    projection?: "front" | "cylindrical" | "box";
    /** Keep COLOR_0 so a grayscale detail atlas multiplies the authored material colours. */
    preserveVertexColors?: boolean;
    /** Tile a detail atlas around the model instead of stretching it once. */
    uvRepeat?: number;
    /**
     * Which UV layout the texture should use. "auto" keeps a mesh's authored full UV layout
     * when it has one, and falls back to the selected projection when it does not. A 360° atlas
     * must use the matching generated projection instead, because its pixels are laid out for
     * that unwrap rather than for an arbitrary imported UV island.
     */
    uvMode?: "auto" | "cylindrical" | "front" | "box";
  } = {},
): { glb: Buffer; changed: number; uvs: "preserved" | "cylindrical" | "front" | "box" | "mixed" | "none" } {
  if (png.length < 8 || png[0] !== 0x89 || png.toString("ascii", 1, 4) !== "PNG") return { glb, changed: 0, uvs: "none" };
  const normalPng = options.normalPng && options.normalPng.length >= 8
    && options.normalPng[0] === 0x89 && options.normalPng.toString("ascii", 1, 4) === "PNG"
    ? options.normalPng
    : null;
  // glTF packs metallic in blue and roughness in green; red is ambient occlusion.
  const ormPng = options.ormPng && options.ormPng.length >= 8
    && options.ormPng[0] === 0x89 && options.ormPng.toString("ascii", 1, 4) === "PNG"
    ? options.ormPng
    : null;
  const emissivePng = options.emissivePng && options.emissivePng.length >= 8
    && options.emissivePng[0] === 0x89 && options.emissivePng.toString("ascii", 1, 4) === "PNG"
    ? options.emissivePng
    : null;
  const { json, bin } = parseGlb(glb);
  const targets: any[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (typeof primitive?.attributes?.POSITION === "number") targets.push(primitive);
    }
  }
  if (!targets.length) return { glb, changed: 0, uvs: "none" };

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const infos = new Map<number, AccessorInfo>();
  for (const primitive of targets) {
    const key = primitive.attributes.POSITION as number;
    const info = infos.get(key) ?? accessorInfo(json, bin, key);
    if (!info) continue;
    infos.set(key, info);
    for (let vertex = 0; vertex < info.accessor.count; vertex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = readValue(bin, info, vertex, axis);
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
  }
  if (!Number.isFinite(min[0])) return { glb, changed: 0, uvs: "none" };
  const spanY = max[1] - min[1] || 1;
  const centerX = (min[0] + max[0]) / 2;
  const centerZ = (min[2] + max[2]) / 2;
  const frontAngle = options.frontAngle ?? storedFrontAngle(glb) ?? 0;
  const metallic = typeof options.metallic === "number" && Number.isFinite(options.metallic)
    ? Math.min(1, Math.max(0, options.metallic))
    : null;
  const roughness = typeof options.roughness === "number" && Number.isFinite(options.roughness)
    ? Math.min(1, Math.max(0, options.roughness))
    : null;
  const normalScale = typeof options.normalScale === "number" && Number.isFinite(options.normalScale)
    ? Math.min(2, Math.max(0, options.normalScale))
    : 0.8;
  const projection = options.projection === "cylindrical" ? "cylindrical"
    : options.projection === "box" ? "box"
      : "front";
  const uvMode = options.uvMode === "auto" || options.uvMode === "front" || options.uvMode === "cylindrical" || options.uvMode === "box"
    ? options.uvMode
    : projection;

  const uvRepeat = typeof options.uvRepeat === "number" && Number.isFinite(options.uvRepeat)
    ? Math.max(1, Math.min(12, options.uvRepeat))
    : 1;
  const frontCos = Math.cos(frontAngle);
  const frontSin = Math.sin(frontAngle);
  // The front UV is a single global camera span. Every vertex keeps the horizontal position
  // the camera saw, so a narrow head samples the corresponding narrow part of the reference
  // instead of stretching a wide ear row across the cheeks.
  let globalMinX = Infinity;
  let globalMaxX = -Infinity;
  if (projection === "front") {
    for (const info of infos.values()) {
      for (let vertex = 0; vertex < info.accessor.count; vertex += 1) {
        const cameraX = readValue(bin, info, vertex, 0) * frontCos - readValue(bin, info, vertex, 2) * frontSin;
        if (cameraX < globalMinX) globalMinX = cameraX;
        if (cameraX > globalMaxX) globalMaxX = cameraX;
      }
    }
  }
  const globalSpanX = globalMaxX - globalMinX;

  // The binary chunk is rebuilt instead of appended to: the seam split changes vertex data.
  const chunks: Buffer[] = [];
  const views: any[] = [];
  const accessors: any[] = [];
  let size = 0;
  const appendView = (bytes: Buffer, target?: number): number => {
    const byteOffset = size;
    chunks.push(bytes);
    size += bytes.length;
    const padding = (4 - (size % 4)) % 4;
    if (padding) {
      chunks.push(Buffer.alloc(padding));
      size += padding;
    }
    views.push({ buffer: 0, byteOffset, byteLength: bytes.length, ...(target ? { target } : {}) });
    return views.length - 1;
  };
  const addAccessor = (bytes: Buffer, target: number, accessor: any): number => {
    accessor.bufferView = appendView(bytes, target);
    accessors.push(accessor);
    return accessors.length - 1;
  };

  let changed = 0;
  let preservedPrimitives = 0;
  let generatedPrimitives = 0;
  // The bake writes one atlas for the whole mesh. Preserve authored UVs only when every
  // primitive has a usable layout; a mixed mesh would otherwise sample the atlas with box
  // coordinates on some parts and xatlas coordinates on others.
  const preserveAuthoredUvs = uvMode === "auto"
    && targets.length > 0
    && targets.every((primitive) => primitiveHasUsableUvs(json, bin, primitive));
  for (const primitive of targets) {
    const key = primitive.attributes.POSITION as number;
    const positions = infos.get(key) ?? accessorInfo(json, bin, key);
    if (!positions) continue;
    const count = positions.accessor.count;
    const authoredUvs = primitive.attributes.TEXCOORD_0 !== undefined
      ? accessorInfo(json, bin, primitive.attributes.TEXCOORD_0)
      : null;
    const preserveUvs = preserveAuthoredUvs;
    if (preserveUvs) preservedPrimitives += 1;
    else generatedPrimitives += 1;
    const pos = new Float32Array(count * 3);
    for (let vertex = 0; vertex < count; vertex += 1) {
      pos[vertex * 3] = readValue(bin, positions, vertex, 0);
      pos[vertex * 3 + 1] = readValue(bin, positions, vertex, 1);
      pos[vertex * 3 + 2] = readValue(bin, positions, vertex, 2);
    }
    const normalInfo = primitive.attributes.NORMAL !== undefined ? accessorInfo(json, bin, primitive.attributes.NORMAL) : null;
    let normals: Float32Array;
    if (normalInfo && normalInfo.accessor.count === count) {
      normals = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let axis = 0; axis < 3; axis += 1) normals[vertex * 3 + axis] = readValue(bin, normalInfo, vertex, axis);
      }
    } else {
      const fallback = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
      const sequence = fallback
        ? Uint32Array.from({ length: fallback.accessor.count }, (_, index) => readIndex(bin, fallback, index))
        : Uint32Array.from({ length: count }, (_, index) => index);
      normals = vertexNormals(json, bin, positions, undefined, sequence);
    }
    // Textured planned models keep their per-vertex material colours: the embedded atlas is a
    // detail map, and glTF multiplies COLOR_0 by the base texture. Without this the texture bake
    // replaced the knight's steel, tabard and leather with one flat procedural palette.
    let vertexColors: Float32Array | null = null;
    const colorInfo = options.preserveVertexColors && primitive.attributes.COLOR_0 !== undefined
      ? accessorInfo(json, bin, primitive.attributes.COLOR_0)
      : null;
    if (colorInfo && colorInfo.accessor.count === count) {
      vertexColors = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          vertexColors[vertex * 3 + channel] = readValue(bin, colorInfo, vertex, channel);
        }
      }
    } else if (options.preserveVertexColors) {
      // AI-designed props carry their palette in per-part baseColorFactor rather than COLOR_0.
      // Lifting that colour into vertices lets the grayscale detail atlas multiply the copper,
      // enamel or wood the designer chose instead of washing the whole prop white.
      const material = Array.isArray(json.materials) && typeof primitive.material === "number"
        ? json.materials[primitive.material]
        : null;
      const factor = material?.pbrMetallicRoughness?.baseColorFactor;
      if (Array.isArray(factor) && factor.length >= 3) {
        vertexColors = new Float32Array(count * 3);
        for (let vertex = 0; vertex < count; vertex += 1) {
          vertexColors[vertex * 3] = Number(factor[0]);
          vertexColors[vertex * 3 + 1] = Number(factor[1]);
          vertexColors[vertex * 3 + 2] = Number(factor[2]);
        }
      }
    }
    const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
    const indices = indexInfo
      ? Uint32Array.from({ length: indexInfo.accessor.count }, (_, index) => readIndex(bin, indexInfo, index))
      : Uint32Array.from({ length: count }, (_, index) => index);
    // Surface codes survive the vertex split so the baker can still tell a stone ring from a
    // wooden roof after the mesh has been rebuilt for its new UVs.
    // xatlas writes a tangent basis with its UVs. Keeping TANGENT through the map-embedding
    // rebuild is what makes the exported normal map read in the same space as the bake, and it
    // spares Roblox and every glTF viewer from guessing a basis at the seam-split vertices.
    const tangentInfo = preserveUvs && primitive.attributes.TANGENT !== undefined
      ? accessorInfo(json, bin, primitive.attributes.TANGENT)
      : null;
    let tangents: Float32Array | null = null;
    if (tangentInfo && tangentInfo.accessor.count === count && tangentInfo.components === 4) {
      tangents = new Float32Array(count * 4);
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let channel = 0; channel < 4; channel += 1) tangents[vertex * 4 + channel] = readValue(bin, tangentInfo, vertex, channel);
      }
    }
    const materialInfo = primitive.attributes._MATERIAL !== undefined
      ? accessorInfo(json, bin, primitive.attributes._MATERIAL)
      : null;
    let materialPerVertex: Uint8Array | null = null;
    if (materialInfo && materialInfo.accessor.count === count) {
      materialPerVertex = new Uint8Array(count);
      for (let vertex = 0; vertex < count; vertex += 1) {
        materialPerVertex[vertex] = Math.max(0, Math.min(255, readInteger(bin, materialInfo, vertex)));
      }
    }

    const uv = new Float32Array(count * 2);
    if (projection === "cylindrical") {
      for (let vertex = 0; vertex < count; vertex += 1) {
        const theta = Math.atan2(pos[vertex * 3] - centerX, pos[vertex * 3 + 2] - centerZ);
        uv[vertex * 2] = 0.5 + wrapAngle(theta - frontAngle) / (Math.PI * 2);
        uv[vertex * 2 + 1] = 1 - (pos[vertex * 3 + 1] - min[1]) / spanY;
      }
    }

    const outPos: number[] = [];
    const outNor: number[] = [];
    const outUv: number[] = [];
    const outCol: number[] = [];
    const outMat: number[] = [];
    const outTan: number[] = [];
    const outIndex: number[] = new Array(indices.length);
    if (preserveUvs && authoredUvs) {
      // Authored layouts are kept as they are; their texels are tiled, not projected.
      for (let vertex = 0; vertex < count; vertex += 1) {
        outPos.push(pos[vertex * 3], pos[vertex * 3 + 1], pos[vertex * 3 + 2]);
        outNor.push(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]);
        outUv.push(readValue(bin, authoredUvs, vertex, 0), readValue(bin, authoredUvs, vertex, 1));
        outMat.push(materialPerVertex ? materialPerVertex[vertex] : 0);
        if (tangents) outTan.push(tangents[vertex * 4], tangents[vertex * 4 + 1], tangents[vertex * 4 + 2], tangents[vertex * 4 + 3]);
        if (vertexColors) outCol.push(vertexColors[vertex * 3], vertexColors[vertex * 3 + 1], vertexColors[vertex * 3 + 2]);
      }
      for (let index = 0; index < indices.length; index += 1) outIndex[index] = indices[index];
    } else if (projection === "front") {
      const frontVertices = new Map<number, number>();
      const hiddenVertices = new Map<number, number>();
      const addVertex = (vertex: number, frontFace: boolean): number => {
        const cache = frontFace ? frontVertices : hiddenVertices;
        const cached = cache.get(vertex);
        if (cached !== undefined) return cached;
        const next = outPos.length / 3;
        const x = pos[vertex * 3];
        const y = pos[vertex * 3 + 1];
        const z = pos[vertex * 3 + 2];
        const cameraX = x * frontCos - z * frontSin;
        const across = globalSpanX > 1e-6
          ? Math.max(0, Math.min(1, (cameraX - globalMinX) / globalSpanX))
          : 0.5;
        // Front faces use the photographed region. Hidden faces spread across the separate
        // back panel instead of collapsing every vertex into one vertical material column.
        const u = frontFace
          ? across * PROJECTED_FRONT_UV_MAX
          : PROJECTED_BACK_UV_START + across * (PROJECTED_BACK_UV_END - PROJECTED_BACK_UV_START);
        outPos.push(x, y, z);
        outNor.push(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]);
        outUv.push(u, 1 - (y - min[1]) / spanY);
        outMat.push(materialPerVertex ? materialPerVertex[vertex] : 0);
        if (vertexColors) outCol.push(vertexColors[vertex * 3], vertexColors[vertex * 3 + 1], vertexColors[vertex * 3 + 2]);
        cache.set(vertex, next);
        return next;
      };
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i];
        const b = indices[i + 1];
        const c = indices[i + 2];
        const ax = pos[a * 3];
        const ay = pos[a * 3 + 1];
        const az = pos[a * 3 + 2];
        const abx = pos[b * 3] - ax;
        const aby = pos[b * 3 + 1] - ay;
        const abz = pos[b * 3 + 2] - az;
        const acx = pos[c * 3] - ax;
        const acy = pos[c * 3 + 1] - ay;
        const acz = pos[c * 3 + 2] - az;
        const nx = aby * acz - abz * acy;
        const ny = abz * acx - abx * acz;
        const nz = abx * acy - aby * acx;
        const length = Math.hypot(nx, ny, nz);
        const vertexNormalZ = (normals[a * 3] + normals[b * 3] + normals[c * 3]) / 3 * frontSin
          + (normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2]) / 3 * frontCos;
        const cameraFacing = length > 1e-12 ? (nx * frontSin + nz * frontCos) / length : vertexNormalZ;
        // Only surfaces that actually face away from the camera belong on the generated rear
        // panel. The old 0.2 cut-off also sent side-facing underarms and neck folds to the rear
        // image, where its shadows showed through as dark bands on the visible model.
        const frontFace = cameraFacing >= 0;
        outIndex[i] = addVertex(a, frontFace);
        outIndex[i + 1] = addVertex(b, frontFace);
        outIndex[i + 2] = addVertex(c, frontFace);
      }
    } else if (projection === "cylindrical") {
      for (let vertex = 0; vertex < count; vertex += 1) {
        outPos.push(pos[vertex * 3], pos[vertex * 3 + 1], pos[vertex * 3 + 2]);
        outNor.push(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]);
        outUv.push(uv[vertex * 2] * uvRepeat, uv[vertex * 2 + 1] * uvRepeat);
        if (vertexColors) outCol.push(vertexColors[vertex * 3], vertexColors[vertex * 3 + 1], vertexColors[vertex * 3 + 2]);
      }
      const seam = new Map<number, number>();
      const shifted = (vertex: number): number => {
        const cached = seam.get(vertex);
        if (cached !== undefined) return cached;
        const next = outPos.length / 3;
        outPos.push(pos[vertex * 3], pos[vertex * 3 + 1], pos[vertex * 3 + 2]);
        outNor.push(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]);
        outUv.push((uv[vertex * 2] + 1) * uvRepeat, uv[vertex * 2 + 1] * uvRepeat);
        outMat.push(materialPerVertex ? materialPerVertex[vertex] : 0);
        if (vertexColors) outCol.push(vertexColors[vertex * 3], vertexColors[vertex * 3 + 1], vertexColors[vertex * 3 + 2]);
        seam.set(vertex, next);
        return next;
      };
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i];
        const b = indices[i + 1];
        const c = indices[i + 2];
        const ua = uv[a * 2];
        const ub = uv[b * 2];
        const uc = uv[c * 2];
        if (Math.max(ua, ub, uc) - Math.min(ua, ub, uc) > 0.5) {
          outIndex[i] = ua < 0.5 ? shifted(a) : a;
          outIndex[i + 1] = ub < 0.5 ? shifted(b) : b;
          outIndex[i + 2] = uc < 0.5 ? shifted(c) : c;
        } else {
          outIndex[i] = a;
          outIndex[i + 1] = b;
          outIndex[i + 2] = c;
        }
      }
    } else {
      // Box unwrap: one square tile per axis direction, split by material where a face carries
      // more than one. Every triangle picks the tile and slot its own normal and material use,
      // and a vertex shared by two directions or materials is duplicated so each copy can carry
      // its own UV. A flat top therefore keeps a full slot instead of collapsing to the single
      // texel row a cylindrical unwrap gave it.
      const atlas = boxAtlas(pos, indices, materialPerVertex, [min[0], min[1], min[2]], [max[0], max[1], max[2]]);
      const cache = new Map<string, number>();
      const emit = (vertex: number, face: number, code: number): number => {
        const key = `${face}:${code}:${vertex}`;
        const cached = cache.get(key);
        if (cached !== undefined) return cached;
        const next = outPos.length / 3;
        const rect = atlas.slots[face].get(code) ?? insetSquare(tileRect(face));
        const [u, v] = boxSlotUv(pos[vertex * 3], pos[vertex * 3 + 1], pos[vertex * 3 + 2], face, rect, atlas.centre, atlas.extent);
        outPos.push(pos[vertex * 3], pos[vertex * 3 + 1], pos[vertex * 3 + 2]);
        outNor.push(normals[vertex * 3], normals[vertex * 3 + 1], normals[vertex * 3 + 2]);
        outUv.push(u, v);
        outMat.push(materialPerVertex ? materialPerVertex[vertex] : 0);
        if (vertexColors) outCol.push(vertexColors[vertex * 3], vertexColors[vertex * 3 + 1], vertexColors[vertex * 3 + 2]);
        cache.set(key, next);
        return next;
      };
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i];
        const b = indices[i + 1];
        const c = indices[i + 2];
        const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
        const abx = pos[b * 3] - ax, aby = pos[b * 3 + 1] - ay, abz = pos[b * 3 + 2] - az;
        const acx = pos[c * 3] - ax, acy = pos[c * 3 + 1] - ay, acz = pos[c * 3 + 2] - az;
        const nx = aby * acz - abz * acy;
        const ny = abz * acx - abx * acz;
        const nz = abx * acy - aby * acx;
        const face = boxFaceOf(nx, ny, nz);
        const code = materialPerVertex ? materialOfTriangle(materialPerVertex, a, b, c) : 0;
        outIndex[i] = emit(a, face, code);
        outIndex[i + 1] = emit(b, face, code);
        outIndex[i + 2] = emit(c, face, code);
      }
    }

    const vertexCount = outPos.length / 3;
    const positionBuffer = Buffer.from(new Float32Array(outPos).buffer);
    const normalBuffer = Buffer.from(new Float32Array(outNor).buffer);
    const uvBuffer = Buffer.from(new Float32Array(outUv).buffer);
    const positionMin = [Infinity, Infinity, Infinity];
    const positionMax = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < outPos.length; index += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        positionMin[axis] = Math.min(positionMin[axis], outPos[index + axis]);
        positionMax[axis] = Math.max(positionMax[axis], outPos[index + axis]);
      }
    }
    const wide = vertexCount > 65535;
    const indexBuffer = Buffer.from((wide ? new Uint32Array(outIndex) : Uint16Array.from(outIndex)).buffer);
    primitive.attributes = {
      POSITION: addAccessor(positionBuffer, 34962, {
        componentType: 5126,
        count: vertexCount,
        type: "VEC3",
        min: positionMin.map((value) => Number(value.toFixed(5))),
        max: positionMax.map((value) => Number(value.toFixed(5))),
      }),
      NORMAL: addAccessor(normalBuffer, 34962, { componentType: 5126, count: vertexCount, type: "VEC3" }),
      TEXCOORD_0: addAccessor(uvBuffer, 34962, { componentType: 5126, count: vertexCount, type: "VEC2" }),
      ...(outTan.length
        ? { TANGENT: addAccessor(Buffer.from(new Float32Array(outTan).buffer), 34962, { componentType: 5126, count: vertexCount, type: "VEC4" }) }
        : {}),
      ...(vertexColors
        ? { COLOR_0: addAccessor(Buffer.from(new Float32Array(outCol).buffer), 34962, { componentType: 5126, count: vertexCount, type: "VEC3" }) }
        : {}),
      // Re-emitting the surface code keeps the material routing intact after the split.
      ...(materialPerVertex
        ? { _MATERIAL: addAccessor(Buffer.from(Uint8Array.from(outMat).buffer), 34962, { componentType: 5121, count: vertexCount, type: "SCALAR" }) }
        : {}),
    };
    primitive.indices = addAccessor(indexBuffer, 34963, { componentType: wide ? 5125 : 5123, count: outIndex.length, type: "SCALAR" });
    primitive.material = primitive.material ?? 0;
    changed += vertexCount;
  }
  if (!changed) return { glb, changed: 0, uvs: "none" };

  const imageView = appendView(png);
  const normalView = normalPng ? appendView(normalPng) : null;
  const ormView = ormPng ? appendView(ormPng) : null;
  const emissiveView = emissivePng ? appendView(emissivePng) : null;
  json.bufferViews = views;
  json.accessors = accessors;
  json.buffers = [{ byteLength: size }];
  json.images = [{ bufferView: imageView, mimeType: "image/png" }];
  if (normalView !== null) json.images.push({ bufferView: normalView, mimeType: "image/png" });
  if (ormView !== null) json.images.push({ bufferView: ormView, mimeType: "image/png" });
  if (emissiveView !== null) json.images.push({ bufferView: emissiveView, mimeType: "image/png" });
  json.samplers = [{
    magFilter: 9729,
    minFilter: 9987,
    // Authored UVs can live outside 0..1, so both axes repeat. A generated front unwrap keeps
    // its photographed strip clamped, and a generated cylindrical unwrap only needs vertical
    // repeat when the detail map is tiled with uvRepeat.
    wrapS: preservedPrimitives > 0 || projection === "cylindrical" ? 10497 : 33071,
    wrapT: preservedPrimitives > 0 || (projection === "cylindrical" && uvRepeat > 1) ? 10497 : 33071,
  }];
  json.textures = [{ sampler: 0, source: 0 }];
  const normalTextureIndex = normalView !== null ? json.textures.length : null;
  if (normalTextureIndex !== null) json.textures.push({ sampler: 0, source: 1 });
  const ormSource = normalView !== null ? 2 : 1;
  const ormTextureIndex = ormView !== null ? json.textures.length : null;
  if (ormTextureIndex !== null) json.textures.push({ sampler: 0, source: ormSource });
  const emissiveTextureIndex = emissiveView !== null ? json.textures.length : null;
  if (emissiveTextureIndex !== null) json.textures.push({ sampler: 0, source: json.images.length - 1 });
  json.materials = Array.isArray(json.materials) && json.materials.length ? json.materials : [{ name: "Sculpted surface" }];
  for (const material of json.materials) {
    material.pbrMetallicRoughness = material.pbrMetallicRoughness ?? {};
    material.pbrMetallicRoughness.baseColorTexture = { index: 0 };
    material.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 1];
    material.pbrMetallicRoughness.metallicFactor = ormView !== null ? 1 : metallic ?? material.pbrMetallicRoughness.metallicFactor ?? 0.05;
    material.pbrMetallicRoughness.roughnessFactor = ormView !== null ? 1 : roughness ?? material.pbrMetallicRoughness.roughnessFactor ?? 0.82;
    if (normalTextureIndex !== null) material.normalTexture = { index: normalTextureIndex, scale: normalScale };
    if (ormTextureIndex !== null) {
      material.pbrMetallicRoughness.metallicRoughnessTexture = { index: ormTextureIndex };
      // The same ORM image is the AO map: its red channel is cavity occlusion, which glTF only
      // reads when it is also declared as the material's occlusion texture.
      material.occlusionTexture = { index: ormTextureIndex, strength: 1 };
    }
    if (emissiveTextureIndex !== null) {
      material.emissiveTexture = { index: emissiveTextureIndex };
      material.emissiveFactor = [1, 1, 1];
    }
    material.alphaMode = options.transparent ? "BLEND" : "OPAQUE";
    // Keep the textured rear visible in glTF viewers that use the default back-face culling.
    material.doubleSided = true;
    material.extras = {
      ...(material.extras ?? {}),
      sfWrap: {
        frontAngle: Number(frontAngle.toFixed(6)),
        uvMode: preservedPrimitives > 0 ? "authored" : projection,
        // The baker writes OpenGL-style tangent-space normals (+Y up), which is what glTF and
        // Roblox SurfaceAppearance expect. Exporters can inspect this instead of guessing from
        // the image and accidentally flipping green on a DCC round-trip.
        normalSpace: "opengl",
        pbrLayout: "orm",
      },
    };
  }
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (primitive.material === undefined) primitive.material = 0;
    }
  }
  const uvs: "preserved" | "cylindrical" | "front" | "box" | "mixed" = preservedPrimitives > 0
    ? (generatedPrimitives > 0 ? "mixed" : "preserved")
    : projection;
  return { glb: writeGlb(json, Buffer.concat(chunks)), changed, uvs };
}


/** Prompt-only retexture: keeps the shape and geometry, changes the surface colours. */
export function tintMesh(glb: Buffer, prompt: string): { glb: Buffer; changed: number; method: string } {
  const { base, accent, pattern } = paletteFromPrompt(prompt);
  const { json, bin } = parseGlb(glb);
  const working = Buffer.from(bin);
  let changed = 0;
  let totalRed = 0;
  let totalGreen = 0;
  let totalBlue = 0;
  let total = 0;
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const colorIndex = primitive?.attributes?.COLOR_0;
      const positionIndex = primitive?.attributes?.POSITION;
      if (typeof colorIndex !== "number" || typeof positionIndex !== "number") continue;
      const colors = accessorInfo(json, working, colorIndex);
      const positions = accessorInfo(json, working, positionIndex);
      if (!colors || !positions) continue;
      for (let vertex = 0; vertex < colors.accessor.count; vertex += 1) {
        const luminance = readValue(working, colors, vertex, 0) * 0.2126 + readValue(working, colors, vertex, 1) * 0.7152 + readValue(working, colors, vertex, 2) * 0.0722;
        const shade = 0.5 + Math.min(1, luminance) * 0.65;
        const x = readValue(working, positions, vertex, 0);
        const y = readValue(working, positions, vertex, 1);
        const z = readValue(working, positions, vertex, 2);
        const noise = Math.abs(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453) % 1;
        const useAccent = accent && (
          (pattern === "speckle" && noise > 0.86) ||
          (pattern === "stripe" && Math.sin(y * 5.5) > 0.45)
        );
        const colour = useAccent ? accent! : base;
        for (let channel = 0; channel < 3; channel += 1) writeValue(working, colors, vertex, channel, colour[channel] * shade);
        if (colors.components === 4) writeValue(working, colors, vertex, 3, 1);
        totalRed += colour[0] * shade;
        totalGreen += colour[1] * shade;
        totalBlue += colour[2] * shade;
        total += 1;
        changed += 1;
      }
    }
  }
  if (changed === 0) return { glb, changed: 0, method: "palette" };
  updateMaterial(json, [totalRed / total, totalGreen / total, totalBlue / total]);
  return { glb: writeGlb(json, working), changed, method: pattern === "solid" ? "palette" : `palette-${pattern}` };
}

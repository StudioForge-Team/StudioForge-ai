/**
 * Turns a user's reference image into the front-silhouette input the trained image branch
 * expects. Training renders the same view from every scene: the model's longest side fills the
 * frame, centred, with the background removed. Nothing here calls a service.
 */
import { build360Atlas, buildWrapAtlas, decodeImage, removeImageBackground, type RgbaImage, type Texture360Views } from "./meshTexture";

export type ImageConditioning = {
  /** 32×32 (or model.image.size²) foreground mask, row-major, 0..1. */
  silhouette: number[];
  size: number;
  /** Average foreground colour, usable as a prompt tint. */
  tint: [number, number, number] | null;
  coverage: number;
  /** 360° wrap colour panorama, row-major RGB, 0..1; present on upload conditioning. */
  texture?: number[];
  textureWidth?: number;
  textureHeight?: number;
  /** The matted reference pixels, kept so the generated mesh can use the real image as its material. */
  image?: RgbaImage;
  /** The same pixels with a painted reference's pale backdrop removed, for shape reading only. */
  shapeImage?: RgbaImage;
  /** Real front/back/side views when the local painter supplied them. */
  views360?: Texture360Views;
  /** Intersection of front, rear and side silhouettes, row-major at the model's image size. */
  hull?: number[];
  /** Front/right/rear silhouettes concatenated for a multi-view trained image branch. */
  imageInput?: number[];
  /** The square crop (in source-image pixels) that produced the silhouette. */
  frame?: { left: number; top: number; span: number };
};

function foregroundMask(image: RgbaImage): { mask: Uint8Array; minX: number; maxX: number; minY: number; maxY: number; coverage: number } | null {
  const { width, height, data } = image;
  const mask = new Uint8Array(width * height);
  let minX = width, maxX = -1, minY = height, maxY = -1, count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (data[at + 3] < 24) continue;
      mask[y * width + x] = 1;
      count += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (count < width * height * 0.005 || maxX < minX || maxY < minY) return null;
  return { mask, minX, maxX, minY, maxY, coverage: count / (width * height) };
}

/**
 * A photo background is rarely perfectly clean: a shadow, a watermark or a second object becomes
 * a floating lump once the silhouette is extruded. Keep only the largest connected subject,
 * which is the object the user photographed, and recompute its bounds.
 */
function largestSubject(mask: Uint8Array, width: number, height: number) {
  const seen = new Uint8Array(mask.length);
  const queue: number[] = [];
  let best: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const component: number[] = [];
    queue.length = 0;
    queue.push(start);
    seen[start] = 1;
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      component.push(index);
      const x = index % width;
      const y = (index - x) / width;
      const visit = (nx: number, ny: number) => {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
        const next = ny * width + nx;
        if (!mask[next] || seen[next]) return;
        seen[next] = 1;
        queue.push(next);
      };
      visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1);
    }
    if (component.length > best.length) best = component;
  }
  if (!best.length || best.length === mask.reduce((sum, value) => sum + value, 0)) {
    return { mask, minX: 0, maxX: width - 1, minY: 0, maxY: height - 1, count: best.length };
  }
  const kept = new Uint8Array(mask.length);
  let minX = width, maxX = -1, minY = height, maxY = -1;
  for (const index of best) {
    kept[index] = 1;
    const x = index % width;
    const y = (index - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { mask: kept, minX, maxX, minY, maxY, count: best.length };
}

/** Pure part, kept separate so the silhouette geometry can be checked without Electron. */
export function silhouetteFromImage(image: RgbaImage, size = 32): ImageConditioning | null {
  if (!Number.isInteger(size) || size < 8 || size > 128) return null;
  const foreground = foregroundMask(image);
  if (!foreground) return null;
  // A fully opaque frame means background removal found no subject. Conditioning a square
  // frame on that would teach the model nothing, so leave the build to the prompt instead.
  if (foreground.coverage > 0.97) return null;

  // One subject only: a detached shadow must not become a second body in the mesh.
  const cleaned = largestSubject(foreground.mask, image.width, image.height);
  if (cleaned.count < foreground.mask.length * 0.005) return null;
  const cleanedCoverage = cleaned.count / (image.width * image.height);
  const { mask, minX, maxX, minY, maxY } = cleaned;
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  const centreX = (minX + maxX + 1) / 2;
  const centreY = (minY + maxY + 1) / 2;
  const left = centreX - span / 2;
  const top = centreY - span / 2;
  const cell = span / size;
  const silhouette: number[] = [];
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      let filled = 0;
      let total = 0;
      const x0 = Math.floor(left + column * cell);
      const x1 = Math.ceil(left + (column + 1) * cell);
      const y0 = Math.floor(top + row * cell);
      const y1 = Math.ceil(top + (row + 1) * cell);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          total += 1;
          if (x >= 0 && y >= 0 && x < image.width && y < image.height && mask[y * image.width + x]) filled += 1;
        }
      }
      silhouette.push(total > 0 && filled / total >= 0.35 ? 1 : 0);
    }
  }

  let red = 0, green = 0, blue = 0, samples = 0;
  for (let index = 0; index < mask.length; index += 1) {
    if (!mask[index]) continue;
    const at = index * 4;
    red += image.data[at];
    green += image.data[at + 1];
    blue += image.data[at + 2];
    samples += 1;
  }
  const tint: [number, number, number] | null = samples > 0
    ? [Math.round(red / samples), Math.round(green / samples), Math.round(blue / samples)]
    : null;
  return { silhouette, size, tint, coverage: cleanedCoverage, frame: { left, top, span } };
}

/**
 * Samples an optional monocular-depth map into the same square crop as a silhouette. The depth
 * model covers the whole source image, while the mesher only wants the subject frame; mapping it
 * once here keeps the shape code free of image and camera details. Values are relative inverse
 * depth (1 = closest), already normalised by the depth pass.
 */
export function depthReliefForMask(
  depth: { width: number; height: number; values: ArrayLike<number>; alignedToFrame?: boolean },
  image: RgbaImage,
  frame: { left: number; top: number; span: number },
  size: number,
): number[] | null {
  if (!Number.isInteger(size) || size < 8 || size > 128) return null;
  if (depth.width < 2 || depth.height < 2 || depth.values.length < depth.width * depth.height) return null;
  if (!(frame.span > 0) || !(image.width > 0) || !(image.height > 0)) return null;
  const sample = (u: number, v: number): number => {
    const x = Math.max(0, Math.min(depth.width - 1, u * (depth.width - 1)));
    const y = Math.max(0, Math.min(depth.height - 1, v * (depth.height - 1)));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(depth.width - 1, x0 + 1);
    const y1 = Math.min(depth.height - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const at = (px: number, py: number): number => Number(depth.values[py * depth.width + px]) || 0;
    return (at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy)
      + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy;
  };
  let values: number[] = [];
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      // A frame-aligned prediction is already the square subject crop. The full-image branch is
      // kept for callers that run depth before a crop is known.
      const u = depth.alignedToFrame
        ? (column + 0.5) / size
        : (frame.left + ((column + 0.5) / size) * frame.span) / image.width;
      const v = depth.alignedToFrame
        ? (row + 0.5) / size
        : (frame.top + ((row + 0.5) / size) * frame.span) / image.height;
      values.push(Math.max(0, Math.min(1, sample(u, v))));
    }
  }
  // A 3×3 blur removes the depth model's per-pixel shimmer without erasing a nose, brow or fold.
  for (let pass = 0; pass < 2; pass += 1) {
    const next = new Array<number>(values.length).fill(0);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const sy = row + dy;
          if (sy < 0 || sy >= size) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const sx = column + dx;
            if (sx < 0 || sx >= size) continue;
            sum += values[sy * size + sx];
            count += 1;
          }
        }
        next[row * size + column] = sum / Math.max(1, count);
      }
    }
    values = next;
  }
  return values;
}

/**
 * Builds the same kind of 360° colour panorama the trainer derives from every scene. A single
 * reference only saw the front, so the wrap atlas carries the observed material around the back
 * instead of inventing a second photo. The trainer learns the colour layout; this is the input.
 */
export function textureFromImage(
  image: RgbaImage,
  width = 32,
  height = 16,
): { values: number[]; width: number; height: number } {
  const atlas = buildWrapAtlas(image, {
    columns: Math.max(64, width),
    rows: Math.max(64, height),
    backBody: true,
  });
  const values: number[] = [];
  for (let row = 0; row < height; row += 1) {
    const y0 = Math.floor((row * atlas.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * atlas.height) / height));
    for (let column = 0; column < width; column += 1) {
      const x0 = Math.floor((column * atlas.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((column + 1) * atlas.width) / width));
      let red = 0, green = 0, blue = 0, count = 0;
      for (let y = y0; y < Math.min(atlas.height, y1); y += 1) {
        for (let x = x0; x < Math.min(atlas.width, x1); x += 1) {
          const at = (y * atlas.width + x) * 4;
          red += atlas.data[at];
          green += atlas.data[at + 1];
          blue += atlas.data[at + 2];
          count += 1;
        }
      }
      values.push(
        count ? red / count / 255 : 0,
        count ? green / count / 255 : 0,
        count ? blue / count / 255 : 0,
      );
    }
  }
  return { values, width, height };
}

/** Decode, matte and reduce an uploaded photo to the model's image and 360° texture inputs. */
/** Downsample a real multi-view 360° atlas into the trainer's coarse texture input. */
export function textureFromViews(
  views: Texture360Views,
  width = 32,
  height = 16,
): { values: number[]; width: number; height: number } {
  const atlas = build360Atlas(views, {
    columns: Math.max(128, width * 16),
    rows: Math.max(64, height * 16),
  });
  const values: number[] = [];
  for (let row = 0; row < height; row += 1) {
    const y0 = Math.floor((row * atlas.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * atlas.height) / height));
    for (let column = 0; column < width; column += 1) {
      const x0 = Math.floor((column * atlas.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((column + 1) * atlas.width) / width));
      let red = 0, green = 0, blue = 0, count = 0;
      for (let y = y0; y < Math.min(atlas.height, y1); y += 1) {
        for (let x = x0; x < Math.min(atlas.width, x1); x += 1) {
          const at = (y * atlas.width + x) * 4;
          red += atlas.data[at];
          green += atlas.data[at + 1];
          blue += atlas.data[at + 2];
          count += 1;
        }
      }
      values.push(
        count ? red / count / 255 : 0,
        count ? green / count / 255 : 0,
        count ? blue / count / 255 : 0,
      );
    }
  }
  return { values, width, height };
}

type MaskBounds = { minRow: number; maxRow: number; minColumn: number; maxColumn: number; count: number };

function maskBounds(mask: ArrayLike<number>, size: number): MaskBounds | null {
  let minRow = size, maxRow = -1, minColumn = size, maxColumn = -1, count = 0;
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      if (mask[row * size + column] < 0.5) continue;
      if (row < minRow) minRow = row;
      if (row > maxRow) maxRow = row;
      if (column < minColumn) minColumn = column;
      if (column > maxColumn) maxColumn = column;
      count += 1;
    }
  }
  return maxRow >= minRow && maxColumn >= minColumn
    ? { minRow, maxRow, minColumn, maxColumn, count }
    : null;
}

/**
 * Builds a conservative visual hull from independently cropped front, rear and side silhouettes.
 * A single front mask can only carve the X/Y outline; adding a rear and a profile view carves the
 * depth as well, which is what keeps the own model from producing a relief.
 *
 * Cropping each view to its own subject is necessary (photos have different margins), but the old
 * projection then stretched every crop across the whole cube. A front view 0.75 as wide as it was
 * tall and a profile 0.25 as deep as it was tall both became full-width/full-depth slabs, so every
 * multi-view character came out equally wide and deep. The views are now measured in a shared,
 * height-normalised world: width and depth keep their own proportions, and the largest dimension
 * fits inside the unit cube. That is the difference between a visual hull and a loaf.
 *
 * Each voxel is projected into every available view; a voxel survives only when every view says
 * the subject is there. If the views disagree badly the hull is rejected rather than letting a bad
 * local view flatten the build.
 */
export function visualHullFromViews(
  views: { front: ArrayLike<number>; back?: ArrayLike<number>; right?: ArrayLike<number>; left?: ArrayLike<number> },
  size = 32,
): number[] | null {
  const masks: Array<{ mask: ArrayLike<number>; bounds: MaskBounds; axis: "front" | "back" | "right" | "left" }> = [];
  for (const axis of ["front", "back", "right", "left"] as const) {
    const mask = views[axis];
    if (!mask || mask.length !== size * size) continue;
    const bounds = maskBounds(mask, size);
    if (!bounds || bounds.count < size * size * 0.01) continue;
    masks.push({ mask, bounds, axis });
  }
  if (!masks.some((entry) => entry.axis === "front")) return null;
  const frontal = masks.filter((entry) => entry.axis === "front" || entry.axis === "back").length;
  const profiles = masks.filter((entry) => entry.axis === "right" || entry.axis === "left").length;
  // Front + rear is the classic two-view carve; front + one profile is enough to measure depth.
  // A single front mask still has no depth, so it must not become a flat hull.
  if (frontal < 2 && !(frontal >= 1 && profiles >= 1)) return null;

  const ratio = (entry: typeof masks[number]): number => {
    const width = entry.bounds.maxColumn - entry.bounds.minColumn + 1;
    const height = entry.bounds.maxRow - entry.bounds.minRow + 1;
    return height > 0 ? width / height : 0;
  };
  const meanRatio = (entries: typeof masks): number => {
    if (!entries.length) return 1;
    return entries.reduce((sum, entry) => sum + ratio(entry), 0) / entries.length;
  };
  const frontalRatio = meanRatio(masks.filter((entry) => entry.axis === "front" || entry.axis === "back"));
  const profileRatio = profiles > 0
    ? meanRatio(masks.filter((entry) => entry.axis === "right" || entry.axis === "left"))
    : 1;
  // Height is the shared axis. Fitting the widest measured axis inside the cube keeps a tall
  // character tall and a wide vehicle wide instead of normalising both to the same box.
  const maxRatio = Math.max(1, frontalRatio, profileRatio);
  const halfAcross = frontalRatio / (2 * maxRatio);
  const halfHeight = 1 / (2 * maxRatio);
  const halfDepth = profileRatio / (2 * maxRatio);

  const inside = (entry: typeof masks[number], u: number, v: number): boolean => {
    const { minColumn, maxColumn, minRow, maxRow } = entry.bounds;
    const across = entry.axis === "back" || entry.axis === "left" ? 1 - u : u;
    const column = Math.round(minColumn + across * Math.max(0, maxColumn - minColumn));
    const row = Math.round(maxRow - v * Math.max(0, maxRow - minRow));
    if (column < 0 || column >= size || row < 0 || row >= size) return false;
    return entry.mask[row * size + column] >= 0.5;
  };

  const values = new Array<number>(size * size * size).fill(0);
  let filled = 0;
  for (let z = 0; z < size; z += 1) {
    const depth = (z + 0.5) / size;
    const uDepth = (depth - 0.5 + halfDepth) / (2 * halfDepth);
    for (let y = 0; y < size; y += 1) {
      const height = (y + 0.5) / size;
      const v = (height - 0.5 + halfHeight) / (2 * halfHeight);
      for (let x = 0; x < size; x += 1) {
        const across = (x + 0.5) / size;
        const uAcross = (across - 0.5 + halfAcross) / (2 * halfAcross);
        // Outside the subject's measured width/depth there is no evidence for solid geometry.
        if (uAcross < 0 || uAcross > 1 || uDepth < 0 || uDepth > 1 || v < 0 || v > 1) continue;
        let solid = true;
        for (const entry of masks) {
          const u = entry.axis === "right" || entry.axis === "left" ? uDepth : uAcross;
          if (!inside(entry, u, v)) {
            solid = false;
            break;
          }
        }
        if (!solid) continue;
        values[x + y * size + z * size * size] = 1;
        filled += 1;
      }
    }
  }
  const coverage = filled / values.length;
  // A hull that is almost empty means one of the generated views was unusable. A hull that is
  // almost the whole cube means the background removal failed and would fill the whole model. A
  // genuinely thin subject (sword, sign, plank) can occupy well under 1% of the cube; the
  // connected-body and front-coverage checks below are what reject a broken carve.
  if (coverage < 0.005 || coverage > 0.9) return null;

  // The generated rear/profile views are independent, so their silhouette intersection can
  // break into floating layers. Raising those disconnected cells made the previous robot look
  // like a pile of shards. Only accept a hull that is overwhelmingly one connected body and
  // still covers the front silhouette; otherwise the caller keeps the coherent front field.
  const largest = (): number => {
    const seen = new Uint8Array(values.length);
    const stack: number[] = [];
    let best = 0;
    for (let start = 0; start < values.length; start += 1) {
      if (values[start] < 0.5 || seen[start]) continue;
      let count = 0;
      seen[start] = 1;
      stack.length = 0;
      stack.push(start);
      while (stack.length) {
        const index = stack.pop()!;
        count += 1;
        const x = index % size;
        const y = Math.floor(index / size) % size;
        const z = Math.floor(index / (size * size));
        const visit = (nx: number, ny: number, nz: number) => {
          if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) return;
          const next = nx + ny * size + nz * size * size;
          if (values[next] < 0.5 || seen[next]) return;
          seen[next] = 1;
          stack.push(next);
        };
        visit(x + 1, y, z); visit(x - 1, y, z);
        visit(x, y + 1, z); visit(x, y - 1, z);
        visit(x, y, z + 1); visit(x, y, z - 1);
      }
      if (count > best) best = count;
    }
    return best;
  };
  if (largest() / Math.max(1, filled) < 0.55) return null;

  const front = masks.find((entry) => entry.axis === "front")!;
  let frontFilled = 0;
  let frontCovered = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (front.mask[y * size + x] < 0.5) continue;
      frontFilled += 1;
      for (let z = 0; z < size; z += 1) {
        if (values[x + y * size + z * size * size] >= 0.5) {
          frontCovered += 1;
          break;
        }
      }
    }
  }
  if (frontFilled > 0 && frontCovered / frontFilled < 0.55) return null;
  return values;
}

/**
 * Painted references are asked for a pure-white backdrop. The local painter can still leave
 * opaque paper-white patches and pale shadow wash, and those join the subject into one giant
 * connected blob. Remove pale pixels for shape reading only; the colour image keeps them so the
 * texture bake is unchanged.
 *
 * Only pale pixels connected to the image border are backdrop. The old pass removed every pale
 * pixel, including enclosed light panels: a white or cream door then survived as a handle and a
 * few edge specks, which the shape tracer happily turned into floating shards. A border flood
 * keeps the subject's own light interior.
 */
export function dropPaleBackdrop(image: RgbaImage): RgbaImage {
  const { width, height } = image;
  const data = new Uint8Array(image.data);
  const pale = new Uint8Array(width * height);
  for (let index = 0; index < pale.length; index += 1) {
    const at = index * 4;
    if (data[at + 3] < 16) continue;
    const high = Math.max(data[at], data[at + 1], data[at + 2]);
    const low = Math.min(data[at], data[at + 1], data[at + 2]);
    const luma = 0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2];
    if (luma >= 220 && high - low <= 30) pale[index] = 1;
  }

  // A pale region is backdrop only when it reaches the border. Interior pale pixels are part of
  // the subject (door panels, a white plush's belly) and must keep their alpha. Already-transparent
  // pixels are passable: a paper-white patch left outside the matte must still connect to the
  // border through them and be cleared.
  const backdrop = new Uint8Array(width * height);
  const queue: number[] = [];
  const open = (index: number): boolean => pale[index] === 1 || data[index * 4 + 3] < 16;
  const seed = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const index = y * width + x;
    if (!open(index) || backdrop[index]) return;
    backdrop[index] = 1;
    queue.push(index);
  };
  for (let x = 0; x < width; x += 1) { seed(x, 0); seed(x, height - 1); }
  for (let y = 0; y < height; y += 1) { seed(0, y); seed(width - 1, y); }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const x = index % width;
    const y = (index - x) / width;
    seed(x + 1, y); seed(x - 1, y); seed(x, y + 1); seed(x, y - 1);
  }
  for (let index = 0; index < backdrop.length; index += 1) {
    if (backdrop[index] && pale[index]) data[index * 4 + 3] = 0;
  }
  return { width, height, data };
}

export async function conditioningFromUpload(
  bytes: Buffer,
  size = 32,
  textureWidth?: number,
  textureHeight?: number,
  paleBackdrop = false,
): Promise<ImageConditioning | null> {
  const decoded = await decodeImage(bytes, 512);
  if (!decoded) return null;
  const matted = removeImageBackground(decoded);
  const shapeImage = paleBackdrop ? dropPaleBackdrop(matted) : matted;
  const silhouette = silhouetteFromImage(shapeImage, size);
  if (!silhouette) return null;
  if (!textureWidth || !textureHeight) return { ...silhouette, image: matted, shapeImage };
  const texture = textureFromImage(matted, textureWidth, textureHeight);
  return { ...silhouette, texture: texture.values, textureWidth: texture.width, textureHeight: texture.height, image: matted, shapeImage };
}

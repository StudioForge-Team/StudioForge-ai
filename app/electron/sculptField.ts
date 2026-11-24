/**
 * The implicit modelling core for the Roblox sculptor.
 *
 * Leading text-to-3D systems do not assemble visible primitives: they predict an implicit
 * shape field and then extract a surface from it (marching cubes / dual contouring). This
 * module does the same thing offline. Every part of a model is a signed distance primitive;
 * the primitives are combined with a smooth union so joints blend like a sculpt instead of
 * showing seams; and the surface is extracted with dual contouring, which keeps hard edges
 * crisp and produces the quad mesh Roblox's EditableMesh wants.
 *
 * Units are studs throughout. The plan is built around the origin with the ground at y = 0.
 */

export type Vec3 = [number, number, number];

export type SculptShape =
  | { kind: "sphere"; at: Vec3; radius: number }
  | { kind: "ellipsoid"; at: Vec3; radii: Vec3; rot?: Vec3 }
  | { kind: "box"; at: Vec3; half: Vec3; round?: number; rot?: Vec3 }
  | { kind: "capsule"; a: Vec3; b: Vec3; radius: number }
  /** A cylinder with rounded caps. `top` scales the radius at the far end (0 makes a cone). */
  | { kind: "cone"; a: Vec3; b: Vec3; radius: number; top: number }
  | { kind: "torus"; at: Vec3; radius: number; thickness: number; rot?: Vec3 };

export type FieldPart = {
  shape: SculptShape;
  /** Radius of the smooth union with everything before it. 0 is a crisp union. */
  blend?: number;
  /** Carve this part out of the accumulated shape instead of adding it. */
  subtract?: boolean;
  /** Surface displacement amplitude; makes rock, bark and fur read as sculpted. */
  noise?: number;
  /** Noise frequency multiplier. */
  noiseScale?: number;
  /** Deterministic seed for the displacement. */
  seed?: number;
};

export type Bounds = { min: Vec3; max: Vec3 };

export type FieldPaint = "mottle" | "stripes" | "spots" | "gradient" | "none";

/** The colour and finish a primitive contributes to the field. */
export type FieldSkin = {
  color: Vec3;
  paint?: FieldPaint;
  paintStrength?: number;
  emissive?: boolean;
};

export type Field = {
  values: Float32Array;
  /** RGB per grid point, blended with the same weight as the surfaces. */
  colors: Float32Array;
  nx: number;
  ny: number;
  nz: number;
  min: Vec3;
  cell: number;
  /** Value used for cells no primitive reaches. */
  far: number;
};

const TAU = Math.PI * 2;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/* ------------------------------------------------------------------ */
/* Signed distance primitives.                                         */
/* ------------------------------------------------------------------ */

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** A rotation matrix from XYZ Euler angles, and its transpose for world-to-local points. */
function rotation(rot: Vec3 | undefined): { m: number[]; t: number[] } {
  if (!rot || (rot[0] === 0 && rot[1] === 0 && rot[2] === 0)) {
    return { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  }
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rz * Ry * Rx, stored row-major.
  const m = [
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx,
  ];
  const t = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  return { m, t };
}

type Prepared = { shape: SculptShape; noise: number; noiseScale: number; seed: number };

function prepare(part: FieldPart): Prepared {
  return {
    shape: part.shape,
    noise: part.noise ?? 0,
    noiseScale: part.noiseScale ?? 1,
    seed: part.seed ?? 1,
  };
}

/** Distance from a point to the primitive, before displacement. */
function shapeDistance(shape: SculptShape, px: number, py: number, pz: number): number {
  switch (shape.kind) {
    case "sphere": {
      const dx = px - shape.at[0], dy = py - shape.at[1], dz = pz - shape.at[2];
      return Math.sqrt(dx * dx + dy * dy + dz * dz) - shape.radius;
    }
    case "ellipsoid": {
      const { t } = rotation(shape.rot);
      const x = px - shape.at[0], y = py - shape.at[1], z = pz - shape.at[2];
      const rx = shape.radii[0] || 1e-4, ry = shape.radii[1] || 1e-4, rz = shape.radii[2] || 1e-4;
      const qx = (t[0] * x + t[1] * y + t[2] * z) / rx;
      const qy = (t[3] * x + t[4] * y + t[5] * z) / ry;
      const qz = (t[6] * x + t[7] * y + t[8] * z) / rz;
      const k0 = Math.sqrt(qx * qx + qy * qy + qz * qz);
      const k1 = Math.sqrt((qx / rx) * (qx / rx) + (qy / ry) * (qy / ry) + (qz / rz) * (qz / rz));
      if (k1 < 1e-9) return -Math.min(rx, ry, rz);
      return (k0 * (k0 - 1)) / k1;
    }
    case "box": {
      const { t } = rotation(shape.rot);
      const x = px - shape.at[0], y = py - shape.at[1], z = pz - shape.at[2];
      const lx = t[0] * x + t[1] * y + t[2] * z;
      const ly = t[3] * x + t[4] * y + t[5] * z;
      const lz = t[6] * x + t[7] * y + t[8] * z;
      const round = Math.min(shape.round ?? 0, Math.min(shape.half[0], shape.half[1], shape.half[2]) * 0.98);
      const qx = Math.abs(lx) - shape.half[0] + round;
      const qy = Math.abs(ly) - shape.half[1] + round;
      const qz = Math.abs(lz) - shape.half[2] + round;
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
      const inside = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
      return outside + inside - round;
    }
    case "capsule": {
      const ax = shape.a[0], ay = shape.a[1], az = shape.a[2];
      const bax = shape.b[0] - ax, bay = shape.b[1] - ay, baz = shape.b[2] - az;
      const pax = px - ax, pay = py - ay, paz = pz - az;
      const ba2 = bax * bax + bay * bay + baz * baz;
      const h = ba2 > 1e-9 ? clamp((pax * bax + pay * bay + paz * baz) / ba2, 0, 1) : 0;
      const dx = pax - bax * h, dy = pay - bay * h, dz = paz - baz * h;
      return Math.sqrt(dx * dx + dy * dy + dz * dz) - shape.radius;
    }
    case "cone": {
      // A rounded cone: exact distance to the swept sphere between two radii.
      const ax = shape.a[0], ay = shape.a[1], az = shape.a[2];
      const bax = shape.b[0] - ax, bay = shape.b[1] - ay, baz = shape.b[2] - az;
      const l2 = bax * bax + bay * bay + baz * baz;
      const r1 = Math.max(0.0001, shape.radius);
      const r2 = Math.max(0.0001, shape.radius * clamp(shape.top, 0.01, 4));
      const rr = r1 - r2;
      const a2 = l2 - rr * rr;
      const il2 = l2 > 1e-9 ? 1 / l2 : 1;
      const pax = px - ax, pay = py - ay, paz = pz - az;
      const y = pax * bax + pay * bay + paz * baz;
      const z = y - l2;
      const xx = pax * l2 - bax * y, xy = pay * l2 - bay * y, xz = paz * l2 - baz * y;
      const x2 = xx * xx + xy * xy + xz * xz;
      const y2 = y * y * l2;
      const z2 = z * z * l2;
      const k = Math.sign(rr) * rr * rr * x2;
      if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
      if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
      return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
    }
    case "torus": {
      const { t } = rotation(shape.rot);
      const x = px - shape.at[0], y = py - shape.at[1], z = pz - shape.at[2];
      const lx = t[0] * x + t[1] * y + t[2] * z;
      const ly = t[3] * x + t[4] * y + t[5] * z;
      const lz = t[6] * x + t[7] * y + t[8] * z;
      const q = Math.hypot(lx, lz) - shape.radius;
      return Math.hypot(q, ly) - shape.thickness;
    }
    default:
      return 1e9;
  }
}

/* ------------------------------------------------------------------ */
/* Deterministic value noise.                                          */
/* ------------------------------------------------------------------ */

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Trilinear value noise in roughly [-1, 1]. */
export function noise3(x: number, y: number, z: number, seed = 1): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = smooth(x - xi), yf = smooth(y - yi), zf = smooth(z - zi);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
  const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
  const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
  const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);
  return (
    lerp(
      lerp(lerp(c000, c100, xf), lerp(c010, c110, xf), yf),
      lerp(lerp(c001, c101, xf), lerp(c011, c111, xf), yf),
      zf,
    ) * 2 - 1
  );
}

function fractalNoise(x: number, y: number, z: number, seed: number): number {
  return noise3(x, y, z, seed) * 0.65 + noise3(x * 2.13, y * 2.13, z * 2.13, seed + 17) * 0.25 + noise3(x * 4.71, y * 4.71, z * 4.71, seed + 41) * 0.1;
}

/** Distance including the part's displacement, so the silhouette itself is sculpted. */
function partDistance(part: Prepared, x: number, y: number, z: number): number {
  let d = shapeDistance(part.shape, x, y, z);
  if (part.noise > 0) {
    const n = fractalNoise(x * part.noiseScale, y * part.noiseScale, z * part.noiseScale, part.seed);
    d -= n * part.noise;
  }
  return d;
}

/* ------------------------------------------------------------------ */
/* Bounds.                                                             */
/* ------------------------------------------------------------------ */

/** A conservative world-space box around one primitive. */
export function shapeBounds(shape: SculptShape): Bounds {
  switch (shape.kind) {
    case "sphere": {
      const r = shape.radius;
      return { min: [shape.at[0] - r, shape.at[1] - r, shape.at[2] - r], max: [shape.at[0] + r, shape.at[1] + r, shape.at[2] + r] };
    }
    case "ellipsoid": {
      const r = Math.max(...shape.radii);
      return { min: [shape.at[0] - r, shape.at[1] - r, shape.at[2] - r], max: [shape.at[0] + r, shape.at[1] + r, shape.at[2] + r] };
    }
    case "box": {
      const r = len(shape.half);
      return { min: [shape.at[0] - r, shape.at[1] - r, shape.at[2] - r], max: [shape.at[0] + r, shape.at[1] + r, shape.at[2] + r] };
    }
    case "capsule": {
      const r = shape.radius;
      return {
        min: [Math.min(shape.a[0], shape.b[0]) - r, Math.min(shape.a[1], shape.b[1]) - r, Math.min(shape.a[2], shape.b[2]) - r],
        max: [Math.max(shape.a[0], shape.b[0]) + r, Math.max(shape.a[1], shape.b[1]) + r, Math.max(shape.a[2], shape.b[2]) + r],
      };
    }
    case "cone": {
      const r = Math.max(shape.radius, shape.radius * Math.max(shape.top, 0.01));
      return {
        min: [Math.min(shape.a[0], shape.b[0]) - r, Math.min(shape.a[1], shape.b[1]) - r, Math.min(shape.a[2], shape.b[2]) - r],
        max: [Math.max(shape.a[0], shape.b[0]) + r, Math.max(shape.a[1], shape.b[1]) + r, Math.max(shape.a[2], shape.b[2]) + r],
      };
    }
    case "torus": {
      const r = shape.radius + shape.thickness;
      return { min: [shape.at[0] - r, shape.at[1] - r, shape.at[2] - r], max: [shape.at[0] + r, shape.at[1] + r, shape.at[2] + r] };
    }
    default:
      return { min: [-1, -1, -1], max: [1, 1, 1] };
  }
}

export function partsBounds(parts: FieldPart[], padding: number): Bounds {
  let min: Vec3 = [Infinity, Infinity, Infinity];
  let max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const box = shapeBounds(part.shape);
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], box.min[axis]);
      max[axis] = Math.max(max[axis], box.max[axis]);
    }
  }
  if (!min.every(Number.isFinite)) return { min: [-1, -1, -1], max: [1, 1, 1] };
  const pad = Math.max(0.02, padding);
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const extra = Math.max(pad, Math.max(...size) * 0.04);
  return {
    min: [min[0] - extra, min[1] - extra, min[2] - extra],
    max: [max[0] + extra, max[1] + extra, max[2] + extra],
  };
}

/* ------------------------------------------------------------------ */
/* Field rasterisation.                                                */
/* ------------------------------------------------------------------ */

/** The polynomial smooth minimum; k is the radius over which the two surfaces fuse. */
function smoothMin(a: number, b: number, k: number): number {
  if (k <= 1e-6) return Math.min(a, b);
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
}

function smoothMax(a: number, b: number, k: number): number {
  return -smoothMin(-a, -b, k);
}

export type BuildFieldOptions = {
  /** Samples along the longest axis. */
  resolution: number;
  /** Extra room outside the parts, as a fraction of the largest dimension. */
  margin?: number;
  /** One skin per part. Missing skins leave a neutral grey. */
  skins?: FieldSkin[];
};

/**
 * Rasterises every primitive into a shared grid. Each part only touches the cells near its
 * own bounds, so a model made of forty parts does not cost forty distance evaluations per
 * sample. Additive parts fuse with a smooth union; carving parts are applied afterwards.
 */
export function buildField(parts: FieldPart[], options: BuildFieldOptions): Field {
  if (parts.length === 0) throw new Error("The sculpt plan has no parts.");
  const blends = parts.map((part) => (part.subtract ? 0 : Math.max(0, part.blend ?? 0)));
  const noise = parts.map((part) => Math.abs(part.noise ?? 0));
  const padding = Math.max(...blends) + Math.max(...noise) + 0.02;
  const bounds = partsBounds(parts, padding);
  const size: Vec3 = [bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]];
  const longest = Math.max(size[0], size[1], size[2]) || 1;
  const resolution = Math.max(12, Math.min(192, Math.round(options.resolution)));
  const cell = longest / resolution;
  const margin = options.margin ?? 0;
  const nx = Math.max(8, Math.ceil(size[0] / cell) + 2 * margin);
  const ny = Math.max(8, Math.ceil(size[1] / cell) + 2 * margin);
  const nz = Math.max(8, Math.ceil(size[2] / cell) + 2 * margin);
  const min: Vec3 = [
    bounds.min[0] - margin * cell,
    bounds.min[1] - margin * cell,
    bounds.min[2] - margin * cell,
  ];
  const far = longest * 2 + 4;
  const values = new Float32Array(nx * ny * nz).fill(far);
  const colors = new Float32Array(nx * ny * nz * 3).fill(0.72);
  const modelHeight = Math.max(0.001, size[1]);

  /** The part's colour at a world point, with its pattern already baked in. */
  const bakedColour = (skin: FieldSkin, x: number, y: number, z: number, seed: number): Vec3 => {
    let colour: Vec3 = [skin.color[0], skin.color[1], skin.color[2]];
    const strength = clamp(skin.paintStrength ?? 0.05, 0, 0.5);
    switch (skin.paint ?? "mottle") {
      case "mottle": {
        const n = noise3(x * 2.1, y * 2.1, z * 2.1, seed);
        colour = [clamp(colour[0] * (1 + n * strength * 1.7), 0, 1), clamp(colour[1] * (1 + n * strength * 1.7), 0, 1), clamp(colour[2] * (1 + n * strength * 1.7), 0, 1)];
        break;
      }
      case "stripes": {
        if (Math.sin((x + z * 0.7) * 7.5) > 0.15) colour = [colour[0] * (1 - strength * 2.2), colour[1] * (1 - strength * 2.2), colour[2] * (1 - strength * 2.2)];
        break;
      }
      case "spots": {
        if (noise3(x * 4.2, y * 4.2, z * 4.2, seed + 31) > 0.22) colour = [colour[0] * (1 - strength * 2.4), colour[1] * (1 - strength * 2.4), colour[2] * (1 - strength * 2.4)];
        break;
      }
      case "gradient": {
        const t = clamp((y - min[1]) / modelHeight, 0, 1);
        const factor = 0.8 + t * 0.3;
        colour = [colour[0] * factor, colour[1] * factor, colour[2] * factor];
        break;
      }
      default:
        break;
    }
    if (skin.emissive) colour = [Math.min(1, colour[0] * 1.18), Math.min(1, colour[1] * 1.18), Math.min(1, colour[2] * 1.18)];
    return colour;
  };

  const add = (part: Prepared, blend: number, skin: FieldSkin | undefined, seed: number) => {
    const box = shapeBounds(part.shape);
    const pad = blend + part.noise + cell * 2;
    const i0 = Math.max(0, Math.floor((box.min[0] - pad - min[0]) / cell));
    const i1 = Math.min(nx - 1, Math.ceil((box.max[0] + pad - min[0]) / cell));
    const j0 = Math.max(0, Math.floor((box.min[1] - pad - min[1]) / cell));
    const j1 = Math.min(ny - 1, Math.ceil((box.max[1] + pad - min[1]) / cell));
    const k0 = Math.max(0, Math.floor((box.min[2] - pad - min[2]) / cell));
    const k1 = Math.min(nz - 1, Math.ceil((box.max[2] + pad - min[2]) / cell));
    for (let k = k0; k <= k1; k += 1) {
      const z = min[2] + k * cell;
      for (let j = j0; j <= j1; j += 1) {
        const y = min[1] + j * cell;
        let index = i0 + nx * (j + ny * k);
        for (let i = i0; i <= i1; i += 1, index += 1) {
          const x = min[0] + i * cell;
          const distance = partDistance(part, x, y, z);
          const current = values[index];
          // The colour joins with the same weight as the surface. This is what keeps a
          // blended joint continuous instead of speckled by whichever primitive happens to
          // be closest to a given vertex.
          if (skin) {
            const weight = current >= far - 1e-6
              ? 1
              : blend > 1e-6
                ? clamp(0.5 - (0.5 * (distance - current)) / blend, 0, 1)
                : distance < current ? 1 : 0;
            if (weight > 0) {
              const baked = bakedColour(skin, x, y, z, seed);
              const at = index * 3;
              colors[at] += (baked[0] - colors[at]) * weight;
              colors[at + 1] += (baked[1] - colors[at + 1]) * weight;
              colors[at + 2] += (baked[2] - colors[at + 2]) * weight;
            }
          }
          values[index] = blend > 1e-6 ? smoothMin(current, distance, blend) : Math.min(current, distance);
        }
      }
    }
  };

  const carve = (part: Prepared, blend: number) => {
    const box = shapeBounds(part.shape);
    const pad = blend + part.noise + cell * 2;
    const i0 = Math.max(0, Math.floor((box.min[0] - pad - min[0]) / cell));
    const i1 = Math.min(nx - 1, Math.ceil((box.max[0] + pad - min[0]) / cell));
    const j0 = Math.max(0, Math.floor((box.min[1] - pad - min[1]) / cell));
    const j1 = Math.min(ny - 1, Math.ceil((box.max[1] + pad - min[1]) / cell));
    const k0 = Math.max(0, Math.floor((box.min[2] - pad - min[2]) / cell));
    const k1 = Math.min(nz - 1, Math.ceil((box.max[2] + pad - min[2]) / cell));
    for (let k = k0; k <= k1; k += 1) {
      const z = min[2] + k * cell;
      for (let j = j0; j <= j1; j += 1) {
        const y = min[1] + j * cell;
        let index = i0 + nx * (j + ny * k);
        for (let i = i0; i <= i1; i += 1, index += 1) {
          const x = min[0] + i * cell;
          const distance = -partDistance(part, x, y, z);
          const current = values[index];
          values[index] = blend > 1e-6 ? smoothMax(current, distance, blend) : Math.max(current, distance);
        }
      }
    }
  };

  parts.forEach((part, index) => {
    if (part.subtract) return;
    add(prepare(part), blends[index], options.skins?.[index], (index + 1) * 7919);
  });
  // Carving happens last so a cavity is never filled by a later additive part.
  parts.forEach((part, index) => {
    if (!part.subtract) return;
    carve(prepare(part), Math.max(0, part.blend ?? 0));
  });

  return { values, colors, nx, ny, nz, min, cell, far };
}

/** Trilinear sample of the baked colour field. */
export function sampleFieldColor(field: Field, p: Vec3): Vec3 {
  const fx = (p[0] - field.min[0]) / field.cell;
  const fy = (p[1] - field.min[1]) / field.cell;
  const fz = (p[2] - field.min[2]) / field.cell;
  const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
  const tx = fx - i, ty = fy - j, tz = fz - k;
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const at = (x: number, y: number, z: number, channel: number) => field.colors[(clamp(x, 0, field.nx - 1) + field.nx * (clamp(y, 0, field.ny - 1) + field.ny * clamp(z, 0, field.nz - 1))) * 3 + channel];
  const sample = (channel: number) => lerp(
    lerp(lerp(at(i, j, k, channel), at(i + 1, j, k, channel), tx), lerp(at(i, j + 1, k, channel), at(i + 1, j + 1, k, channel), tx), ty),
    lerp(lerp(at(i, j, k + 1, channel), at(i + 1, j, k + 1, channel), tx), lerp(at(i, j + 1, k + 1, channel), at(i + 1, j + 1, k + 1, channel), tx), ty),
    tz,
  );
  return [sample(0), sample(1), sample(2)];
}

function gridValue(field: Field, i: number, j: number, k: number): number {
  const ii = clamp(i, 0, field.nx - 1);
  const jj = clamp(j, 0, field.ny - 1);
  const kk = clamp(k, 0, field.nz - 1);
  return field.values[ii + field.nx * (jj + field.ny * kk)];
}

/** Trilinear sample of the field, for normals and quick queries. */
export function sampleField(field: Field, p: Vec3): number {
  const fx = (p[0] - field.min[0]) / field.cell;
  const fy = (p[1] - field.min[1]) / field.cell;
  const fz = (p[2] - field.min[2]) / field.cell;
  const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
  const tx = fx - i, ty = fy - j, tz = fz - k;
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return lerp(
    lerp(lerp(gridValue(field, i, j, k), gridValue(field, i + 1, j, k), tx), lerp(gridValue(field, i, j + 1, k), gridValue(field, i + 1, j + 1, k), tx), ty),
    lerp(lerp(gridValue(field, i, j, k + 1), gridValue(field, i + 1, j, k + 1), tx), lerp(gridValue(field, i, j + 1, k + 1), gridValue(field, i + 1, j + 1, k + 1), tx), ty),
    tz,
  );
}

export function fieldGradient(field: Field, p: Vec3): Vec3 {
  const h = field.cell * 0.5;
  return [
    sampleField(field, [p[0] + h, p[1], p[2]]) - sampleField(field, [p[0] - h, p[1], p[2]]),
    sampleField(field, [p[0], p[1] + h, p[2]]) - sampleField(field, [p[0], p[1] - h, p[2]]),
    sampleField(field, [p[0], p[1], p[2] + h]) - sampleField(field, [p[0], p[1], p[2] - h]),
  ];
}

/** Counts sign-changing grid edges, which estimates the surface area a grid will resolve. */
export function countSurfaceEdges(field: Field): number {
  const { values, nx, ny, nz } = field;
  let count = 0;
  for (let k = 0; k < nz; k += 1) {
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const index = i + nx * (j + ny * k);
        const value = values[index];
        if (i + 1 < nx && (value < 0) !== (values[index + 1] < 0)) count += 1;
        if (j + 1 < ny && (value < 0) !== (values[index + nx] < 0)) count += 1;
        if (k + 1 < nz && (value < 0) !== (values[index + nx * ny] < 0)) count += 1;
      }
    }
  }
  return count;
}

/* ------------------------------------------------------------------ */
/* Dual contouring.                                                    */
/* ------------------------------------------------------------------ */

/** An edge of a cell, as pairs of corner offsets in the standard 8-corner order. */
const CELL_EDGES: Array<[number, number]> = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];
const CORNER_OFFSETS: Vec3[] = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];

/** Solves the 3x3 normal equations of the quadratic error function. */
function solveQef(entries: Array<{ p: Vec3; n: Vec3 }>, mass: Vec3, low: Vec3, high: Vec3): Vec3 {
  let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0;
  let b0 = 0, b1 = 0, b2 = 0;
  for (const { p, n } of entries) {
    a00 += n[0] * n[0]; a01 += n[0] * n[1]; a02 += n[0] * n[2];
    a11 += n[1] * n[1]; a12 += n[1] * n[2]; a22 += n[2] * n[2];
    const d = n[0] * p[0] + n[1] * p[1] + n[2] * p[2];
    b0 += n[0] * d; b1 += n[1] * d; b2 += n[2] * d;
  }
  // Damping keeps a flat cell from producing a point at infinity; it also guarantees the
  // matrix is solvable when every edge normal points the same way.
  const trace = a00 + a11 + a22;
  const lambda = Math.max(1e-4, trace * 0.08);
  a00 += lambda; a11 += lambda; a22 += lambda;
  b0 += lambda * mass[0]; b1 += lambda * mass[1]; b2 += lambda * mass[2];

  const det =
    a00 * (a11 * a22 - a12 * a12) -
    a01 * (a01 * a22 - a12 * a02) +
    a02 * (a01 * a12 - a11 * a02);
  let point: Vec3;
  if (Math.abs(det) < 1e-9) {
    point = mass;
  } else {
    const inv = 1 / det;
    const x = ((a11 * a22 - a12 * a12) * b0 - (a01 * a22 - a12 * a02) * b1 + (a01 * a12 - a11 * a02) * b2) * inv;
    const y = (-(a01 * a22 - a12 * a02) * b0 + (a00 * a22 - a02 * a02) * b1 - (a00 * a12 - a01 * a02) * b2) * inv;
    const z = ((a01 * a12 - a11 * a02) * b0 - (a00 * a12 - a01 * a02) * b1 + (a00 * a11 - a01 * a01) * b2) * inv;
    point = [x, y, z];
  }
  // A QEF spike far outside its cell is noise, not a feature. Pull it toward the mass point.
  const span = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]) || 1;
  if (len([point[0] - mass[0], point[1] - mass[1], point[2] - mass[2]]) > span * 1.5) point = mass;
  return [
    clamp(point[0], low[0], high[0]),
    clamp(point[1], low[1], high[1]),
    clamp(point[2], low[2], high[2]),
  ];
}

export type SculptSurface = {
  positions: Float32Array;
  normals: Float32Array;
  /** Baked RGB per vertex, interpolated from the field. */
  vertexColors: Float32Array;
  /** Four vertex indices per quad, wound counter-clockwise when seen from outside. */
  quads: Uint32Array;
  quadCount: number;
  triangleCount: number;
  /** The part index each vertex belongs to, for colouring. */
  vertexPart: Int32Array;
};

/**
 * Extracts a quad surface from the field. Each cell that straddles the surface receives one
 * vertex placed by its quadratic error function, and every sign-changing edge becomes a quad
 * joining the four cells around it. This is the same family of extraction used by leading
 * image-to-3D and generative mesh models, and it keeps box edges sharp where marching cubes
 * would round them off.
 */
export function extractSurface(field: Field, parts: FieldPart[], detailScale = 1): SculptSurface {
  const { values, nx, ny, nz, min, cell } = field;
  const cellCount = (nx - 1) * (ny - 1) * (nz - 1);
  const cellVertex = new Int32Array(Math.max(0, cellCount)).fill(-1);
  const positions: number[] = [];
  const normals: number[] = [];
  const vertexColors: number[] = [];
  const vertexPart: number[] = [];
  const prepared = parts.map(prepare);
  const additive = parts.map((part, index) => (part.subtract ? -1 : index));

  const cornerValue = (i: number, j: number, k: number) => values[i + nx * (j + ny * k)];

  const buildCell = (i: number, j: number, k: number): number => {
    const base = i + nx * (j + ny * k);
    const v: number[] = new Array(8);
    for (let c = 0; c < 8; c += 1) {
      const o = CORNER_OFFSETS[c];
      v[c] = values[base + o[0] + nx * (o[1] + ny * o[2])];
    }
    let mask = 0;
    for (let c = 0; c < 8; c += 1) if (v[c] < 0) mask |= 1 << c;
    if (mask === 0 || mask === 255) return -1;

    const low: Vec3 = [min[0] + i * cell, min[1] + j * cell, min[2] + k * cell];
    const high: Vec3 = [low[0] + cell, low[1] + cell, low[2] + cell];
    const entries: Array<{ p: Vec3; n: Vec3 }> = [];
    let sum: Vec3 = [0, 0, 0];

    for (const [ca, cb] of CELL_EDGES) {
      const a = v[ca], b = v[cb];
      if ((a < 0) === (b < 0)) continue;
      const denominator = a - b;
      const t = Math.abs(denominator) > 1e-9 ? clamp(a / denominator, 0, 1) : 0.5;
      const oa = CORNER_OFFSETS[ca], ob = CORNER_OFFSETS[cb];
      const p: Vec3 = [
        low[0] + (oa[0] + (ob[0] - oa[0]) * t) * cell,
        low[1] + (oa[1] + (ob[1] - oa[1]) * t) * cell,
        low[2] + (oa[2] + (ob[2] - oa[2]) * t) * cell,
      ];
      // The normal from the grid gradient is stable even at a coarse resolution.
      const h = cell * 0.5;
      const sample = (x: number, y: number, z: number) => {
        const fi = (x - min[0]) / cell, fj = (y - min[1]) / cell, fk = (z - min[2]) / cell;
        const ii = Math.floor(fi), jj = Math.floor(fj), kk = Math.floor(fk);
        const tx = fi - ii, ty = fj - jj, tz = fk - kk;
        const lerp = (m: number, n: number, s: number) => m + (n - m) * s;
        return lerp(
          lerp(lerp(gridValue(field, ii, jj, kk), gridValue(field, ii + 1, jj, kk), tx), lerp(gridValue(field, ii, jj + 1, kk), gridValue(field, ii + 1, jj + 1, kk), tx), ty),
          lerp(lerp(gridValue(field, ii, jj, kk + 1), gridValue(field, ii + 1, jj, kk + 1), tx), lerp(gridValue(field, ii, jj + 1, kk + 1), gridValue(field, ii + 1, jj + 1, kk + 1), tx), ty),
          tz,
        );
      };
      let n: Vec3 = [
        sample(p[0] + h, p[1], p[2]) - sample(p[0] - h, p[1], p[2]),
        sample(p[0], p[1] + h, p[2]) - sample(p[0], p[1] - h, p[2]),
        sample(p[0], p[1], p[2] + h) - sample(p[0], p[1], p[2] - h),
      ];
      const length = len(n);
      if (length < 1e-9) continue;
      n = [n[0] / length, n[1] / length, n[2] / length];
      entries.push({ p, n });
      sum = [sum[0] + p[0], sum[1] + p[1], sum[2] + p[2]];
    }
    if (entries.length === 0) return -1;
    const mass: Vec3 = [sum[0] / entries.length, sum[1] / entries.length, sum[2] / entries.length];
    const point = solveQef(entries, mass, low, high);

    // A vertex sits exactly on the extracted surface, so its normal comes from the exact
    // field, not from the (coarser) grid. This is what makes a 7k-quad sculpt shade smoothly.
    const exact = exactGradient(prepared, additive, point);
    const normal = len(exact) > 1e-6 ? exact : normalize(entries.reduce<Vec3>((acc, item) => [acc[0] + item.n[0], acc[1] + item.n[1], acc[2] + item.n[2]], [0, 0, 0]));

    const id = positions.length / 3;
    positions.push(point[0], point[1], point[2]);
    normals.push(normal[0], normal[1], normal[2]);
    const colour = sampleFieldColor(field, point);
    vertexColors.push(colour[0], colour[1], colour[2]);
    vertexPart.push(nearestPart(prepared, additive, point));
    return id;
  };

  for (let k = 0; k < nz - 1; k += 1) {
    for (let j = 0; j < ny - 1; j += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        const index = i + (nx - 1) * (j + (ny - 1) * k);
        cellVertex[index] = buildCell(i, j, k);
      }
    }
  }

  const quads: number[] = [];
  const cellsX = nx - 1, cellsY = ny - 1;
  const cellAt = (i: number, j: number, k: number) => cellVertex[i + cellsX * (j + cellsY * k)];

  const pushQuad = (a: number, b: number, c: number, d: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (a === b || b === c || c === d || d === a) return;
    // Orient every face with the vertex normals, which are exact. This removes any
    // dependence on edge-walk order and guarantees outward winding.
    const pa = [positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2]];
    const pb = [positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]];
    const pc = [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const w = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (Math.hypot(cross[0], cross[1], cross[2]) < 1e-10) return;
    const nx0 = normals[a * 3] + normals[b * 3] + normals[c * 3] + normals[d * 3];
    const ny0 = normals[a * 3 + 1] + normals[b * 3 + 1] + normals[c * 3 + 1] + normals[d * 3 + 1];
    const nz0 = normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2] + normals[d * 3 + 2];
    if (cross[0] * nx0 + cross[1] * ny0 + cross[2] * nz0 < 0) quads.push(a, d, c, b);
    else quads.push(a, b, c, d);
  };

  for (let k = 0; k < nz; k += 1) {
    for (let j = 0; j < ny - 1; j += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        const value = cornerValue(i, j, k);
        // X edge: the four cells around it are (i, j-1, k-1), (i, j, k-1), (i, j, k), (i, j-1, k).
        if (i + 1 < nx && (value < 0) !== (cornerValue(i + 1, j, k) < 0) && j > 0 && k > 0) {
          pushQuad(cellAt(i, j - 1, k - 1), cellAt(i, j, k - 1), cellAt(i, j, k), cellAt(i, j - 1, k));
        }
        // Y edge.
        if (j + 1 < ny && (value < 0) !== (cornerValue(i, j + 1, k) < 0) && i > 0 && k > 0) {
          pushQuad(cellAt(i - 1, j, k - 1), cellAt(i - 1, j, k), cellAt(i, j, k), cellAt(i, j, k - 1));
        }
        // Z edge.
        if (k + 1 < nz && (value < 0) !== (cornerValue(i, j, k + 1) < 0) && i > 0 && j > 0) {
          pushQuad(cellAt(i - 1, j - 1, k), cellAt(i, j - 1, k), cellAt(i, j, k), cellAt(i - 1, j, k));
        }
      }
    }
  }

  const quadArray = new Uint32Array(quads);
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    vertexColors: new Float32Array(vertexColors),
    quads: quadArray,
    quadCount: quadArray.length / 4,
    triangleCount: (quadArray.length / 4) * 2,
    vertexPart: Int32Array.from(vertexPart),
  };
}

function normalize(v: Vec3): Vec3 {
  const length = len(v);
  return length > 1e-9 ? [v[0] / length, v[1] / length, v[2] / length] : [0, 1, 0];
}

/** The exact field gradient, including displacement, at a point. */
function exactGradient(prepared: Prepared[], additive: number[], p: Vec3): Vec3 {
  const h = 0.0025;
  const sample = (x: number, y: number, z: number) => {
    let value = 1e9;
    for (const index of additive) {
      if (index < 0) continue;
      const part = prepared[index];
      const box = shapeBounds(part.shape);
      // Cheap rejection: no primitive this far away can affect the surface gradient.
      if (x < box.min[0] - 0.2 || x > box.max[0] + 0.2 || y < box.min[1] - 0.2 || y > box.max[1] + 0.2 || z < box.min[2] - 0.2 || z > box.max[2] + 0.2) continue;
      value = Math.min(value, partDistance(part, x, y, z));
    }
    return value;
  };
  return [
    sample(p[0] + h, p[1], p[2]) - sample(p[0] - h, p[1], p[2]),
    sample(p[0], p[1] + h, p[2]) - sample(p[0], p[1] - h, p[2]),
    sample(p[0], p[1], p[2] + h) - sample(p[0], p[1], p[2] - h),
  ];
}

/** The additive part whose surface the vertex sits on. */
function nearestPart(prepared: Prepared[], additive: number[], p: Vec3): number {
  let best = 0;
  let bestDistance = Infinity;
  for (const index of additive) {
    if (index < 0) continue;
    const part = prepared[index];
    const box = shapeBounds(part.shape);
    if (p[0] < box.min[0] - 0.1 || p[0] > box.max[0] + 0.1 || p[1] < box.min[1] - 0.1 || p[1] > box.max[1] + 0.1 || p[2] < box.min[2] - 0.1 || p[2] > box.max[2] + 0.1) continue;
    // The signed distance, not its magnitude: the part whose interior the vertex belongs to
    // is the one that owns this stretch of surface. Absolute distance flips between every
    // overlapping primitive and paints the model in rainbow patches.
    const distance = shapeDistance(part.shape, p[0], p[1], p[2]);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

/** Recomputes exact normals for a finished surface, after any rescaling. */
export function surfaceNormals(surface: SculptSurface, parts: FieldPart[]): Float32Array {
  const prepared = parts.map(prepare);
  const additive = parts.map((part, index) => (part.subtract ? -1 : index));
  const out = new Float32Array(surface.positions.length);
  for (let at = 0; at < surface.positions.length; at += 3) {
    const p: Vec3 = [surface.positions[at], surface.positions[at + 1], surface.positions[at + 2]];
    const n = normalize(exactGradient(prepared, additive, p));
    out[at] = n[0]; out[at + 1] = n[1]; out[at + 2] = n[2];
  }
  return out;
}

export const TAU_CONST = TAU;

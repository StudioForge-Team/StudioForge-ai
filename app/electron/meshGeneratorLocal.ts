/**
 * Offline mesh generation: builds a real binary glTF (.glb) file on this computer,
 * with its own vertices, normals and triangle indices, so Roblox Studio's 3D
 * Importer turns it into MeshParts. No network, no account, no API key.
 *
 * This is procedural geometry chosen from the prompt, not a diffusion model: it
 * recognises a set of prop families and varies their silhouettes, materials and palette
 * with the prompt, so "a mossy stone shrine" gives a shrine-shaped asset rather than a
 * grey placeholder. The cloud engine is the one that produces arbitrary AI-textured
 * sculpture; this engine aims for a clean, stylised game prop built the way a modeller
 * would build one: rounded boxes with real fillets, revolved profiles instead of stacked
 * cylinders, closed arch rings, faceted rock, and dressed edges on every prop so nothing
 * reads as a bare primitive.
 */
import { meshTexturePng, meshTextureValue, surfaceFromText, TEXTURE_REPEAT, SURFACES, type MeshSurface, type MeshTextureKind } from "./meshTextures";

export type LocalMeshDetail = "Balanced" | "Game-ready" | "Detailed";

export type LocalMeshOptions = {
  prompt: string;
  detail: LocalMeshDetail;
};

export type LocalMeshResult = {
  glb: Buffer;
  parts: number;
  triangles: number;
  /** The prop family the prompt matched, for the app's own explanation. */
  family: string;
  /** Approximate placement observations for AI-generated scenes. */
  warnings?: string[];
  /** Bounding size in studs, after the model has been centred and stood on the ground. */
  size: { x: number; y: number; z: number };
};

type Vec3 = [number, number, number];
type Rgba = [number, number, number, number];

type Geometry = { positions: number[]; normals: number[]; indices: number[] };
type Part = {
  name: string;
  color: Rgba;
  geometry: Geometry;
  metallic?: number;
  roughness?: number;
  emissive?: Rgba;
  /** The detail texture this part's surface should carry, if any. */
  texture?: MeshTextureKind;
  /** Organic surfaces average their edge normals, so a creature reads as one sculpt. */
  smooth?: boolean;
};
type Placement = { pos?: Vec3; rot?: Vec3; scale?: Vec3 };

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* Deterministic randomness: the same prompt always rebuilds the same file. */
/* ------------------------------------------------------------------ */

function hashPrompt(prompt: string): number {
  let h = 2166136261;
  for (let i = 0; i < prompt.length; i += 1) {
    h ^= prompt.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed: number) {
  let a = seed || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const between = (rng: Rng, min: number, max: number) => min + rng() * (max - min);
const pick = <T,>(rng: Rng, values: T[]): T => values[Math.floor(rng() * values.length) % values.length];

/* ------------------------------------------------------------------ */
/* Primitive builders. Every face carries its own vertices so the shading */
/* stays crisp and low-poly, which is what a Roblox prop wants. */
/* ------------------------------------------------------------------ */

const crossV = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const subV = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dotV = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: Vec3): Vec3 => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
};

/**
 * Emits a face wound so its front points along `outward`, then stores that same
 * normal. Deriving the winding here means no primitive can end up inside-out,
 * which is what makes the imported MeshParts shade correctly in Studio.
 */
function quad(g: Geometry, a: Vec3, b: Vec3, c: Vec3, d: Vec3, outward: Vec3) {
  const front = crossV(subV(b, a), subV(c, a));
  const corners: Vec3[] = dotV(front, outward) < 0 ? [a, d, c, b] : [a, b, c, d];
  const raw = crossV(subV(corners[1], corners[0]), subV(corners[2], corners[0]));
  // Collapsed corners (sphere poles) have no area, so the outward hint supplies the normal.
  const n = Math.hypot(raw[0], raw[1], raw[2]) > 1e-9 ? unit(raw) : unit(outward);
  const base = g.positions.length / 3;
  for (const p of corners) {
    g.positions.push(p[0], p[1], p[2]);
    g.normals.push(n[0], n[1], n[2]);
  }
  g.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function tri(g: Geometry, a: Vec3, b: Vec3, c: Vec3, outward: Vec3) {
  const front = crossV(subV(b, a), subV(c, a));
  const corners: Vec3[] = dotV(front, outward) < 0 ? [a, c, b] : [a, b, c];
  const raw = crossV(subV(corners[1], corners[0]), subV(corners[2], corners[0]));
  const n = Math.hypot(raw[0], raw[1], raw[2]) > 1e-9 ? unit(raw) : unit(outward);
  const base = g.positions.length / 3;
  for (const p of corners) {
    g.positions.push(p[0], p[1], p[2]);
    g.normals.push(n[0], n[1], n[2]);
  }
  g.indices.push(base, base + 1, base + 2);
}

function emptyGeometry(): Geometry {
  return { positions: [], normals: [], indices: [] };
}

/** A box centred on the origin. */
function box(w: number, h: number, d: number): Geometry {
  const g = emptyGeometry();
  const x = w / 2;
  const y = h / 2;
  const z = d / 2;
  quad(g, [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z], [0, 0, 1]);
  quad(g, [x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z], [0, 0, -1]);
  quad(g, [x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z], [1, 0, 0]);
  quad(g, [-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z], [-1, 0, 0]);
  quad(g, [-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z], [0, 1, 0]);
  quad(g, [-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [0, -1, 0]);
  return g;
}

/** Extrudes a simple, AI-described XY outline into a closed solid along Z. */
function extrudedOutline(points: Array<[number, number]>, size: Vec3): Geometry {
  const cross2 = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const epsilon = 1e-8;
  const onSegment = (a: [number, number], b: [number, number], p: [number, number]) =>
    Math.abs(cross2(a, b, p)) <= epsilon && p[0] >= Math.min(a[0], b[0]) - epsilon && p[0] <= Math.max(a[0], b[0]) + epsilon && p[1] >= Math.min(a[1], b[1]) - epsilon && p[1] <= Math.max(a[1], b[1]) + epsilon;
  const intersects = (a: [number, number], b: [number, number], c: [number, number], d: [number, number]) => {
    const abC = cross2(a, b, c), abD = cross2(a, b, d), cdA = cross2(c, d, a), cdB = cross2(c, d, b);
    return ((abC > epsilon && abD < -epsilon) || (abC < -epsilon && abD > epsilon)) &&
      ((cdA > epsilon && cdB < -epsilon) || (cdA < -epsilon && cdB > epsilon)) ||
      onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
  };
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-5) throw new Error("Outline has a repeated point or zero-length edge.");
    if (Math.abs(cross2(points[(i + points.length - 1) % points.length], a, b)) < epsilon) throw new Error("Outline has three collinear consecutive points.");
    for (let j = i + 1; j < points.length; j += 1) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      if (intersects(a, b, points[j], points[(j + 1) % points.length])) throw new Error("Outline edges must not cross or touch.");
    }
  }
  const area = points.reduce((sum, a, i) => {
    const b = points[(i + 1) % points.length];
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0);
  if (Math.abs(area) < epsilon) throw new Error("Outline must enclose an area.");
  const outline = area > 0 ? points : [...points].reverse();
  const remaining = outline.map((_, index) => index);
  const faces: Array<[number, number, number]> = [];
  while (remaining.length > 3) {
    let clipped = false;
    for (let i = 0; i < remaining.length; i += 1) {
      const a = remaining[(i + remaining.length - 1) % remaining.length], b = remaining[i], c = remaining[(i + 1) % remaining.length];
      if (cross2(outline[a], outline[b], outline[c]) <= epsilon) continue;
      const contains = remaining.some((index) => index !== a && index !== b && index !== c &&
        cross2(outline[a], outline[b], outline[index]) >= -epsilon && cross2(outline[b], outline[c], outline[index]) >= -epsilon && cross2(outline[c], outline[a], outline[index]) >= -epsilon);
      if (contains) continue;
      faces.push([a, b, c]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error("Outline cannot be triangulated; use a simpler outline.");
  }
  if (cross2(outline[remaining[0]], outline[remaining[1]], outline[remaining[2]]) <= epsilon) throw new Error("Outline has a degenerate face.");
  faces.push([remaining[0], remaining[1], remaining[2]]);
  const g = emptyGeometry();
  const point = (i: number, z: number): Vec3 => [outline[i][0] * size[0], outline[i][1] * size[1], z * size[2]];
  for (const [a, b, c] of faces) {
    tri(g, point(a, 0.5), point(b, 0.5), point(c, 0.5), [0, 0, 1]);
    tri(g, point(a, -0.5), point(b, -0.5), point(c, -0.5), [0, 0, -1]);
  }
  for (let i = 0; i < outline.length; i += 1) {
    const j = (i + 1) % outline.length;
    const dx = (outline[j][0] - outline[i][0]) * size[0], dy = (outline[j][1] - outline[i][1]) * size[1];
    quad(g, point(i, -0.5), point(j, -0.5), point(j, 0.5), point(i, 0.5), [dy, -dx, 0]);
  }
  return g;
}

/** A box whose top is inset: roofs, tapered blades, crate lids. */
function frustum(w: number, h: number, d: number, topScale = 0.5, topShiftX = 0, topShiftZ = 0, topScaleZ = topScale): Geometry {
  const g = emptyGeometry();
  const bx = w / 2;
  const bz = d / 2;
  const tx = (w * topScale) / 2;
  const tz = (d * topScaleZ) / 2;
  const y = h / 2;
  const bottom: Vec3[] = [[-bx, -y, bz], [bx, -y, bz], [bx, -y, -bz], [-bx, -y, -bz]];
  const top: Vec3[] = [
    [topShiftX - tx, y, topShiftZ + tz],
    [topShiftX + tx, y, topShiftZ + tz],
    [topShiftX + tx, y, topShiftZ - tz],
    [topShiftX - tx, y, topShiftZ - tz],
  ];

  for (let i = 0; i < 4; i += 1) {
    const j = (i + 1) % 4;
    const outward: Vec3 = [(bottom[i][0] + bottom[j][0]) / 2, 0, (bottom[i][2] + bottom[j][2]) / 2];
    quad(g, bottom[i], bottom[j], top[j], top[i], outward);
  }
  quad(g, top[0], top[1], top[2], top[3], [0, 1, 0]);
  quad(g, bottom[3], bottom[2], bottom[1], bottom[0], [0, -1, 0]);
  return g;
}

/**
 * A cylinder (or cone, with topRadius 0) standing on its own centre, with shared side
 * vertices and smooth normals so curved props read as curved instead of faceted.
 */
function cylinder(radius: number, height: number, segments: number, topRadius = radius): Geometry {
  const g = emptyGeometry();
  const seg = Math.max(3, Math.round(segments));
  const y = height / 2;
  const slope = (radius - topRadius) / (height || 1);
  const base = g.positions.length / 3;
  for (let i = 0; i <= seg; i += 1) {
    const a = (i / seg) * TAU;
    const n = unit([Math.cos(a), slope, Math.sin(a)]);
    g.positions.push(Math.cos(a) * radius, -y, Math.sin(a) * radius);
    g.normals.push(n[0], n[1], n[2]);
    g.positions.push(Math.cos(a) * topRadius, y, Math.sin(a) * topRadius);
    g.normals.push(n[0], n[1], n[2]);
  }
  for (let i = 0; i < seg; i += 1) {
    const a = base + i * 2;
    // A cone's collapsed top ring has no second side triangle.
    if (topRadius > 1e-5) g.indices.push(a, a + 1, a + 3);
    g.indices.push(a, a + 3, a + 2);
  }
  // Caps are separate fans: a cap must stay flat against the side's smooth normals.
  const centreTop = g.positions.length / 3;
  g.positions.push(0, y, 0);
  g.normals.push(0, 1, 0);
  const topRing = g.positions.length / 3;
  for (let i = 0; i <= seg; i += 1) {
    const a = (i / seg) * TAU;
    g.positions.push(Math.cos(a) * topRadius, y, Math.sin(a) * topRadius);
    g.normals.push(0, 1, 0);
  }
  if (topRadius > 1e-5) {
    for (let i = 0; i < seg; i += 1) g.indices.push(centreTop, topRing + i + 1, topRing + i);
  }
  const centreBottom = g.positions.length / 3;
  g.positions.push(0, -y, 0);
  g.normals.push(0, -1, 0);
  const bottomRing = g.positions.length / 3;
  for (let i = 0; i <= seg; i += 1) {
    const a = (i / seg) * TAU;
    g.positions.push(Math.cos(a) * radius, -y, Math.sin(a) * radius);
    g.normals.push(0, -1, 0);
  }
  for (let i = 0; i < seg; i += 1) g.indices.push(centreBottom, bottomRing + i, bottomRing + i + 1);
  return g;
}

/** Deterministic value noise, used to break up perfectly smooth organic surfaces. */
function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise3(x: number, y: number, z: number, seed = 1): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf), sz = zf * zf * (3 - 2 * zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = lerp(c(0, 0, 0), c(1, 0, 0), sx);
  const x10 = lerp(c(0, 1, 0), c(1, 1, 0), sx);
  const x01 = lerp(c(0, 0, 1), c(1, 0, 1), sx);
  const x11 = lerp(c(0, 1, 1), c(1, 1, 1), sx);
  const y0 = lerp(x00, x10, sy);
  const y1 = lerp(x01, x11, sy);
  return lerp(y0, y1, sz);
}

/** A lat-long sphere with shared vertices, smooth normals and optional surface noise. */
function sphere(radius: number, segments: number, rings: number, options: { noise?: number; seed?: number } = {}): Geometry {
  const g = emptyGeometry();
  const seg = Math.max(6, Math.round(segments));
  const rows = Math.max(4, Math.round(rings));
  const seed = options.seed ?? 1;
  const amount = options.noise ?? 0;
  for (let r = 0; r <= rows; r += 1) {
    const v = (r / rows) * Math.PI;
    for (let s = 0; s <= seg; s += 1) {
      const u = (s / seg) * TAU;
      const dir: Vec3 = [Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u)];
      // Two octaves: broad dents plus a finer grain, both centred on the original radius.
      const broad = noise3(dir[0] * 1.7 + 9, dir[1] * 1.7 + 4, dir[2] * 1.7 + 7, seed) - 0.5;
      const fine = noise3(dir[0] * 5.3, dir[1] * 5.3, dir[2] * 5.3, seed + 31) - 0.5;
      const rr = radius * (1 + amount * (broad * 1.6 + fine * 0.6));
      g.positions.push(dir[0] * rr, dir[1] * rr, dir[2] * rr);
      // The radial normal keeps the blob smooth even after displacement; it is a shading normal.
      g.normals.push(dir[0], dir[1], dir[2]);
    }
  }
  for (let r = 0; r < rows; r += 1) {
    for (let s = 0; s < seg; s += 1) {
      const a = r * (seg + 1) + s;
      const b = a + 1;
      const c = (r + 1) * (seg + 1) + s + 1;
      const d = c - 1;
      if (r !== 0) g.indices.push(a, b, c);
      if (r !== rows - 1) g.indices.push(a, c, d);
    }
  }
  return g;
}

/**
 * Emits a quad whose corners carry their own normals. Fillets need this: a rounded edge
 * shades as one continuous curve even though its surface is only a few flat quads.
 */
function quadN(g: Geometry, a: Vec3, b: Vec3, c: Vec3, d: Vec3, na: Vec3, nb: Vec3, nc: Vec3, nd: Vec3, outward: Vec3) {
  const first = crossV(subV(b, a), subV(c, a));
  const second = crossV(subV(c, a), subV(d, a));
  const front = Math.hypot(...first) > 1e-10 ? first : second;
  const flip = dotV(front, outward) < 0;
  const points = flip ? [a, d, c, b] : [a, b, c, d];
  const normals = flip ? [na, nd, nc, nb] : [na, nb, nc, nd];
  const base = g.positions.length / 3;
  for (let i = 0; i < 4; i += 1) {
    g.positions.push(points[i][0], points[i][1], points[i][2]);
    const n = unit(normals[i]);
    g.normals.push(n[0], n[1], n[2]);
  }
  // The pole of each spherical corner collapses one triangle; omit it.
  if (Math.hypot(...crossV(subV(points[1], points[0]), subV(points[2], points[0]))) > 1e-10) g.indices.push(base, base + 1, base + 2);
  if (Math.hypot(...crossV(subV(points[2], points[0]), subV(points[3], points[0]))) > 1e-10) g.indices.push(base, base + 2, base + 3);
}

/**
 * A box with real fillets. The six flat faces keep their own normal, while twelve quarter
 * cylinders and eight corner patches carry interpolated normals, so every edge of a
 * hard-surface prop catches one continuous highlight instead of a faceted chamfer.
 * This is the single detail that makes generated props stop looking like untextured cubes.
 */
function roundedBox(w: number, h: number, d: number, radius = 0.12, segments = 1): Geometry {
  const g = emptyGeometry();
  const half: Vec3 = [w / 2, h / 2, d / 2];
  const r = Math.max(0.004, Math.min(radius, Math.min(w, h, d) * 0.48));
  const seg = Math.max(1, Math.round(segments));
  const inner: Vec3 = [half[0] - r, half[1] - r, half[2] - r];
  const axisVec = (axis: number, value: number): Vec3 => {
    const v: Vec3 = [0, 0, 0];
    v[axis] = value;
    return v;
  };
  // Six flat faces, inset by the fillet radius.
  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const sign of [-1, 1]) {
      const normal = axisVec(axis, sign);
      const corners: Vec3[] = [];
      for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const p: Vec3 = [0, 0, 0];
        p[axis] = sign * half[axis];
        p[u] = su * inner[u];
        p[v] = sv * inner[v];
        corners.push(p);
      }
      quadN(g, corners[0], corners[1], corners[2], corners[3], normal, normal, normal, normal, normal);
    }
  }
  // Twelve rounded edges: quarter cylinders running along each inner edge.
  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        const pointAt = (angle: number, along: number): Vec3 => {
          const p: Vec3 = [0, 0, 0];
          p[axis] = along;
          p[u] = su * inner[u] + Math.cos(angle) * su * r;
          p[v] = sv * inner[v] + Math.sin(angle) * sv * r;
          return p;
        };
        const normalAt = (angle: number): Vec3 => {
          const n: Vec3 = [0, 0, 0];
          n[u] = Math.cos(angle) * su;
          n[v] = Math.sin(angle) * sv;
          return n;
        };
        for (let i = 0; i < seg; i += 1) {
          const t0 = (i / seg) * (Math.PI / 2);
          const t1 = ((i + 1) / seg) * (Math.PI / 2);
          quadN(
            g,
            pointAt(t0, -inner[axis]), pointAt(t0, inner[axis]), pointAt(t1, inner[axis]), pointAt(t1, -inner[axis]),
            normalAt(t0), normalAt(t0), normalAt(t1), normalAt(t1),
            normalAt((t0 + t1) / 2),
          );
        }
      }
    }
  }
  // Eight corner patches: spherical octants centred on the inner box corners.
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const centre: Vec3 = [sx * inner[0], sy * inner[1], sz * inner[2]];
        const dirAt = (t1: number, t2: number): Vec3 => [
          sx * Math.cos(t1) * Math.cos(t2),
          sy * Math.sin(t1) * Math.cos(t2),
          sz * Math.sin(t2),
        ];
        const pointAt = (t1: number, t2: number): Vec3 => {
          const dir = dirAt(t1, t2);
          return [centre[0] + dir[0] * r, centre[1] + dir[1] * r, centre[2] + dir[2] * r];
        };
        for (let i = 0; i < seg; i += 1) {
          for (let j = 0; j < seg; j += 1) {
            const a0 = (i / seg) * (Math.PI / 2);
            const a1 = ((i + 1) / seg) * (Math.PI / 2);
            const b0 = (j / seg) * (Math.PI / 2);
            const b1 = ((j + 1) / seg) * (Math.PI / 2);
            quadN(
              g,
              pointAt(a0, b0), pointAt(a1, b0), pointAt(a1, b1), pointAt(a0, b1),
              dirAt(a0, b0), dirAt(a1, b0), dirAt(a1, b1), dirAt(a0, b1),
              dirAt((a0 + a1) / 2, (b0 + b1) / 2),
            );
          }
        }
      }
    }
  }
  return g;
}

/** A box with real rounded edges, the shape most manufactured props are built from. */
function bevelBox(w: number, h: number, d: number, bevel = 0.12, segments = 1): Geometry {
  return roundedBox(w, h, d, bevel, segments);
}

/** Concatenates geometries so one material can cover many pieces (planks, coursing, rails). */
function merge(...items: Geometry[]): Geometry {
  const g = emptyGeometry();
  for (const item of items) {
    const offset = g.positions.length / 3;
    for (const value of item.positions) g.positions.push(value);
    for (const value of item.normals) g.normals.push(value);
    for (const index of item.indices) g.indices.push(index + offset);
  }
  return g;
}

/**
 * A gabled roof with real thickness, eaves that overhang the walls and a ridge beam.
 * Two slanted slabs replace the pyramid that made every house look like a tent.
 */
function gableRoof(w: number, d: number, rise: number, overhang = 0.5, thickness = 0.28): Geometry {
  const halfW = w / 2 + overhang;
  const halfD = d / 2 + overhang;
  const slope = Math.hypot(halfW, rise);
  const angle = Math.atan2(rise, halfW);
  const slab = bevelBox(slope, thickness, halfD * 2, thickness * 0.5, 2);
  const left = place(slab, { pos: [-halfW / 2, rise / 2, 0], rot: [0, 0, angle] });
  const right = place(slab, { pos: [halfW / 2, rise / 2, 0], rot: [0, 0, -angle] });
  const ridge = bevelBox(thickness * 1.5, thickness * 1.2, halfD * 2 + 0.05, thickness * 0.6, 2);
  return merge(left, right, place(ridge, { pos: [0, rise + thickness * 0.35, 0] }));
}

/**
 * A semicircular arch band with real thickness, built as one continuous ring of voussoirs.
 * A row of separate blocks leaves gaps; this keeps the curve closed and still shows joints.
 */
function archBand(radius: number, thickness: number, depth: number, segments: number): Geometry {
  const g = emptyGeometry();
  const seg = Math.max(5, Math.round(segments));
  const inner = radius - thickness / 2;
  const outer = radius + thickness / 2;
  // Voussoirs alternate depth a little, which reads as joints without opening a gap.
  const depthAt = (i: number) => (i % 2 === 0 ? depth : depth * 0.9);
  const point = (i: number, r: number, side: number): Vec3 => {
    const theta = (Math.PI * i) / seg;
    return [Math.cos(theta) * r, Math.sin(theta) * r, (side * depthAt(i)) / 2];
  };
  const radial = (i: number, sign: number): Vec3 => {
    const theta = (Math.PI * i) / seg;
    return [Math.cos(theta) * sign, Math.sin(theta) * sign, 0];
  };
  for (let i = 0; i < seg; i += 1) {
    quad(g, point(i, outer, 1), point(i, outer, -1), point(i + 1, outer, -1), point(i + 1, outer, 1), radial(i, 1));
    quad(g, point(i, inner, -1), point(i, inner, 1), point(i + 1, inner, 1), point(i + 1, inner, -1), radial(i, -1));
    for (const side of [-1, 1]) {
      quad(g, point(i, outer, side), point(i, inner, side), point(i + 1, inner, side), point(i + 1, outer, side), [0, 0, side]);
    }
  }
  // The springing faces are flat on top of the pillars.
  quad(g, point(0, outer, 1), point(0, outer, -1), point(0, inner, -1), point(0, inner, 1), [0, -1, 0]);
  quad(g, point(seg, inner, 1), point(seg, inner, -1), point(seg, outer, -1), point(seg, outer, 1), [0, -1, 0]);
  return g;
}

/** A hipped roof: four slopes meeting at a real ridge, with a fascia beam under the eaves. */
function hipRoof(w: number, d: number, rise: number, overhang = 0.5, thickness = 0.26): Geometry {
  const halfW = w / 2 + overhang;
  const halfD = d / 2 + overhang;
  // A hip roof ends in a ridge along X, not a point: that is what stops it reading as a tent.
  // Keep the ridge narrow, or the roof reads as a flat-topped table rather than a pitched roof.
  const ridgeX = Math.max(0.34, halfW * 0.44);
  const ridgeZ = Math.max(0.2, halfD * 0.1);
  const scaleX = ridgeX / (halfW * 2);
  const scaleZ = ridgeZ / (halfD * 2);
  const roof = place(frustum(halfW * 2, rise, halfD * 2, scaleX, 0, 0, scaleZ), { pos: [0, rise / 2, 0] });
  const under = place(frustum(halfW * 2 - thickness * 1.6, rise - thickness, halfD * 2 - thickness * 1.6, scaleX, 0, 0, scaleZ), { pos: [0, rise / 2 - thickness * 0.85, 0] });
  const fascia = merge(
    place(bevelBox(halfW * 2, thickness, thickness, thickness * 0.4), { pos: [0, 0, halfD] }),
    place(bevelBox(halfW * 2, thickness, thickness, thickness * 0.4), { pos: [0, 0, -halfD] }),
    place(bevelBox(thickness, thickness, halfD * 2, thickness * 0.4), { pos: [halfW, 0, 0] }),
    place(bevelBox(thickness, thickness, halfD * 2, thickness * 0.4), { pos: [-halfW, 0, 0] }),
  );
  const ridge = bevelBox(ridgeX + 0.16, thickness * 1.15, ridgeZ + 0.16, thickness * 0.3);
  return merge(roof, under, fascia, place(ridge, { pos: [0, rise + thickness * 0.55, 0] }));
}

/**
 * Revolves a (radius, height) profile around the Y axis. Barrels, well walls, mushroom
 * caps and columns get a genuinely curved silhouette instead of a stack of cylinders,
 * and the profile tangent gives each vertex its normal so the curve shades smoothly.
 */
function lathe(profile: Array<[number, number]>, segments: number, options: { caps?: boolean; outward?: boolean; removeDegenerate?: boolean } = {}): Geometry {
  const g = emptyGeometry();
  const seg = Math.max(3, Math.round(segments));
  const rows = profile.length;
  for (let j = 0; j < rows; j += 1) {
    const [r, y] = profile[j];
    const before = profile[Math.max(0, j - 1)];
    const after = profile[Math.min(rows - 1, j + 1)];
    const dr = after[0] - before[0];
    const dy = after[1] - before[1];
    const len = Math.hypot(dr, dy) || 1;
    // The outward normal of a profile tangent (dr, dy) is (dy, -dr).
    const nr = dy / len;
    const ny = -dr / len;
    for (let i = 0; i <= seg; i += 1) {
      const a = (i / seg) * TAU;
      g.positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      g.normals.push(Math.cos(a) * nr, ny, Math.sin(a) * nr);
    }
  }
  for (let j = 0; j < rows - 1; j += 1) {
    for (let i = 0; i < seg; i += 1) {
      const a = j * (seg + 1) + i;
      const b = a + 1;
      const c = (j + 1) * (seg + 1) + i + 1;
      const d = c - 1;
      // A pointed profile collapses one triangle at its tip. Do not emit that face.
      if (!options.removeDegenerate || profile[j][0] > 1e-12) {
        if (options.outward) g.indices.push(a, c, b);
        else g.indices.push(a, b, c);
      }
      if (!options.removeDegenerate || profile[j + 1][0] > 1e-12) {
        if (options.outward) g.indices.push(a, d, c);
        else g.indices.push(a, c, d);
      }
    }
  }
  if (options.caps !== false) {
    for (const [index, up] of [[0, -1], [rows - 1, 1]] as const) {
      const [r, y] = profile[index];
      if (r < 1e-4) continue;
      const centre = g.positions.length / 3;
      g.positions.push(0, y, 0);
      g.normals.push(0, up, 0);
      const ring = g.positions.length / 3;
      for (let i = 0; i <= seg; i += 1) {
        const a = (i / seg) * TAU;
        g.positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
        g.normals.push(0, up, 0);
      }
      for (let i = 0; i < seg; i += 1) {
        if (up > 0) g.indices.push(centre, ring + i + 1, ring + i);
        else g.indices.push(centre, ring + i, ring + i + 1);
      }
    }
  }
  return g;
}

/**
 * Pushes vertices out along the radius by value noise. The offset depends only on position,
 * so co-located corners move together and the mesh stays closed even though every primitive
 * emits its own vertices per face.
 */
function roughen(geometry: Geometry, amount: number, frequency: number, seed: number): Geometry {
  const positions: number[] = [];
  for (let i = 0; i < geometry.positions.length; i += 3) {
    const x = geometry.positions[i];
    const y = geometry.positions[i + 1];
    const z = geometry.positions[i + 2];
    const broad = noise3(x * frequency + seed, y * frequency, z * frequency, seed) - 0.5;
    const fine = noise3(x * frequency * 2.7, y * frequency * 2.7, z * frequency * 2.7, seed + 17) - 0.5;
    const scale = 1 + amount * (broad * 1.7 + fine * 0.7);
    positions.push(x * scale, y * scale, z * scale);
  }
  return { positions, normals: [...geometry.normals], indices: [...geometry.indices] };
}

/**
 * Rebuilds a geometry with one flat normal per triangle. Displaced spheres shaded this way
 * read as chipped rock and bark rather than as smooth soap bubbles.
 */
function facet(geometry: Geometry): Geometry {
  const g = emptyGeometry();
  const { positions, indices } = geometry;
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const a: Vec3 = [positions[ia], positions[ia + 1], positions[ia + 2]];
    const b: Vec3 = [positions[ib], positions[ib + 1], positions[ib + 2]];
    const c: Vec3 = [positions[ic], positions[ic + 1], positions[ic + 2]];
    const n = crossV(subV(b, a), subV(c, a));
    if (Math.hypot(n[0], n[1], n[2]) < 1e-9) continue;
    const flat = unit(n);
    const base = g.positions.length / 3;
    g.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let k = 0; k < 3; k += 1) g.normals.push(flat[0], flat[1], flat[2]);
    g.indices.push(base, base + 1, base + 2);
  }
  return g;
}

/**
 * How much hand-worked relief each surface gets. Stone and bark are pushed far enough to read as
 * carved and are then shaded flat, which is what stops them looking like smooth plastic blobs;
 * cloth and metal only get a whisper, because their detail lives in the texture.
 */
const SCULPT: Record<Exclude<MeshSurface, "smooth">, { amount: number; frequency: number; faceted: boolean }> = {
  rock: { amount: 0.06, frequency: 2.1, faceted: true },
  bark: { amount: 0.045, frequency: 3.4, faceted: true },
  foliage: { amount: 0.075, frequency: 4.4, faceted: true },
  wood: { amount: 0.014, frequency: 5, faceted: false },
  fabric: { amount: 0.009, frequency: 12, faceted: false },
  metal: { amount: 0.003, frequency: 9, faceted: false },
};

/** Carves surface relief into a part while keeping it closed: every shared position moves together. */
function sculpt(geometry: Geometry, surface: MeshSurface, seed: number): Geometry {
  if (surface === "smooth") return geometry;
  const plan = SCULPT[surface];
  const rough = roughen(geometry, plan.amount, plan.frequency, seed);
  return plan.faceted ? facet(rough) : rough;
}

/** Scales, rotates (XYZ) and moves a finished geometry into place. */
function place(geometry: Geometry, { pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1] }: Placement): Geometry {
  const [sx, sy, sz] = scale;
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx), sxr = Math.sin(rx);
  const cy = Math.cos(ry), syr = Math.sin(ry);
  const cz = Math.cos(rz), szr = Math.sin(rz);
  const rotate = (v: Vec3): Vec3 => {
    let [x, y, z] = [v[0] * sx, v[1] * sy, v[2] * sz];
    // X, then Y, then Z.
    [y, z] = [y * cx - z * sxr, y * sxr + z * cx];
    [x, z] = [x * cy + z * syr, -x * syr + z * cy];
    [x, y] = [x * cz - y * szr, x * szr + y * cz];
    return [x, y, z];
  };
  const positions: number[] = [];
  const normals: number[] = [];
  for (let i = 0; i < geometry.positions.length; i += 3) {
    const p = rotate([geometry.positions[i], geometry.positions[i + 1], geometry.positions[i + 2]]);
    positions.push(p[0] + pos[0], p[1] + pos[1], p[2] + pos[2]);
    // Normals transform with the inverse transpose: compensate for the position scale
    // before applying the same rotation, including non-uniformly scaled spheres.
    const n = rotate([geometry.normals[i] / (sx * sx), geometry.normals[i + 1] / (sy * sy), geometry.normals[i + 2] / (sz * sz)]);
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    normals.push(n[0] / len, n[1] / len, n[2] / len);
  }
  return { positions, normals, indices: [...geometry.indices] };
}

/* ------------------------------------------------------------------ */
/* Prop families. */
/* ------------------------------------------------------------------ */

const WOOD: Rgba = [0.43, 0.29, 0.17, 1];
const WARM_WOOD: Rgba = [0.55, 0.34, 0.19, 1];
const DARK_WOOD: Rgba = [0.26, 0.16, 0.1, 1];
const LEAF: Rgba = [0.22, 0.52, 0.23, 1];
const DEEP_LEAF: Rgba = [0.12, 0.34, 0.18, 1];
const PINE: Rgba = [0.13, 0.38, 0.23, 1];
const STONE: Rgba = [0.53, 0.54, 0.56, 1];
const DARK_STONE: Rgba = [0.33, 0.34, 0.37, 1];
const MOSS: Rgba = [0.35, 0.47, 0.22, 1];
const METAL: Rgba = [0.61, 0.64, 0.69, 1];
const DARK_METAL: Rgba = [0.3, 0.33, 0.38, 1];
const GOLD: Rgba = [0.84, 0.68, 0.26, 1];
const RED: Rgba = [0.74, 0.22, 0.18, 1];
const ORANGE: Rgba = [0.86, 0.46, 0.15, 1];
const CREAM: Rgba = [0.92, 0.88, 0.76, 1];
const FLAME: Rgba = [1, 0.62, 0.16, 1];
const GLASS: Rgba = [0.55, 0.77, 0.86, 1];
const WHITE: Rgba = [0.95, 0.95, 0.93, 1];
const CYAN: Rgba = [0.35, 0.82, 1, 1];

const shade = (color: Rgba, factor: number): Rgba => [
  Math.max(0, Math.min(1, color[0] * factor)),
  Math.max(0, Math.min(1, color[1] * factor)),
  Math.max(0, Math.min(1, color[2] * factor)),
  1,
];

const mix = (a: Rgba, b: Rgba, t: number): Rgba => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];

type Finish = { metallic?: number; roughness?: number; emissive?: boolean };

const part = (name: string, geometry: Geometry, color: Rgba, finish: Finish = {}): Part => ({
  name,
  geometry,
  color,
  metallic: finish.metallic,
  roughness: finish.roughness,
  ...(finish.emissive ? { emissive: [color[0], color[1], color[2], 1] as Rgba } : {}),
});

const WOOD_FINISH: Finish = { metallic: 0.01, roughness: 0.86 };
const STONE_FINISH: Finish = { metallic: 0.01, roughness: 0.94 };
const METAL_FINISH: Finish = { metallic: 0.78, roughness: 0.34 };
const DARK_METAL_FINISH: Finish = { metallic: 0.6, roughness: 0.52 };
const GLOW_FINISH: Finish = { metallic: 0.05, roughness: 0.35, emissive: true };
const GLASS_FINISH: Finish = { metallic: 0.15, roughness: 0.12 };

/* ------------------------------------------------------------------ */
/* Reading the prompt: palette, mood and the model family. */
/* ------------------------------------------------------------------ */

type Look = {
  accent?: Rgba;
  glow?: Rgba;
  metal?: Rgba;
  wood: Rgba;
  stone: Rgba;
  moss: Rgba;
  leaf: Rgba;
  mossy: boolean;
  weathered: boolean;
  glowing: boolean;
  snowy: boolean;
};

const COLOR_WORDS: Array<[RegExp, Rgba]> = [
  [/\b(red|crimson|scarlet|ruby)\b/, [0.78, 0.2, 0.17, 1]],
  [/\b(orange|amber|tangerine)\b/, [0.9, 0.47, 0.13, 1]],
  [/\b(yellow|mustard|lemon)\b/, [0.92, 0.79, 0.22, 1]],
  [/\b(gold|golden)\b/, GOLD],
  [/\b(green|emerald|lime)\b/, [0.28, 0.62, 0.28, 1]],
  [/\b(teal|turquoise|aqua)\b/, [0.16, 0.62, 0.6, 1]],
  [/\b(cyan|sky blue|ice blue)\b/, CYAN],
  [/\b(blue|azure|navy|cobalt)\b/, [0.2, 0.42, 0.82, 1]],
  [/\b(purple|violet|magenta|plum)\b/, [0.52, 0.28, 0.7, 1]],
  [/\b(pink|rose|blush)\b/, [0.9, 0.5, 0.62, 1]],
  [/\b(white|ivory|bone|snow)\b/, WHITE],
  [/\b(black|obsidian|charcoal)\b/, [0.12, 0.12, 0.14, 1]],
  [/\b(grey|gray|silver|chrome)\b/, [0.72, 0.74, 0.78, 1]],
  [/\b(brown|tan|walnut|mahogany|cedar|oak)\b/, WARM_WOOD],
  [/\b(copper|bronze)\b/, [0.72, 0.43, 0.23, 1]],
  [/\b(rust|rusty)\b/, [0.55, 0.28, 0.14, 1]],
];

function lookFromPrompt(prompt: string): Look {
  const text = prompt.toLowerCase();
  const found: Array<{ at: number; color: Rgba }> = [];
  for (const [pattern, color] of COLOR_WORDS) {
    const match = pattern.exec(text);
    if (match) found.push({ at: match.index, color });
  }
  found.sort((a, b) => a.at - b.at);
  const mossy = /\b(mossy|moss|overgrown|ancient|forest)\b/.test(text);
  const weathered = /\b(rusty|weathered|worn|battle-worn|battered|old|ruined|cracked)\b/.test(text);
  const glowing = /\b(glowing|glow|neon|emissive|luminous|magical|enchanted|sci-?fi|hazard)\b/.test(text);
  const snowy = /\b(snowy|snow|winter|frost|icy)\b/.test(text);
  const metalWord = /\b(gold|golden|brass|bronze|copper|silver|steel|iron|chrome|metallic|titanium|gunmetal)\b/.test(text);
  const accent = found[0]?.color;
  const second = found[1]?.color;
  // Only a metal word may pick the metal colour. "oak handle and a steel head" used to take
  // the first colour (oak) and paint the whole blade brown.
  const METAL_COLORS: Array<[RegExp, Rgba]> = [
    [/\b(gold|golden|brass)\b/, GOLD],
    [/\b(silver|chrome|steel)\b/, [0.72, 0.74, 0.78, 1]],
    [/\b(iron|gunmetal)\b/, [0.43, 0.45, 0.49, 1]],
    [/\b(copper|bronze)\b/, [0.72, 0.43, 0.23, 1]],
    [/\b(titanium)\b/, [0.6, 0.62, 0.66, 1]],
  ];
  const metalAt = METAL_COLORS
    .map(([pattern, color]) => ({ at: pattern.exec(text)?.index ?? -1, color }))
    .filter((entry) => entry.at >= 0)
    .sort((a, b) => a.at - b.at)[0]?.color;
  return {
    accent,
    glow: second ?? (glowing ? (accent ? mix(accent, WHITE, 0.35) : CYAN) : undefined),
    metal: metalAt ?? (metalWord ? METAL : undefined),
    wood: /\b(cedar|warm wood|oak|mahogany|walnut|wooden)\b/.test(text) ? WARM_WOOD : /\b(dark wood|ebony)\b/.test(text) ? DARK_WOOD : WOOD,
    stone: mossy ? mix(STONE, MOSS, 0.3) : snowy ? mix(STONE, WHITE, 0.45) : STONE,
    moss: mossy ? MOSS : shade(MOSS, 0.9),
    leaf: accent && !/red|orange|yellow|gold|brown|copper|rust/.test(text) ? accent : LEAF,
    mossy,
    weathered,
    glowing,
    snowy,
  };
}

/** A tapered cylinder that reaches exactly from a to b, for limbs, branches and handles. */
function limb(a: Vec3, b: Vec3, radius: number, segments: number, topRadius = radius): Geometry {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  return along(a, b, cylinder(radius, Math.max(0.01, length), segments, topRadius));
}

/** Place a Y-axis geometry between two points, so branches and limbs follow a real direction. */
function along(a: Vec3, b: Vec3, geometry: Geometry): Geometry {
  const axis = unit(subV(b, a));
  const ref: Vec3 = Math.abs(axis[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
  const right = unit(crossV(ref, axis));
  // right × axis = forward: a right-handed basis preserves face winding.
  const forward = unit(crossV(right, axis));
  const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const positions: number[] = [];
  const normals: number[] = [];
  for (let i = 0; i < geometry.positions.length; i += 3) {
    const x = geometry.positions[i];
    const y = geometry.positions[i + 1];
    const z = geometry.positions[i + 2];
    positions.push(
      mid[0] + right[0] * x + axis[0] * y + forward[0] * z,
      mid[1] + right[1] * x + axis[1] * y + forward[1] * z,
      mid[2] + right[2] * x + axis[2] * y + forward[2] * z,
    );
    const nx = geometry.normals[i];
    const ny = geometry.normals[i + 1];
    const nz = geometry.normals[i + 2];
    const n = unit([
      right[0] * nx + axis[0] * ny + forward[0] * nz,
      right[1] * nx + axis[1] * ny + forward[1] * nz,
      right[2] * nx + axis[2] * ny + forward[2] * nz,
    ]);
    normals.push(n[0], n[1], n[2]);
  }
  return { positions, normals, indices: [...geometry.indices] };
}

/** A torus standing around the Y axis: handles, rings and floating ornament. */
function torus(major: number, minor: number, segments: number, rings: number): Geometry {
  const g = emptyGeometry();
  const seg = Math.max(8, Math.round(segments));
  const rows = Math.max(6, Math.round(rings));
  for (let i = 0; i <= seg; i += 1) {
    const u = (i / seg) * TAU;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j <= rows; j += 1) {
      const v = (j / rows) * TAU;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const x = (major + minor * cv) * cu;
      const y = minor * sv;
      const z = (major + minor * cv) * su;
      g.positions.push(x, y, z);
      const n = unit([cv * cu, sv, cv * su]);
      g.normals.push(n[0], n[1], n[2]);
    }
  }
  for (let i = 0; i < seg; i += 1) {
    for (let j = 0; j < rows; j += 1) {
      const a = i * (rows + 1) + j;
      const b = a + rows + 1;
      g.indices.push(a, b + 1, b, a, a + 1, b + 1);
    }
  }
  return g;
}

type Recipe = (rng: Rng, q: Quality, look: Look) => Part[];
type Quality = { segments: number; rings: number; extra: number };

/* ------------------------------------------------------------------ */
/* Prop families. Each one is assembled from readable parts, then the */
/* renderer writes one primitive per part with its own material. */
/* ------------------------------------------------------------------ */

const tree: Recipe = (rng, q, look) => {
  const trunkH = between(rng, 4.6, 6.2);
  const flare = between(rng, 0.92, 1.16);
  const parts: Part[] = [
    // A trunk that flares into the ground and tapers as it climbs, instead of a straight pipe.
    part("Trunk", place(lathe([
      [flare, 0], [flare * 0.78, 0.35], [flare * 0.62, 1.1], [flare * 0.57, trunkH * 0.45], [flare * 0.5, trunkH * 0.78], [flare * 0.42, trunkH],
    ], q.segments + 4), { pos: [0, 0, 0] }), shade(look.wood, look.weathered ? 0.8 : 1), WOOD_FINISH),
  ];
  // Buttress roots spread from the flare, so the tree grips the ground instead of standing on it.
  const roots = 5;
  for (let i = 0; i < roots; i += 1) {
    const a = (i / roots) * TAU + rng() * 0.5;
    const reach = between(rng, 1.1, 1.9);
    parts.push(part(`Root${i + 1}`, limb([Math.cos(a) * 0.22, flare * 0.55, Math.sin(a) * 0.22], [Math.cos(a) * reach, 0.06, Math.sin(a) * reach], flare * 0.3, q.segments, 0.06), shade(look.wood, 0.7), WOOD_FINISH));
  }
  const canopyY = trunkH + between(rng, 0.5, 1.2);
  // Branches fork up into the crown, and stay visible under the leaves.
  const branches = 4;
  for (let i = 0; i < branches; i += 1) {
    const a = (i / branches) * TAU + rng() * 0.6;
    const start: Vec3 = [0, trunkH * between(rng, 0.6, 0.82), 0];
    const end: Vec3 = [Math.cos(a) * between(rng, 2.0, 3.0), canopyY - between(rng, 0.0, 0.5), Math.sin(a) * between(rng, 2.0, 3.0)];
    parts.push(part(`Branch${i + 1}`, limb(start, end, flare * 0.24, q.segments, flare * 0.12), shade(look.wood, 0.76), WOOD_FINISH));
  }
  // Many small faceted clumps instead of a few big spheres: the crown breaks into leaf masses
  // with visible planes, which is what stops it reading as a green beach ball.
  const blobs = 10 + Math.round(rng() * (3 + q.extra));
  for (let i = 0; i < blobs; i += 1) {
    const a = (i / blobs) * TAU + rng() * 0.9;
    const ring = i < 4 ? 0.35 : 1;
    const dist = between(rng, 0.2, 1.45) * ring;
    const radius = between(rng, 0.95, 1.55);
    const tone = i % 3 === 0 ? shade(look.leaf, 0.72) : i % 3 === 1 ? look.leaf : shade(look.leaf, 1.2);
    parts.push(
      part(
        `Canopy${i + 1}`,
        place(facet(sphere(radius, Math.max(8, q.segments - 2), Math.max(6, q.rings - 2), { noise: 0.12, seed: i + 3 })), {
          pos: [Math.cos(a) * dist, canopyY + between(rng, -0.1, 1.9) + (ring < 1 ? 0.9 : 0), Math.sin(a) * dist],
          scale: [1.1, between(rng, 0.6, 0.82), 1.1],
          rot: [0, rng() * TAU, 0],
        }),
        tone,
      ),
    );
  }
  // Faceted stones at the base, so the ground detail matches the stone family.
  for (let i = 0; i < 2; i += 1) {
    const a = rng() * TAU;
    parts.push(
      part(
        `BaseRock${i + 1}`,
        place(facet(sphere(between(rng, 0.35, 0.62), q.segments, q.rings, { noise: 0.3, seed: i + 11 })), {
          pos: [Math.cos(a) * between(rng, 1.6, 2.5), 0.16, Math.sin(a) * between(rng, 1.6, 2.5)],
          scale: [1.1, 0.6, 1],
        }),
        look.stone,
        STONE_FINISH,
      ),
    );
  }
  return parts;
};

// Conifers need a tiered silhouette rather than the rounded deciduous canopy.
const pineTree: Recipe = (rng, q, look) => {
  const h = between(rng, 7.5, 9.2);
  const radius = between(rng, 1.8, 2.2);
  const parts: Part[] = [
    part("Trunk", place(cylinder(0.38, h * 0.65, q.segments, 0.22), { pos: [0, h * 0.325, 0] }), look.wood, WOOD_FINISH),
  ];
  for (let i = 0; i < 4; i += 1) {
    const baseY = h * (0.24 + i * 0.15);
    const tierH = h * (0.35 - i * 0.025);
    const tierRadius = radius * (1 - i * 0.18);
    const foliage = lathe([
      [tierRadius * 0.22, 0], [tierRadius, 0.12], [tierRadius * 0.8, tierH * 0.28],
      [tierRadius * 0.55, tierH * 0.58], [0.03, tierH],
    ], q.segments, { caps: true });
    parts.push(part(`Needles${i + 1}`, place(foliage, { pos: [0, baseY, 0] }), shade(look.leaf, 0.8 + i * 0.08)));
  }
  return parts;
};

// A palm has a narrow, curving trunk and long radial fronds rather than a round crown.
const palmTree: Recipe = (rng, q, look) => {
  const height = between(rng, 6.2, 7.6);
  const bend = between(rng, 0.45, 0.85);
  const points: Vec3[] = [[0, 0, 0], [bend * 0.2, height * 0.33, 0], [bend * 0.65, height * 0.67, 0], [bend, height, 0]];
  const parts: Part[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    parts.push(part(`Trunk${i + 1}`, limb(points[i], points[i + 1], 0.42 - i * 0.07, q.segments, 0.35 - i * 0.07), look.wood, WOOD_FINISH));
  }
  const leaves: Geometry[] = [];
  const stems: Geometry[] = [];
  for (let i = 0; i < 8; i += 1) {
    const a = i * TAU / 8;
    const direction: Vec3 = [Math.cos(a), 0, Math.sin(a)];
    const side: Vec3 = [-Math.sin(a), 0, Math.cos(a)];
    const length = between(rng, 2.7, 3.4);
    const point = (t: number, width: number): Vec3 => [
      bend + direction[0] * length * t + side[0] * width,
      height + 0.2 + 0.7 * Math.sin(Math.PI * t) - 1.1 * t * t,
      direction[2] * length * t + side[2] * width,
    ];
    const blade = emptyGeometry();
    for (let j = 0; j < 6; j += 1) {
      const t0 = j / 6, t1 = (j + 1) / 6;
      const w0 = 0.48 * Math.sin(Math.PI * t0), w1 = 0.48 * Math.sin(Math.PI * t1);
      const a0 = point(t0, -w0), b0 = point(t0, w0), a1 = point(t1, -w1), b1 = point(t1, w1);
      quad(blade, a0, b0, b1, a1, [0, 1, 0]);
      quad(blade, a0, a1, b1, b0, [0, -1, 0]);
    }
    leaves.push(blade);
    stems.push(limb(point(0, 0), point(0.48, 0), 0.055, 6, 0.025));
  }
  parts.push(part("Fronds", merge(...leaves), look.leaf));
  parts.push(part("FrondStems", merge(...stems), shade(look.leaf, 0.65)));
  for (let i = 0; i < 3; i += 1) {
    const a = i * TAU / 3;
    parts.push(part(`Coconut${i + 1}`, place(sphere(0.28, q.segments, q.rings), { pos: [bend + Math.cos(a) * 0.25, height - 0.18, Math.sin(a) * 0.25] }), shade(look.wood, 0.65), WOOD_FINISH));
  }
  return parts;
};

const mushroom: Recipe = (rng, q, look) => {
  const stemH = between(rng, 1.8, 2.8);
  const capR = between(rng, 1.9, 2.9);
  const cap = look.accent ?? RED;
  const parts: Part[] = [
    part("Stem", place(cylinder(capR * 0.3, stemH, q.segments + 2, capR * 0.38), { pos: [0, stemH / 2, 0] }), CREAM, { metallic: 0, roughness: 0.9 }),
    part("Gills", place(cylinder(capR * 0.86, 0.18, q.segments + 4, capR * 0.7), { pos: [0, stemH + 0.02, 0] }), shade(CREAM, 0.78), { roughness: 0.95 }),
    part(
      "Cap",
      place(sphere(capR, q.segments + 5, q.rings + 4, { noise: 0.025, seed: 7 }), { pos: [0, stemH + capR * 0.34, 0], scale: [1, 0.66, 1] }),
      cap,
      { metallic: 0, roughness: 0.52 },
    ),
  ];
  const spots = 7 + Math.round(rng() * 4);
  for (let i = 0; i < spots; i += 1) {
    const a = (i / spots) * TAU + rng() * 0.5;
    const tilt = between(rng, 0.1, 1.15);
    const r = capR * 0.82;
    parts.push(
      part(
        `Spot${i + 1}`,
        place(sphere(capR * between(rng, 0.11, 0.17), q.segments, q.rings), {
          pos: [Math.cos(a) * Math.sin(tilt) * r, stemH + capR * 0.34 + Math.cos(tilt) * r * 0.66, Math.sin(a) * Math.sin(tilt) * r],
          scale: [1, 0.55, 1],
        }),
        WHITE,
        { metallic: 0, roughness: 0.7 },
      ),
    );
  }
  for (let i = 0; i < 3; i += 1) {
    const a = rng() * TAU;
    parts.push(part(`Grass${i + 1}`, place(sphere(between(rng, 0.2, 0.4), q.segments, q.rings, { noise: 0.25, seed: i + 20 }), { pos: [Math.cos(a) * 1.4, 0.14, Math.sin(a) * 1.4], scale: [1, 0.7, 1] }), look.leaf));
  }
  return parts;
};

const mushroomHouse: Recipe = (rng, q, look) => {
  const radius = between(rng, 2.9, 3.3);
  const wallH = between(rng, 3.9, 4.5);
  const capR = radius * between(rng, 1.2, 1.3);
  const cap = look.accent ?? RED;
  const wallTop = 0.52 + wallH;
  const capY = wallTop - 0.16;
  const doorW = 1.6;
  const doorH = 2.5;
  const parts: Part[] = [];

  // A stone footing, then a wall that swells in the middle: a grown house, not a tube.
  parts.push(part("Footing", merge(
    place(lathe([[radius * 1.12, 0], [radius * 1.14, 0.16], [radius * 1.08, 0.4], [radius, 0.52]], q.segments + 6, { caps: false }), { pos: [0, 0, 0] }),
    place(cylinder(radius * 0.98, 0.08, q.segments + 6), { pos: [0, 0.5, 0] }),
  ), look.stone, STONE_FINISH));
  parts.push(part("Walls", place(lathe([
    [radius, 0], [radius * 1.015, wallH * 0.28], [radius * 1.01, wallH * 0.62], [radius * 0.95, wallH],
  ], q.segments + 6, { caps: false }), { pos: [0, 0.52, 0] }), CREAM, { metallic: 0, roughness: 0.86 }));

  // The cap is a bell with a real lip; the dark underside gives the wall a shadow line.
  const capProfile: Array<[number, number]> = [
    [capR, 0], [capR * 0.995, 0.12], [capR * 0.95, 0.42], [capR * 0.82, 0.82], [capR * 0.58, 1.18], [capR * 0.28, 1.42], [0, 1.52],
  ];
  const capHeightAt = (fraction: number): number => {
    for (let i = 1; i < capProfile.length; i += 1) {
      const [r0, y0] = capProfile[i - 1];
      const [r1, y1] = capProfile[i];
      if (fraction <= r0 / capR && fraction >= r1 / capR) {
        const t = (r0 / capR - fraction) / ((r0 - r1) / capR || 1);
        return y0 + (y1 - y0) * t;
      }
    }
    return 0;
  };
  parts.push(part("Gills", place(lathe([[capR * 0.99, 0], [capR * 0.82, 0.05], [capR * 0.62, 0.12]], q.segments + 8, { caps: false }), { pos: [0, capY - 0.02, 0] }), shade(CREAM, 0.52), { metallic: 0, roughness: 0.94 }));
  parts.push(part("Roof", place(lathe(capProfile, q.segments + 8, { caps: false }), { pos: [0, capY, 0] }), cap, { metallic: 0, roughness: 0.55 }));

  // An arched doorway: a half cylinder caps the door so it is not a rectangle on a round wall.
  const frameArch = merge(
    bevelBox(doorW + 0.3, doorH + 0.16, 0.44, 0.08),
    place(cylinder((doorW + 0.3) / 2, 0.44, q.segments + 4), { pos: [0, (doorH + 0.16) / 2, 0], rot: [Math.PI / 2, 0, 0] }),
  );
  parts.push(part("DoorFrame", place(frameArch, { pos: [0, 0.52 + doorH / 2, radius + 0.02], rot: [0, 0, 0] }), shade(look.wood, 0.7), WOOD_FINISH));
  const doorArch = merge(
    bevelBox(doorW, doorH, 0.2, 0.05),
    place(cylinder(doorW / 2, 0.2, q.segments + 4), { pos: [0, doorH / 2, 0], rot: [Math.PI / 2, 0, 0] }),
  );
  parts.push(part("Door", place(doorArch, { pos: [0, 0.52 + doorH / 2, radius + 0.16] }), look.wood, WOOD_FINISH));
  parts.push(part("DoorHandle", place(sphere(0.11, q.segments, q.rings), { pos: [doorW * 0.34, 0.52 + doorH * 0.42, radius + 0.3] }), GOLD, METAL_FINISH));
  parts.push(part("DoorStep", place(bevelBox(doorW + 0.5, 0.18, 0.9, 0.06), { pos: [0, 0.09, radius + 0.5] }), look.stone, STONE_FINISH));

  // Round porthole windows, which suit a round wall far better than square panes.
  for (const [index, angle] of [Math.PI * 0.34, -Math.PI * 0.34].entries()) {
    const windowY = 0.52 + wallH * 0.56;
    const x = Math.sin(angle) * (radius * 1.0);
    const z = Math.cos(angle) * (radius * 1.0);
    parts.push(part(`PortholeFrame${index + 1}`, place(torus(0.5, 0.11, q.segments + 6, 8), { pos: [x * 1.03, windowY, z * 1.03], rot: [Math.PI / 2, angle, 0] }), shade(look.wood, 0.72), WOOD_FINISH));
    parts.push(part(`Porthole${index + 1}`, place(cylinder(0.48, 0.1, q.segments + 6), { pos: [x * 1.02, windowY, z * 1.02], rot: [Math.PI / 2, angle, 0] }), look.glow ?? GLASS, look.glow ? GLOW_FINISH : GLASS_FINISH));
    parts.push(part(`PortholeBar${index + 1}`, place(bevelBox(0.07, 0.92, 0.12, 0.02), { pos: [x * 1.05, windowY, z * 1.05], rot: [0, angle, 0] }), shade(look.wood, 0.66), WOOD_FINISH));
  }

  // Spots sit on the bell surface rather than floating above it.
  const spots = 8 + Math.round(rng() * 4);
  for (let i = 0; i < spots; i += 1) {
    const a = (i / spots) * TAU + rng() * 0.4;
    const fraction = between(rng, 0.2, 0.86);
    const rr = capR * fraction;
    parts.push(
      part(
        `RoofSpot${i + 1}`,
        place(sphere(capR * between(rng, 0.08, 0.13), q.segments, q.rings), {
          pos: [Math.cos(a) * rr, capY + capHeightAt(fraction) - 0.01, Math.sin(a) * rr],
          scale: [1, 0.38, 1],
        }),
        WHITE,
        { metallic: 0, roughness: 0.72 },
      ),
    );
  }

  // A squat chimney pushing through the cap, plus a cobbled path and garden stones.
  parts.push(part("Chimney", place(bevelBox(0.78, 2.8, 0.78, 0.12, 2), { pos: [-radius * 0.52, capY + 1.5, -radius * 0.42], rot: [0, 0.35, 0] }), look.stone, STONE_FINISH));
  parts.push(part("ChimneyCap", place(bevelBox(1.05, 0.2, 1.05, 0.05), { pos: [-radius * 0.52, capY + 2.95, -radius * 0.42], rot: [0, 0.35, 0] }), DARK_STONE, STONE_FINISH));
  const path: Geometry[] = [];
  for (let i = 0; i < 5; i += 1) {
    path.push(place(facet(sphere(between(rng, 0.34, 0.5), q.segments, q.rings, { noise: 0.2, seed: i + 40 })), { pos: [between(rng, -0.5, 0.5), 0.06, radius + 0.9 + i * 0.8], scale: [1.2, 0.35, 1] }));
  }
  parts.push(part("Path", merge(...path), shade(look.stone, 0.94), STONE_FINISH));
  const rocks: Geometry[] = [];
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * TAU + 0.4;
    rocks.push(place(facet(sphere(between(rng, 0.35, 0.62), q.segments, q.rings, { noise: 0.28, seed: i + 50 })), { pos: [Math.cos(a) * (radius + 1.1), 0.1, Math.sin(a) * (radius + 1.1)], scale: [1.1, 0.5, 1] }));
  }
  parts.push(part("GardenRocks", merge(...rocks), look.stone, STONE_FINISH));
  for (let i = 0; i < 4; i += 1) {
    const a = rng() * TAU;
    const x = Math.cos(a) * (radius + 1.6);
    const z = Math.sin(a) * (radius + 1.6);
    const stemH = between(rng, 0.4, 0.55);
    parts.push(part(`MiniStem${i + 1}`, place(cylinder(0.11, stemH, q.segments, 0.08), { pos: [x, stemH / 2, z] }), CREAM));
    parts.push(part(`MiniCap${i + 1}`, place(sphere(0.3, q.segments, q.rings, { noise: 0.04 }), { pos: [x, stemH + 0.02, z], scale: [1, 0.58, 1] }), cap));
  }
  return parts;
};

/** Four thin walls with an open interior: a house a player can walk into. */
function hollowBox(w: number, h: number, d: number, thickness = 0.4): Geometry {
  const g = emptyGeometry();
  for (const piece of [
    place(bevelBox(w, h, thickness, 0.05), { pos: [0, 0, -d / 2 + thickness / 2] }),
    place(bevelBox(w, h, thickness, 0.05), { pos: [0, 0, d / 2 - thickness / 2] }),
    place(bevelBox(thickness, h, d, 0.05), { pos: [-w / 2 + thickness / 2, 0, 0] }),
    place(bevelBox(thickness, h, d, 0.05), { pos: [w / 2 - thickness / 2, 0, 0] }),
  ]) {
    const offset = g.positions.length / 3;
    for (const value of piece.positions) g.positions.push(value);
    for (const value of piece.normals) g.normals.push(value);
    for (const index of piece.indices) g.indices.push(index + offset);
  }
  return g;
}

const house: Recipe = (rng, q, look) => {
  const w = between(rng, 6.5, 9);
  const d = between(rng, 5.5, 7.5);
  const h = between(rng, 4.2, 5.6);
  const roofH = between(rng, 2.8, 3.8);
  const walls = look.stone === STONE ? CREAM : mix(CREAM, look.stone, 0.35);
  const roofColor = look.accent ?? RED;
  const eaveY = h + 0.6;
  const parts: Part[] = [
    part("Foundation", place(bevelBox(w + 0.7, 0.55, d + 0.7, 0.12, 2), { pos: [0, 0.27, 0] }), DARK_STONE, STONE_FINISH),
    part("Floor", place(bevelBox(w - 0.4, 0.18, d - 0.4, 0.04), { pos: [0, 0.62, 0] }), shade(look.wood, 0.8), WOOD_FINISH),
    part("Walls", place(hollowBox(w, h, d, 0.38), { pos: [0, h / 2 + 0.6, 0] }), walls, { metallic: 0, roughness: 0.86 }),
    // A triangular gable closes the end of the roof, so it does not read as a floating tent.
    part("Gable", place(frustum(w, roofH, d, 0, 0, 0, 1), { pos: [0, eaveY + roofH / 2, 0] }), walls, { metallic: 0, roughness: 0.86 }),
    part("Roof", place(gableRoof(w, d, roofH, 0.42, 0.26), { pos: [0, eaveY, 0] }), roofColor, { metallic: 0, roughness: 0.62 }),
  ];
  // Timber framing on the front: strong verticals and two belts read as a built house.
  for (const side of [-1, 1]) {
    parts.push(part(`Corner${side < 0 ? "L" : "R"}`, place(bevelBox(0.42, h, 0.42, 0.07), { pos: [(side * w) / 2, h / 2 + 0.6, d / 2], rot: [0, 0, 0] }), shade(look.wood, 0.78), WOOD_FINISH));
    parts.push(part(`BackCorner${side < 0 ? "L" : "R"}`, place(bevelBox(0.42, h, 0.42, 0.07), { pos: [(side * w) / 2, h / 2 + 0.6, -d / 2] }), shade(look.wood, 0.78), WOOD_FINISH));
  }
  const doorH = h * 0.6;
  const doorZ = d / 2 + 0.02;
  parts.push(part("DoorFrame", place(bevelBox(1.95, doorH + 0.35, 0.3, 0.08), { pos: [0, doorH / 2 + 0.65, doorZ] }), shade(look.wood, 0.7), WOOD_FINISH));
  parts.push(part("Door", place(bevelBox(1.5, doorH, 0.22, 0.07), { pos: [0, doorH / 2 + 0.65, doorZ + 0.11] }), look.wood, WOOD_FINISH));
  parts.push(part("DoorHandle", place(sphere(0.11, q.segments, q.rings), { pos: [0.48, doorH * 0.5 + 0.65, doorZ + 0.26] }), GOLD, METAL_FINISH));
  for (const side of [-1, 1]) {
    const x = side * w * 0.3;
    parts.push(part(`WindowFrame${side < 0 ? "L" : "R"}`, place(bevelBox(1.4, 1.45, 0.24, 0.07), { pos: [x, h * 0.64 + 0.6, doorZ] }), shade(look.wood, 0.72), WOOD_FINISH));
    parts.push(part(`Window${side < 0 ? "L" : "R"}`, place(bevelBox(1.08, 1.12, 0.12, 0.03), { pos: [x, h * 0.64 + 0.6, doorZ + 0.09] }), look.glow ?? GLASS, look.glow ? GLOW_FINISH : GLASS_FINISH));
    parts.push(part(`Mullion${side < 0 ? "L" : "R"}`, place(bevelBox(0.09, 1.12, 0.14, 0.02), { pos: [x, h * 0.64 + 0.6, doorZ + 0.12] }), shade(look.wood, 0.72), WOOD_FINISH));
    parts.push(part(`Shutter${side < 0 ? "L" : "R"}`, place(bevelBox(0.45, 1.3, 0.16, 0.05), { pos: [x + side * 0.88, h * 0.64 + 0.6, doorZ + 0.02] }), shade(roofColor, 0.75), WOOD_FINISH));
  }
  parts.push(part("Chimney", place(bevelBox(1.05, roofH + 1.7, 1.05, 0.14, 2), { pos: [w * 0.3, eaveY + roofH * 0.5, -d * 0.22] }), look.stone, STONE_FINISH));
  parts.push(part("ChimneyCap", place(bevelBox(1.4, 0.24, 1.4, 0.06), { pos: [w * 0.3, eaveY + roofH + 0.72, -d * 0.22] }), DARK_STONE, STONE_FINISH));
  parts.push(part("Step", place(bevelBox(2.2, 0.26, 0.9, 0.06), { pos: [0, 0.2, doorZ + 0.5] }), look.stone, STONE_FINISH));
  return parts;
};

const tower: Recipe = (rng, q, look) => {
  const h = between(rng, 8, 12);
  const r = between(rng, 2.1, 2.7);
  const roofColor = look.accent ?? RED;
  const parts: Part[] = [
    part("Plinth", place(bevelBox(r * 2.8, 1.1, r * 2.8, 0.18), { pos: [0, 0.55, 0] }), DARK_STONE, STONE_FINISH),
    part("Shaft", place(cylinder(r, h, q.segments + 10, r * 0.94), { pos: [0, h / 2 + 0.8, 0] }), look.stone, STONE_FINISH),
    part("Belt", place(cylinder(r * 1.04, 0.45, q.segments + 10), { pos: [0, h * 0.52, 0] }), DARK_STONE, STONE_FINISH),
    part("Crown", place(cylinder(r * 1.16, 0.65, q.segments + 10), { pos: [0, h + 1.05, 0] }), DARK_STONE, STONE_FINISH),
    part("Roof", place(cylinder(r * 1.28, 3.4, q.segments + 10, 0.1), { pos: [0, h + 3.0, 0] }), roofColor, { metallic: 0, roughness: 0.58 }),
    part("RoofFinial", place(sphere(0.26, q.segments, q.rings), { pos: [0, h + 4.75, 0] }), GOLD, METAL_FINISH),
    part("DoorFrame", place(bevelBox(1.9, 3.2, 0.4, 0.12), { pos: [0, 1.6, r * 0.99] }), DARK_STONE, STONE_FINISH),
    part("Door", place(bevelBox(1.4, 2.7, 0.24, 0.08), { pos: [0, 1.4, r * 1.03] }), look.wood, WOOD_FINISH),
  ];
  const battlements = 8 + Math.round(rng() * 3);
  for (let i = 0; i < battlements; i += 1) {
    const a = (i / battlements) * TAU;
    parts.push(part(`Battlement${i + 1}`, place(bevelBox(0.95, 1.15, 0.7, 0.1), { pos: [Math.cos(a) * r * 1.03, h + 1.85, Math.sin(a) * r * 1.03], rot: [0, -a, 0] }), look.stone, STONE_FINISH));
  }
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TAU + 0.2;
    parts.push(part(`Buttress${i + 1}`, place(bevelBox(0.8, h * 0.34, 1.2, 0.12), { pos: [Math.cos(a) * r * 1.08, h * 0.2, Math.sin(a) * r * 1.08], rot: [0, -a, 0] }), shade(look.stone, 0.9), STONE_FINISH));
  }
  for (let i = 0; i < 3; i += 1) {
    const a = Math.PI * 0.35 + i * 0.5;
    parts.push(part(`Window${i + 1}`, place(bevelBox(0.42, 0.95, 0.2, 0.05), { pos: [Math.cos(a) * r * 0.99, h * 0.55 + i * 1.35, Math.sin(a) * r * 0.99], rot: [0, -a, 0] }), look.glow ?? GLASS, look.glow ? GLOW_FINISH : GLASS_FINISH));
  }
  for (let i = 0; i < 6; i += 1) {
    const a = rng() * TAU;
    parts.push(part(`Ivy${i + 1}`, place(sphere(between(rng, 0.35, 0.6), q.segments, q.rings, { noise: 0.2, seed: i + 90 }), { pos: [Math.cos(a) * r * 1.01, between(rng, 1.2, h * 0.7), Math.sin(a) * r * 1.01], scale: [1, 1.6, 1] }), look.moss));
  }
  return parts;
};

const shrine: Recipe = (rng, q, look) => {
  const spanX = between(rng, 3.7, 4.2);
  const spanZ = between(rng, 3.0, 3.5);
  const columnH = between(rng, 4.0, 4.6);
  const roofRise = between(rng, 2.0, 2.45);
  const roofColor = look.accent ?? mix(DARK_STONE, [0.24, 0.3, 0.34, 1], 0.55);
  const deckTop = 1.18;
  const parts: Part[] = [];

  // Three stone steps, each narrower than the last, so the shrine grows out of the ground.
  parts.push(part("StepLow", place(bevelBox(spanX + 3.4, 0.42, spanZ + 3.4, 0.12, 2), { pos: [0, 0.21, 0] }), DARK_STONE, STONE_FINISH));
  parts.push(part("StepMid", place(bevelBox(spanX + 2.6, 0.4, spanZ + 2.6, 0.1, 2), { pos: [0, 0.61, 0] }), shade(look.stone, 0.92), STONE_FINISH));
  parts.push(part("Deck", place(bevelBox(spanX + 1.8, 0.37, spanZ + 1.8, 0.08, 2), { pos: [0, 0.99, 0] }), look.stone, STONE_FINISH));

  // Columns swell at the foot and narrow toward the capital: a real profile, not a pipe.
  const columnProfile: Array<[number, number]> = [
    [0.46, 0], [0.48, 0.1], [0.37, 0.28], [0.31, columnH * 0.42], [0.28, columnH * 0.8], [0.31, columnH * 0.94], [0.36, columnH],
  ];
  const columns: Geometry[] = [];
  const capitals: Geometry[] = [];
  const bases: Geometry[] = [];
  const braces: Geometry[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = (sx * spanX) / 2;
      const pz = (sz * spanZ) / 2;
      bases.push(place(bevelBox(1.06, 0.34, 1.06, 0.08), { pos: [px, deckTop + 0.12, pz] }));
      columns.push(place(lathe(columnProfile, q.segments, { caps: true }), { pos: [px, deckTop + 0.24, pz] }));
      capitals.push(place(bevelBox(1.0, 0.26, 1.0, 0.07), { pos: [px, deckTop + columnH + 0.36, pz] }));
      capitals.push(place(lathe([[0.3, 0], [0.38, 0.1], [0.3, 0.22]], q.segments, { caps: false }), { pos: [px, deckTop + columnH + 0.16, pz] }));
      // Diagonal braces run from each column up into the beams, the way timber framing does.
      braces.push(limb([px, deckTop + columnH * 0.78, pz], [px * 0.62, deckTop + columnH + 0.3, pz * 0.62], 0.12, 6, 0.1));
    }
  }
  parts.push(part("ColumnBases", merge(...bases), DARK_STONE, STONE_FINISH));
  parts.push(part("Columns", merge(...columns), look.wood, WOOD_FINISH));
  parts.push(part("Capitals", merge(...capitals), shade(look.wood, 0.72), WOOD_FINISH));
  parts.push(part("Braces", merge(...braces), shade(look.wood, 0.62), WOOD_FINISH));

  // A closed beam frame ties the four columns together and carries the roof. The ends stop
  // just under the eave instead of poking out past the roof edge.
  const beamY = deckTop + columnH + 0.52;
  parts.push(part("Beams", merge(
    place(bevelBox(spanX + 0.5, 0.38, 0.42, 0.08), { pos: [0, beamY, spanZ / 2] }),
    place(bevelBox(spanX + 0.5, 0.38, 0.42, 0.08), { pos: [0, beamY, -spanZ / 2] }),
    place(bevelBox(0.42, 0.38, spanZ + 0.5, 0.08), { pos: [spanX / 2, beamY, 0] }),
    place(bevelBox(0.42, 0.38, spanZ + 0.5, 0.08), { pos: [-spanX / 2, beamY, 0] }),
  ), shade(look.wood, 0.8), WOOD_FINISH));

  // Roof with thickness, an overhanging eave and a fascia beam, instead of a floating sheet.
  parts.push(part("Roof", place(hipRoof(spanX + 0.6, spanZ + 0.6, roofRise, 0.34, 0.22), { pos: [0, beamY + 0.32, 0] }), roofColor, { metallic: 0.02, roughness: 0.66 }));

  // Stone altar on the deck, with an offering bowl and a floating gem.
  const altarH = between(rng, 1.0, 1.25);
  parts.push(part("Altar", place(bevelBox(spanX * 0.44, altarH, spanZ * 0.42, 0.1), { pos: [0, deckTop + altarH / 2, 0] }), shade(look.stone, 1.04), STONE_FINISH));
  parts.push(part("AltarTop", place(bevelBox(spanX * 0.52, 0.16, spanZ * 0.5, 0.05), { pos: [0, deckTop + altarH + 0.06, 0] }), shade(look.stone, 1.16), STONE_FINISH));
  parts.push(part("Bowl", place(lathe([[0.34, 0], [0.38, 0.08], [0.42, 0.22], [0.4, 0.3]], q.segments, { caps: false }), { pos: [0, deckTop + altarH + 0.14, 0] }), GOLD, METAL_FINISH));
  parts.push(part("Offering", place(sphere(0.19, q.segments, q.rings), { pos: [0, deckTop + altarH + 0.42, 0] }), look.glow ?? CYAN, GLOW_FINISH));

  // Hanging lanterns under the front beam, on both sides of the altar.
  for (const side of [-1, 1]) {
    const x = side * spanX * 0.3;
    const top = beamY - 0.19;
    const label = side < 0 ? "L" : "R";
    const lz = spanZ / 2 - 0.1;
    parts.push(part(`LanternChain${label}`, place(cylinder(0.035, 0.5, 6), { pos: [x, top - 0.25, lz] }), DARK_METAL, DARK_METAL_FINISH));
    parts.push(part(`LanternTop${label}`, place(bevelBox(0.58, 0.12, 0.58, 0.03), { pos: [x, top - 0.56, lz] }), DARK_METAL, DARK_METAL_FINISH));
    parts.push(part(`LanternBottom${label}`, place(bevelBox(0.58, 0.12, 0.58, 0.03), { pos: [x, top - 1.12, lz] }), DARK_METAL, DARK_METAL_FINISH));
    for (const [corner, [cx, cz]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
      parts.push(part(`LanternPost${label}${corner + 1}`, place(bevelBox(0.09, 0.56, 0.09, 0.02), { pos: [x + cx * 0.24, top - 0.84, lz + cz * 0.24] }), DARK_METAL, DARK_METAL_FINISH));
    }
    parts.push(part(`Lantern${label}`, place(bevelBox(0.4, 0.46, 0.4, 0.04), { pos: [x, top - 0.84, lz] }), look.glow ?? FLAME, GLOW_FINISH));
  }

  // Moss hugs the corners of each step, where water would actually collect.
  const steps: Array<[number, number, number]> = [
    [(spanX + 3.4) / 2 - 0.2, (spanZ + 3.4) / 2 - 0.2, 0.42],
    [(spanX + 2.6) / 2 - 0.2, (spanZ + 2.6) / 2 - 0.2, 0.81],
    [(spanX + 1.8) / 2 - 0.2, (spanZ + 1.8) / 2 - 0.2, 1.18],
  ];
  const moss: Geometry[] = [];
  steps.forEach(([hx, hz, top], row) => {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        if (rng() < 0.25) continue;
        moss.push(place(sphere(between(rng, 0.26, 0.42), q.segments, q.rings, { noise: 0.24, seed: row * 7 + sx + sz + 120 }), {
          pos: [sx * hx, top - 0.02, sz * hz],
          scale: [1.4, 0.2, 1.2],
        }));
      }
    }
  });
  parts.push(part("Moss", merge(...moss), look.moss));

  // Small stones and mushrooms on the ground outside the steps.
  for (let i = 0; i < 4; i += 1) {
    const a = rng() * TAU;
    const rr = between(rng, spanX / 2 + 2.4, spanX / 2 + 3.4);
    parts.push(part(`GroundStone${i + 1}`, place(facet(sphere(between(rng, 0.3, 0.55), q.segments, q.rings, { noise: 0.3, seed: i + 300 })), { pos: [Math.cos(a) * rr, 0.12, Math.sin(a) * rr], scale: [1.1, 0.5, 1] }), look.stone, STONE_FINISH));
  }
  for (let i = 0; i < 4; i += 1) {
    const a = rng() * TAU;
    const x = Math.cos(a) * (spanX / 2 + 2.1);
    const z = Math.sin(a) * (spanZ / 2 + 2.1);
    const stemH = between(rng, 0.34, 0.5);
    parts.push(part(`MushroomStem${i + 1}`, place(cylinder(0.09, stemH, q.segments, 0.07), { pos: [x, stemH / 2, z] }), CREAM));
    parts.push(part(`MushroomCap${i + 1}`, place(sphere(0.24, q.segments, q.rings, { noise: 0.05 }), { pos: [x, stemH, z], scale: [1, 0.6, 1] }), look.accent ?? RED));
  }
  return parts;
};

const sword: Recipe = (rng, q, look) => {
  const bladeLen = between(rng, 5.0, 6.2);
  const bladeW = between(rng, 0.8, 1.0);
  const guard = look.metal ?? GOLD;
  const guardY = 1.05;
  const parts: Part[] = [];

  // The blade is swept with a diamond cross-section: a raised ridge between two cutting edges.
  const widthAt = (t: number) => Math.max(0.02, bladeW * (1 - 0.62 * Math.pow(t, 1.35)));
  const thickAt = (t: number) => Math.max(0.02, bladeW * 0.26 * (1 - 0.5 * t));
  const section = (t: number, y: number): Vec3[] => {
    const w = widthAt(t);
    const th = thickAt(t);
    return [[0, y, w], [th, y, 0], [0, y, -w], [-th, y, 0]];
  };
  const blade = emptyGeometry();
  const rings = 5;
  for (let i = 0; i < rings; i += 1) {
    const t0 = i / rings;
    const t1 = (i + 1) / rings;
    const lower = section(t0, guardY + t0 * bladeLen);
    const upper = section(t1, guardY + t1 * bladeLen);
    for (let k = 0; k < 4; k += 1) {
      const next = (k + 1) % 4;
      // Flat faces keep the edges crisp, which is what makes a blade read as forged metal.
      quad(blade, lower[k], lower[next], upper[next], upper[k], unit([lower[k][0] + lower[next][0], 0, lower[k][2] + lower[next][2]]));
    }
  }
  const tipY = guardY + bladeLen;
  const tipBase = section(1, tipY);
  for (let k = 0; k < 4; k += 1) {
    const next = (k + 1) % 4;
    tri(blade, tipBase[k], tipBase[next], [0, tipY + bladeW * 0.55, 0], unit([tipBase[k][0] + tipBase[next][0], 0, tipBase[k][2] + tipBase[next][2]]));
  }
  parts.push(part("Blade", blade, look.metal ?? METAL, { metallic: 0.72, roughness: 0.3 }));

  // A crossguard with quillon ends and a gem at the centre of the cross.
  const guardParts: Geometry[] = [place(bevelBox(0.46, 0.42, 0.58, 0.12), { pos: [0, guardY, 0] })];
  for (const side of [-1, 1]) {
    guardParts.push(place(bevelBox(1.05, 0.2, 0.3, 0.08), { pos: [side * 0.6, guardY + 0.02, 0], rot: [0, 0, side * -0.08] }));
    guardParts.push(place(cylinder(0.13, 0.34, q.segments, 0.16), { pos: [side * 1.18, guardY + 0.1, 0], rot: [0, 0, Math.PI / 2] }));
  }
  parts.push(part("Guard", merge(...guardParts), guard, METAL_FINISH));
  parts.push(part("GuardGem", place(sphere(0.14, q.segments, q.rings), { pos: [0, guardY, 0.3] }), look.glow ?? RED, GLOW_FINISH));

  // A wrapped grip with collars, and a pommel that balances the blade.
  parts.push(part("Grip", place(lathe([[0.19, 0], [0.21, 0.18], [0.19, 0.72], [0.17, 1.0]], q.segments + 2), { pos: [0, guardY - 1.02, 0] }), look.wood, WOOD_FINISH));
  const collars: Geometry[] = [];
  for (const y of [0.02, 0.34, 0.66, 0.96]) {
    collars.push(place(cylinder(0.225, 0.06, q.segments + 2), { pos: [0, guardY - y, 0] }));
  }
  parts.push(part("GripWrap", merge(...collars), shade(look.wood, 0.55), WOOD_FINISH));
  parts.push(part("Pommel", place(lathe([[0.1, 0], [0.24, 0.06], [0.3, 0.2], [0.22, 0.34], [0.06, 0.4]], q.segments + 2), { pos: [0, guardY - 1.42, 0] }), guard, METAL_FINISH));
  return parts;
};const crate: Recipe = (rng, q, look) => {
  const s = between(rng, 3.05, 3.55);
  const h = s * 1.04;
  const half = s / 2;
  const wood = look.wood;
  const bandMetal = look.metal ?? DARK_METAL;
  const accent = look.accent ?? ORANGE;
  const glow = look.glow ?? (look.glowing ? CYAN : undefined);
  const parts: Part[] = [];

  // A recessed inner shell, so the gaps between planks read as shadow rather than a hole.
  parts.push(part("Shell", place(bevelBox(s - 0.22, h - 0.12, s - 0.22, 0.06), { pos: [0, (h - 0.12) / 2, 0] }), shade(wood, 0.38), WOOD_FINISH));

  // Four corner posts carry the crate, the way a framed wooden box is really built.
  const posts: Geometry[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      posts.push(place(bevelBox(0.42, h, 0.42, 0.08), { pos: [sx * (half - 0.06), h / 2, sz * (half - 0.06)] }));
    }
  }
  parts.push(part("CornerPosts", merge(...posts), shade(wood, 0.74), WOOD_FINISH));

  // Horizontal boards on all four faces, separated by a real gap so the side reads as planks.
  const planks: Geometry[] = [];
  const rows = 4;
  const gap = 0.06;
  const plankH = (h - 0.5 - gap * (rows - 1)) / rows;
  for (let i = 0; i < rows; i += 1) {
    const y = 0.24 + gap + plankH / 2 + i * (plankH + gap);
    const board = bevelBox(s - 0.34, plankH, 0.18, 0.045);
    for (let side = 0; side < 4; side += 1) {
      const angle = (side * TAU) / 4;
      planks.push(
        place(board, { pos: [Math.sin(angle) * (half + 0.03), y, Math.cos(angle) * (half + 0.03)], rot: [0, angle, 0] }),
      );
    }
  }
  parts.push(part("Planks", merge(...planks), wood, WOOD_FINISH));

  // Iron bands wrap the boards in two belts, proud of the wood so the edge is unmistakable.
  const bands: Geometry[] = [];
  for (const y of [h * 0.26, h * 0.76]) {
    for (let side = 0; side < 4; side += 1) {
      const angle = (side * TAU) / 4;
      bands.push(
        place(bevelBox(s + 0.26, 0.3, 0.09, 0.035), { pos: [Math.sin(angle) * (half + 0.08), y, Math.cos(angle) * (half + 0.08)], rot: [0, angle, 0] }),
      );
    }
  }
  parts.push(part("Bands", merge(...bands), bandMetal, METAL_FINISH));

  // Rim rails close the top of the frame.
  const rim: Geometry[] = [];
  for (let side = 0; side < 4; side += 1) {
    const angle = (side * TAU) / 4;
    rim.push(place(bevelBox(s + 0.14, 0.26, 0.24, 0.06), { pos: [Math.sin(angle) * (half - 0.02), h - 0.12, Math.cos(angle) * (half - 0.02)], rot: [0, angle, 0] }));
  }
  parts.push(part("Rim", merge(...rim), shade(wood, 0.82), WOOD_FINISH));

  // Lid boards laid across the opening, with a strap over the seam.
  const lid: Geometry[] = [];
  for (let i = 0; i < 4; i += 1) {
    const depth = (s - 0.4) / 4 - 0.05;
    lid.push(place(bevelBox(s - 0.4, 0.22, depth, 0.05), { pos: [0, h + 0.06, -(s - 0.4) / 2 + depth / 2 + i * (depth + 0.05)] }));
  }
  parts.push(part("Lid", merge(...lid), shade(wood, 0.9), WOOD_FINISH));
  parts.push(part("LidStrap", merge(
    place(bevelBox(0.34, 0.06, s - 0.5, 0.03), { pos: [-s * 0.22, h + 0.2, 0] }),
    place(bevelBox(0.34, 0.06, s - 0.5, 0.03), { pos: [s * 0.22, h + 0.2, 0] }),
  ), DARK_METAL, DARK_METAL_FINISH));

  // Iron corner straps: an L of thin plates at every top corner, plus a hinge pair at the back.
  const straps: Geometry[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      straps.push(place(bevelBox(0.3, 0.7, 0.07, 0.03), { pos: [sx * (half - 0.1), h - 0.3, sz * (half + 0.08)] }));
      straps.push(place(bevelBox(0.07, 0.7, 0.3, 0.03), { pos: [sx * (half + 0.08), h - 0.3, sz * (half - 0.1)] }));
    }
  }
  parts.push(part("Straps", merge(...straps), bandMetal, DARK_METAL_FINISH));

  // A stencilled shipping plate, small and flush, instead of a giant stuck-on panel.
  parts.push(part("Label", place(bevelBox(s * 0.44, s * 0.26, 0.05, 0.02), { pos: [-s * 0.06, h * 0.56, half + 0.14] }), shade(wood, 1.14), WOOD_FINISH));
  parts.push(part("LabelBar", place(bevelBox(s * 0.3, 0.09, 0.03, 0.01), { pos: [-s * 0.06, h * 0.56, half + 0.17] }), accent, { metallic: 0.1, roughness: 0.55 }));
  parts.push(part("LabelGlow", place(bevelBox(s * 0.12, 0.12, 0.03, 0.01), { pos: [s * 0.28, h * 0.56, half + 0.16] }), glow ?? GLASS, glow ? GLOW_FINISH : GLASS_FINISH));

  // Latch and hinges give the lid a way in.
  parts.push(part("Latch", place(bevelBox(0.34, 0.42, 0.12, 0.04), { pos: [0, h - 0.1, half + 0.2] }), bandMetal, METAL_FINISH));
  void q;
  return parts;
};

// A treasure chest has a distinct wide body, domed lid and front latch, not a shipping crate.
const chest: Recipe = (rng, q, look) => {
  const w = between(rng, 3.6, 4.3);
  const d = between(rng, 2.0, 2.5);
  const h = between(rng, 1.7, 2.1);
  const metal = look.metal ?? DARK_METAL;
  const parts: Part[] = [
    part("Body", place(bevelBox(w, h, d, 0.12), { pos: [0, h / 2, 0] }), look.wood, WOOD_FINISH),
    part("Lid", place(bevelBox(w + 0.12, 0.65, d + 0.12, 0.28, 3), { pos: [0, h + 0.28, 0] }), shade(look.wood, 1.08), WOOD_FINISH),
    part("Base", place(bevelBox(w + 0.1, 0.18, d + 0.1, 0.05), { pos: [0, 0.1, 0] }), shade(look.wood, 0.7), WOOD_FINISH),
  ];
  const straps: Geometry[] = [];
  for (const side of [-1, 1]) {
    const x = side * w * 0.32;
    for (const z of [-1, 1]) {
      straps.push(place(bevelBox(0.2, h + 0.48, 0.08, 0.025), { pos: [x, (h + 0.48) / 2, z * (d / 2 + 0.06)] }));
    }
    straps.push(place(bevelBox(0.2, 0.08, d + 0.14, 0.025), { pos: [x, h + 0.61, 0] }));
  }
  parts.push(part("Straps", merge(...straps), metal, METAL_FINISH));
  parts.push(part("Latch", place(bevelBox(0.46, 0.58, 0.12, 0.06), { pos: [0, h, d / 2 + 0.1] }), metal, METAL_FINISH));
  parts.push(part("Lock", place(cylinder(0.07, 0.04, q.segments), { pos: [0, h, d / 2 + 0.18], rot: [Math.PI / 2, 0, 0] }), DARK_STONE, STONE_FINISH));
  return parts;
};

const chair: Recipe = (rng, q, look) => {
  const h = between(rng, 1.5, 1.9);
  const accent = look.accent ?? RED;
  const parts: Part[] = [
    part("Seat", place(bevelBox(2.2, 0.32, 2.2, 0.07), { pos: [0, h, 0] }), look.wood, WOOD_FINISH),
    part("Cushion", place(bevelBox(1.95, 0.18, 1.95, 0.06), { pos: [0, h + 0.25, 0] }), accent, { metallic: 0, roughness: 0.95 }),
    part("Back", place(bevelBox(2.2, 2.3, 0.28, 0.08), { pos: [0, h + 1.35, -1.02] }), look.wood, WOOD_FINISH),
    part("BackRail", place(bevelBox(1.9, 0.24, 0.18, 0.04), { pos: [0, h + 2.45, -1.02] }), shade(look.wood, 0.8), WOOD_FINISH),
  ];
  for (const [i, [x, z]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
    parts.push(part(`Leg${i + 1}`, place(cylinder(0.14, h, q.segments, 0.1), { pos: [x * 0.84, h / 2, z * 0.84] }), shade(look.wood, 0.8), WOOD_FINISH));
    parts.push(part(`Foot${i + 1}`, place(sphere(0.16, q.segments, q.rings), { pos: [x * 0.84, 0.08, z * 0.84], scale: [1, 0.5, 1] }), GOLD, METAL_FINISH));
  }
  return parts;
};

const table: Recipe = (rng, q, look) => {
  const w = between(rng, 4, 6);
  const d = between(rng, 2.4, 3.4);
  const h = between(rng, 1.6, 2.1);
  const parts: Part[] = [
    part("Top", place(bevelBox(w, 0.34, d, 0.07), { pos: [0, h, 0] }), look.wood, WOOD_FINISH),
    part("Lip", place(bevelBox(w * 0.94, 0.18, d * 0.9, 0.05), { pos: [0, h - 0.24, 0] }), shade(look.wood, 0.72), WOOD_FINISH),
    part("Runner", place(bevelBox(w * 0.62, 0.05, 0.62, 0.02), { pos: [0, h + 0.2, 0] }), look.accent ?? CREAM, { metallic: 0, roughness: 0.96 }),
    part("RunnerBowl", place(torus(0.26, 0.08, q.segments + 4, q.rings), { pos: [0, h + 0.25, 0] }), GOLD, METAL_FINISH),
  ];
  for (const [i, [x, z]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
    parts.push(part(`Leg${i + 1}`, place(cylinder(0.16, h, q.segments, 0.12), { pos: [(x * (w - 0.9)) / 2, h / 2, (z * (d - 0.7)) / 2] }), shade(look.wood, 0.8), WOOD_FINISH));
  }
  parts.push(part("Stretcher", place(bevelBox(w - 1.1, 0.16, 0.18, 0.04), { pos: [0, h * 0.33, 0] }), shade(look.wood, 0.72), WOOD_FINISH));
  return parts;
};

const robot: Recipe = (rng, q, look) => {
  const torsoH = between(rng, 2.5, 3.3);
  const metal = look.metal ?? (look.weathered ? mix(METAL, [0.45, 0.28, 0.2, 1], 0.4) : METAL);
  const accent = look.accent ?? ORANGE;
  const glow = look.glow ?? CYAN;
  const hipY = 3.2;
  const parts: Part[] = [
    part("Pelvis", place(bevelBox(2.5, 0.8, 1.7, 0.16), { pos: [0, hipY, 0] }), DARK_METAL, DARK_METAL_FINISH),
    part("Torso", place(bevelBox(3.1, torsoH, 1.9, 0.22), { pos: [0, hipY + 0.4 + torsoH / 2, 0] }), metal, METAL_FINISH),
    part("ChestPlate", place(bevelBox(2.2, 1.1, 0.2, 0.06), { pos: [0, hipY + torsoH * 0.75, 0.98] }), accent, METAL_FINISH),
    part("ChestLight", place(cylinder(0.19, 0.1, q.segments + 4), { pos: [0, hipY + torsoH * 0.75, 1.12], rot: [Math.PI / 2, 0, 0] }), glow, GLOW_FINISH),
    part("Neck", place(cylinder(0.36, 0.45, q.segments, 0.32), { pos: [0, hipY + torsoH + 0.62, 0] }), DARK_METAL, DARK_METAL_FINISH),
    part("Head", place(bevelBox(1.8, 1.55, 1.6, 0.2), { pos: [0, hipY + torsoH + 1.5, 0] }), metal, METAL_FINISH),
    part("Visor", place(bevelBox(1.35, 0.38, 0.16, 0.07), { pos: [0, hipY + torsoH + 1.62, 0.8] }), glow, GLOW_FINISH),
    part("Antenna", place(cylinder(0.05, 0.9, 6), { pos: [0.5, hipY + torsoH + 2.65, 0] }), DARK_METAL, DARK_METAL_FINISH),
    part("AntennaTip", place(sphere(0.12, q.segments, q.rings), { pos: [0.5, hipY + torsoH + 3.12, 0] }), glow, GLOW_FINISH),
  ];
  for (const side of [-1, 1]) {
    const label = side < 0 ? "L" : "R";
    parts.push(part(`Shoulder${label}`, place(bevelBox(1.05, 0.8, 1.3, 0.18), { pos: [side * 2.05, hipY + torsoH + 0.25, 0] }), accent, METAL_FINISH));
    const shoulder: Vec3 = [side * 2.15, hipY + torsoH + 0.05, 0];
    const elbow: Vec3 = [side * 2.45, hipY + 1.3, 0.05];
    const wrist: Vec3 = [side * 2.3, hipY - 0.7, 0.18];
    parts.push(part(`UpperArm${label}`, limb(shoulder, elbow, 0.32, q.segments + 2, 0.27), metal, METAL_FINISH));
    parts.push(part(`Elbow${label}`, place(sphere(0.33, q.segments + 2, q.rings), { pos: elbow }), DARK_METAL, DARK_METAL_FINISH));
    parts.push(part(`Forearm${label}`, limb(elbow, wrist, 0.29, q.segments + 2, 0.34), metal, METAL_FINISH));
    parts.push(part(`Hand${label}`, place(bevelBox(0.65, 0.55, 0.7, 0.14), { pos: [wrist[0], wrist[1] - 0.2, wrist[2]] }), DARK_METAL, DARK_METAL_FINISH));
    const hip: Vec3 = [side * 0.78, hipY - 0.45, 0];
    const knee: Vec3 = [side * 0.85, 1.75, 0.12];
    const ankle: Vec3 = [side * 0.85, 0.35, 0.05];
    parts.push(part(`Thigh${label}`, limb(hip, knee, 0.36, q.segments + 2, 0.3), metal, METAL_FINISH));
    parts.push(part(`Knee${label}`, place(sphere(0.34, q.segments + 2, q.rings), { pos: knee }), accent, METAL_FINISH));
    parts.push(part(`Shin${label}`, limb(knee, ankle, 0.3, q.segments + 2, 0.33), DARK_METAL, DARK_METAL_FINISH));
    parts.push(part(`Foot${label}`, place(bevelBox(1.15, 0.36, 1.75, 0.08), { pos: [side * 0.85, 0.18, 0.28] }), DARK_METAL, DARK_METAL_FINISH));
    parts.push(part(`Toe${label}`, place(bevelBox(1.05, 0.22, 0.42, 0.05), { pos: [side * 0.85, 0.14, 1.12] }), accent, METAL_FINISH));
  }
  // Panel seams and rivets: small, readable manufacturing detail.
  for (let i = 0; i < 4; i += 1) {
    parts.push(part(`Vent${i + 1}`, place(bevelBox(0.12, 0.6, 0.1, 0.02), { pos: [-0.6 + i * 0.4, hipY + torsoH * 0.35, 0.98] }), DARK_METAL, DARK_METAL_FINISH));
  }
  for (let i = 0; i < 6; i += 1) {
    parts.push(part(`Rivet${i + 1}`, place(sphere(0.07, q.segments, q.rings), { pos: [-1.2 + i * 0.48, hipY + torsoH + 0.42, 0.98] }), METAL, METAL_FINISH));
  }
  return parts;
};

const rock: Recipe = (rng, q, look) => {
  const parts: Part[] = [];
  const chunks = 4 + Math.round(rng() * (1 + q.extra));
  let topSize = 1;
  for (let i = 0; i < chunks; i += 1) {
    const a = (i / chunks) * TAU + rng() * 0.8;
    const size = between(rng, 1, 2.2);
    topSize = Math.max(topSize, size);
    parts.push(
      part(
        `Rock${i + 1}`,
        place(facet(roughen(roundedBox(size * 1.7, size * 1.3, size * 1.6, size * 0.5, 3), 0.22, 1.1, i + 200)), {
          pos: [Math.cos(a) * between(rng, 0.3, 1.6), size * between(rng, 0.42, 0.6), Math.sin(a) * between(rng, 0.3, 1.6)],
          rot: [rng() * 0.8, rng() * TAU, rng() * 0.8],
          scale: [1, between(rng, 0.55, 0.82), between(rng, 0.8, 1.1)],
        }),
        look.mossy && i % 3 === 0 ? mix(look.stone, look.moss, 0.35) : i % 4 === 0 ? shade(look.stone, 0.8) : look.stone,
        STONE_FINISH,
      ),
    );
  }
  // Moss grows as a flat patch on the crown, not as separate floating balls.
  if (look.mossy) {
    parts.push(
      part(
        "MossCrown",
        place(sphere(topSize * 0.82, q.segments + 4, q.rings + 2, { noise: 0.22, seed: 240 }), {
          pos: [0, topSize * 0.62, 0],
          scale: [1.25, 0.22, 1.1],
        }),
        look.moss,
      ),
    );
  }
  if (look.glowing) {
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * TAU + rng();
      parts.push(
        part(
          `Crystal${i + 1}`,
          place(cylinder(between(rng, 0.26, 0.42), between(rng, 0.8, 1.7), 6, 0), {
            pos: [Math.cos(a) * between(rng, 0.5, 1.1), topSize * 0.82 + 0.5, Math.sin(a) * between(rng, 0.5, 1.1)],
            rot: [between(rng, -0.35, 0.35), rng() * TAU, between(rng, -0.35, 0.35)],
          }),
          look.glow ?? CYAN,
          GLOW_FINISH,
        ),
      );
    }
  }
  return parts;
};

const barrel: Recipe = (rng, q, look) => {
  const r = between(rng, 1.05, 1.4);
  const h = between(rng, 2.5, 3.1);
  const belly = r * 1.14;
  const profile: Array<[number, number]> = [
    [r * 0.88, 0], [r * 0.98, h * 0.12], [belly, h * 0.44], [belly * 0.99, h * 0.6], [r * 0.98, h * 0.9], [r * 0.88, h],
  ];
  const parts: Part[] = [
    // A faceted body reads as individual staves instead of a smooth drum.
    part("Staves", facet(lathe(profile, Math.max(12, q.segments), { caps: false })), look.wood, WOOD_FINISH),
    part("Lid", place(cylinder(r * 0.84, 0.16, q.segments + 6), { pos: [0, h - 0.02, 0] }), shade(look.wood, 0.74), WOOD_FINISH),
    part("Bottom", place(cylinder(r * 0.84, 0.14, q.segments + 6), { pos: [0, 0.06, 0] }), shade(look.wood, 0.6), WOOD_FINISH),
  ];
  // Iron hoops that follow the taper: a band parallel to the staves cannot leave a zigzag gap.
  const radiusAt = (y: number): number => {
    for (let i = 1; i < profile.length; i += 1) {
      const [r0, y0] = profile[i - 1];
      const [r1, y1] = profile[i];
      if (y <= y1 || i === profile.length - 1) {
        const t = Math.min(1, Math.max(0, (y - y0) / (y1 - y0 || 1)));
        return r0 + (r1 - r0) * t;
      }
    }
    return profile[profile.length - 1][0];
  };
  const hoopBands: Geometry[] = [];
  for (const centre of [h * 0.16, h * 0.45, h * 0.78]) {
    const y0 = centre - 0.09;
    const y1 = centre + 0.09;
    const r0 = radiusAt(y0);
    const r1 = radiusAt(y1);
    hoopBands.push(lathe([
      [r0 + 0.01, y0], [r0 + 0.075, y0 + 0.025], [r1 + 0.075, y1 - 0.025], [r1 + 0.01, y1],
    ], 12, { caps: false }));
  }
  parts.push(part("Hoops", merge(...hoopBands), look.metal ?? DARK_METAL, METAL_FINISH));
  parts.push(part("LidBand", place(cylinder(r * 0.7, 0.04, q.segments + 6), { pos: [0, h + 0.09, 0] }), shade(look.wood, 0.62), WOOD_FINISH));
  return parts;
};

const lamp: Recipe = (rng, q, look) => {
  const h = between(rng, 5, 7);
  const glow = look.glow ?? FLAME;
  const metal = look.metal ?? DARK_METAL;
  return [
    part("Base", place(cylinder(0.78, 0.45, q.segments + 4, 0.62), { pos: [0, 0.22, 0] }), look.stone, STONE_FINISH),
    part("BaseRing", place(torus(0.55, 0.08, q.segments + 6, q.rings), { pos: [0, 0.48, 0] }), metal, METAL_FINISH),
    part("Post", place(cylinder(0.18, h, q.segments + 2, 0.14), { pos: [0, h / 2, 0] }), metal, METAL_FINISH),
    part("PostCollar", place(torus(0.26, 0.06, q.segments + 6, q.rings), { pos: [0, h * 0.55, 0] }), GOLD, METAL_FINISH),
    part("Arm", place(bevelBox(1.7, 0.16, 0.16, 0.04), { pos: [0.75, h - 0.15, 0] }), metal, METAL_FINISH),
    part("Hook", place(torus(0.2, 0.04, q.segments + 4, q.rings), { pos: [1.45, h - 0.35, 0], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH),
    part("LanternGlass", place(bevelBox(0.62, 0.85, 0.62, 0.06), { pos: [1.45, h - 1.0, 0] }), glow, GLOW_FINISH),
    part("LanternTop", place(cylinder(0.52, 0.24, 4, 0.15), { pos: [1.45, h - 0.48, 0], rot: [0, Math.PI / 4, 0] }), metal, METAL_FINISH),
    part("LanternBottom", place(bevelBox(0.66, 0.16, 0.66, 0.04), { pos: [1.45, h - 1.48, 0] }), metal, METAL_FINISH),
    part("LanternPost", place(cylinder(0.05, 0.55, 6), { pos: [1.45, h + 0.25, 0] }), metal, METAL_FINISH),
  ];
};

const vehicle: Recipe = (rng, q, look) => {
  const len = between(rng, 8, 10);
  const wid = between(rng, 3.4, 4.2);
  const accent = look.accent ?? RED;
  const glass = look.glow ?? GLASS;
  const parts: Part[] = [
    part("Chassis", place(bevelBox(len, 0.7, wid, 0.14), { pos: [0, 1.05, 0] }), DARK_METAL, DARK_METAL_FINISH),
    part("Body", place(bevelBox(len * 0.94, 1.4, wid * 0.98, 0.28), { pos: [0, 1.95, 0] }), accent, { metallic: 0.35, roughness: 0.32 }),
    part("Hood", place(bevelBox(len * 0.3, 0.6, wid * 0.86, 0.16), { pos: [len * 0.31, 2.55, 0] }), shade(accent, 0.9), { metallic: 0.35, roughness: 0.32 }),
    part("Cabin", place(frustum(wid * 0.8, 1.7, len * 0.4, 0.62), { pos: [0, 3.16, -len * 0.03], rot: [0, Math.PI / 2, 0] }), glass, GLASS_FINISH),
    part("CabinFrame", place(bevelBox(len * 0.42, 0.12, wid * 0.82, 0.03), { pos: [0, 3.02, -len * 0.03] }), DARK_METAL, METAL_FINISH),
    part("RearWing", place(bevelBox(len * 0.16, 0.14, wid * 0.94, 0.04), { pos: [-len * 0.34, 2.86, 0] }), DARK_METAL, METAL_FINISH),
  ];
  for (const [i, [x, z]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
    const wx = (x * len) / 2.65;
    const wz = (z * wid) / 2.02;
    parts.push(part(`Wheel${i + 1}`, place(cylinder(1.02, 0.62, q.segments + 6), { pos: [wx, 1.02, wz], rot: [Math.PI / 2, 0, 0] }), [0.11, 0.11, 0.13, 1], { metallic: 0.05, roughness: 0.9 }));
    parts.push(part(`Rim${i + 1}`, place(cylinder(0.52, 0.66, q.segments + 4), { pos: [wx, 1.02, wz], rot: [Math.PI / 2, 0, 0] }), METAL, METAL_FINISH));
    parts.push(part(`Hub${i + 1}`, place(cylinder(0.18, 0.7, q.segments), { pos: [wx, 1.02, wz], rot: [Math.PI / 2, 0, 0] }), GOLD, METAL_FINISH));
    parts.push(part(`Fender${i + 1}`, place(bevelBox(2.5, 0.3, 0.6, 0.1), { pos: [wx, 2.0, wz * 1.12] }), DARK_METAL, DARK_METAL_FINISH));
  }
  for (const side of [-1, 1]) {
    parts.push(part(`Headlight${side < 0 ? "L" : "R"}`, place(bevelBox(0.3, 0.34, 0.5, 0.06), { pos: [len * 0.47, 2.18, side * wid * 0.3] }), look.glow ?? [1, 0.92, 0.7, 1], GLOW_FINISH));
    parts.push(part(`Taillight${side < 0 ? "L" : "R"}`, place(bevelBox(0.22, 0.26, 0.42, 0.05), { pos: [-len * 0.47, 2.16, side * wid * 0.32] }), RED, GLOW_FINISH));
  }
  parts.push(part("BumperF", place(bevelBox(0.4, 0.3, wid * 0.96, 0.08), { pos: [len * 0.5, 1.05, 0] }), METAL, METAL_FINISH));
  parts.push(part("BumperR", place(bevelBox(0.4, 0.3, wid * 0.96, 0.08), { pos: [-len * 0.5, 1.05, 0] }), METAL, METAL_FINISH));
  return parts;
};

const arch: Recipe = (rng, q, look) => {
  const span = between(rng, 4.4, 5.6);
  const pillarH = between(rng, 4.0, 4.8);
  const thickness = between(rng, 0.95, 1.15);
  const radius = span / 2;
  const parts: Part[] = [];

  // Stepped bases and tapered pillars carry the arch, with a capital at the springing.
  for (const side of [-1, 1]) {
    const label = side < 0 ? "L" : "R";
    const x = side * radius;
    parts.push(part(`Base${label}`, place(bevelBox(1.9, 0.5, 2.1, 0.1, 2), { pos: [x, 0.25, 0] }), DARK_STONE, STONE_FINISH));
    parts.push(part(`Pillar${label}`, place(lathe([[0.72, 0], [0.64, 0.24], [0.58, pillarH * 0.5], [0.62, pillarH - 0.1], [0.7, pillarH]], q.segments + 2), { pos: [x, 0.5, 0] }), look.stone, STONE_FINISH));
    parts.push(part(`Capital${label}`, place(bevelBox(1.62, 0.34, 1.62, 0.08), { pos: [x, 0.5 + pillarH + 0.14, 0] }), shade(look.stone, 0.86), STONE_FINISH));
  }
  const springY = 0.5 + pillarH + 0.36;
  parts.push(part("Arch", place(archBand(radius, thickness, 1.45, q.segments + 2), { pos: [0, springY, 0] }), look.stone, STONE_FINISH));
  parts.push(part("Keystone", place(bevelBox(0.78, thickness + 0.26, 1.5, 0.06), { pos: [0, springY + radius, 0] }), shade(look.accent ?? look.stone, 0.9), STONE_FINISH));

  // Moss clings to the pillars and the footing, where damp stone would really be green.
  const moss: Geometry[] = [];
  for (let i = 0; i < 6; i += 1) {
    const side = i % 2 ? 1 : -1;
    const a = rng() * TAU;
    moss.push(place(sphere(between(rng, 0.15, 0.26), q.segments, q.rings, { noise: 0.3, seed: i + 300 }), {
      pos: [side * radius + Math.cos(a) * 0.5, between(rng, 0.7, pillarH * 0.85), Math.sin(a) * 0.5],
      scale: [1.2, 1.6, 1.2],
    }));
  }
  parts.push(part("Moss", merge(...moss), look.moss));

  for (let i = 0; i < 3; i += 1) {
    const a = rng() * TAU;
    parts.push(part(`Rubble${i + 1}`, place(facet(roughen(roundedBox(between(rng, 0.4, 0.7), 0.36, 0.5, 0.2, 3), 0.2, 1.2, i + 310)), {
      pos: [Math.cos(a) * between(rng, radius + 1.2, radius + 2), 0.1, Math.sin(a) * between(rng, 1.4, 2.2)],
    }), look.stone, STONE_FINISH));
  }
  return parts;
};

const sign: Recipe = (rng, q, look) => {
  const h = between(rng, 3.4, 4.4);
  return [
    part("Post", place(bevelBox(0.36, h, 0.36, 0.06), { pos: [0, h / 2, 0] }), shade(look.wood, 0.8), WOOD_FINISH),
    part("Base", place(bevelBox(0.8, 0.3, 0.8, 0.06), { pos: [0, 0.15, 0] }), DARK_STONE, STONE_FINISH),
    part("Board", place(bevelBox(2.7, 1.4, 0.24, 0.06), { pos: [0, h - 0.7, 0.08] }), look.wood, WOOD_FINISH),
    part("FrameTop", place(bevelBox(2.9, 0.16, 0.3, 0.04), { pos: [0, h - 0.02, 0.08] }), shade(look.wood, 0.7), WOOD_FINISH),
    part("FrameBottom", place(bevelBox(2.9, 0.16, 0.3, 0.04), { pos: [0, h - 1.38, 0.08] }), shade(look.wood, 0.7), WOOD_FINISH),
    part("Mark", place(bevelBox(1.6, 0.18, 0.06, 0.02), { pos: [0, h - 0.55, 0.23] }), look.accent ?? CREAM, { metallic: 0.1, roughness: 0.7 }),
    part("MarkLow", place(bevelBox(1.1, 0.14, 0.06, 0.02), { pos: [0, h - 0.9, 0.23] }), look.accent ?? CREAM, { metallic: 0.1, roughness: 0.7 }),
    part("Lantern", place(sphere(0.22, q.segments, q.rings), { pos: [1.6, h - 0.2, 0.15] }), look.glow ?? FLAME, GLOW_FINISH),
  ];
};

const fence: Recipe = (rng, q, look) => {
  const parts: Part[] = [];
  const posts = 4 + Math.round(rng() * 3);
  for (let i = 0; i < posts; i += 1) {
    const x = i * 1.7;
    parts.push(part(`Post${i + 1}`, place(bevelBox(0.32, 2.5, 0.32, 0.05), { pos: [x, 1.25, 0] }), shade(look.wood, 0.75), WOOD_FINISH));
    parts.push(part(`PostCap${i + 1}`, place(cylinder(0.22, 0.26, 6, 0), { pos: [x, 2.62, 0] }), shade(look.wood, 0.68), WOOD_FINISH));
    if (i < posts - 1) {
      for (const y of [1.55, 0.85]) {
        parts.push(part(`Rail${i + 1}_${y}`, place(bevelBox(1.72, 0.18, 0.14, 0.04), { pos: [x + 0.85, y, 0] }), look.wood, WOOD_FINISH));
      }
    }
  }
  for (let i = 0; i < posts - 1; i += 1) {
    parts.push(part(`Picket${i + 1}`, place(bevelBox(0.14, 1.9, 0.1, 0.03), { pos: [i * 1.7 + 0.85, 1.15, 0.02] }), shade(look.wood, 0.92), WOOD_FINISH));
  }
  void q;
  return parts;
};

const campfire: Recipe = (rng, q, look) => {
  const parts: Part[] = [];
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TAU;
    parts.push(part(`Log${i + 1}`, place(cylinder(0.28, 2.7, q.segments + 2, 0.22), { pos: [Math.cos(a) * 0.5, 0.42, Math.sin(a) * 0.5], rot: [Math.PI / 2, a, 0] }), shade(look.wood, 0.75), WOOD_FINISH));
  }
  for (let i = 0; i < 7; i += 1) {
    const a = (i / 7) * TAU;
    parts.push(part(`Stone${i + 1}`, place(sphere(between(rng, 0.4, 0.55), q.segments, q.rings, { noise: 0.2, seed: i + 400 }), { pos: [Math.cos(a) * 1.65, 0.14, Math.sin(a) * 1.65], scale: [1, 0.55, 1] }), look.stone, STONE_FINISH));
  }
  for (let i = 0; i < 3; i += 1) {
    parts.push(part(`Flame${i + 1}`, place(cylinder(0.75 - i * 0.18, 1.9 - i * 0.3, q.segments + 4, 0), { pos: [Math.cos(i * 2.1) * 0.18, 1.2 + i * 0.18, Math.sin(i * 2.1) * 0.18], rot: [Math.sin(i) * 0.22, 0, Math.cos(i) * 0.22] }), i === 0 ? FLAME : i === 1 ? [1, 0.48, 0.1, 1] : [1, 0.86, 0.4, 1], GLOW_FINISH));
  }
  return parts;
};

const well: Recipe = (rng, q, look) => {
  const r = between(rng, 1.5, 1.9);
  const h = between(rng, 1.5, 1.95);
  const parts: Part[] = [];

  // Two staggered courses of stone blocks build the wall, so it reads as masonry, not a pipe.
  const blocks: Geometry[] = [];
  const courses = 2;
  const perCourse = 11;
  const courseH = (h - 0.34) / courses;
  for (let c = 0; c < courses; c += 1) {
    for (let i = 0; i < perCourse; i += 1) {
      const a = ((i + (c % 2) * 0.5) / perCourse) * TAU;
      blocks.push(place(bevelBox((TAU * r) / perCourse - 0.055, courseH - 0.05, 0.42, 0.06), {
        pos: [Math.cos(a) * r, courseH / 2 + c * courseH, Math.sin(a) * r],
        rot: [0, -a, 0],
      }));
    }
  }
  parts.push(part("Wall", merge(...blocks), look.stone, STONE_FINISH));
  // The core is a open tube, so the shaft is hollow and the water actually shows.
  parts.push(part("Mortar", place(lathe([[r * 1.03, 0], [r * 1.03, h - 0.3], [r * 0.82, h - 0.3], [r * 0.82, 0]], q.segments + 8, { caps: false }), { pos: [0, 0, 0] }), shade(look.stone, 0.58), STONE_FINISH));
  // A hollow rim, so the well is open and you can see the water below.
  parts.push(part("Rim", place(lathe([
    [r * 1.01, 0], [r * 1.07, 0.05], [r * 1.07, 0.17], [r * 1.0, 0.22], [r * 0.84, 0.22], [r * 0.84, 0],
  ], q.segments + 8, { caps: false }), { pos: [0, h - 0.3, 0] }), DARK_STONE, STONE_FINISH));
  parts.push(part("Water", place(cylinder(r * 0.8, 0.1, q.segments + 8), { pos: [0, h * 0.34, 0] }), mix(look.glow ?? GLASS, [0.04, 0.14, 0.24, 1], 0.6), { metallic: 0.3, roughness: 0.05 }));

  const rimY = h + 0.02;
  // The posts stand on the rim itself, and the roof has to overhang the wall: a roof narrower
  // than the well reads as a lid floating over a hole.
  for (const side of [-1, 1]) {
    parts.push(part(`Post${side < 0 ? "L" : "R"}`, place(bevelBox(0.3, 2.7, 0.3, 0.06), { pos: [side * r * 0.92, rimY + 1.35, 0] }), look.wood, WOOD_FINISH));
    parts.push(part(`PostFoot${side < 0 ? "L" : "R"}`, place(bevelBox(0.46, 0.16, 0.46, 0.05), { pos: [side * r * 0.92, rimY + 0.06, 0] }), DARK_METAL, METAL_FINISH));
  }
  parts.push(part("Beam", place(bevelBox(r * 2.1, 0.26, 0.3, 0.06), { pos: [0, rimY + 2.5, 0] }), shade(look.wood, 0.8), WOOD_FINISH));
  parts.push(part("Roof", place(gableRoof(r * 1.95, r * 2.05, 0.85, 0.22, 0.16), { pos: [0, rimY + 2.62, 0] }), look.accent ?? RED, { metallic: 0, roughness: 0.6 }));
  parts.push(part("Winch", place(cylinder(0.16, r * 1.5, q.segments), { pos: [0, rimY + 2.18, 0], rot: [0, 0, Math.PI / 2] }), DARK_WOOD, WOOD_FINISH));
  parts.push(part("Crank", place(bevelBox(0.1, 0.5, 0.1, 0.03), { pos: [r * 0.76, rimY + 2.18, 0.34] }), DARK_METAL, METAL_FINISH));
  const ropeTop = rimY + 2.16;
  const bucketY = rimY + 0.75;
  parts.push(part("Rope", place(cylinder(0.035, ropeTop - bucketY, 6), { pos: [0, (ropeTop + bucketY) / 2, 0] }), [0.55, 0.48, 0.35, 1], { roughness: 0.95 }));
  parts.push(part("Bucket", place(lathe([[0.3, 0], [0.36, 0.1], [0.4, 0.44], [0.36, 0.46]], q.segments + 2, { caps: false }), { pos: [0, bucketY, 0] }), shade(look.wood, 0.75), WOOD_FINISH));
  parts.push(part("BucketBand", place(cylinder(0.405, 0.08, q.segments + 2), { pos: [0, bucketY + 0.4, 0] }), METAL, METAL_FINISH));
  return parts;
};

/* ------------------------------------------------------------------ */
/* Prompt-led creature sculptor. There is no language model here: the  */
/* prompt picks a body plan and the features it names, and the same    */
/* sculpting kit that builds the prop library builds the anatomy.      */
/* ------------------------------------------------------------------ */

type CreaturePlan = "quadruped" | "bird" | "fish" | "humanoid" | "serpent" | "chitin" | "tentacled";

type CreatureFeatures = {
  species: string;
  wings: boolean;
  horns: boolean;
  tail: "none" | "plain" | "long" | "bushy" | "spiky";
  beak: boolean;
  armour: boolean;
  crown: boolean;
  cape: boolean;
  spots: boolean;
  longNeck: boolean;
  bigHead: boolean;
  flying: boolean;
  weapon: "sword" | "staff" | null;
  size: number;
  mane: boolean;
  hooves: boolean;
  muzzle: "short" | "long" | "pointed";
};

type CreatureStyle = {
  body: Rgba;
  belly: Rgba;
  limb: Rgba;
  accent: Rgba;
  eye: Rgba;
  finish: Finish;
  eyeFinish: Finish;
  mechanical: boolean;
};

const CREATURE_NAMES: Array<{ plan: CreaturePlan; names: string[] }> = [
  { plan: "quadruped", names: ["dragon", "wyvern", "drake", "dinosaur", "trex", "raptor", "lizard", "gecko", "crocodile", "alligator", "turtle", "tortoise", "frog", "toad", "salamander", "fox", "wolf", "dog", "puppy", "cat", "kitten", "bear", "horse", "pony", "deer", "stag", "elk", "moose", "cow", "bull", "pig", "boar", "sheep", "goat", "rabbit", "bunny", "hare", "lion", "tiger", "leopard", "cheetah", "panther", "elephant", "rhino", "hippo", "giraffe", "camel", "llama", "mouse", "rat", "squirrel", "hedgehog", "badger", "otter", "beaver", "raccoon", "monkey", "ape", "gorilla", "unicorn", "pegasus", "griffin", "gryphon", "yeti", "bigfoot"] },
  { plan: "bird", names: ["bird", "hummingbird", "eagle", "hawk", "falcon", "owl", "parrot", "raven", "crow", "sparrow", "robin", "dove", "pigeon", "duck", "goose", "swan", "chicken", "rooster", "penguin", "ostrich", "peacock", "phoenix", "bat", "pterodactyl"] },
  { plan: "fish", names: ["fish", "shark", "whale", "dolphin", "orca", "koi", "goldfish", "salmon", "tuna", "eel", "ray", "squid", "seahorse", "piranha", "swordfish", "anglerfish"] },
  { plan: "humanoid", names: ["person", "human", "character", "knight", "warrior", "wizard", "mage", "witch", "king", "queen", "prince", "princess", "goblin", "orc", "troll", "ogre", "elf", "dwarf", "zombie", "skeleton", "alien", "astronaut", "ninja", "pirate", "chef", "farmer", "hero", "villain", "angel", "demon", "vampire", "santa"] },
];

/**
 * Animals the four base plans did not name. Without these, a prompt like "an axolotl" reached the
 * composer, which had no anatomy for it and produced the same bare block for every such animal.
 */
const EXTRA_CREATURE_NAMES: Array<{ plan: CreaturePlan; names: string[] }> = [
  { plan: "quadruped", names: ["axolotl", "newt", "iguana", "chameleon", "komodo", "skink", "panda", "koala", "sloth", "lemur", "ferret", "weasel", "stoat", "mole", "bison", "buffalo", "yak", "ox", "donkey", "mule", "alpaca", "gazelle", "antelope", "hyena", "jackal", "coyote", "lynx", "bobcat", "jaguar", "puma", "cougar", "ocelot", "wombat", "quokka", "marmot", "chipmunk", "porcupine", "armadillo", "anteater", "tapir", "okapi", "seal", "walrus", "manatee", "kangaroo", "wallaby", "triceratops", "stegosaurus", "brachiosaurus", "ankylosaurus", "mammoth", "sasquatch"] },
  { plan: "bird", names: ["flamingo", "toucan", "pelican", "stork", "heron", "egret", "ibis", "seagull", "gull", "albatross", "woodpecker", "kingfisher", "cardinal", "magpie", "finch", "canary", "budgie", "cockatoo", "macaw", "vulture", "condor", "kookaburra", "kiwi", "dodo", "roadrunner", "quail", "turkey", "puffin", "loon"] },
  { plan: "fish", names: ["clownfish", "pufferfish", "angelfish", "stingray", "manta", "narwhal", "beluga", "barracuda", "catfish", "cod", "herring", "sardine", "anchovy", "marlin", "sailfish", "grouper", "snapper", "trout", "carp", "betta", "guppy", "minnow", "bass", "haddock", "halibut", "flounder"] },
  { plan: "humanoid", names: ["soldier", "guard", "samurai", "viking", "barbarian", "paladin", "archer", "ranger", "bandit", "thief", "rogue", "assassin", "mummy", "minotaur", "cyborg", "scientist", "doctor", "explorer", "pilot", "diver", "royal"] },
  { plan: "serpent", names: ["snake", "serpent", "python", "cobra", "viper", "anaconda", "rattlesnake", "boa", "adder", "mamba", "worm", "earthworm", "leech", "eel", "moray", "lamprey"] },
  { plan: "chitin", names: ["spider", "tarantula", "scorpion", "crab", "lobster", "shrimp", "prawn", "crayfish", "beetle", "ant", "cockroach", "centipede", "millipede", "tick", "ladybug", "ladybird", "dragonfly"] },
  { plan: "tentacled", names: ["octopus", "squid", "jellyfish", "anemone", "kraken", "cuttlefish", "nautilus", "hydra"] },
];

/** Finds the creature the prompt is about, with the word position it appeared at. */
function findCreature(prompt: string): { plan: CreaturePlan; name: string; at: number } | null {
  const words = prompt.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const matches = (word: string, name: string) => word === name || word === `${name}s` || word === `${name}es` || (name.endsWith("y") && word === `${name.slice(0, -1)}ies`);
  for (const entry of [...CREATURE_NAMES, ...EXTRA_CREATURE_NAMES]) {
    for (const name of entry.names) {
      const at = words.findIndex((word) => matches(word, name));
      if (at >= 0) return { plan: entry.plan, name, at };
    }
  }
  return null;
}

function readCreatureFeatures(prompt: string): CreatureFeatures {
  const text = prompt.toLowerCase();
  const species = findCreature(prompt)?.name ?? "";
  const horseLike = /^(horse|pony|stallion|mare|unicorn|zebra|donkey|mule)$/.test(species);
  const deerLike = /^(deer|stag|elk|moose|giraffe|camel|llama|alpaca)$/.test(species);
  const hoofed = horseLike || deerLike || /^(cow|bull|ox|bison|buffalo|yak|goat|sheep|ram|pig|boar)$/.test(species);
  const pointedSnout = /^(fox|wolf|dog|puppy|coyote|jackal)$/.test(species);
  const denied = (word: string) => new RegExp(`\\b(no|without|missing)\\s+(\\w+\\s+)?${word}\\b`).test(text);
  const tail: CreatureFeatures["tail"] = denied("tail")
    ? "none"
    : /\b(bushy|fluffy|plumed|feathered tail)\b/.test(text)
      ? "bushy"
      : /\b(spiky|spiked|barbed|bladed tail)\b/.test(text)
        ? "spiky"
        : /\b(fox|wolf|squirrel|raccoon)\b/.test(text) && !/\blong tail\b/.test(text)
          ? "bushy"
          : /\b(tail|dragon|fox|wolf|lion|tiger|horse|unicorn|pegasus|griffin|crocodile|lizard|dinosaur|raptor|monkey|cat|dog|squirrel)\b/.test(text)
            ? "long"
            : "plain";
  return {
    species,
    wings: !denied("wings") && /\b(wings|winged|feathers|feathered|dragon|phoenix|pegasus|griffin|gryphon|bat|bird|eagle|hawk|owl|raven|crow|parrot|hummingbird|pterodactyl)\b/.test(text),
    horns: !denied("horns") && /\b(horns|horned|antlers|antlered|dragon|unicorn|goat|deer|stag|elk|moose|demon|devil)\b/.test(text),
    tail,
    beak: /\b(beak|beaked|bird|eagle|hawk|falcon|owl|parrot|raven|crow|sparrow|robin|dove|pigeon|duck|goose|swan|chicken|rooster|penguin|ostrich|peacock|phoenix|hummingbird|pterodactyl)\b/.test(text),
    armour: /\b(armor|armour|armoured|armored|plated|plating|knight|paladin|warrior|mech|gladiator|samurai)\b/.test(text),
    crown: /\b(crown|crowned|king|queen|royal|prince|princess|tiara|regal)\b/.test(text),
    cape: /\b(cape|cloak|caped|wizard|mage|vampire|hero|villain|king|queen)\b/.test(text),
    spots: /\b(spot|spots|spotted|speckled|dalmatian|leopard|giraffe|freckled)\b/.test(text),
    longNeck: /\b(long neck|long-necked|giraffe|swan|brachiosaurus|dragon)\b/.test(text) || horseLike || deerLike,
    bigHead: /\b(cute|chibi|kawaii|cartoon|big head|big-headed|puppy|kitten|bunny|baby)\b/.test(text),
    flying: /\b(flying|hovering|soaring|in flight|spread wings|wings spread|winged|wings)\b/.test(text),
    weapon: /\b(sword|blade|katana|greatsword|axe)\b/.test(text) ? "sword" : /\b(staff|wand|scepter|sceptre|spear)\b/.test(text) ? "staff" : null,
    size: /\b(giant|huge|massive|colossal|titanic|enormous)\b/.test(text) ? 1.55 : /\b(tiny|small|little|mini|baby|kawaii|chibi)\b/.test(text) ? 0.62 : 1,
    mane: horseLike || species === "lion" || /\bmane\b/.test(text),
    hooves: hoofed,
    muzzle: horseLike || deerLike || /^(cow|bull|ox|bison|buffalo|yak|goat|sheep|ram|pig|boar)$/.test(species)
      ? "long"
      : pointedSnout ? "pointed" : "short",
  };
}

function creatureStyle(prompt: string, look: Look, plan: CreaturePlan): CreatureStyle {
  const text = prompt.toLowerCase();
  const mechanical = /\b(robot|robotic|mech|mechanical|cyber|cybernetic|android|steel|chrome|metal|metallic)\b/.test(text) && !/\b(wooden|stone|clay|organic)\b/.test(text);
  const stony = /\b(stone|rock|granite|marble|obsidian)\b/.test(text);
  const icy = /\b(ice|icy|frost|frozen|snowy|crystal|crystalline)\b/.test(text);
  const naturalByPlan: Record<CreaturePlan, Rgba> = {
    bird: [0.5, 0.58, 0.7, 1],
    fish: [0.26, 0.48, 0.66, 1],
    quadruped: [0.56, 0.4, 0.26, 1],
    humanoid: [0.62, 0.52, 0.42, 1],
    serpent: [0.3, 0.5, 0.26, 1],
    chitin: [0.34, 0.19, 0.14, 1],
    tentacled: [0.6, 0.32, 0.44, 1],
  };
  const natural: Rgba = naturalByPlan[plan];
  const body = look.accent ?? (mechanical ? METAL : stony ? STONE : icy ? [0.72, 0.87, 0.96, 1] : natural);
  const finish: Finish = mechanical ? METAL_FINISH : stony ? STONE_FINISH : icy ? GLASS_FINISH : { metallic: 0.02, roughness: 0.72 };
  const eye = look.glow ?? (mechanical ? CYAN : [0.07, 0.08, 0.1, 1]);
  return {
    body,
    belly: mix(body, WHITE, mechanical ? 0.12 : 0.5),
    limb: shade(body, 0.84),
    accent: look.metal ?? (look.accent ? mix(look.accent, WHITE, 0.28) : mix(body, WHITE, 0.32)),
    eye,
    finish,
    eyeFinish: look.glow || mechanical ? GLOW_FINISH : { metallic: 0.35, roughness: 0.15 },
    mechanical,
  };
}

function buildQuadruped(rng: Rng, q: Quality, look: Look, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = q.segments;
  const rings = q.rings;
  const parts: Part[] = [];
  const longMuzzle = features.muzzle === "long";
  const pointedMuzzle = features.muzzle === "pointed";
  const hipH = (longMuzzle ? 1.7 : 1.5) * s;
  const bodyLen = (features.longNeck ? (longMuzzle ? 3.4 : 3.1) : 2.7) * s;
  const bodyW = (longMuzzle ? 1.15 : 1.05) * s;
  const bodyH = (longMuzzle ? 1.38 : 1.1) * s;
  const bodyY = hipH + bodyH * 0.12;
  const bodyZ = 0.1 * s;

  // One merged torso: barrel, chest and haunch, so the silhouette is continuous.
  const skin = merge(
    place(sphere(1, seg + 4, rings + 2, { noise: 0.014, seed: 71 }), { pos: [0, bodyY, bodyZ], scale: [bodyW * 0.55, bodyH * 0.5, bodyLen * 0.5] }),
    place(sphere(1, seg + 2, rings, { noise: 0.014, seed: 72 }), { pos: [0, bodyY + 0.06 * s, bodyZ + bodyLen * 0.27], scale: [bodyW * 0.52, bodyH * 0.5, bodyLen * 0.26] }),
    place(sphere(1, seg + 2, rings, { noise: 0.014, seed: 73 }), { pos: [0, bodyY - 0.03 * s, bodyZ - bodyLen * 0.31], scale: [bodyW * 0.54, bodyH * 0.47, bodyLen * 0.22] }),
  );
  parts.push(part("Body", skin, style.body, style.finish));
  // A lighter chest patch is what reads as a fox rather than a red dog at this scale.
  // Hoofed animals do not need it, and on a horse it made the chest look like a dog's.
  if (!features.hooves) {
    parts.push(part("ChestPatch", place(sphere(1, seg, rings), { pos: [0, bodyY - bodyH * 0.14, bodyZ + bodyLen * 0.38], scale: [bodyW * 0.26, bodyH * 0.3, bodyLen * 0.17] }), style.belly, style.finish));
  }

  for (const [side, front] of [[-1, 1], [1, 1], [-1, -1], [1, -1]] as Array<[number, number]>) {
    const z = bodyZ + (front > 0 ? bodyLen * 0.3 : -bodyLen * 0.3);
    const x = side * bodyW * 0.4;
    const knee: Vec3 = [x, hipH * 0.55, z + (front > 0 ? 0.03 : -0.07) * s];
    const ankle: Vec3 = [x, 0.17 * s, z + (front > 0 ? 0.01 : -0.03) * s];
    const upperRadius = (longMuzzle ? 0.21 : 0.17) * s;
    const lowerRadius = (longMuzzle ? 0.115 : 0.115) * s;
    parts.push(part(
      `Leg${front > 0 ? "Front" : "Back"}${side > 0 ? "R" : "L"}`,
      merge(limb([x, hipH, z], knee, upperRadius, seg + 2, lowerRadius), limb(knee, ankle, lowerRadius, seg + 2, (longMuzzle ? 0.08 : 0.09) * s)),
      style.limb,
      style.finish,
    ));
    if (features.hooves) {
      parts.push(part(
        `Hoof${front > 0 ? "Front" : "Back"}${side > 0 ? "R" : "L"}`,
        place(bevelBox((longMuzzle ? 0.28 : 0.23) * s, (longMuzzle ? 0.18 : 0.16) * s, (longMuzzle ? 0.34 : 0.3) * s, 0.035), { pos: [x, 0.09 * s, ankle[2] + 0.05 * s] }),
        shade(style.limb, 0.45),
        { metallic: 0.02, roughness: 0.62 },
      ));
    } else {
      parts.push(part(`Paw${front > 0 ? "Front" : "Back"}${side > 0 ? "R" : "L"}`, place(sphere(0.13 * s, seg, rings), { pos: [x, 0.1 * s, ankle[2] + 0.06 * s], scale: [1, 0.72, 1.3] }), style.limb, style.finish));
    }
    if (style.mechanical) parts.push(part(`Knee${front}${side}`, place(torus(0.12 * s, 0.028 * s, seg, 6), { pos: [x, hipH * 0.55, z], rot: [Math.PI / 2, 0, 0] }), style.accent, METAL_FINISH));
  }

  const headR = 0.4 * s * (features.bigHead ? 1.28 : 1) * (longMuzzle ? 1.2 : 1);
  const headY = hipH + bodyH * (features.longNeck ? (longMuzzle ? 0.95 : 1.55) : 0.95) + headR * 0.3;
  const headZ = bodyZ + bodyLen * (features.longNeck ? (longMuzzle ? 0.72 : 0.62) : 0.5);
  parts.push(part("Neck", limb([0, bodyY + bodyH * 0.3, bodyZ + bodyLen * 0.32], [0, headY - headR * 0.45, headZ - headR * 0.35], (longMuzzle ? 0.34 : 0.19) * s, seg + 2, (longMuzzle ? 0.24 : 0.15) * s), style.body, style.finish));
  parts.push(part("Head", place(sphere(headR, seg + 2, rings, { noise: 0.008, seed: 74 }), { pos: [0, headY, headZ], scale: [1, longMuzzle ? 0.88 : 0.94, longMuzzle ? 1.35 : 1.06] }), style.body, style.finish));
  // A tapered snout, not a second ball: the profile is most of what makes a head read as a head.
  const muzzleLen = headR * (longMuzzle ? 1.55 : pointedMuzzle ? 1.1 : 0.92);
  const muzzleR = headR * (longMuzzle ? 0.38 : pointedMuzzle ? 0.26 : 0.34);
  const muzzleTip = headR * (longMuzzle ? 0.26 : pointedMuzzle ? 0.08 : 0.13);
  parts.push(part("Muzzle", place(cylinder(muzzleR, muzzleLen, seg + 2, muzzleTip), { pos: [0, headY - headR * 0.22, headZ + headR * 0.62 + muzzleLen * 0.5], rot: [Math.PI / 2, 0, 0] }), style.body, style.finish));
  parts.push(part("Nose", place(sphere(headR * (longMuzzle ? 0.17 : 0.14), seg, rings), { pos: [0, headY - headR * 0.24, headZ + headR * 0.62 + muzzleLen * 0.98] }), style.eye, style.eyeFinish));
  for (const side of [-1, 1]) {
    parts.push(part(`Eye${side > 0 ? "R" : "L"}`, place(sphere(headR * 0.12, seg, rings), { pos: [side * headR * 0.52, headY + headR * 0.16, headZ + headR * 0.72] }), style.eye, style.eyeFinish));
  }
  if (features.horns) {
    for (const side of [-1, 1]) {
      parts.push(part(`Horn${side > 0 ? "R" : "L"}`, limb([side * headR * 0.35, headY + headR * 0.7, headZ - headR * 0.15], [side * headR * 0.72, headY + headR * 1.55, headZ - headR * 0.55], 0.105 * s, seg + 2, 0.02 * s), style.accent, style.finish));
    }
  } else {
    const earRadius = headR * (pointedMuzzle ? 0.42 : longMuzzle ? 0.3 : 0.34);
    const earHeight = headR * (pointedMuzzle ? 1.05 : longMuzzle ? 1.0 : 0.92);
    const earTilt = pointedMuzzle ? 0.42 : longMuzzle ? 0.12 : 0.3;
    const earSpread = pointedMuzzle ? 0.46 : longMuzzle ? 0.42 : 0.5;
    for (const side of [-1, 1]) {
      parts.push(part(`Ear${side > 0 ? "R" : "L"}`, place(lathe([[earRadius, 0], [headR * 0.035, earHeight]], seg, { caps: true, removeDegenerate: true }), { pos: [side * headR * earSpread, headY + headR * 0.55, headZ - headR * 0.08], rot: [0.1, 0, side * earTilt] }), style.body, style.finish));
    }
  }

  if (features.mane) {
    if (features.species === "lion") {
      parts.push(part("Mane", place(sphere(1, seg + 2, rings), { pos: [0, headY, headZ - headR * 0.35], scale: [headR * 1.38, headR * 1.3, headR * 0.62] }), shade(style.accent, 0.9), style.finish));
    } else {
      // A horse's mane is a crest along the top of the neck, not a collar around the head.
      const mane: Geometry[] = [];
      const maneSegments = Math.max(8, seg - 4);
      const maneRings = Math.max(6, rings - 2);
      const neckBase = [bodyY + bodyH * 0.3, bodyZ + bodyLen * 0.32] as const;
      const neckTop = [headY - headR * 0.45, headZ - headR * 0.35] as const;
      for (let i = 0; i < 6; i += 1) {
        const t = i / 5;
        const y = neckBase[0] + (neckTop[0] - neckBase[0]) * t + (0.24 - t * 0.04) * s;
        const z = neckBase[1] + (neckTop[1] - neckBase[1]) * t - 0.04 * s;
        mane.push(place(sphere(1, maneSegments, maneRings), { pos: [0, y, z], scale: [0.15 * s * (1 - t * 0.25), 0.3 * s, 0.24 * s] }));
      }
      parts.push(part("Mane", merge(...mane), shade(style.body, 0.3), style.finish));
    }
  }

  if (features.tail !== "none") {
    let from: Vec3 = [0, bodyY + 0.06 * s, bodyZ - bodyLen * 0.48];
    if (features.mane && features.hooves) {
      // A horse tail falls from the croup instead of curling up like a cat's.
      for (let i = 0; i < 4; i += 1) {
        const to: Vec3 = [0, from[1] - (i === 0 ? 0.2 : 0.24) * s, from[2] - 0.3 * s];
        parts.push(part(`Tail${i + 1}`, limb(from, to, (0.12 - i * 0.018) * s, seg, (0.1 - i * 0.018) * s), style.body, style.finish));
        from = to;
      }
      parts.push(part("TailTuft", limb(from, [0, from[1] - 0.55 * s, from[2] - 0.1 * s], 0.18 * s, seg, 0.06 * s), shade(style.body, 0.38), style.finish));
    } else {
      const steps = features.tail === "long" ? 4 : features.tail === "bushy" ? 2 : 3;
      const thickness = features.tail === "bushy" ? 1.55 : 1;
      const tailRise = features.tail === "bushy"
        ? (index: number) => (index === 0 ? 0.05 : -0.02)
        : (index: number) => (index === 0 ? 0.18 : 0.1);
      for (let i = 0; i < steps; i += 1) {
        const to: Vec3 = [0, from[1] + tailRise(i) * s, from[2] - (0.42 - i * 0.05) * s];
        parts.push(part(`Tail${i + 1}`, limb(from, to, (0.13 - i * 0.022) * s * thickness, seg, (0.11 - i * 0.022) * s * thickness), style.body, style.finish));
        from = to;
      }
      if (features.tail === "bushy") {
        parts.push(part("TailBrush", merge(
          place(sphere(1, seg, rings, { noise: 0.05, seed: 75 }), { pos: [0, from[1] - 0.02 * s, from[2] - 0.14 * s], scale: [0.3 * s, 0.35 * s, 0.5 * s] }),
          place(sphere(1, seg, rings, { noise: 0.045, seed: 76 }), { pos: [0, from[1] - 0.08 * s, from[2] - 0.42 * s], scale: [0.27 * s, 0.3 * s, 0.4 * s] }),
          place(sphere(1, seg, rings, { noise: 0.04, seed: 77 }), { pos: [0, from[1] - 0.14 * s, from[2] - 0.64 * s], scale: [0.22 * s, 0.24 * s, 0.3 * s] }),
        ), style.body, style.finish));
        parts.push(part("TailTip", place(sphere(0.17 * s, seg, rings), { pos: [0, from[1] - 0.16 * s, from[2] - 0.78 * s], scale: [0.8, 0.9, 1.4] }), style.belly, style.finish));
      }
      if (features.tail === "spiky") parts.push(part("TailSpike", place(cylinder(0.16 * s, 0.4 * s, seg, 0.01), { pos: [0, from[1] + 0.12 * s, from[2] - 0.12 * s], rot: [-0.9, 0, 0] }), style.accent, style.finish));
    }
  }

  if (features.wings) {
    for (const side of [-1, 1]) {
      const root: Vec3 = [side * bodyW * 0.35, bodyY + bodyH * 0.38, bodyZ + bodyLen * 0.05];
      if (style.mechanical) {
        parts.push(part(`Wing${side > 0 ? "R" : "L"}`, merge(
          place(bevelBox(1.25 * s, 0.07 * s, 0.55 * s, 0.04), { pos: [side * (bodyW * 0.35 + 0.62 * s), root[1], root[2] - 0.1 * s], rot: [0, side * 0.28, side * 0.12] }),
          place(bevelBox(0.8 * s, 0.05 * s, 0.38 * s, 0.03), { pos: [side * (bodyW * 0.35 + 1.2 * s), root[1] + 0.1 * s, root[2] - 0.3 * s], rot: [0, side * 0.4, side * 0.16] }),
        ), style.body, METAL_FINISH));
        parts.push(part(`WingLight${side}`, place(bevelBox(0.7 * s, 0.02 * s, 0.07 * s, 0.01), { pos: [side * (bodyW * 0.35 + 1.25 * s), root[1] + 0.2 * s, root[2] - 0.3 * s], rot: [0, side * 0.4, side * 0.16] }), style.eye, GLOW_FINISH));
      } else {
        parts.push(part(`Wing${side > 0 ? "R" : "L"}`, merge(
          place(sphere(1, seg + 2, rings), { pos: [side * (bodyW * 0.4 + 0.62 * s), root[1] + 0.12 * s, root[2] - 0.2 * s], scale: [1.05 * s, 0.06 * s, 0.5 * s], rot: [0.1, side * 0.42, side * 0.2] }),
          place(sphere(1, seg + 2, rings), { pos: [side * (bodyW * 0.4 + 1.05 * s), root[1] + 0.2 * s, root[2] - 0.42 * s], scale: [0.9 * s, 0.05 * s, 0.4 * s], rot: [0.1, side * 0.52, side * 0.24] }),
          place(sphere(1, seg + 2, rings), { pos: [side * (bodyW * 0.4 + 1.35 * s), root[1] + 0.24 * s, root[2] - 0.62 * s], scale: [0.7 * s, 0.045 * s, 0.32 * s], rot: [0.1, side * 0.62, side * 0.28] }),
        ), style.body, style.finish));
      }
    }
  }

  if (features.spots) {
    for (let i = 0; i < 8; i += 1) {
      const u = between(rng, -0.7, 0.7);
      const theta = rng() * TAU;
      const ring = Math.sqrt(1 - u * u);
      parts.push(part(`Spot${i + 1}`, place(sphere(0.09 * s, seg, rings), {
        pos: [Math.cos(theta) * ring * bodyW * 0.55, bodyY + u * bodyH * 0.5, bodyZ + Math.sin(theta) * ring * bodyLen * 0.5],
        scale: [1, 0.34, 1],
      }), style.belly, style.finish));
    }
  }

  if (features.armour) {
    parts.push(part("ChestPlate", place(bevelBox(bodyW * 0.85, bodyH * 0.6, 0.1 * s, 0.03), { pos: [0, bodyY + 0.02 * s, bodyZ + bodyLen * 0.34] }), style.accent, METAL_FINISH));
    for (const side of [-1, 1]) {
      parts.push(part(`ShoulderPlate${side}`, place(sphere(0.28 * s, seg, rings), { pos: [side * bodyW * 0.42, bodyY + bodyH * 0.3, bodyZ + bodyLen * 0.12], scale: [1, 0.8, 1] }), style.accent, METAL_FINISH));
    }
    parts.push(part("Helmet", place(lathe([[headR * 1.05, 0], [headR * 0.98, headR * 0.55], [headR * 0.5, headR * 0.88], [0, headR * 0.96]], seg + 4, { removeDegenerate: true }), { pos: [0, headY - headR * 0.12, headZ] }), style.accent, METAL_FINISH));
  }

  if (features.crown) {
    parts.push(part("Crown", place(torus(headR * 0.62, 0.05 * s, seg + 2, 5), { pos: [0, headY + headR * 0.72, headZ] }), GOLD, METAL_FINISH));
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TAU;
      parts.push(part(`CrownSpike${i}`, place(cylinder(0.045 * s, 0.14 * s, seg, 0.005), { pos: [Math.cos(a) * headR * 0.62, headY + headR * 0.86, headZ + Math.sin(a) * headR * 0.62] }), GOLD, METAL_FINISH));
    }
  }

  return parts;
}

function buildBird(q: Quality, prompt: string, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = q.segments;
  const rings = q.rings;
  const parts: Part[] = [];
  const bodyY = 1.3 * s;
  parts.push(part("Body", merge(
    place(sphere(1, seg + 4, rings + 2, { noise: 0.012, seed: 81 }), { pos: [0, bodyY, 0], scale: [0.5 * s, 0.58 * s, 0.78 * s] }),
    place(sphere(1, seg + 2, rings, { noise: 0.012, seed: 82 }), { pos: [0, bodyY - 0.04 * s, 0.2 * s], scale: [0.46 * s, 0.5 * s, 0.42 * s] }),
  ), style.body, style.finish));

  const headR = 0.34 * s * (features.bigHead ? 1.3 : 1);
  const headY = bodyY + 0.72 * s;
  const headZ = 0.5 * s;
  parts.push(part("Head", place(sphere(headR, seg, rings, { noise: 0.008, seed: 83 }), { pos: [0, headY, headZ] }), style.body, style.finish));
  const longBeak = /hummingbird|kingfisher|stork|crane|pelican/.test(prompt);
  const beakLen = (longBeak ? 0.7 : 0.32) * s;
  parts.push(part("Beak", place(cylinder((longBeak ? 0.04 : 0.09) * s, beakLen, seg, 0.004), { pos: [0, headY - 0.04 * s, headZ + headR * 0.86 + beakLen * 0.5], rot: [Math.PI / 2, 0, 0] }), style.accent, style.finish));
  for (const side of [-1, 1]) {
    parts.push(part(`Eye${side}`, place(sphere(headR * 0.15, seg, rings), { pos: [side * headR * 0.48, headY + headR * 0.18, headZ + headR * 0.78] }), style.eye, style.eyeFinish));
  }
  if (/parrot|phoenix|rooster|chicken|peacock|crest/.test(prompt)) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(part(`Crest${i}`, place(cylinder(0.045 * s, (0.22 + i * 0.06) * s, seg, 0.004), { pos: [0, headY + headR * 0.8, headZ - headR * 0.15], rot: [-0.25, 0, (i - 1) * 0.4] }), style.accent, style.finish));
    }
  }

  for (const side of [-1, 1]) {
    if (features.flying) {
      parts.push(part(`Wing${side}`, merge(
        place(sphere(1, seg + 2, rings), { pos: [side * 0.95 * s, bodyY + 0.35 * s, -0.05 * s], scale: [0.8 * s, 0.05 * s, 0.42 * s], rot: [0.1, side * 0.32, side * 0.34] }),
        place(sphere(1, seg + 2, rings), { pos: [side * 1.35 * s, bodyY + 0.5 * s, -0.28 * s], scale: [0.62 * s, 0.045 * s, 0.34 * s], rot: [0.1, side * 0.45, side * 0.4] }),
        place(sphere(1, seg + 2, rings), { pos: [side * 0.62 * s, bodyY + 0.22 * s, 0.05 * s], scale: [0.5 * s, 0.05 * s, 0.4 * s], rot: [0.1, side * 0.25, side * 0.3] }),
      ), style.body, style.finish));
    } else {
      parts.push(part(`Wing${side}`, merge(
        place(sphere(1, seg + 2, rings), { pos: [side * 0.4 * s, bodyY - 0.05 * s, -0.08 * s], scale: [0.11 * s, 0.28 * s, 0.52 * s], rot: [0.16, side * 0.1, side * -0.16] }),
        place(sphere(1, seg + 2, rings), { pos: [side * 0.33 * s, bodyY - 0.16 * s, -0.28 * s], scale: [0.09 * s, 0.2 * s, 0.4 * s], rot: [0.2, side * 0.08, side * -0.2] }),
      ), style.limb, style.finish));
    }
  }

  for (let i = -1; i <= 1; i += 1) {
    parts.push(part(`Tail${i}`, place(sphere(1, seg + 2, rings), { pos: [i * 0.12 * s, bodyY - 0.06 * s, -0.76 * s], scale: [0.13 * s, 0.045 * s, 0.42 * s], rot: [0.32, 0, i * -0.22] }), style.accent, style.finish));
  }

  for (const side of [-1, 1]) {
    parts.push(part(`Leg${side}`, limb([side * 0.16 * s, bodyY - 0.3 * s, 0], [side * 0.19 * s, 0.11 * s, 0.04 * s], 0.04 * s, seg), style.accent, style.finish));
    parts.push(part(`Foot${side}`, place(bevelBox(0.16 * s, 0.045 * s, 0.26 * s, 0.015), { pos: [side * 0.19 * s, 0.035 * s, 0.12 * s] }), style.accent, style.finish));
  }

  if (style.mechanical) {
    parts.push(part("ChestPlate", place(bevelBox(0.55 * s, 0.42 * s, 0.08 * s, 0.02), { pos: [0, bodyY, 0.42 * s] }), style.accent, METAL_FINISH));
    parts.push(part("BackVent", place(bevelBox(0.4 * s, 0.16 * s, 0.1 * s, 0.02), { pos: [0, bodyY + 0.2 * s, -0.42 * s], rot: [0.3, 0, 0] }), style.accent, METAL_FINISH));
  }
  if (features.crown) {
    parts.push(part("Crown", place(torus(headR * 0.55, 0.04 * s, seg + 2, 5), { pos: [0, headY + headR * 0.7, headZ] }), GOLD, METAL_FINISH));
  }
  return parts;
}

function buildFish(q: Quality, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = q.segments;
  const rings = q.rings;
  const parts: Part[] = [];
  const bodyY = 0.95 * s;
  // A fusiform body revolved from a real profile, then laid along Z.
  const profile: Array<[number, number]> = [[0.02, -1.0], [0.2, -0.72], [0.4, -0.25], [0.46, 0.12], [0.34, 0.55], [0.06, 0.98]];
  parts.push(part("Body", place(lathe(profile, seg + 6, { caps: false, removeDegenerate: true }), { pos: [0, bodyY, 0], rot: [Math.PI / 2, 0, 0], scale: [s, s, s] }), style.body, style.finish));

  for (const side of [-1, 1]) {
    parts.push(part(`TailFin${side}`, place(sphere(1, seg + 2, rings), { pos: [0, bodyY + side * 0.26 * s, -1.04 * s], scale: [0.035 * s, 0.3 * s, 0.36 * s], rot: [side * 0.5, 0, 0] }), style.accent, style.finish));
    parts.push(part(`PectoralFin${side}`, place(sphere(1, seg + 2, rings), { pos: [side * 0.36 * s, bodyY - 0.16 * s, 0.14 * s], scale: [0.28 * s, 0.035 * s, 0.18 * s], rot: [0, side * 0.45, side * 0.45] }), style.accent, style.finish));
    parts.push(part(`Eye${side}`, place(sphere(0.065 * s, seg, rings), { pos: [side * 0.22 * s, bodyY + 0.14 * s, 0.58 * s] }), style.eye, style.eyeFinish));
  }
  parts.push(part("DorsalFin", place(sphere(1, seg + 2, rings), { pos: [0, bodyY + 0.4 * s, -0.18 * s], scale: [0.035 * s, 0.28 * s, 0.44 * s], rot: [0.35, 0, 0] }), style.accent, style.finish));
  parts.push(part("Mouth", place(sphere(0.07 * s, seg, rings), { pos: [0, bodyY - 0.06 * s, 0.96 * s], scale: [1.2, 0.4, 0.6] }), style.eye, style.eyeFinish));

  if (features.horns) {
    for (const side of [-1, 1]) parts.push(part(`Barb${side}`, place(cylinder(0.035 * s, 0.3 * s, seg, 0.004), { pos: [side * 0.12 * s, bodyY + 0.55 * s, 0.05 * s], rot: [-0.4, 0, side * 0.25] }), style.accent, style.finish));
  }
  return parts;
}

function buildHumanoid(q: Quality, look: Look, prompt: string, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = q.segments;
  const rings = q.rings;
  const parts: Part[] = [];
  const hipY = 1.5 * s;
  const kneeY = 0.82 * s;
  const shoulderY = 2.32 * s;
  const bodyW = 0.82 * s;
  const torsoH = 0.92 * s;

  for (const side of [-1, 1]) {
    const x = side * 0.21 * s;
    parts.push(part(`Leg${side}`, merge(
      limb([x, hipY, 0], [x, kneeY, 0.03 * s], 0.14 * s, seg + 2, 0.11 * s),
      limb([x, kneeY, 0.03 * s], [x, 0.17 * s, 0.02 * s], 0.1 * s, seg + 2, 0.085 * s),
    ), style.limb, style.finish));
    parts.push(part(`Foot${side}`, place(bevelBox(0.2 * s, 0.1 * s, 0.34 * s, 0.03), { pos: [x, 0.055 * s, 0.1 * s] }), style.limb, style.finish));
    if (features.armour) parts.push(part(`Greave${side}`, place(bevelBox(0.18 * s, 0.42 * s, 0.16 * s, 0.04), { pos: [x, 0.48 * s, 0.02 * s] }), style.accent, METAL_FINISH));
  }

  parts.push(part("Pelvis", place(bevelBox(bodyW * 0.92, 0.3 * s, 0.42 * s, 0.06), { pos: [0, hipY + 0.04 * s, 0] }), style.limb, style.finish));
  parts.push(part("Body", merge(
    place(frustum(bodyW, torsoH, 0.46 * s, 0.82), { pos: [0, hipY + torsoH * 0.5 + 0.1 * s, 0] }),
    place(sphere(1, seg + 2, rings, { noise: 0.01, seed: 91 }), { pos: [0, hipY + torsoH * 0.82, 0.03 * s], scale: [bodyW * 0.52, torsoH * 0.34, 0.25 * s] }),
  ), style.body, style.finish));

  for (const side of [-1, 1]) {
    const shoulder: Vec3 = [side * bodyW * 0.56, shoulderY, 0];
    const elbow: Vec3 = [side * bodyW * 0.7, 1.72 * s, 0.04 * s];
    const hand: Vec3 = [side * bodyW * 0.78, 1.18 * s, 0.12 * s];
    parts.push(part(`Arm${side}`, merge(
      limb(shoulder, elbow, 0.115 * s, seg + 2, 0.095 * s),
      limb(elbow, hand, 0.09 * s, seg + 2, 0.075 * s),
    ), style.body, style.finish));
    parts.push(part(`Hand${side}`, place(sphere(0.105 * s, seg, rings), { pos: hand, scale: [1, 0.85, 1.2] }), style.limb, style.finish));
    if (features.armour) {
      parts.push(part(`Pauldron${side}`, place(sphere(0.24 * s, seg, rings), { pos: [side * bodyW * 0.62, shoulderY + 0.06 * s, 0], scale: [1, 0.85, 1] }), style.accent, METAL_FINISH));
      parts.push(part(`Gauntlet${side}`, place(bevelBox(0.16 * s, 0.2 * s, 0.16 * s, 0.04), { pos: [side * bodyW * 0.78, 1.3 * s, 0.1 * s] }), style.accent, METAL_FINISH));
    }
  }

  parts.push(part("Neck", place(cylinder(0.13 * s, 0.24 * s, seg), { pos: [0, shoulderY + 0.06 * s, 0] }), style.limb, style.finish));
  const headR = 0.33 * s * (features.bigHead ? 1.38 : 1);
  const headY = shoulderY + 0.2 * s + headR * 0.8;
  parts.push(part("Head", place(sphere(headR, seg + 2, rings, { noise: 0.006, seed: 92 }), { pos: [0, headY, 0], scale: [1, 1.05, 1] }), style.body, style.finish));
  for (const side of [-1, 1]) {
    parts.push(part(`Eye${side}`, place(sphere(headR * 0.13, seg, rings), { pos: [side * headR * 0.38, headY + headR * 0.14, headR * 0.88] }), style.eye, style.eyeFinish));
  }
  parts.push(part("Nose", place(sphere(headR * 0.1, seg, rings), { pos: [0, headY - headR * 0.05, headR * 0.95], scale: [0.9, 1, 1.1] }), style.limb, style.finish));
  const wizard = /wizard|mage|witch|sorcerer|druid|warlock/.test(prompt);
  const beard = wizard || /dwarf|santa|beard|druid/.test(prompt);

  if (features.armour) {
    parts.push(part("ChestPlate", place(bevelBox(bodyW * 0.86, torsoH * 0.7, 0.12 * s, 0.03), { pos: [0, hipY + torsoH * 0.62, 0.2 * s] }), style.accent, METAL_FINISH));
    parts.push(part("Helmet", place(lathe([[headR * 1.06, 0], [headR * 1.02, headR * 0.5], [headR * 0.62, headR * 0.92], [0, headR * 1.0]], seg + 4, { removeDegenerate: true }), { pos: [0, headY - headR * 0.12, 0] }), style.accent, METAL_FINISH));
    parts.push(part("Visor", place(bevelBox(headR * 1.15, 0.07 * s, 0.08 * s, 0.02), { pos: [0, headY + headR * 0.12, headR * 0.9] }), style.accent, METAL_FINISH));
  } else {
    parts.push(part("Hair", place(lathe([[headR * 1.03, 0], [headR * 0.99, headR * 0.55], [headR * 0.55, headR * 0.9], [0, headR * 0.97]], seg + 4, { removeDegenerate: true }), { pos: [0, headY - headR * 0.2, -headR * 0.03] }), shade(style.limb, 0.72), style.finish));
  }
  if (beard) parts.push(part("Beard", place(cylinder(0.16 * s, 0.34 * s, seg, 0.02), { pos: [0, headY - headR * 0.95, headR * 0.55], rot: [Math.PI, 0, 0] }), shade(style.limb, 0.75), style.finish));

  if (wizard) {
    parts.push(part("HatBrim", place(cylinder(headR * 1.55, 0.045 * s, seg + 2), { pos: [0, headY + headR * 0.72, 0] }), style.accent, style.finish));
    parts.push(part("HatCone", place(cylinder(headR * 0.72, headR * 1.7, seg + 2, 0.02), { pos: [0, headY + headR * 1.55, -0.02 * s], rot: [0.14, 0, 0.12] }), style.accent, style.finish));
  }
  if (features.crown) {
    parts.push(part("Crown", place(torus(headR * 0.6, 0.045 * s, seg + 2, 5), { pos: [0, headY + headR * 0.72, 0] }), GOLD, METAL_FINISH));
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TAU;
      parts.push(part(`CrownSpike${i}`, place(cylinder(0.04 * s, 0.13 * s, seg, 0.004), { pos: [Math.cos(a) * headR * 0.6, headY + headR * 0.85, Math.sin(a) * headR * 0.6] }), GOLD, METAL_FINISH));
    }
  }

  if (features.cape) {
    parts.push(part("Cape", place(bevelBox(bodyW * 1.02, 1.7 * s, 0.055 * s, 0.02), { pos: [0, 1.55 * s, -0.26 * s], rot: [0.1, 0, 0] }), style.accent, { metallic: 0, roughness: 0.95 }));
  }

  const handX = bodyW * 0.78;
  if (features.weapon === "sword") {
    parts.push(part("SwordBlade", place(bevelBox(0.1 * s, 1.1 * s, 0.03 * s, 0.01), { pos: [handX, 1.98 * s, 0.2 * s] }), look.metal ?? METAL, METAL_FINISH));
    parts.push(part("SwordGuard", place(bevelBox(0.36 * s, 0.06 * s, 0.09 * s, 0.015), { pos: [handX, 1.4 * s, 0.2 * s] }), GOLD, METAL_FINISH));
    parts.push(part("SwordGrip", place(cylinder(0.045 * s, 0.24 * s, seg), { pos: [handX, 1.28 * s, 0.2 * s] }), style.limb, style.finish));
    parts.push(part("SwordPommel", place(sphere(0.06 * s, seg, rings), { pos: [handX, 1.14 * s, 0.2 * s] }), GOLD, METAL_FINISH));
  } else if (features.weapon === "staff") {
    parts.push(part("Staff", place(cylinder(0.045 * s, 2.4 * s, seg), { pos: [handX, 1.22 * s, 0.18 * s] }), look.wood, WOOD_FINISH));
    parts.push(part("StaffGem", place(sphere(0.12 * s, seg, rings), { pos: [handX, 2.5 * s, 0.18 * s] }), style.eye, GLOW_FINISH));
  }
  return parts;
}

/** A legless body with a head: a snake reads by its curve, not its silhouette. */
function buildSerpent(q: Quality, prompt: string, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = Math.max(8, Math.min(q.segments, 14));
  const rings = q.rings;
  const text = prompt.toLowerCase();
  const parts: Part[] = [];
  const length = (text.includes("worm") ? 3.2 : 4.4) * s;
  const steps = 9;
  const lift = /\b(cobra|serpent|python|anaconda|mamba)\b/.test(text) ? 0.95 : 0.5;
  // An S-curve that lifts the head, so the pose reads as a snake and not a rope.
  const spine = (t: number): Vec3 => [
    Math.sin(t * Math.PI * 1.9) * 0.42 * s * (1 - t * 0.3),
    0.16 * s + Math.pow(t, 2.2) * lift * s + Math.sin(t * Math.PI * 2.4) * 0.05 * s,
    -length * 0.5 + t * length,
  ];
  const radiusAt = (t: number) => (0.05 + 0.17 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95))) * s;
  for (let i = 0; i < steps; i += 1) {
    parts.push(part(`Body${i}`, limb(spine(i / steps), spine((i + 1) / steps), radiusAt(i / steps), seg, radiusAt((i + 1) / steps)), i % 2 ? style.body : shade(style.body, 0.97), style.finish));
  }
  const head = spine(1);
  parts.push(part("Head", place(sphere(1, seg + 2, rings), { pos: [head[0], head[1] + 0.06 * s, head[2] + 0.2 * s], scale: [0.3 * s, 0.22 * s, 0.36 * s] }), shade(style.body, 1.05), style.finish));
  parts.push(part("Snout", place(sphere(1, seg, rings), { pos: [head[0], head[1] + 0.03 * s, head[2] + 0.48 * s], scale: [0.18 * s, 0.13 * s, 0.18 * s] }), style.body, style.finish));
  for (const side of [-1, 1]) {
    parts.push(part(`Eye${side}`, place(sphere(0.055 * s, seg, 8), { pos: [side * 0.16 * s, head[1] + 0.2 * s, head[2] + 0.3 * s] }), style.eye, style.eyeFinish));
  }
  if (/\b(cobra|serpent|krait)\b/.test(text)) {
    // The hood is what tells a cobra apart from a plain snake at this scale.
    for (const side of [-1, 1]) {
      parts.push(part(`Hood${side}`, place(sphere(1, seg + 2, rings), { pos: [side * 0.22 * s, head[1] + 0.02 * s, head[2] - 0.12 * s], scale: [0.3 * s, 0.34 * s, 0.09 * s], rot: [0, 0, side * 0.34] }), shade(style.body, 0.94), style.finish));
    }
  }
  if (/rattlesnake|rattler/.test(text)) {
    const tail = spine(0);
    for (let i = 0; i < 3; i += 1) {
      parts.push(part(`Rattle${i}`, place(sphere(0.09 * s, seg, 8), { pos: [tail[0], tail[1] + 0.02 * s, tail[2] - 0.08 * s - i * 0.11 * s] }), shade(style.accent, 1 - i * 0.06), style.finish));
    }
  }
  return parts;
}

/** A shell on jointed legs: spiders, crabs, lobsters and scorpions. */
function buildChitin(q: Quality, prompt: string, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = Math.max(8, Math.min(q.segments, 14));
  const rings = q.rings;
  const text = prompt.toLowerCase();
  const parts: Part[] = [];
  const bodyY = 0.62 * s;
  const crustacean = /crab|lobster|shrimp|prawn|crayfish|scorpion/.test(text);
  const length = (crustacean ? 1.5 : 1.15) * s;
  parts.push(part("Abdomen", place(sphere(1, seg + 2, rings + 2, { noise: 0.02, seed: 81 }), { pos: [0, bodyY - 0.03 * s, -0.5 * s], scale: [0.55 * s, 0.42 * s, 0.72 * s * length] }), style.body, style.finish));
  parts.push(part("Shell", place(sphere(1, seg + 2, rings + 1, { noise: 0.014, seed: 82 }), { pos: [0, bodyY + 0.02 * s, 0.34 * s], scale: [0.46 * s, 0.34 * s, 0.5 * s] }), shade(style.body, 1.06), style.finish));
  parts.push(part("Head", place(sphere(1, seg, rings), { pos: [0, bodyY, 0.78 * s], scale: [0.3 * s, 0.24 * s, 0.24 * s] }), shade(style.body, 0.98), style.finish));
  for (const side of [-1, 1]) {
    parts.push(part(`Eye${side}`, place(sphere(0.05 * s, seg, 8), { pos: [side * 0.15 * s, bodyY + 0.12 * s, 0.94 * s] }), style.eye, style.eyeFinish));
  }
  const pairs = /centipede|millipede/.test(text) ? 8 : 4;
  // A spider's knees rise above its body; a crab's legs reach out sideways under the shell.
  const kneeY = crustacean ? bodyY - 0.02 * s : bodyY + 0.42 * s;
  const kneeOut = crustacean ? 1.08 : 0.82;
  for (let pair = 0; pair < pairs; pair += 1) {
    const z = 0.34 * s - (pair * 1.5 * s) / pairs;
    for (const side of [-1, 1]) {
      const hip: Vec3 = [side * 0.3 * s, bodyY, z];
      const knee: Vec3 = [side * (kneeOut + pair * 0.02) * s, kneeY, z + 0.1 * s];
      const foot: Vec3 = [side * (crustacean ? 1.5 : 1.16) * s, 0.02 * s, z + (pair - (pairs - 1) / 2) * 0.14 * s];
      parts.push(part(`Leg${pair}${side}`, merge(
        limb(hip, knee, 0.07 * s, seg, 0.05 * s),
        limb(knee, foot, 0.05 * s, seg, 0.028 * s),
      ), style.limb, style.finish));
    }
  }
  if (crustacean) {
    for (const side of [-1, 1]) {
      const shoulder: Vec3 = [side * 0.28 * s, bodyY + 0.04 * s, 0.7 * s];
      const elbow: Vec3 = [side * 0.74 * s, bodyY + 0.26 * s, 0.98 * s];
      parts.push(part(`Arm${side}`, limb(shoulder, elbow, 0.08 * s, seg, 0.065 * s), style.limb, style.finish));
      parts.push(part(`Pincer${side}`, place(sphere(1, seg + 2, rings), { pos: [side * 0.9 * s, bodyY + 0.34 * s, 1.16 * s], scale: [0.18 * s, 0.13 * s, 0.28 * s], rot: [0, side * 0.32, 0] }), shade(style.body, 0.94), style.finish));
      parts.push(part(`PincerJaw${side}`, place(sphere(1, seg, rings), { pos: [side * 0.98 * s, bodyY + 0.42 * s, 1.36 * s], scale: [0.09 * s, 0.075 * s, 0.15 * s] }), shade(style.body, 0.82), style.finish));
    }
  }
  if (/scorpion/.test(text)) {
    let from: Vec3 = [0, bodyY + 0.1 * s, -1.1 * s];
    for (let i = 1; i <= 4; i += 1) {
      const t = i / 4;
      const to: Vec3 = [0, from[1] + (0.34 + t * 0.12) * s, from[2] + (0.3 - t * 0.12) * s];
      parts.push(part(`TailSegment${i}`, limb(from, to, (0.12 - t * 0.045) * s, seg, (0.1 - t * 0.04) * s), shade(style.body, 0.92 - t * 0.08), style.finish));
      from = to;
    }
    parts.push(part("Stinger", place(cylinder(0.045 * s, 0.26 * s, seg, 0.004), { pos: [0, from[1] + 0.1 * s, from[2] - 0.03 * s], rot: [-0.7, 0, 0] }), style.accent, style.finish));
  }
  if (/lobster|crayfish|shrimp|prawn/.test(text)) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(part(`TailPlate${i}`, place(sphere(1, seg + 2, rings), { pos: [0, bodyY - 0.04 * s, -1.18 * s - i * 0.18 * s], scale: [(0.36 - i * 0.06) * s, (0.16 - i * 0.02) * s, 0.2 * s] }), shade(style.body, 0.96 - i * 0.04), style.finish));
    }
  }
  return parts;
}

/** A dome with arms: octopus, squid and jellyfish. */
function buildTentacled(q: Quality, prompt: string, features: CreatureFeatures, style: CreatureStyle): Part[] {
  const s = features.size;
  const seg = Math.max(8, Math.min(q.segments, 14));
  const rings = q.rings;
  const text = prompt.toLowerCase();
  const bell = /jellyfish|anemone|hydra/.test(text);
  const parts: Part[] = [];
  // A tall bulb above the arms is what reads as an octopus; a wide one reads as a spider.
  const domeY = (bell ? 1.5 : 1.28) * s;
  parts.push(part("Mantle", place(sphere(1, seg + 4, rings + 2, { noise: 0.01, seed: 91 }), { pos: [0, domeY, 0], scale: [0.5 * s, (bell ? 0.46 : 0.74) * s, 0.5 * s] }), style.body, style.finish));
  if (!bell) {
    for (const side of [-1, 1]) {
      parts.push(part(`Eye${side}`, place(sphere(0.09 * s, seg, 10), { pos: [side * 0.28 * s, domeY + 0.02 * s, 0.46 * s] }), style.eye, style.eyeFinish));
    }
    parts.push(part("Beak", place(cylinder(0.09 * s, 0.1 * s, seg, 0.02), { pos: [0, domeY - 0.64 * s, 0.04 * s] }), style.accent, style.finish));
  }
  const arms = 8;
  for (let i = 0; i < arms; i += 1) {
    const angle = (i / arms) * Math.PI * 2;
    const outX = Math.cos(angle);
    const outZ = Math.sin(angle);
    const root: Vec3 = [outX * 0.26 * s, domeY - 0.62 * s, outZ * 0.26 * s];
    const mid: Vec3 = bell
      ? [outX * 0.44 * s, root[1] - 0.5 * s, outZ * 0.44 * s]
      : [outX * 0.82 * s, root[1] - 0.08 * s, outZ * 0.82 * s];
    const tip: Vec3 = bell
      ? [outX * 0.5 * s, root[1] - 1.5 * s, outZ * 0.5 * s]
      : [outX * 0.98 * s, 0.03 * s, outZ * 0.98 * s];
    const thickness = (bell ? 0.05 : 0.11) * s;
    parts.push(part(`Tentacle${i}`, merge(
      limb(root, mid, thickness, seg, thickness * 0.78),
      limb(mid, tip, thickness * 0.78, seg, thickness * 0.4),
    ), i % 2 ? style.body : style.limb, style.finish));
  }
  return parts;
}

function buildCreature(plan: CreaturePlan, rng: Rng, q: Quality, look: Look, prompt: string): Part[] {
  const features = readCreatureFeatures(prompt);
  const style = creatureStyle(prompt, look, plan);
  const text = prompt.toLowerCase();
  // Organic bodies need more rings than a crate, or the silhouette turns faceted at this size.
  const organic: Quality = {
    segments: q.segments + (q.segments <= 10 ? 3 : 6),
    rings: q.rings + (q.rings <= 7 ? 2 : 4),
    extra: q.extra,
  };
  let parts: Part[];
  if (plan === "bird") parts = buildBird(organic, prompt, features, style);
  else if (plan === "fish") parts = buildFish(organic, features, style);
  else if (plan === "humanoid") parts = buildHumanoid(organic, look, prompt, features, style);
  else if (plan === "serpent") parts = buildSerpent(organic, prompt, features, style);
  else if (plan === "chitin") parts = buildChitin(organic, prompt, features, style);
  else if (plan === "tentacled") parts = buildTentacled(organic, prompt, features, style);
  else {
    // A dragon, griffin or pegasus carries the same anatomy even with a bare prompt.
    if (/\b(dragon|wyvern|drake|griffin|gryphon|pegasus|bat)\b/.test(text)) {
      features.wings = true;
      if (/\b(dragon|wyvern|drake)\b/.test(text)) features.horns = true;
      if (features.tail === "plain") features.tail = "long";
    }
    parts = buildQuadruped(rng, organic, look, features, style);
  }

  const hard = /^(Eye|Nose|Hoof|Knee|WingLight|Sword|Staff|Crown|Helmet|ChestPlate|ShoulderPlate|Cape|Gem|Buckle)/;
  const organicSkin = /^(Body|Neck|Head|Muzzle|Snout|Ear|Leg|Paw|Mane|Tail|Wing|Fin|Tentacle|Mantle|Shell|Abdomen|Torso|Arm|Hand|Foot|ChestPatch|Belly)/;
  const hide = !style.mechanical && !/\b(stone|rock|granite|obsidian|ice|icy|frost|crystal|crystalline|metal|steel)\b/.test(text);
  return parts.map((item) => ({
    ...item,
    ...(hide && organicSkin.test(item.name) ? { texture: "hide" as const } : {}),
    smooth: !style.mechanical && !hard.test(item.name),
  }));
}

/* ------------------------------------------------------------------ */
/* Prompt-composed props.                                              */
/*                                                                     */
/* The authored recipes cover the props worth hand-modelling. Anything  */
/* else used to fall back to one fixed pedestal, so every unfamiliar    */
/* prompt produced the same model. Here the prompt itself does the      */
/* driving: its head noun picks a base family, its adjectives set the   */
/* proportions, and every feature it names is attached to that base.    */
/* ------------------------------------------------------------------ */

type KitFamily = "vessel" | "shaft" | "slab" | "frame" | "block" | "trunk" | "hull" | "capsule" | "orb" | "jewel" | "terrain" | "food";

const KIT_NOUNS: Array<{ family: KitFamily; names: string[] }> = [
  {
    family: "vessel",
    names: ["cup", "mug", "pot", "jar", "bottle", "flask", "vase", "cauldron", "kettle", "teapot", "pitcher", "bowl", "bucket", "potion", "can", "urn", "amphora", "goblet", "trophy", "chalice"],
  },
  {
    family: "shaft",
    names: ["axe", "hatchet", "hammer", "mallet", "pickaxe", "pick", "shovel", "spade", "hoe", "rake", "scythe", "wrench", "saw", "spear", "lance", "halberd", "staff", "wand", "rod", "trident", "pitchfork", "broom", "oar", "paddle", "mace", "club", "arrow", "quiver"],
  },
  {
    family: "slab",
    names: ["phone", "smartphone", "cellphone", "mobile", "tablet", "computer", "laptop", "monitor", "tv", "television", "screen", "book", "tome", "scroll", "map", "painting", "canvas", "poster", "plate", "platter", "tray", "door", "window", "mirror", "keyboard", "swordfish"],
  },
  {
    family: "frame",
    names: ["bed", "sofa", "couch", "mattress", "hammock", "shelf", "bookshelf", "wardrobe", "cabinet", "dresser", "nightstand", "rack", "desk"],
  },
  {
    family: "block",
    names: ["fridge", "oven", "stove", "safe", "kiln", "furnace", "freezer", "washer", "machine", "console", "server", "generator", "battery", "speaker", "printer", "microwave", "toaster", "vending", "atm"],
  },
  {
    family: "trunk",
    names: ["cactus", "succulent", "flower", "grass", "reed", "seaweed", "coral", "lily", "totem", "post", "pole", "mast", "antenna", "chimney", "candle", "torch", "stalk", "vine", "bush", "hedge", "shrub"],
  },
  {
    family: "hull",
    names: ["boat", "rowboat", "speedboat", "steamboat", "ship", "canoe", "raft", "dinghy", "yacht", "submarine", "galleon", "ferry", "sailboat", "barge", "ark", "plane", "airplane", "aircraft", "jet", "glider", "helicopter", "blimp"],
  },
  {
    family: "capsule",
    names: ["rocket", "missile", "torpedo", "bomb", "pill", "log", "cannon", "tank", "pipe", "tube", "battery", "bullet"],
  },
  {
    family: "orb",
    names: ["planet", "moon", "sphere", "orb", "ball", "globe", "snowglobe", "bubble", "star", "sun", "comet", "cloud", "galaxy", "marble"],
  },
  {
    family: "jewel",
    names: ["gem", "crystal", "diamond", "ring", "coin", "key", "medallion", "amulet", "pearl", "necklace", "shard"],
  },
  {
    family: "terrain",
    names: ["mountain", "volcano", "island", "iceberg", "hill", "dune", "crater", "cave", "cliff", "plateau", "canyon", "reef", "atoll"],
  },
  {
    family: "food",
    names: ["pizza", "cake", "cupcake", "muffin", "donut", "doughnut", "pie", "cookie", "biscuit", "bread", "loaf", "apple", "pumpkin", "banana", "carrot", "sandwich", "burger", "hamburger", "taco", "sushi", "icecream", "popsicle", "lollipop", "candy", "egg", "cheese", "watermelon", "orange", "lemon", "strawberry", "cherry", "grape", "mushroom"],
  },
];

/** Words that add a part to whatever the base family built. */
const KIT_FEATURES: Record<string, string[]> = {
  wheels: ["wheel", "wheels", "tyre", "tyres", "tire", "tires"],
  windows: ["window", "windows", "pane", "panes"],
  door: ["door", "doors", "doorway"],
  roof: ["roof", "roofs"],
  chimney: ["chimney", "chimneys", "smokestack"],
  sail: ["sail", "sails", "mast"],
  wings: ["wing", "wings"],
  legs: ["leg", "legs"],
  handle: ["handle", "handles", "grip"],
  lid: ["lid", "cover"],
  spikes: ["spike", "spikes", "spiky", "thorn", "thorns"],
  crystals: ["crystal", "crystals", "shard", "shards"],
  lanterns: ["lantern", "lanterns", "lamp", "lamps", "light", "lights"],
  screen: ["screen", "display"],
  flames: ["flame", "flames", "candle", "candles", "fire", "burning", "blazing"],
  flowers: ["flower", "flowers", "blossom", "blossoms"],
  moss: ["moss", "mossy", "overgrown"],
  vines: ["vine", "vines", "ivy"],
  rings: ["ring", "rings", "band", "bands", "hoop", "hoops"],
  chain: ["chain", "chains"],
  rope: ["rope", "ropes", "cord"],
  ladder: ["ladder", "ladders", "rungs"],
  antenna: ["antenna", "antennae", "aerial"],
  propeller: ["propeller", "propellers", "rotor", "rotors"],
  banner: ["banner", "flag", "flags", "pennant"],
  books: ["book", "books", "tome", "tomes"],
  drawers: ["drawer", "drawers"],
  cushions: ["cushion", "cushions", "pillow", "pillows"],
  buttons: ["button", "buttons", "knobs"],
  eyes: ["eye", "eyes"],
  horns: ["horn", "horns"],
  tail: ["tail"],
};

type Composition = {
  family: KitFamily;
  noun: string;
  features: Set<string>;
  scale: [number, number, number];
};

const kitStory = (word: string, name: string): boolean =>
  word === name || word === `${name}s` || word === `${name}es` || (name.endsWith("y") && word === `${name.slice(0, -1)}ies`);

/** Compound nouns end in the thing they are: "spaceship" is a ship, "longsword" a sword. */
const kitCompound = (word: string, name: string): boolean => {
  if (name.length < 4 || word.length <= name.length + 2) return false;
  return word.endsWith(name);
};

function kitWords(prompt: string): string[] {
  return prompt.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(/\s+/).filter(Boolean);
}

function readComposition(prompt: string): Composition {
  const words = kitWords(prompt);
  const features = new Set<string>();
  for (const [feature, aliases] of Object.entries(KIT_FEATURES)) {
    if (words.some((word) => aliases.some((alias) => kitStory(word, alias)))) features.add(feature);
  }
  const separator = words.findIndex((word) => ["with", "featuring", "surrounded", "covered", "and"].includes(word));
  const scope = (separator > 0 ? words.slice(0, separator) : words).filter((word) => word.length > 1);
  const search = scope.length ? scope : words;
  let best: { at: number; family: KitFamily; noun: string } | null = null;
  for (const entry of KIT_NOUNS) {
    for (const name of entry.names) {
      const at = search.findIndex((word) => kitStory(word, name) || kitCompound(word, name));
      if (at < 0) continue;
      // A compound keeps the word the prompt used: "bookshelf" is a frame built as a shelf,
      // but the model should still be called what was asked for.
      const noun = kitStory(search[at], name) ? name : search[at];
      if (!best || at < best.at) best = { at, family: entry.family, noun };
    }
  }
  const scale: [number, number, number] = [1, 1, 1];
  const text = prompt.toLowerCase();
  if (/\b(tall|high|lofty|towering)\b/.test(text)) {
    scale[1] *= 1.35;
    scale[0] *= 0.9;
    scale[2] *= 0.9;
  }
  if (/\b(short|low|squat|stubby)\b/.test(text)) scale[1] *= 0.72;
  if (/\b(wide|broad|fat|round|chunky|bulky)\b/.test(text)) {
    scale[0] *= 1.24;
    scale[2] *= 1.24;
  }
  if (/\b(narrow|thin|slim|slender|sleek)\b/.test(text)) {
    scale[0] *= 0.76;
    scale[2] *= 0.76;
  }
  if (/\b(big|large|huge|giant|massive|enormous)\b/.test(text)) {
    scale[0] *= 1.22;
    scale[1] *= 1.22;
    scale[2] *= 1.22;
  }
  if (/\b(small|tiny|mini|miniature|little)\b/.test(text)) {
    scale[0] *= 0.72;
    scale[1] *= 0.72;
    scale[2] *= 0.72;
  }
  if (/\b(flat|squashed|pancake)\b/.test(text)) scale[1] *= 0.55;
  return { family: best?.family ?? "block", noun: best?.noun ?? "", features, scale };
}

const KIT_SHAPE: Record<KitFamily, { height: number; radius: number }> = {
  vessel: { height: 2.8, radius: 1.4 },
  shaft: { height: 6.2, radius: 0.7 },
  slab: { height: 3.2, radius: 1.8 },
  frame: { height: 2.2, radius: 2.2 },
  block: { height: 3, radius: 1.7 },
  trunk: { height: 4.2, radius: 0.9 },
  hull: { height: 1.6, radius: 3.2 },
  capsule: { height: 5, radius: 1.1 },
  orb: { height: 2.6, radius: 1.5 },
  jewel: { height: 1.6, radius: 1.1 },
  terrain: { height: 3.6, radius: 3.4 },
  food: { height: 1.6, radius: 1.7 },
};

const kitVessel = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const width = 1.15 * sx;
  const height = 2.5 * sy;
  const body = look.accent ?? look.metal ?? METAL;
  const profile: Array<[number, number]> = [
    [0.04, 0], [width * 0.6, 0.02], [width * 0.92, height * 0.16], [width, height * 0.42],
    [width * 0.9, height * 0.7], [width * 0.98, height * 0.94], [width * 0.86, height], [0.04, height],
  ];
  const parts: Part[] = [
    part("Body", place(lathe(profile, q.segments + 4, { caps: false }), { scale: [1, 1, Math.max(0.6, sz / sx)] }), body, { metallic: 0.12, roughness: 0.42 }),
    part("Rim", place(torus(width * 0.88, 0.07, q.segments + 6, q.rings), { pos: [0, height, 0], scale: [1, 1, Math.max(0.6, sz / sx)] }), look.metal ?? GOLD, METAL_FINISH),
  ];
  if (["mug", "pot", "teapot", "pitcher", "cauldron", "kettle", "bucket"].includes(c.noun)) {
    parts.push(part("Handle", place(torus(width * 0.62, 0.11, q.segments + 4, q.rings), { pos: [width * 1.06, height * 0.55, 0], rot: [Math.PI / 2, 0, 0] }), look.metal ?? GOLD, METAL_FINISH));
  }
  if (["teapot", "kettle"].includes(c.noun)) {
    parts.push(part("Spout", place(cylinder(0.1, 0.8, q.segments, 0.05), { pos: [width * 1.15, height * 0.85, 0], rot: [0, 0, -0.7] }), body, { metallic: 0.2, roughness: 0.35 }));
  }
  if (["potion", "flask", "bottle"].includes(c.noun)) {
    const liquid = look.glow ?? look.accent ?? FLAME;
    parts.push(part("Contents", place(cylinder(width * 0.82, height * 0.42, q.segments + 4), { pos: [0, height * 0.34, 0], scale: [1, 1, Math.max(0.6, sz / sx)] }), liquid, GLOW_FINISH));
    parts.push(part("Cork", place(cylinder(width * 0.34, 0.28, q.segments), { pos: [0, height + 0.1, 0] }), look.wood, WOOD_FINISH));
  }
  void rng;
  return parts;
};

const kitShaft = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy] = c.scale;
  const noun = c.noun;
  const long = ["staff", "spear", "lance", "halberd", "broom", "trident", "pitchfork", "oar", "paddle"].includes(noun);
  const length = (long ? 7.2 : 5.2) * sy;
  const radius = 0.14 * sx;
  const metal = look.metal ?? METAL;
  // Metal heads keep the metal colour: a wooden handle in the prompt must not paint them brown.
  const head = metal;
  const parts: Part[] = [
    part("Shaft", place(cylinder(radius, length, q.segments, radius * 0.84), { pos: [0, length / 2, 0] }), look.wood, WOOD_FINISH),
  ];
  const top = length;
  const push = (name: string, geometry: Geometry, colour: Rgba = head, finish: Finish = METAL_FINISH) => parts.push(part(name, geometry, colour, finish));
  if (noun === "axe" || noun === "hatchet") {
    // A real bit is narrow where it wraps the shaft and flares to a curved edge, so the head
    // is an extruded silhouette rather than a slab. The poll sits behind it on the shaft.
    const scale = noun === "hatchet" ? 0.78 : 1;
    // Counter-clockwise: eye on -X, beard below, cutting edge on +X, toe above.
    const bit: Array<[number, number]> = [
      [-0.16, -0.34], [0.3, -0.52], [0.72, -0.66], [0.94, -0.52], [1.02, -0.16],
      [1.02, 0.18], [0.9, 0.46], [0.62, 0.56], [0.24, 0.4], [-0.16, 0.34],
    ];
    const steel = look.metal ?? METAL;
    push("Head", place(extrudedOutline(bit, [0.9 * scale, 0.95 * scale, 0.2]), { pos: [0.04, top - 0.62, 0] }), steel, METAL_FINISH);
    // The cutting bevel is a thinner, brighter band along the edge, so the blade reads sharp.
    push("Edge", place(bevelBox(0.07, 1.02 * scale, 0.07, 0.01), { pos: [0.95 * scale + 0.03, top - 0.62, 0] }), shade(steel, 1.22), METAL_FINISH);
    // The eye wraps the shaft and is what stops the head sliding down.
    push("Poll", place(cylinder(0.15 * scale, 0.3, q.segments), { pos: [0.02, top - 0.62, 0], rot: [Math.PI / 2, 0, 0] }), shade(steel, 0.82), METAL_FINISH);
  } else if (noun === "hammer" || noun === "mallet") {
    push("Head", place(bevelBox(0.34, 0.5, 1.15, 0.08), { pos: [0, top - 0.22, 0] }));
  } else if (noun === "pickaxe" || noun === "pick") {
    push("Head", place(cylinder(0.09, 1.5, q.segments, 0.02), { pos: [-0.62, top - 0.3, 0], rot: [0, 0, 1.0] }));
    push("HeadBack", place(cylinder(0.09, 1.5, q.segments, 0.02), { pos: [0.62, top - 0.3, 0], rot: [0, 0, -1.0] }));
  } else if (noun === "shovel" || noun === "spade") {
    push("Blade", place(bevelBox(0.85, 1.2, 0.1, 0.06), { pos: [0, 0.55, 0] }), metal, METAL_FINISH);
    push("Socket", place(cylinder(0.13, 0.3, q.segments), { pos: [0, 1.2, 0] }), metal, METAL_FINISH);
  } else if (noun === "rake" || noun === "hoe") {
    push("Bar", place(bevelBox(1.5, 0.12, 0.12, 0.03), { pos: [0, top - 0.4, 0] }));
    for (let i = 0; i < 5; i += 1) {
      push(`Tine${i + 1}`, place(cylinder(0.045, 0.55, 6), { pos: [-0.6 + i * 0.3, top - 0.72, 0] }));
    }
  } else if (noun === "scythe") {
    for (let i = 0; i < 5; i += 1) {
      const a = -0.35 - i * 0.32;
      push(`Blade${i + 1}`, place(bevelBox(0.26, 0.62, 0.07, 0.02), { pos: [0.42 + Math.sin(-a) * 0.5, top - 0.5 + Math.cos(-a) * 0.5, 0], rot: [0, 0, a] }));
    }
  } else if (noun === "trident" || noun === "pitchfork") {
    push("Bar", place(bevelBox(0.9, 0.12, 0.12, 0.03), { pos: [0, top - 0.1, 0] }));
    for (let i = 0; i < 3; i += 1) {
      push(`Prong${i + 1}`, place(cylinder(0.055, 0.75, q.segments, 0.01), { pos: [-0.36 + i * 0.36, top + 0.3, 0] }));
    }
  } else if (noun === "spear" || noun === "lance" || noun === "arrow") {
    push("Point", place(cylinder(0.11, 0.85, q.segments, 0.005), { pos: [0, top + 0.35, 0] }));
    if (noun === "arrow") {
      push("Fletching", place(bevelBox(0.06, 0.5, 0.4, 0.01), { pos: [0, 0.5, 0] }), CREAM, { roughness: 0.9 });
      push("Nock", place(cylinder(0.06, 0.18, 6), { pos: [0, 0.18, 0] }), metal, METAL_FINISH);
    }
  } else if (noun === "staff" || noun === "wand" || noun === "rod" || noun === "broom") {
    if (noun === "broom") {
      push("Bristles", place(frustum(0.75, 1.1, 0.75, 0.28), { pos: [0, 0.6, 0] }), look.wood, { roughness: 0.95 });
    } else {
      push("Focus", place(sphere(0.3, q.segments, q.rings), { pos: [0, top + 0.28, 0] }), look.glow ?? look.accent ?? CYAN, GLOW_FINISH);
      push("Collar", place(torus(0.2, 0.05, q.segments, q.rings), { pos: [0, top, 0] }), GOLD, METAL_FINISH);
    }
  } else if (noun === "mace" || noun === "club") {
    push("Head", place(sphere(0.46, q.segments, q.rings), { pos: [0, top + 0.2, 0] }), metal, METAL_FINISH);
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU;
      push(`Spike${i + 1}`, place(cylinder(0.08, 0.42, 6, 0.01), { pos: [Math.cos(a) * 0.42, top + 0.2, Math.sin(a) * 0.42], rot: [0, -a, Math.PI / 2 - 0.4] }), metal, METAL_FINISH);
    }
  } else if (noun === "saw") {
    push("Blade", place(bevelBox(0.9, 0.1, 0.9, 0.01), { pos: [0.35, top - 0.4, 0] }));
    for (let i = 0; i < 6; i += 1) {
      push(`Tooth${i + 1}`, place(cylinder(0.09, 0.2, 4, 0.005), { pos: [0.75, top - 0.4, -0.4 + i * 0.16], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH);
    }
  } else {
    push("Head", place(bevelBox(0.95, 0.4, 0.28, 0.06), { pos: [0, top - 0.18, 0] }));
  }
  void rng;
  return parts;
};

const kitSlab = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const metal = look.metal ?? DARK_METAL;
  const accent = look.accent ?? RED;
  const width = 2.4 * sx;
  const height = 3.2 * sy;
  const depth = 0.22 * sz;
  if (["plate", "platter", "tray"].includes(noun)) {
    return [
      part("Plate", place(cylinder(width * 0.62, 0.14, q.segments + 8, width * 0.52), { pos: [0, 0.1, 0] }), look.accent ?? CREAM, { roughness: 0.55 }),
      part("Rim", place(torus(width * 0.58, 0.06, q.segments + 8, q.rings), { pos: [0, 0.16, 0] }), look.metal ?? GOLD, METAL_FINISH),
    ];
  }
  if (["book", "tome"].includes(noun)) {
    return [
      part("Cover", place(bevelBox(width * 0.86, height * 0.94, depth, 0.03), { pos: [0, height * 0.47, 0] }), accent, { roughness: 0.6 }),
      part("Pages", place(bevelBox(width * 0.8, height * 0.88, depth * 0.72, 0.01), { pos: [width * 0.03, height * 0.47, 0] }), CREAM, { roughness: 0.9 }),
      part("Spine", place(bevelBox(width * 0.12, height * 0.94, depth * 1.04, 0.02), { pos: [-width * 0.4, height * 0.47, 0] }), shade(accent, 0.75), { roughness: 0.6 }),
    ];
  }
  if (["scroll", "map"].includes(noun)) {
    return [
      part("Paper", place(bevelBox(width, height * 0.7, depth * 0.5, 0.01), { pos: [0, height * 0.35, 0] }), CREAM, { roughness: 0.95 }),
      part("RollTop", place(cylinder(0.14, width, q.segments), { pos: [0, height * 0.72, 0], rot: [0, 0, Math.PI / 2] }), look.wood, WOOD_FINISH),
      part("RollBottom", place(cylinder(0.14, width, q.segments), { pos: [0, 0.14, 0], rot: [0, 0, Math.PI / 2] }), look.wood, WOOD_FINISH),
    ];
  }
  if (["painting", "canvas", "poster", "map"].includes(noun)) {
    return [
      part("Frame", place(bevelBox(width, height, depth, 0.03), { pos: [0, height * 0.5 + 0.2, 0] }), look.wood, WOOD_FINISH),
      part("Canvas", place(bevelBox(width * 0.86, height * 0.86, depth * 0.6, 0.01), { pos: [0, height * 0.5 + 0.2, 0] }), look.accent ?? CYAN, { roughness: 0.7 }),
    ];
  }
  if (["door", "window", "mirror"].includes(noun)) {
    const parts = [
      part("Frame", place(bevelBox(width * 1.05, height, depth * 1.4, 0.05), { pos: [0, height / 2, 0] }), look.wood, WOOD_FINISH),
      part("Panel", place(bevelBox(width * 0.86, height * 0.9, depth * 0.5, 0.02), { pos: [0, height / 2, 0] }), noun === "window" ? (look.glow ?? GLASS) : noun === "mirror" ? GLASS : shade(look.wood, 1.15), noun === "mirror" ? GLASS_FINISH : { roughness: 0.7 }),
    ];
    if (noun === "door") parts.push(part("Knob", place(sphere(0.11, q.segments, q.rings), { pos: [width * 0.34, height * 0.48, depth * 0.8] }), GOLD, METAL_FINISH));
    return parts;
  }
  // Screens: a bezel with a lit face, standing on a foot for the big versions.
  const screen = look.glow ?? look.accent ?? CYAN;
  const parts: Part[] = [
    part("Bezel", place(bevelBox(width, height, depth * 1.4, 0.05), { pos: [0, height / 2 + 0.2, 0] }), metal, DARK_METAL_FINISH),
    part("Screen", place(bevelBox(width * 0.9, height * 0.86, depth * 0.4, 0.01), { pos: [0, height / 2 + 0.2, depth * 0.7] }), screen, GLOW_FINISH),
  ];
  if (["monitor", "tv", "television", "computer"].includes(noun)) {
    parts.push(part("Stand", place(cylinder(width * 0.1, 0.6, q.segments), { pos: [0, 0.3, 0] }), metal, DARK_METAL_FINISH));
    parts.push(part("Foot", place(bevelBox(width * 0.6, 0.12, width * 0.4, 0.04), { pos: [0, 0.06, 0] }), metal, DARK_METAL_FINISH));
  }
  if (["laptop", "keyboard", "computer"].includes(noun)) {
    parts.push(part("Base", place(bevelBox(width, 0.14, width * 0.62, 0.03), { pos: [0, 0.09, width * 0.36] }), metal, DARK_METAL_FINISH));
  }
  if (["phone", "tablet"].includes(noun)) {
    parts.push(part("Button", place(cylinder(0.06, 0.05, 8), { pos: [width * 0.42, height * 0.2, depth * 0.8], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH));
  }
  void rng;
  void sz;
  return parts;
};

const kitFrame = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const wood = look.wood;
  const accent = look.accent ?? RED;
  const width = 3 * sx;
  const depth = 2 * sz;
  if (["bed", "mattress", "hammock"].includes(c.noun)) {
    const parts: Part[] = [
      part("Base", place(bevelBox(width, 0.5, depth * 1.9, 0.1), { pos: [0, 0.65, 0] }), wood, WOOD_FINISH),
      part("Mattress", place(bevelBox(width * 0.94, 0.42, depth * 1.8, 0.16), { pos: [0, 1.08, 0] }), CREAM, { roughness: 0.95 }),
      part("Duvet", place(bevelBox(width * 0.96, 0.24, depth * 1.3, 0.12), { pos: [0, 1.34, depth * 0.28] }), accent, { roughness: 0.92 }),
      part("Pillow", place(bevelBox(width * 0.6, 0.26, 0.55, 0.12), { pos: [0, 1.42, -depth * 0.62] }), WHITE, { roughness: 0.95 }),
      part("Headboard", place(bevelBox(width, 1.5, 0.22, 0.08), { pos: [0, 1.45, -depth * 0.95] }), shade(wood, 0.85), WOOD_FINISH),
    ];
    for (const [i, [x, z]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
      parts.push(part(`Leg${i + 1}`, place(cylinder(0.14, 0.42, q.segments, 0.11), { pos: [x * width * 0.42, 0.21, z * depth * 0.85] }), shade(wood, 0.75), WOOD_FINISH));
    }
    return parts;
  }
  if (["sofa", "couch"].includes(c.noun)) {
    const parts: Part[] = [
      part("Base", place(bevelBox(width, 0.75, depth * 1.4, 0.16), { pos: [0, 0.7, 0] }), accent, { roughness: 0.92 }),
      part("Back", place(bevelBox(width, 1.15, 0.42, 0.16), { pos: [0, 1.5, -depth * 0.55] }), shade(accent, 0.92), { roughness: 0.92 }),
    ];
    for (const side of [-1, 1]) {
      parts.push(part(`Arm${side > 0 ? "R" : "L"}`, place(bevelBox(0.34, 0.75, depth * 1.4, 0.12), { pos: [side * (width / 2 - 0.17), 1.16, 0] }), shade(accent, 0.96), { roughness: 0.92 }));
    }
    for (let i = 0; i < 2; i += 1) {
      parts.push(part(`Cushion${i + 1}`, place(bevelBox(width * 0.42, 0.2, depth * 1.05, 0.1), { pos: [(i - 0.5) * width * 0.44, 1.14, depth * 0.08] }), shade(accent, 1.08), { roughness: 0.95 }));
    }
    return parts;
  }
  // Shelving and storage: a carcass with boards, plus doors or drawers.
  const height = 4.2 * sy;
  const parts: Part[] = [
    part("SideL", place(bevelBox(0.14, height, depth, 0.03), { pos: [-width / 2, height / 2, 0] }), wood, WOOD_FINISH),
    part("SideR", place(bevelBox(0.14, height, depth, 0.03), { pos: [width / 2, height / 2, 0] }), wood, WOOD_FINISH),
    part("Back", place(bevelBox(width, height, 0.08, 0.02), { pos: [0, height / 2, -depth / 2] }), shade(wood, 0.7), WOOD_FINISH),
  ];
  const shelves = 3;
  for (let i = 0; i <= shelves; i += 1) {
    parts.push(part(`Shelf${i + 1}`, place(bevelBox(width, 0.1, depth, 0.02), { pos: [0, 0.2 + (i / shelves) * (height - 0.4), 0] }), shade(wood, 0.92), WOOD_FINISH));
  }
  parts.push(part("Top", place(bevelBox(width + 0.1, 0.14, depth + 0.06, 0.03), { pos: [0, height + 0.07, 0] }), look.wood, WOOD_FINISH));
  if (["wardrobe", "cabinet", "dresser", "nightstand"].includes(c.noun)) {
    parts.push(part("Doors", place(bevelBox(width * 0.96, height * 0.92, 0.09, 0.03), { pos: [0, height / 2, depth / 2 + 0.04] }), shade(wood, 1.05), WOOD_FINISH));
    for (const side of [-1, 1]) {
      parts.push(part(`Knob${side > 0 ? "R" : "L"}`, place(sphere(0.08, q.segments, q.rings), { pos: [side * 0.16, height * 0.55, depth / 2 + 0.14] }), GOLD, METAL_FINISH));
    }
  } else if (c.features.has("books")) {
    for (let i = 0; i < 5; i += 1) {
      parts.push(part(`Book${i + 1}`, place(bevelBox(0.16, 0.5 + rng() * 0.2, depth * 0.7, 0.01), { pos: [-width * 0.36 + i * 0.19, 0.55, rng() * 0.1] }), [0.35 + rng() * 0.5, 0.2 + rng() * 0.3, 0.18 + rng() * 0.4, 1], { roughness: 0.8 }));
    }
  }
  return parts;
};

const kitBlock = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const metal = look.metal ?? DARK_METAL;
  const width = 2.6 * sx;
  const height = 3 * sy;
  const depth = 2.2 * sz;
  const body = look.accent ?? metal;
  const parts: Part[] = [
    part("Body", place(bevelBox(width, height, depth, 0.1), { pos: [0, height / 2 + 0.12, 0] }), body, { metallic: 0.32, roughness: 0.42 }),
    part("Base", place(bevelBox(width * 0.92, 0.18, depth * 0.92, 0.05), { pos: [0, 0.09, 0] }), shade(body, 0.65), DARK_METAL_FINISH),
  ];
  if (["fridge", "freezer", "oven", "safe", "microwave"].includes(c.noun)) {
    parts.push(part("Door", place(bevelBox(width * 0.92, height * 0.78, 0.1, 0.04), { pos: [0, height * 0.55, depth / 2 + 0.04] }), shade(body, 0.9), { metallic: 0.4, roughness: 0.3 }));
    parts.push(part("Handle", place(bevelBox(0.1, 0.7, 0.09, 0.03), { pos: [width * 0.34, height * 0.58, depth / 2 + 0.12] }), metal, METAL_FINISH));
  } else if (["stove", "washer", "machine", "printer", "toaster", "microwave"].includes(c.noun)) {
    parts.push(part("Panel", place(bevelBox(width * 0.8, 0.5, 0.08, 0.02), { pos: [0, height * 0.82, depth / 2 + 0.03] }), shade(body, 0.8), DARK_METAL_FINISH));
    for (let i = 0; i < 3; i += 1) {
      parts.push(part(`Knob${i + 1}`, place(cylinder(0.1, 0.1, q.segments), { pos: [-width * 0.24 + i * width * 0.24, height * 0.82, depth / 2 + 0.1], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH));
    }
  } else if (["server", "generator", "battery"].includes(c.noun)) {
    for (let i = 0; i < 4; i += 1) {
      parts.push(part(`Slot${i + 1}`, place(bevelBox(width * 0.8, 0.16, 0.05, 0.01), { pos: [0, 0.6 + i * 0.5, depth / 2 + 0.02] }), look.glow ?? CYAN, GLOW_FINISH));
    }
  } else if (/(device|machine|computer|screen|monitor|terminal|console|robot|drone|tech|digital|sci|electronic|panel)$/.test(c.noun)) {
    parts.push(part("Screen", place(bevelBox(width * 0.72, height * 0.5, 0.05, 0.02), { pos: [0, height * 0.62, depth / 2 + 0.02] }), look.glow ?? look.accent ?? CYAN, GLOW_FINISH));
    for (let i = 0; i < 2; i += 1) {
      parts.push(part(`Button${i + 1}`, place(cylinder(0.09, 0.08, q.segments), { pos: [(i - 0.5) * 0.5, height * 0.22, depth / 2 + 0.03], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH));
    }
  } else {
    // An object the library does not know still gets a shaped body: a chamfered cap and a
    // recessed panel, never an invented gadget screen.
    parts.push(part("Cap", place(bevelBox(width * 0.86, height * 0.1, depth * 0.86, 0.04), { pos: [0, height + 0.02, 0] }), shade(body, 1.1), { metallic: 0.32, roughness: 0.42 }));
    parts.push(part("Panel", place(bevelBox(width * 0.62, height * 0.42, 0.05, 0.02), { pos: [0, height * 0.55, depth / 2 + 0.01] }), shade(body, 0.84), { metallic: 0.32, roughness: 0.42 }));
  }
  void rng;
  return parts;
};

const kitTrunk = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const green = look.accent ?? look.leaf;
  const height = 4.2 * sy;
  const radius = 0.52 * sx;
  if (["cactus", "succulent"].includes(noun)) {
    const parts: Part[] = [
      part("Stem", place(cylinder(radius, height, q.segments + 4, radius * 0.78), { pos: [0, height / 2, 0] }), green, { roughness: 0.72 }),
      part("Base", place(cylinder(radius * 1.3, 0.24, q.segments + 6, radius * 1.2), { pos: [0, 0.12, 0] }), shade(green, 0.8), STONE_FINISH),
    ];
    for (const side of [-1, 1]) {
      parts.push(part(`Arm${side > 0 ? "R" : "L"}`, place(cylinder(radius * 0.55, 1.3, q.segments, radius * 0.45), { pos: [side * radius * 1.3, height * 0.55, 0] }), green, { roughness: 0.72 }));
      parts.push(part(`Elbow${side > 0 ? "R" : "L"}`, place(torus(radius * 0.6, radius * 0.5, q.segments, q.rings), { pos: [side * radius * 1.3, height * 0.55 + 0.55, 0], rot: [0, Math.PI / 2, 0] }), shade(green, 0.92), { roughness: 0.72 }));
    }
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU;
      parts.push(part(`Spine${i + 1}`, place(cylinder(0.035, 0.22, 4, 0.005), { pos: [Math.cos(a) * radius * 1.05, height * 0.4 + (i % 4) * 0.6, Math.sin(a) * radius * 1.05], rot: [0, -a, Math.PI / 2] }), CREAM, { roughness: 0.8 }));
    }
    return parts;
  }
  if (["flower", "lily"].includes(noun)) {
    const petal = look.accent ?? RED;
    const parts: Part[] = [
      part("Stem", place(cylinder(0.08, height * 0.8, q.segments, 0.06), { pos: [0, height * 0.4, 0] }), look.leaf, { roughness: 0.8 }),
      part("Core", place(sphere(0.26, q.segments, q.rings), { pos: [0, height * 0.82, 0] }), GOLD, { roughness: 0.7 }),
    ];
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU;
      parts.push(part(`Petal${i + 1}`, place(sphere(0.3, q.segments, q.rings), { pos: [Math.cos(a) * 0.38, height * 0.86, Math.sin(a) * 0.38], scale: [1, 0.42, 1] }), petal, { roughness: 0.65 }));
    }
    for (const side of [-1, 1]) {
      parts.push(part(`Leaf${side > 0 ? "R" : "L"}`, place(sphere(0.34, q.segments, q.rings), { pos: [side * 0.34, height * 0.34, 0], rot: [0, 0, side * 0.5], scale: [1, 0.22, 0.5] }), look.leaf, { roughness: 0.8 }));
    }
    return parts;
  }
  if (["bush", "hedge", "shrub", "coral", "seaweed"].includes(noun)) {
    const parts: Part[] = [];
    const blobs = 3 + Math.round(rng() * 3);
    for (let i = 0; i < blobs; i += 1) {
      const a = (i / blobs) * TAU;
      parts.push(part(`Mass${i + 1}`, place(sphere(0.7 * sx * (0.8 + rng() * 0.4), q.segments, q.rings, { noise: 0.16, seed: 700 + i }), { pos: [Math.cos(a) * 0.55 * sx, 0.6 + rng() * 0.5, Math.sin(a) * 0.55 * sz] }), shade(green, 0.86 + rng() * 0.24), { roughness: 0.9 }));
    }
    return parts;
  }
  if (["candle", "torch"].includes(noun)) {
    const parts: Part[] = [
      part("Column", place(cylinder(0.22 * sx, 1.6 * sy, q.segments + 2), { pos: [0, 0.8 * sy, 0] }), CREAM, { roughness: 0.85 }),
      part("Flame", place(sphere(0.2 * sx, q.segments, q.rings), { pos: [0, 1.75 * sy, 0], scale: [1, 1.6, 1] }), look.glow ?? FLAME, GLOW_FINISH),
    ];
    return parts;
  }
  // Columns: posts, masts, chimneys, totems.
  const parts: Part[] = [
    part("Column", place(cylinder(0.34 * sx, height, q.segments + 2, 0.28 * sx), { pos: [0, height / 2, 0] }), noun === "chimney" ? look.stone : look.wood, noun === "chimney" ? STONE_FINISH : WOOD_FINISH),
    part("Foot", place(cylinder(0.5 * sx, 0.24, q.segments + 4, 0.46 * sx), { pos: [0, 0.12, 0] }), shade(look.stone, 0.9), STONE_FINISH),
  ];
  if (["totem", "post", "pole"].includes(noun)) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(part(`Band${i + 1}`, place(torus(0.36 * sx, 0.06, q.segments + 4, q.rings), { pos: [0, height * (0.3 + i * 0.24), 0] }), i % 2 ? GOLD : RED, METAL_FINISH));
    }
  }
  if (noun === "antenna") {
    parts.push(part("Dish", place(lathe([[0.05, 0], [0.5, 0.18], [0.72, 0.52]], q.segments + 6, { caps: false }), { pos: [0.2, height * 0.84, 0], rot: [0.9, 0, 0] }), WHITE, { roughness: 0.5 }));
  }
  return parts;
};

const kitHull = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const wood = look.wood;
  const length = 6 * sx;
  const width = 2.1 * sz;
  const parts: Part[] = [
    part("Hull", place(sphere(1, q.segments + 6, q.rings + 4), { pos: [0, 0.42 * sy, 0], scale: [length / 2, 0.85 * sy, width / 2] }), wood, WOOD_FINISH),
    part("Deck", place(bevelBox(length * 0.86, 0.16, width * 0.8, 0.05), { pos: [0, 0.86 * sy, 0] }), shade(wood, 1.12), WOOD_FINISH),
    part("Keel", place(bevelBox(length * 0.9, 0.18, 0.16, 0.04), { pos: [0, 0.1, 0] }), shade(wood, 0.6), WOOD_FINISH),
  ];
  if (["ship", "sailboat", "galleon", "ferry", "yacht", "ark"].includes(c.noun)) {
    parts.push(part("Mast", place(cylinder(0.11, 4 * sy, q.segments, 0.08), { pos: [0, 2.4 * sy, 0] }), shade(wood, 0.85), WOOD_FINISH));
    parts.push(part("Sail", place(bevelBox(0.12, 2.2 * sy, width * 1.15, 0.02), { pos: [0.12, 2.3 * sy, 0] }), CREAM, { roughness: 0.9 }));
    parts.push(part("Flag", place(bevelBox(0.06, 0.4, 0.6, 0.01), { pos: [0.1, 4.35 * sy, 0.3] }), look.accent ?? RED, { roughness: 0.8 }));
  }
  if (c.noun === "submarine") {
    parts.push(part("Tower", place(bevelBox(width * 0.5, 0.9 * sy, width * 0.4, 0.12), { pos: [0, 1.1 * sy, 0] }), DARK_METAL, DARK_METAL_FINISH));
    parts.push(part("Periscope", place(cylinder(0.07, 0.8, q.segments), { pos: [0, 1.85 * sy, 0] }), METAL, METAL_FINISH));
  }
  if (c.features.has("wheels")) {
    for (const [i, x] of [-1, 1].entries()) {
      parts.push(part(`Paddle${i + 1}`, place(cylinder(0.34, 0.1, q.segments + 4), { pos: [x * length * 0.34, 0.5, width * 0.6], rot: [Math.PI / 2, 0, 0] }), look.accent ?? RED, METAL_FINISH));
    }
  }
  void rng;
  return parts;
};

const kitCapsule = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const metal = look.metal ?? METAL;
  const body = look.accent ?? shade(metal, 0.9);
  if (["cannon", "tank"].includes(noun)) {
    const parts: Part[] = [
      part("Body", place(bevelBox(3.4 * sx, 1.5 * sy, 2.6 * sz, 0.16), { pos: [0, 0.95 * sy, 0] }), body, { metallic: 0.5, roughness: 0.4 }),
      part("Barrel", place(cylinder(0.32 * sx, 3.4 * sx, q.segments + 4, 0.26 * sx), { pos: [1.4 * sx, 1.25 * sy, 0], rot: [0, 0, Math.PI / 2] }), shade(body, 0.8), METAL_FINISH),
      part("Muzzle", place(torus(0.34 * sx, 0.09, q.segments + 4, q.rings), { pos: [3.0 * sx, 1.25 * sy, 0], rot: [0, Math.PI / 2, 0] }), GOLD, METAL_FINISH),
    ];
    for (const [i, x] of [-1, 1].entries()) {
      parts.push(part(`Tread${i + 1}`, place(cylinder(0.62 * sy, 0.5 * sx, q.segments + 6), { pos: [x * 0.9 * sx, 0.6 * sy, 1.28 * sz], rot: [Math.PI / 2, 0, 0] }), DARK_METAL, DARK_METAL_FINISH));
      parts.push(part(`TreadBack${i + 1}`, place(cylinder(0.62 * sy, 0.5 * sx, q.segments + 6), { pos: [x * 0.9 * sx, 0.6 * sy, -1.28 * sz], rot: [Math.PI / 2, 0, 0] }), DARK_METAL, DARK_METAL_FINISH));
    }
    return parts;
  }
  if (["rocket", "missile", "torpedo", "bomb", "bullet"].includes(noun)) {
    const height = 5.4 * sy;
    const radius = 0.7 * sx;
    const parts: Part[] = [
      part("Body", place(cylinder(radius, height, q.segments + 6, radius * 0.92), { pos: [0, height / 2 + 0.3, 0] }), body, { metallic: 0.4, roughness: 0.36 }),
      part("Nose", place(frustum(radius * 2, height * 0.3, radius * 2, 0.02), { pos: [0, height + 0.44, 0] }), look.glow ?? look.accent ?? CYAN, { metallic: 0.3, roughness: 0.34 }),
      part("Engine", place(cylinder(radius * 0.8, 0.5, q.segments + 4, radius * 1.1), { pos: [0, 0.2, 0] }), DARK_METAL, DARK_METAL_FINISH),
    ];
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * TAU;
      parts.push(part(`Fin${i + 1}`, place(bevelBox(0.08, 1.2, 0.9, 0.02), { pos: [Math.cos(a) * radius * 1.15, 0.95, Math.sin(a) * radius * 1.15], rot: [0, -a, 0] }), shade(body, 0.8), METAL_FINISH));
    }
    if (noun !== "bomb") {
      parts.push(part("Window", place(sphere(radius * 0.3, q.segments, q.rings), { pos: [0, height * 0.72, radius * 0.92] }), look.glow ?? GLASS, GLASS_FINISH));
    }
    return parts;
  }
  const length = 4.2 * sy;
  const radius = 0.72 * sx;
  const parts: Part[] = [
    part("Body", place(cylinder(radius, length, q.segments + 6), { pos: [0, radius + 0.1, 0], rot: [0, 0, Math.PI / 2] }), body, { metallic: 0.3, roughness: 0.44 }),
    part("CapL", place(sphere(radius, q.segments, q.rings), { pos: [-length / 2, radius + 0.1, 0] }), shade(body, 0.9), { metallic: 0.3, roughness: 0.44 }),
    part("CapR", place(sphere(radius, q.segments, q.rings), { pos: [length / 2, radius + 0.1, 0] }), shade(body, 0.9), { metallic: 0.3, roughness: 0.44 }),
  ];
  if (noun === "log") {
    parts.push(part("Ring", place(torus(radius * 0.8, 0.06, q.segments + 4, q.rings), { pos: [length * 0.46, radius + 0.1, 0], rot: [0, Math.PI / 2, 0] }), shade(look.wood, 0.7), WOOD_FINISH));
  }
  return parts;
};

const kitOrb = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const body = look.accent ?? CYAN;
  const radius = 1.15 * sx;
  if (["cloud"].includes(noun)) {
    const parts: Part[] = [];
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * TAU;
      parts.push(part(`Puff${i + 1}`, place(sphere(0.55 + rng() * 0.35, q.segments, q.rings), { pos: [Math.cos(a) * 0.75 * sx, 0.9 + rng() * 0.4, Math.sin(a) * 0.5 * sz] }), WHITE, { roughness: 0.95 }));
    }
    return parts;
  }
  const parts: Part[] = [
    part("Body", place(sphere(radius, q.segments + 4, q.rings + 2), { pos: [0, radius + 0.1, 0], scale: [1, sy / sx, Math.max(0.7, sz / sx)] }), body, { metallic: 0.1, roughness: 0.55 }),
    part("Base", place(cylinder(radius * 0.5, 0.4, q.segments + 4, radius * 0.34), { pos: [0, 0.2, 0] }), look.metal ?? GOLD, METAL_FINISH),
  ];
  if (["planet", "globe", "snowglobe", "galaxy"].includes(noun) || c.features.has("rings")) {
    const ring = look.metal ?? GOLD;
    parts.push(part("Ring", place(torus(radius * 1.5, 0.09, q.segments + 10, q.rings), { pos: [0, radius + 0.1, 0], rot: [0.42, 0, 0.18] }), ring, METAL_FINISH));
    parts.push(part("RingOuter", place(torus(radius * 1.85, 0.06, q.segments + 10, q.rings), { pos: [0, radius + 0.1, 0], rot: [0.42, 0, 0.18] }), shade(ring, 0.82), METAL_FINISH));
  }
  if (["star", "sun", "comet"].includes(noun)) {
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU;
      parts.push(part(`Ray${i + 1}`, place(cylinder(0.1, radius * 0.8, 5, 0.01), { pos: [Math.cos(a) * radius * 1.05, radius + 0.1, Math.sin(a) * radius * 1.05], rot: [Math.PI / 2, 0, -a] }), look.glow ?? FLAME, GLOW_FINISH));
    }
  }
  if (c.features.has("crystals")) {
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * TAU + 0.4;
      parts.push(part(`Crystal${i + 1}`, place(cylinder(0.13, 0.7, 5, 0.02), { pos: [Math.cos(a) * radius * 0.7, 0.35, Math.sin(a) * radius * 0.7], rot: [0, -a, 0.2] }), look.glow ?? CYAN, GLOW_FINISH));
    }
  }
  return parts;
};

const kitJewel = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const gem = look.accent ?? look.glow ?? CYAN;
  const metal = look.metal ?? GOLD;
  if (noun === "ring") {
    return [
      part("Band", place(torus(0.72 * sx, 0.11, q.segments + 8, q.rings), { pos: [0, 0.8, 0], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH),
      part("Setting", place(cylinder(0.2, 0.16, 6, 0.14), { pos: [0, 1.45, 0] }), metal, METAL_FINISH),
      part("Stone", place(sphere(0.26, 6, 5), { pos: [0, 1.7, 0] }), gem, GLOW_FINISH),
    ];
  }
  if (["coin", "medallion", "amulet"].includes(noun)) {
    const parts: Part[] = [
      part("Disc", place(cylinder(0.72 * sx, 0.12 * sy, q.segments + 8), { pos: [0, 0.75 * sy, 0], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH),
      part("Face", place(cylinder(0.56 * sx, 0.05, q.segments + 8), { pos: [0, 0.75 * sy, 0.06 * sy], rot: [Math.PI / 2, 0, 0] }), look.accent ?? GOLD, METAL_FINISH),
    ];
    if (noun !== "coin") {
      parts.push(part("Bail", place(torus(0.14, 0.045, q.segments + 4, q.rings), { pos: [0, 1.55 * sy, 0] }), metal, METAL_FINISH));
    }
    return parts;
  }
  if (noun === "key") {
    const parts: Part[] = [
      part("Shaft", place(cylinder(0.08, 1.9 * sy, q.segments + 2), { pos: [0, 0.95 * sy, 0] }), metal, METAL_FINISH),
      part("Bow", place(torus(0.32 * sx, 0.08, q.segments + 6, q.rings), { pos: [0, 2.0 * sy, 0] }), metal, METAL_FINISH),
    ];
    for (let i = 0; i < 2; i += 1) {
      parts.push(part(`Tooth${i + 1}`, place(bevelBox(0.28, 0.12, 0.1, 0.02), { pos: [0.18, 0.28 + i * 0.26, 0] }), metal, METAL_FINISH));
    }
    return parts;
  }
  const height = 1.7 * sy;
  const radius = 0.7 * sx;
  return [
    part("Stone", place(lathe([[0.02, 0], [radius, height * 0.34], [radius * 0.72, height * 0.82], [0.02, height]], 6, { caps: false }), { pos: [0, 0.1, 0], rot: [0, Math.PI / 6, 0] }), gem, { metallic: 0.2, roughness: 0.2 }),
    part("Tip", place(cylinder(radius * 0.72, height * 0.42, 6, 0.01), { pos: [0, height * 1.03, 0], rot: [0, 0, Math.PI] }), shade(gem, 0.86), { metallic: 0.2, roughness: 0.2 }),
    part("Plinth", place(cylinder(radius * 1.15, 0.16, q.segments + 6, radius * 1.1), { pos: [0, 0.08, 0] }), DARK_STONE, STONE_FINISH),
  ];
};

const kitTerrain = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const rock = look.stone;
  const radius = 2.6 * sx;
  const height = 3.2 * sy;
  if (["island", "reef", "atoll", "dune", "hill"].includes(noun)) {
    const parts: Part[] = [
      part("Ground", place(cylinder(radius, 0.5, q.segments + 10, radius * 0.92), { pos: [0, 0.25, 0] }), shade(rock, 0.92), STONE_FINISH),
      part("Water", place(cylinder(radius * 1.28, 0.22, q.segments + 12), { pos: [0, 0.11, 0] }), GLASS, GLASS_FINISH),
      part("Dome", place(sphere(radius * 0.62, q.segments + 4, q.rings, { noise: 0.12, seed: 61 }), { pos: [0, 0.4, 0], scale: [1, 0.55 * (sy / sx), 1] }), noun === "dune" ? look.wood : look.leaf, STONE_FINISH),
    ];
    if (["island", "reef", "atoll"].includes(noun)) {
      for (let i = 0; i < 3; i += 1) {
        const a = (i / 3) * TAU + 0.6;
        parts.push(part(`Palm${i + 1}`, place(cylinder(0.12, 1.6, q.segments, 0.09), { pos: [Math.cos(a) * 1.1, 1.4, Math.sin(a) * 1.1] }), look.wood, WOOD_FINISH));
      }
    }
    return parts;
  }
  if (noun === "volcano") {
    return [
      part("Cone", place(frustum(radius * 2, height, radius * 2, 0.16), { pos: [0, height / 2, 0] }), shade(rock, 0.86), STONE_FINISH),
      part("Crater", place(cylinder(radius * 0.3, 0.12, q.segments + 6), { pos: [0, height * 0.94, 0] }), look.glow ?? FLAME, GLOW_FINISH),
      part("Lava", place(cylinder(radius * 0.16, height * 0.5, q.segments, 0.2), { pos: [radius * 0.42, height * 0.34, 0], rot: [0, 0, 0.3] }), look.glow ?? FLAME, GLOW_FINISH),
    ];
  }
  const parts: Part[] = [];
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * TAU + rng();
    const h = height * (0.7 + rng() * 0.5);
    parts.push(part(`Peak${i + 1}`, place(frustum(radius * (0.8 + rng() * 0.5), h, radius * (0.8 + rng() * 0.5), 0.08), { pos: [Math.cos(a) * radius * 0.45, h / 2, Math.sin(a) * radius * 0.45] }), shade(rock, 0.86 + rng() * 0.18), STONE_FINISH));
    parts.push(part(`Cap${i + 1}`, place(cylinder(radius * 0.3, 0.2, q.segments + 4, 0.04), { pos: [Math.cos(a) * radius * 0.45, h * 0.93, Math.sin(a) * radius * 0.45] }), WHITE, { roughness: 0.7 }));
  }
  parts.push(part("Ground", place(cylinder(radius * 1.15, 0.34, q.segments + 10, radius * 1.05), { pos: [0, 0.17, 0] }), shade(rock, 0.94), STONE_FINISH));
  return parts;
};

const kitFood = (rng: Rng, q: Quality, look: Look, c: Composition): Part[] => {
  const [sx, sy, sz] = c.scale;
  const noun = c.noun;
  const accent = look.accent ?? ORANGE;
  if (noun === "pizza") {
    const parts: Part[] = [
      part("Base", place(cylinder(1.5 * sx, 0.18 * sy, q.segments + 12), { pos: [0, 0.09, 0] }), [0.85, 0.66, 0.36, 1], { roughness: 0.9 }),
      part("Crust", place(torus(1.3 * sx, 0.16 * sy, q.segments + 12, q.rings), { pos: [0, 0.2 * sy, 0] }), [0.72, 0.5, 0.26, 1], { roughness: 0.9 }),
      part("Sauce", place(cylinder(1.28 * sx, 0.06, q.segments + 12), { pos: [0, 0.19 * sy, 0] }), [0.78, 0.26, 0.16, 1], { roughness: 0.7 }),
    ];
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * TAU + rng();
      const r = 0.35 + rng() * 0.75;
      parts.push(part(`Topping${i + 1}`, place(cylinder(0.16, 0.06, q.segments), { pos: [Math.cos(a) * r * sx, 0.24 * sy, Math.sin(a) * r * sz] }), [0.72, 0.16, 0.12, 1], { roughness: 0.6 }));
    }
    return parts;
  }
  if (["cake", "cupcake", "muffin"].includes(noun)) {
    const tiers = noun === "cupcake" || noun === "muffin" ? 1 : 2;
    const parts: Part[] = [];
    for (let i = 0; i < tiers; i += 1) {
      const r = (1.2 - i * 0.3) * sx;
      const h = 0.75 * sy;
      parts.push(part(`Tier${i + 1}`, place(cylinder(r, h, q.segments + 10, r * 0.97), { pos: [0, h / 2 + i * h * 1.1, 0] }), [0.86, 0.72, 0.52, 1], { roughness: 0.9 }));
      parts.push(part(`Icing${i + 1}`, place(cylinder(r * 1.05, 0.16, q.segments + 10, r * 0.98), { pos: [0, h + i * h * 1.1 + 0.04, 0] }), accent, { roughness: 0.55 }));
    }
    if (c.features.has("flames")) {
      parts.push(part("Candle", place(cylinder(0.08, 0.6, 6), { pos: [0, tiers * 0.75 * sy + 0.6, 0] }), CREAM, { roughness: 0.8 }));
      parts.push(part("Flame", place(sphere(0.1, q.segments, q.rings), { pos: [0, tiers * 0.75 * sy + 0.95, 0], scale: [1, 1.6, 1] }), FLAME, GLOW_FINISH));
    }
    return parts;
  }
  if (["donut", "doughnut"].includes(noun)) {
    const parts: Part[] = [
      part("Dough", place(torus(0.85 * sx, 0.42 * sy, q.segments + 12, q.rings + 4), { pos: [0, 0.62 * sy, 0] }), [0.82, 0.62, 0.34, 1], { roughness: 0.85 }),
      part("Icing", place(torus(0.86 * sx, 0.34 * sy, q.segments + 12, q.rings + 4), { pos: [0, 0.78 * sy, 0] }), accent, { roughness: 0.4 }),
    ];
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU;
      parts.push(part(`Sprinkle${i + 1}`, place(bevelBox(0.18, 0.05, 0.05, 0.01), { pos: [Math.cos(a) * 0.86 * sx, 0.98 * sy, Math.sin(a) * 0.86 * sz], rot: [0, -a, 0] }), i % 2 ? CYAN : CREAM, { roughness: 0.5 }));
    }
    return parts;
  }
  if (["apple", "pumpkin", "orange", "lemon", "watermelon", "strawberry", "cherry", "grape", "egg", "cheese", "pie", "cookie", "biscuit", "bread", "loaf"].includes(noun)) {
    const r = 0.95 * sx;
    const squash = noun === "pumpkin" ? 0.72 : noun === "watermelon" ? 0.85 : 1;
    const colour: Rgba = noun === "egg" || noun === "cheese" ? (noun === "cheese" ? [0.92, 0.78, 0.32, 1] : CREAM) : accent;
    const parts: Part[] = [
      part(noun === "bread" || noun === "loaf" ? "Loaf" : "Fruit", place(sphere(r, q.segments + 4, q.rings + 2, { noise: noun === "strawberry" ? 0.14 : 0.04, seed: 41 }), { pos: [0, r * squash + 0.05, 0], scale: [1, squash, noun === "watermelon" ? 0.82 : 1] }), colour, { roughness: 0.62 }),
    ];
    if (["apple", "cherry", "pumpkin", "watermelon"].includes(noun)) {
      parts.push(part("Stem", place(cylinder(0.06, 0.34, 5), { pos: [0, r * squash * 2 + 0.1, 0] }), [0.33, 0.22, 0.12, 1] as Rgba, { roughness: 0.9 }));
      parts.push(part("Leaf", place(sphere(0.2, q.segments, q.rings), { pos: [0.2, r * squash * 2 + 0.16, 0], scale: [1.5, 0.16, 0.8] }), look.leaf, { roughness: 0.8 }));
    }
    if (noun === "pumpkin") {
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * TAU;
        parts.push(part(`Rib${i + 1}`, place(torus(r * 0.98, 0.05, q.segments + 4, q.rings), { pos: [0, r * squash + 0.05, 0], rot: [0.2, -a, 0], scale: [1, 1, 0.6] }), shade(colour, 0.86), { roughness: 0.7 }));
      }
    }
    return parts;
  }
  if (noun === "banana") {
    const parts: Part[] = [];
    for (let i = 0; i < 4; i += 1) {
      parts.push(part(`Curve${i + 1}`, place(cylinder(0.22, 0.7, q.segments, 0.2), { pos: [Math.cos(i * 0.5) * 0.6, 0.9 + Math.sin(i * 0.5) * 0.3, 0], rot: [0, 0, 0.5 + i * 0.35] }), [0.95, 0.86, 0.32, 1], { roughness: 0.7 }));
    }
    return parts;
  }
  if (noun === "carrot") {
    const parts: Part[] = [
      part("Root", place(cylinder(0.3 * sx, 2 * sy, q.segments + 4, 0.02), { pos: [0, 1.1 * sy, 0], rot: [Math.PI, 0, 0] }), [0.88, 0.42, 0.12, 1], { roughness: 0.7 }),
    ];
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * TAU;
      parts.push(part(`Top${i + 1}`, place(sphere(0.16, q.segments, q.rings), { pos: [Math.cos(a) * 0.16, 2.2 * sy, Math.sin(a) * 0.16], scale: [0.5, 2.2, 0.5], rot: [0, -a, 0.3] }), look.leaf, { roughness: 0.85 }));
    }
    return parts;
  }
  if (["sandwich", "burger", "hamburger", "taco", "sushi"].includes(noun)) {
    const bun = [0.85, 0.62, 0.32, 1] as Rgba;
    return [
      part("Bottom", place(cylinder(1.1 * sx, 0.34 * sy, q.segments + 10, 1.02 * sx), { pos: [0, 0.17 * sy, 0] }), bun, { roughness: 0.85 }),
      part("Filling", place(cylinder(1.05 * sx, 0.28 * sy, q.segments + 10), { pos: [0, 0.48 * sy, 0] }), accent, { roughness: 0.7 }),
      part("FillTwo", place(cylinder(1.0 * sx, 0.16 * sy, q.segments + 10), { pos: [0, 0.68 * sy, 0] }), look.leaf, { roughness: 0.8 }),
      part("Top", place(sphere(1.05 * sx, q.segments + 10, q.rings, { noise: 0.03, seed: 91 }), { pos: [0, 0.8 * sy, 0], scale: [1, 0.42, 1] }), shade(bun, 1.06), { roughness: 0.85 }),
    ];
  }
  if (["icecream", "popsicle", "lollipop", "candy"].includes(noun)) {
    const parts: Part[] = [
      part("Stick", place(cylinder(0.09, 1.3, 5), { pos: [0, 0.65, 0] }), look.wood, WOOD_FINISH),
      part("Head", place(sphere(0.62 * sx, q.segments, q.rings), { pos: [0, 1.6, 0] }), accent, { roughness: 0.4 }),
      part("Swirl", place(torus(0.5 * sx, 0.09, q.segments + 8, q.rings), { pos: [0, 1.5, 0], rot: [1.1, 0, 0] }), CREAM, { roughness: 0.5 }),
    ];
    return parts;
  }
  const parts: Part[] = [
    part("Body", place(sphere(1.05 * sx, q.segments + 6, q.rings + 3, { noise: 0.05, seed: 17 }), { pos: [0, 1.05 * sy, 0], scale: [1, 0.82 * (sy / sx), Math.max(0.7, sz / sx)] }), accent, { roughness: 0.7 }),
    part("Base", place(cylinder(0.9 * sx, 0.2, q.segments + 10), { pos: [0, 0.1, 0] }), shade(accent, 0.72), { roughness: 0.8 }),
  ];
  return parts;
};

const KIT_BUILDERS: Record<KitFamily, (rng: Rng, q: Quality, look: Look, c: Composition) => Part[]> = {
  vessel: kitVessel,
  shaft: kitShaft,
  slab: kitSlab,
  frame: kitFrame,
  block: kitBlock,
  trunk: kitTrunk,
  hull: kitHull,
  capsule: kitCapsule,
  orb: kitOrb,
  jewel: kitJewel,
  terrain: kitTerrain,
  food: kitFood,
};

/** Adds the parts the prompt asked for on top of whatever the base family built. */
function kitFeatures(parts: Part[], c: Composition, q: Quality, look: Look): Part[] {
  const shape = KIT_SHAPE[c.family];
  const height = shape.height * c.scale[1];
  const radius = shape.radius * Math.max(c.scale[0], c.scale[2]);
  const metal = look.metal ?? METAL;
  const accent = look.accent ?? RED;
  const add = (name: string, geometry: Geometry, colour: Rgba = metal, finish: Finish = METAL_FINISH) => parts.push(part(name, geometry, colour, finish));
  if (c.features.has("wheels")) {
    for (const [i, [x, z]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
      add(`Wheel${i + 1}`, place(cylinder(0.44, 0.22, q.segments + 6), { pos: [x * radius * 0.62, 0.44, z * radius * 0.52], rot: [Math.PI / 2, 0, 0] }), [0.13, 0.13, 0.15, 1], { roughness: 0.9 });
    }
  }
  if (c.features.has("legs")) {
    for (const [i, [x, z]] of ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).entries()) {
      add(`Leg${i + 1}`, place(cylinder(0.14, height * 0.4, q.segments, 0.11), { pos: [x * radius * 0.5, height * 0.2, z * radius * 0.4] }), look.wood, WOOD_FINISH);
    }
  }
  if (c.features.has("windows")) {
    for (let i = 0; i < 2; i += 1) {
      add(`Window${i + 1}`, place(bevelBox(radius * 0.34, height * 0.18, 0.08, 0.02), { pos: [(i - 0.5) * radius * 0.7, height * 0.62, radius * 0.86] }), look.glow ?? GLASS, GLASS_FINISH);
    }
  }
  if (c.features.has("screen")) {
    add("Screen", place(bevelBox(radius * 1.2, height * 0.34, 0.06, 0.02), { pos: [0, height * 0.62, radius * 0.88] }), look.glow ?? CYAN, GLOW_FINISH);
  }
  if (c.features.has("door")) {
    add("Door", place(bevelBox(radius * 0.5, height * 0.42, 0.09, 0.03), { pos: [0, height * 0.21, radius * 0.88] }), shade(look.wood, 0.9), WOOD_FINISH);
  }
  if (c.features.has("roof")) {
    add("Roof", place(frustum(radius * 1.9, height * 0.34, radius * 1.9, 0.1), { pos: [0, height + height * 0.16, 0] }), accent, { roughness: 0.7 });
  }
  if (c.features.has("chimney")) {
    add("Chimney", place(bevelBox(0.42, height * 0.36, 0.42, 0.04), { pos: [radius * 0.45, height * 1.05, -radius * 0.2] }), look.stone, STONE_FINISH);
  }
  if (c.features.has("sail")) {
    add("Mast", place(cylinder(0.1, height * 1.1, q.segments, 0.08), { pos: [0, height * 0.95, 0] }), look.wood, WOOD_FINISH);
    add("Sail", place(bevelBox(0.1, height * 0.7, radius * 1.3, 0.02), { pos: [0.1, height * 1.0, 0] }), CREAM, { roughness: 0.9 });
  }
  if (c.features.has("wings")) {
    for (const side of [-1, 1]) {
      add(`Wing${side > 0 ? "R" : "L"}`, place(bevelBox(radius * 1.1, 0.12, radius * 0.7, 0.03), { pos: [side * radius * 1.1, height * 0.6, 0], rot: [0, 0, side * 0.24] }), accent, { roughness: 0.7 });
    }
  }
  if (c.features.has("handle") && c.family !== "shaft") {
    add("Handle", place(torus(radius * 0.4, 0.09, q.segments + 4, q.rings), { pos: [radius * 1.02, height * 0.6, 0], rot: [Math.PI / 2, 0, 0] }), metal, METAL_FINISH);
  }
  if (c.features.has("lid")) {
    add("Lid", place(bevelBox(radius * 1.5, 0.18, radius * 1.1, 0.05), { pos: [0, height + 0.1, 0] }), shade(look.wood, 1.1), WOOD_FINISH);
  }
  if (c.features.has("spikes")) {
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU;
      add(`Spike${i + 1}`, place(cylinder(0.09, 0.6, 5, 0.01), { pos: [Math.cos(a) * radius * 0.9, height * 0.55, Math.sin(a) * radius * 0.9], rot: [Math.PI / 2, -a, 0] }), metal, METAL_FINISH);
    }
  }
  if (c.features.has("crystals")) {
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * TAU + 0.3;
      add(`Crystal${i + 1}`, place(cylinder(0.13, 0.8, 5, 0.02), { pos: [Math.cos(a) * radius * 0.75, 0.4, Math.sin(a) * radius * 0.75], rot: [0, -a, 0.18] }), look.glow ?? CYAN, GLOW_FINISH);
    }
  }
  if (c.features.has("lanterns")) {
    for (const side of [-1, 1]) {
      add(`Lantern${side > 0 ? "R" : "L"}`, place(bevelBox(0.34, 0.5, 0.34, 0.05), { pos: [side * radius * 0.95, height * 0.72, radius * 0.4] }), look.glow ?? FLAME, GLOW_FINISH);
    }
  }
  if (c.features.has("flames")) {
    add("Flame", place(sphere(radius * 0.32, q.segments, q.rings), { pos: [0, height + radius * 0.4, 0], scale: [1, 1.7, 1] }), look.glow ?? FLAME, GLOW_FINISH);
  }
  if (c.features.has("flowers")) {
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * TAU + 0.2;
      add(`Flower${i + 1}`, place(sphere(0.18, q.segments, q.rings), { pos: [Math.cos(a) * radius * 0.78, 0.9 + (i % 2) * 0.4, Math.sin(a) * radius * 0.78] }), i % 2 ? accent : CREAM, { roughness: 0.7 });
    }
  }
  if (c.features.has("moss")) {
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TAU;
      parts.push(part(`Moss${i + 1}`, place(sphere(radius * 0.32, q.segments, q.rings), { pos: [Math.cos(a) * radius * 0.7, 0.16, Math.sin(a) * radius * 0.7], scale: [1, 0.35, 1] }), look.moss, { roughness: 0.95 }));
    }
  }
  if (c.features.has("vines")) {
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * TAU + 0.5;
      parts.push(part(`Vine${i + 1}`, place(cylinder(0.05, height * 0.7, 5), { pos: [Math.cos(a) * radius * 0.95, height * 0.4, Math.sin(a) * radius * 0.95], rot: [0.12, 0, 0.1] }), look.leaf, { roughness: 0.9 }));
    }
  }
  if (c.features.has("rings")) {
    add("Ring", place(torus(radius * 1.15, 0.08, q.segments + 8, q.rings), { pos: [0, height * 0.55, 0], rot: [0.3, 0, 0.12] }), look.metal ?? GOLD, METAL_FINISH);
  }
  if (c.features.has("chain") || c.features.has("rope")) {
    const colour = c.features.has("chain") ? (look.metal ?? METAL) : [0.55, 0.48, 0.35, 1] as Rgba;
    for (let i = 0; i < 4; i += 1) {
      add(`Link${i + 1}`, place(torus(0.14, 0.04, 6, 5), { pos: [radius * 0.9, height * (0.8 - i * 0.13), radius * 0.5] }), colour, METAL_FINISH);
    }
  }
  if (c.features.has("ladder")) {
    for (const side of [-1, 1]) {
      add(`Rail${side > 0 ? "R" : "L"}`, place(bevelBox(0.09, height * 0.8, 0.09, 0.02), { pos: [radius * 0.9, height * 0.4, side * 0.3] }), look.wood, WOOD_FINISH);
    }
    for (let i = 0; i < 4; i += 1) {
      add(`Rung${i + 1}`, place(bevelBox(0.09, 0.07, 0.66, 0.02), { pos: [radius * 0.9, height * (0.16 + i * 0.2), 0] }), look.wood, WOOD_FINISH);
    }
  }
  if (c.features.has("antenna")) {
    add("Antenna", place(cylinder(0.04, height * 0.5, 5), { pos: [radius * 0.5, height * 1.15, 0] }), metal, METAL_FINISH);
    add("Beacon", place(sphere(0.09, q.segments, q.rings), { pos: [radius * 0.5, height * 1.4, 0] }), look.glow ?? RED, GLOW_FINISH);
  }
  if (c.features.has("propeller")) {
    add("Hub", place(cylinder(0.12, 0.18, q.segments), { pos: [0, height + 0.12, 0] }), metal, METAL_FINISH);
    for (let i = 0; i < 3; i += 1) {
      add(`Blade${i + 1}`, place(bevelBox(radius * 0.9, 0.06, 0.2, 0.02), { pos: [0, height + 0.14, 0], rot: [0, (i / 3) * TAU, 0] }), metal, METAL_FINISH);
    }
  }
  if (c.features.has("banner")) {
    add("Pole", place(cylinder(0.05, height * 0.6, 5), { pos: [radius * 0.8, height * 0.75, 0] }), metal, METAL_FINISH);
    add("Flag", place(bevelBox(0.05, 0.4, 0.7, 0.01), { pos: [radius * 0.8, height * 0.95, -0.35] }), accent, { roughness: 0.8 });
  }
  if (c.features.has("cushions")) {
    add("Cushion", place(bevelBox(radius * 1.2, 0.2, radius * 0.9, 0.08), { pos: [0, height + 0.12, 0] }), accent, { roughness: 0.95 });
  }
  if (c.features.has("eyes")) {
    for (const side of [-1, 1]) {
      add(`Eye${side > 0 ? "R" : "L"}`, place(sphere(0.12, q.segments, q.rings), { pos: [side * radius * 0.32, height * 0.82, radius * 0.82] }), WHITE, { roughness: 0.3 });
      add(`Pupil${side > 0 ? "R" : "L"}`, place(sphere(0.06, q.segments, q.rings), { pos: [side * radius * 0.32, height * 0.82, radius * 0.92] }), [0.05, 0.05, 0.06, 1], { roughness: 0.3 });
    }
  }
  if (c.features.has("horns")) {
    for (const side of [-1, 1]) {
      add(`Horn${side > 0 ? "R" : "L"}`, place(cylinder(0.1, 0.7, 5, 0.01), { pos: [side * radius * 0.45, height * 1.02, 0], rot: [0, 0, side * -0.4] }), CREAM, { roughness: 0.6 });
    }
  }
  if (c.features.has("tail")) {
    add("Tail", place(cylinder(0.12, radius * 1.2, 5, 0.02), { pos: [0, height * 0.32, -radius * 1.05], rot: [Math.PI / 2.4, 0, 0] }), shade(accent, 0.9), { roughness: 0.8 });
  }
  return parts;
}

/** Words that describe how a thing looks, never what it is. */
const KIT_FILLER = new Set([
  "a", "an", "the", "of", "with", "and", "for", "in", "on", "at", "to", "by", "from", "made", "some", "this", "that", "these", "those",
  "its", "his", "her", "their", "our", "your", "my", "is", "are", "was", "were", "be", "very", "really", "quite", "little", "bit",
  "style", "styled", "stylized", "stylised", "cartoon", "cute", "realistic", "lowpoly", "poly", "game", "ready", "version", "model",
  "mesh", "object", "thing", "prop", "asset", "using", "look", "looking", "weird", "strange", "whole", "entire", "new", "old",
]);

/** Endings that still say what kind of object an unknown noun is. */
const KIT_FAMILY_ENDINGS: Array<[RegExp, KitFamily]> = [
  [/(bike|cycle|cart|wagon|truck|car|boat|ship|plane|jet|drone|sled|sleigh|board|rover|craft|sub)$/, "hull"],
  [/(sword|blade|dagger|axe|hatchet|hammer|pick|spear|staff|wand|tool|drill|wrench|saw|club|baton|rod|cane|hook)$/, "shaft"],
  [/(cup|mug|pot|jar|bottle|flask|vase|kettle|teapot|bowl|can|urn|goblet|tankard)$/, "vessel"],
  [/(book|phone|tablet|screen|panel|slate|poster|sign|plaque|board)$/, "slab"],
  [/(cube|box|crate|case|chest|safe|machine|device|console|server|generator|engine|terminal|artifact|artefact|relic|contraption|gadget|module|unit)$/, "block"],
  [/(chair|stool|sofa|couch|bed|bench|shelf|rack|stand|table|desk)$/, "frame"],
  [/(gem|crystal|diamond|ring|coin|key|medallion|amulet|pearl|shard|jewel|stone)$/, "jewel"],
  [/(tree|bush|plant|flower|cactus|vine|coral|weed|fern|moss|shrub|branch)$/, "trunk"],
  [/(planet|moon|sphere|orb|ball|globe|star|sun|comet)$/, "orb"],
  [/(cake|pie|donut|doughnut|bread|apple|pumpkin|carrot|burger|sandwich|taco|bun|loaf)$/, "food"],
  [/(drum|flute|trumpet|horn|sax|saxophone|guitar|violin|cello|banjo|ukulele|didgeridoo|oboe|clarinet|trombone|tuba|harp|piano|whistle)$/, "capsule"],
];

function familyForWord(word: string): KitFamily {
  for (const [pattern, family] of KIT_FAMILY_ENDINGS) if (pattern.test(word)) return family;
  return "block";
}

/** The subject of the sentence, for nouns the kit does not list yet. */
function headNoun(prompt: string): string {
  const words = kitWords(prompt).filter((word) => word.length >= 3 && !KIT_FILLER.has(word) && !/(ing|ed)$/.test(word));
  if (!words.length) return kitWords(prompt).find((word) => word.length >= 3) ?? "";
  // A word whose ending names a family beats a longer, vaguer one.
  const withFamily = words.filter((word) => KIT_FAMILY_ENDINGS.some(([pattern]) => pattern.test(word)));
  const pool = withFamily.length ? withFamily : words;
  return pool.reduce((best, word) => (word.length > best.length ? word : best), pool[0]);
}

/** The fallback recipe: a base family chosen from the prompt, plus the features it names. */
function composeRecipe(prompt: string): { build: Recipe; family: string } {
  let composition = readComposition(prompt);
  if (!composition.noun) {
    const head = headNoun(prompt);
    if (head) composition = { ...composition, noun: head, family: familyForWord(head) };
  }
  return {
    build: (rng, q, look) => kitFeatures(KIT_BUILDERS[composition.family](rng, q, look, composition), composition, q, look),
    family: composition.noun || `${composition.family} prop`,
  };
}


const RECIPES: Array<{ label: string; names: string[]; build: Recipe }> = [
  { label: "tree", names: ["tree", "forest", "oak", "pine", "fir", "spruce", "palm", "bush", "plant", "bonsai"], build: tree },
  { label: "house", names: ["house", "cottage", "cabin", "hut", "home", "shack"], build: house },
  { label: "tower", names: ["tower", "castle", "turret", "fort", "keep", "lighthouse"], build: tower },
  { label: "shrine", names: ["shrine", "temple", "altar", "ruin", "ruins", "monolith", "obelisk", "statue", "idol"], build: shrine },
  { label: "sword", names: ["sword", "dagger", "blade", "katana", "weapon"], build: sword },
  { label: "crate", names: ["crate", "cargo", "container", "supply"], build: crate },
  { label: "chest", names: ["chest", "coffer"], build: chest },
  { label: "chair", names: ["chair", "stool", "seat"], build: chair },
  { label: "table", names: ["table", "desk", "bench"], build: table },
  { label: "robot", names: ["robot", "mech", "android", "droid", "golem", "character", "drone"], build: robot },
  { label: "mushroom", names: ["mushroom", "fungus", "toadstool", "shroom"], build: mushroom },
  { label: "rock", names: ["rock", "boulder", "stone", "cliff", "asteroid", "ore"], build: rock },
  { label: "barrel", names: ["barrel", "keg", "drum", "bin"], build: barrel },
  { label: "lamp", names: ["lamp", "lantern", "light", "streetlight", "torch"], build: lamp },
  { label: "vehicle", names: ["car", "vehicle", "truck", "cart", "buggy", "rover", "tank"], build: vehicle },
  { label: "arch", names: ["arch", "gate", "portal", "bridge", "doorway"], build: arch },
  { label: "sign", names: ["sign", "signpost", "board", "banner", "plaque"], build: sign },
  { label: "fence", names: ["fence", "railing", "barrier", "hedge"], build: fence },
  { label: "campfire", names: ["campfire", "fire", "camp", "bonfire", "brazier"], build: campfire },
  { label: "well", names: ["well", "fountain", "pond", "pool"], build: well },
];

function chooseRecipe(prompt: string): { build: Recipe; family: string } {
  const text = prompt.toLowerCase();
  const words: string[] = text.match(/[a-z]+/g) ?? [];
  // Modifiers after these words are usually secondary objects ("house with lanterns"),
  // not the main subject. Still allow them when no subject appears before the separator.
  const separator = words.findIndex((word) => ["with", "featuring", "surrounded"].includes(word));
  const subjectWords = separator < 0 ? words : words.slice(0, separator);
  const matches = (word: string, name: string) => word === name || word === `${name}s` || word === `${name}es` || (name.endsWith("y") && word === `${name.slice(0, -1)}ies`);
  // A mushroom cottage is distinct only when both nouns describe the main subject.
  if (subjectWords.some((word) => ["mushroom", "toadstool", "fungus"].some((name) => matches(word, name))) && subjectWords.some((word) => ["house", "cottage", "cabin", "hut", "home"].some((name) => matches(word, name)))) {
    return { build: mushroomHouse, family: "mushroom cottage" };
  }
  const scan = (pool: string[], subjectBonus: number): { build: Recipe; family: string; score: number; at: number } | null => {
    let found: { build: Recipe; family: string; score: number; at: number } | null = null;
    for (const recipe of RECIPES) {
      for (const name of recipe.names) {
        const at = pool.findIndex((word) => matches(word, name));
        if (at < 0) continue;
        const primary = name === recipe.names[0] ? 12 : 0;
        const score = subjectBonus + primary + name.length * 2 - at * 0.5;
        if (!found || score > found.score) found = { build: recipe.build, family: recipe.label, score, at };
      }
    }
    return found;
  };
  // The subject is what the sentence is about: "an axe with an oak handle" is an axe, not a
  // tree, even though "oak" is a tree word. Words after the separator only decide when the
  // subject names nothing the library knows.
  let best = scan(subjectWords, 30);
  // A subject the prop library does not know may still be a subject the composer does. That
  // only matters once the creatures have had their say, so the scan of the tail words waits.
  const subject = best ? null : readComposition(prompt);
  if (!best && !subject?.noun) best = scan(words, 0);
  // A creature beats a material or carried prop in the prompt: "stone armored knight" is a
  // knight, "knight holding a sword" is a knight. A noun directly after the creature still
  // names the object, so "horse cart" stays a cart.
  const creature = findCreature(prompt);
  const objectFollows = creature !== null && best !== null && best.at === creature.at + 1;
  if (creature && !objectFollows) {
    return { build: (rng, q, look) => buildCreature(creature.plan, rng, q, look, prompt), family: creature.name };
  }
  if (!best) {
    // Nothing in the library matched, so compose the object the prompt actually names. There
    // is no fixed display piece any more: every prompt gets the subject it asked for.
    return composeRecipe(prompt);
  }
  if (best.family === "tree" && subjectWords.some((word) => ["pine", "fir", "spruce"].some((name) => matches(word, name)))) {
    return { build: pineTree, family: "tree" };
  }
  if (best.family === "tree" && subjectWords.some((word) => matches(word, "palm"))) {
    return { build: palmTree, family: "tree" };
  }
  return { build: best.build, family: best.family };
}

/* ------------------------------------------------------------------ */
/* GLB writing. */
/* ------------------------------------------------------------------ */

function align4(n: number): number {
  return (n + 3) & ~3;
}

/** Packs parts into one glTF mesh (one primitive per part so each keeps its colour). */
function encodeGlb(parts: Part[]): Buffer {
  const chunks: Buffer[] = [];
  const bufferViews: Array<{ buffer: 0; byteOffset: number; byteLength: number; target?: number }> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const primitives: Array<Record<string, unknown>> = [];
  const materials: Array<Record<string, unknown>> = [];
  const images: Array<{ bufferView: number; mimeType: string }> = [];
  const textures: Array<{ sampler: number; source: number }> = [];
  const imageByKind = new Map<MeshTextureKind, number>();
  let offset = 0;

  const pushView = (data: Buffer, target?: number) => {
    const pad = offset % 4 === 0 ? 0 : 4 - (offset % 4);
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const index = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, ...(target ? { target } : {}) });
    chunks.push(data);
    offset += data.length;
    return index;
  };

  /** One shared image per surface, so many wooden parts still carry a single texture. */
  const textureFor = (kind: MeshTextureKind): number => {
    const held = imageByKind.get(kind);
    if (held !== undefined) return held;
    const view = pushView(meshTexturePng(kind));
    const image = images.push({ bufferView: view, mimeType: "image/png" }) - 1;
    const texture = textures.push({ sampler: 0, source: image }) - 1;
    imageByKind.set(kind, texture);
    return texture;
  };

  /**
   * Averages normals that share a position, so the duplicate vertices a primitive emits still
   * shade as one continuous surface. Only organic parts use it; props keep their crisp edges.
   */
  const smoothNormals = (positions: Float32Array, normals: Float32Array): Float32Array => {
    const sums = new Map<string, Vec3>();
    const keyAt = (at: number) => `${Math.round(positions[at] * 2000)},${Math.round(positions[at + 1] * 2000)},${Math.round(positions[at + 2] * 2000)}`;
    for (let at = 0; at < positions.length; at += 3) {
      const key = keyAt(at);
      const sum = sums.get(key) ?? [0, 0, 0];
      sum[0] += normals[at];
      sum[1] += normals[at + 1];
      sum[2] += normals[at + 2];
      sums.set(key, sum);
    }
    const out = new Float32Array(normals.length);
    for (let at = 0; at < positions.length; at += 3) {
      const sum = sums.get(keyAt(at));
      const length = sum ? Math.hypot(sum[0], sum[1], sum[2]) : 0;
      if (sum && length > 1e-6) {
        out[at] = sum[0] / length;
        out[at + 1] = sum[1] / length;
        out[at + 2] = sum[2] / length;
      } else {
        out[at] = normals[at];
        out[at + 1] = normals[at + 1];
        out[at + 2] = normals[at + 2];
      }
    }
    return out;
  };

  /**
   * Triplanar UVs: every vertex is projected along the axis its own normal faces most, so curved
   * parts and flat parts get the same detail density without a separate unwrap per shape.
   */
  const surfaceUvs = (positions: Float32Array, normals: Float32Array, kind: MeshTextureKind): Float32Array => {
    const repeat = TEXTURE_REPEAT[kind];
    const count = positions.length / 3;
    const uvs = new Float32Array(count * 2);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const nx = Math.abs(normals[at]);
      const ny = Math.abs(normals[at + 1]);
      const nz = Math.abs(normals[at + 2]);
      let u: number;
      let v: number;
      if (nx >= ny && nx >= nz) {
        u = positions[at + 2];
        v = positions[at + 1];
      } else if (ny >= nz) {
        u = positions[at];
        v = positions[at + 2];
      } else {
        u = positions[at];
        v = positions[at + 1];
      }
      uvs[vertex * 2] = u * repeat;
      uvs[vertex * 2 + 1] = v * repeat;
    }
    return uvs;
  };

  for (const item of parts) {
    const positions = Float32Array.from(item.geometry.positions);
    const normals = item.smooth ? smoothNormals(positions, Float32Array.from(item.geometry.normals)) : Float32Array.from(item.geometry.normals);
    const indices = Uint32Array.from(item.geometry.indices);
    if (indices.length === 0) continue;

    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = positions[i + axis];
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }

    const positionView = pushView(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength), 34962);
    const normalView = pushView(Buffer.from(normals.buffer, normals.byteOffset, normals.byteLength), 34962);
    const indexView = pushView(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength), 34963);

    const positionAccessor = accessors.push({
      bufferView: positionView,
      componentType: 5126,
      count: positions.length / 3,
      type: "VEC3",
      min,
      max,
    }) - 1;
    const normalAccessor = accessors.push({
      bufferView: normalView,
      componentType: 5126,
      count: normals.length / 3,
      type: "VEC3",
    }) - 1;
    const indexAccessor = accessors.push({
      bufferView: indexView,
      componentType: 5125,
      count: indices.length,
      type: "SCALAR",
    }) - 1;

    const attributes: Record<string, number> = { POSITION: positionAccessor, NORMAL: normalAccessor };
    let texture: number | undefined;
    if (item.texture) {
      const uvs = surfaceUvs(positions, normals, item.texture);
      const uvView = pushView(Buffer.from(uvs.buffer, uvs.byteOffset, uvs.byteLength), 34962);
      attributes.TEXCOORD_0 = accessors.push({ bufferView: uvView, componentType: 5126, count: uvs.length / 2, type: "VEC2" }) - 1;
      texture = textureFor(item.texture);
    }

    const material = materials.push({
      name: item.name,
      pbrMetallicRoughness: {
        baseColorFactor: item.color,
        metallicFactor: item.metallic ?? 0.05,
        roughnessFactor: item.roughness ?? 0.82,
        ...(texture !== undefined ? { baseColorTexture: { index: texture, texCoord: 0 } } : {}),
      },
      ...(item.emissive ? { emissiveFactor: [item.emissive[0], item.emissive[1], item.emissive[2]] } : {}),
      doubleSided: false,
    }) - 1;

    primitives.push({ attributes, indices: indexAccessor, material });
  }

  const binary = Buffer.concat(chunks, offset);
  const gltf = {
    asset: { version: "2.0", generator: "StudioForge AI local mesh generator" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "GeneratedModel", mesh: 0 }],
    meshes: [{ name: "GeneratedModel", primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binary.length }],
    ...(images.length > 0
      ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }] }
      : {}),
  };

  let json = Buffer.from(JSON.stringify(gltf), "utf8");
  if (json.length % 4 !== 0) json = Buffer.concat([json, Buffer.alloc(4 - (json.length % 4), 0x20)]);
  const binPad = binary.length % 4 === 0 ? 0 : 4 - (binary.length % 4);
  const bin = binPad > 0 ? Buffer.concat([binary, Buffer.alloc(binPad)]) : binary;

  const total = 12 + 8 + json.length + 8 + bin.length;
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(json.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, json, binHeader, bin]);
}

const QUALITY: Record<LocalMeshDetail, Quality> = {
  "Game-ready": { segments: 10, rings: 7, extra: 0 },
  Balanced: { segments: 16, rings: 11, extra: 1 },
  Detailed: { segments: 24, rings: 16, extra: 2 },
};

/** Roblox refuses a MeshPart above 10,000 triangles, so the builder stays just under it. */
const MAX_TRIANGLES = 9_800;

/**
 * Re-seats the assembled prop on a predictable pivot: centred on its footprint in X and Z and
 * resting exactly on Y = 0. Every family places its parts in its own local space, so without
 * this a tree would sit a metre off its own origin and a cottage would arrive half-buried once
 * Studio dropped it at the cursor.
 */
function normalizePlacement(parts: Part[]): { parts: Part[]; size: { x: number; y: number; z: number } } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const item of parts) {
    for (let i = 0; i < item.geometry.positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = item.geometry.positions[i + axis];
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
  }
  if (!Number.isFinite(min[0])) return { parts, size: { x: 0, y: 0, z: 0 } };
  const shift: Vec3 = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
  const moved = parts.map((item) => {
    const positions = item.geometry.positions.slice();
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] += shift[0];
      positions[i + 1] += shift[1];
      positions[i + 2] += shift[2];
    }
    return { ...item, geometry: { ...item.geometry, positions } };
  });
  // Drop the floating-point crumbs so a 4-stud crate reports 4, not 3.9999998.
  const clean = (value: number) => Math.round(value * 1000) / 1000;
  return { parts: moved, size: { x: clean(max[0] - min[0]), y: clean(max[1] - min[1]), z: clean(max[2] - min[2]) } };
}

const countTriangles = (items: Part[]): number => items.reduce((sum, item) => sum + item.geometry.indices.length / 3, 0);

/** Broad-phase check only: intersecting bounds do not guarantee connected surfaces. */
function placementWarnings(parts: Part[]): string[] {
  if (parts.length < 2) return [];
  const bounds = parts.map((item) => {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < item.geometry.positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], item.geometry.positions[i + axis]);
        max[axis] = Math.max(max[axis], item.geometry.positions[i + axis]);
      }
    }
    return { min, max, volume: (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]) };
  });
  const root = bounds.reduce((best, current, index) => current.volume > bounds[best].volume ? index : best, 0);
  const connected = new Set<number>([root]);
  const queue = [root];
  while (queue.length) {
    const current = bounds[queue.shift()!];
    for (let i = 0; i < bounds.length; i += 1) {
      if (connected.has(i)) continue;
      const other = bounds[i];
      // Allow a small rounding gap, but not a visible separation.
      const close = [0, 1, 2].every((axis) => current.min[axis] <= other.max[axis] + 0.05 && other.min[axis] <= current.max[axis] + 0.05);
      if (close) { connected.add(i); queue.push(i); }
    }
  }
  const separated = parts.filter((_, index) => !connected.has(index));
  if (!separated.length) return [];
  const names = separated.slice(0, 3).map((item) => item.name).join(", ");
  return [`Possible separated parts: ${names}${separated.length > 3 ? ` and ${separated.length - 3} more` : ""}. Inspect the preview; floating pieces may be intentional.`];
}

/** Default PBR response per surface, so stone is rough and metal catches a highlight. */
const SURFACE_FINISH: Record<MeshSurface, Finish> = {
  smooth: { metallic: 0, roughness: 0.75 },
  wood: { metallic: 0.01, roughness: 0.86 },
  rock: { metallic: 0.01, roughness: 0.94 },
  metal: { metallic: 0.78, roughness: 0.34 },
  fabric: { metallic: 0, roughness: 0.95 },
  foliage: { metallic: 0, roughness: 0.8 },
  bark: { metallic: 0, roughness: 0.92 },
};

/** Build an AI-described scene from safe primitives. No generated code is ever executed. */
export function buildGeneratedMeshGlb(raw: unknown, detail: LocalMeshDetail): LocalMeshResult {
  if (!Object.hasOwn(QUALITY, detail)) throw new Error("Choose a supported mesh detail level.");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The local AI returned an invalid model description.");
  const scene = raw as Record<string, unknown>;
  if (!Array.isArray(scene.parts) || scene.parts.length < 1 || scene.parts.length > 32) {
    throw new Error("The local AI must describe between 1 and 32 model parts.");
  }
  const vector = (value: unknown, label: string, min: number, max: number): Vec3 => {
    if (!Array.isArray(value) || value.length !== 3 || value.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < min || v > max)) {
      throw new Error(`The local AI returned an invalid ${label}.`);
    }
    return [value[0], value[1], value[2]];
  };
  /** Short aliases keep the local model's JSON small, which makes a design finish sooner. */
  const field = (item: Record<string, unknown>, ...names: string[]): unknown => {
    for (const name of names) if (item[name] !== undefined) return item[name];
    return undefined;
  };
  const specs = scene.parts.map((rawPart: unknown, index: number) => {
    if (!rawPart || typeof rawPart !== "object" || Array.isArray(rawPart)) throw new Error(`Part ${index + 1} is invalid.`);
    const item = rawPart as Record<string, unknown>;
    const shape = field(item, "shape", "kind", "s");
    const isBeam = shape === "beam";
    let size: Vec3 = [1, 1, 1];
    let pos: Vec3 = [0, 0, 0];
    let from: Vec3 | undefined;
    let to: Vec3 | undefined;
    let radius = 0;
    try {
      if (isBeam) {
        from = vector(field(item, "from", "start"), "beam start (three values between -30 and 30)", -30, 30);
        to = vector(field(item, "to", "end"), "beam end (three values between -30 and 30)", -30, 30);
        if (Math.hypot(...subV(to, from)) < 0.05) throw new Error("Beam endpoints must be at least 0.05 units apart.");
        if (typeof item.radius !== "number" || !Number.isFinite(item.radius) || item.radius < 0.025 || item.radius > 15) {
          throw new Error("Beam radius must be between 0.025 and 15.");
        }
        radius = item.radius;
      } else {
        size = vector(field(item, "size", "dimensions", "d"), "size (width, height, depth between 0.05 and 30)", 0.05, 30);
        pos = vector(field(item, "position", "pos", "p"), "position (three values between -30 and 30)", -30, 30);
      }
    } catch (error) {
      throw new Error(`Part ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const degrees = isBeam || field(item, "rotation", "rot") === undefined ? [0, 0, 0] as Vec3 : vector(field(item, "rotation", "rot"), "part rotation", -360, 360);
    const rot = degrees.map((value) => value * Math.PI / 180) as Vec3;
    const rgb = vector(field(item, "color", "colour", "c"), "part color", 0, 1);
    const color: Rgba = [rgb[0], rgb[1], rgb[2], 1];
    const rawName = field(item, "name", "label", "n");
    const name = typeof rawName === "string" ? rawName.trim().slice(0, 50) : `Part${index + 1}`;
    if (typeof shape !== "string" || !["box", "sphere", "cylinder", "cone", "wedge", "ring", "frustum", "beam", "capsule", "profile", "extrusion"].includes(shape)) {
      throw new Error(`Part ${index + 1} has an unsupported shape.`);
    }
    const material = field(item, "material", "mat");
    if (material !== undefined && (typeof material !== "string" || !["matte", "metal", "glow"].includes(material))) {
      throw new Error(`Part ${index + 1} has an unsupported material.`);
    }
    const rawSurface = field(item, "surface", "finish", "texture", "f");
    if (rawSurface !== undefined && (typeof rawSurface !== "string" || !SURFACES.includes(rawSurface as MeshSurface))) {
      throw new Error(`Part ${index + 1} has an unsupported surface. Use ${SURFACES.join(", ")}.`);
    }
    // A missing surface is inferred from what the part is called, and from its finish.
    const surface: MeshSurface = typeof rawSurface === "string"
      ? rawSurface as MeshSurface
      : surfaceFromText(`${name} ${String(material ?? "")}`);
    const mirror = field(item, "mirror", "mir");
    if (mirror !== undefined && mirror !== "x") throw new Error(`Part ${index + 1} has an unsupported mirror axis.`);
    let profile: Array<[number, number]> | undefined;
    if (shape === "profile") {
      if (!Array.isArray(item.profile) || item.profile.length < 2 || item.profile.length > 12) {
        throw new Error(`Part ${index + 1}: profile must have 2 to 12 [height, radius] points.`);
      }
      profile = item.profile.map((point: unknown) => {
        if (!Array.isArray(point) || point.length !== 2 || point.some((value) => typeof value !== "number" || !Number.isFinite(value)) || point[0] < -0.5 || point[0] > 0.5 || point[1] < 0 || point[1] > 0.5) {
          throw new Error(`Part ${index + 1}: profile points need height from -0.5 to 0.5 and radius from 0 to 0.5.`);
        }
        return [point[1], point[0]] as [number, number];
      });
      if (profile[0][1] !== -0.5 || profile[profile.length - 1][1] !== 0.5 || profile.every(([r]) => r === 0) || profile.some((point, i) => i > 0 && point[1] - profile![i - 1][1] < 0.001)) {
        throw new Error(`Part ${index + 1}: profile heights must rise from -0.5 to 0.5 with nonzero radius somewhere.`);
      }
    }
    let outline: Array<[number, number]> | undefined;
    if (shape === "extrusion") {
      if (!Array.isArray(item.outline) || item.outline.length < 3 || item.outline.length > 12) throw new Error(`Part ${index + 1}: outline must have 3 to 12 [x, y] points.`);
      outline = item.outline.map((point: unknown) => {
        if (!Array.isArray(point) || point.length !== 2 || point.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < -0.5 || value > 0.5)) {
          throw new Error(`Part ${index + 1}: outline coordinates must be between -0.5 and 0.5.`);
        }
        return [point[0], point[1]] as [number, number];
      });
      try { extrudedOutline(outline, size); } catch (error) {
        throw new Error(`Part ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { name: name || `Part${index + 1}`, size, pos, rot, color, shape, material, from, to, radius, profile, outline, surface, mirror: mirror === "x" };
  });
  if (specs.reduce((count, item) => count + (item.mirror ? 2 : 1), 0) > 32) {
    throw new Error("The local AI must describe at most 32 model parts, including mirrored copies.");
  }
  const makeParts = (q: Quality): Part[] => specs.flatMap((item, index) => {
    const { size } = item;
    let geometry: Geometry;
    switch (item.shape) {
      case "box": geometry = bevelBox(size[0], size[1], size[2], Math.min(...size) * 0.06); break;
      case "sphere": geometry = place(sphere(0.5, q.segments, q.rings), { scale: size }); break;
      case "cylinder": geometry = place(cylinder(0.5, 1, q.segments), { scale: size }); break;
      case "cone": geometry = place(cylinder(0.5, 1, q.segments, 0), { scale: size }); break;
      case "ring": geometry = place(torus(0.38, 0.12, q.segments, q.rings), { scale: [size[0], size[1] / 0.24, size[2]] }); break;
      case "frustum": geometry = frustum(size[0], size[1], size[2], 0.5); break;
      case "extrusion": geometry = extrudedOutline(item.outline!, size); break;
      case "profile": {
        const profile = item.profile!;
        const g = lathe(profile, q.segments, { caps: false, outward: true, removeDegenerate: true });
        for (const [row, direction] of [[profile[0], -1], [profile[profile.length - 1], 1]] as const) {
          const [radius, y] = row;
          if (radius < 1e-6) continue;
          for (let i = 0; i < q.segments; i += 1) {
            const a = i * TAU / q.segments, b = (i + 1) * TAU / q.segments;
            tri(g, [0, y, 0], [Math.cos(a) * radius, y, Math.sin(a) * radius], [Math.cos(b) * radius, y, Math.sin(b) * radius], [0, direction, 0]);
          }
        }
        geometry = place(g, { scale: size });
        break;
      }
      case "capsule": {
        // Revolved hemispheres with a cylindrical centre; scaled to the requested bounds.
        const profile: Array<[number, number]> = [];
        for (let i = 0; i <= 4; i += 1) {
          const a = -Math.PI / 2 + i * Math.PI / 8;
          profile.push([0.5 * Math.cos(a), -0.25 + 0.25 * Math.sin(a)]);
        }
        profile.push([0.5, 0.25]);
        for (let i = 1; i <= 4; i += 1) {
          const a = i * Math.PI / 8;
          profile.push([0.5 * Math.cos(a), 0.25 + 0.25 * Math.sin(a)]);
        }
        geometry = place(lathe(profile, q.segments, { caps: false, outward: true, removeDegenerate: true }), { scale: size });
        break;
      }
      case "beam": geometry = limb(item.from!, item.to!, item.radius, q.segments); break;
      case "wedge": {
        const [x, y, z] = size.map((value) => value / 2) as Vec3;
        const g = emptyGeometry();
        const a: Vec3 = [-x, -y, -z], b: Vec3 = [x, -y, -z], c: Vec3 = [x, -y, z], d: Vec3 = [-x, -y, z];
        const e: Vec3 = [-x, y, z], f: Vec3 = [x, y, z];
        quad(g, a, b, c, d, [0, -1, 0]);
        quad(g, d, c, f, e, [0, 0, 1]);
        quad(g, a, e, f, b, [0, 1, -1]);
        tri(g, a, d, e, [-1, 0, 0]);
        tri(g, b, f, c, [1, 0, 0]);
        geometry = g;
        break;
      }
      default: throw new Error("Unsupported shape.");
    }
    const finish = item.material === "metal" ? METAL_FINISH : item.material === "glow" ? GLOW_FINISH : SURFACE_FINISH[item.surface];
    // Relief is carved in the part's own space, so it moves and mirrors with the part.
    const sculpted = sculpt(geometry, item.surface, 1103 + index * 7919);
    const placed = place(sculpted, { pos: item.pos, rot: item.rot });
    const build = (name: string, geom: Geometry) => {
      const created = part(name, geom, item.color, finish);
      if (item.surface !== "smooth") created.texture = item.surface;
      return created;
    };
    const result = [build(item.name, placed)];
    if (item.mirror) {
      // Reflect the complete transformed shape, including its normals and triangle winding.
      const mirrored: Geometry = { positions: [...placed.positions], normals: [...placed.normals], indices: [...placed.indices] };
      for (let i = 0; i < mirrored.positions.length; i += 3) {
        mirrored.positions[i] = -mirrored.positions[i];
        mirrored.normals[i] = -mirrored.normals[i];
      }
      for (let i = 0; i < mirrored.indices.length; i += 3) {
        [mirrored.indices[i + 1], mirrored.indices[i + 2]] = [mirrored.indices[i + 2], mirrored.indices[i + 1]];
      }
      result.push(build(`${item.name} mirrored`, mirrored));
    }
    return result;
  });
  let quality = QUALITY[detail];
  let parts = makeParts(quality);
  let triangles = countTriangles(parts);
  while (triangles > MAX_TRIANGLES && (quality.segments > 8 || quality.rings > 6)) {
    quality = { ...quality, segments: Math.max(8, Math.floor(quality.segments * 0.75)), rings: Math.max(6, Math.floor(quality.rings * 0.75)) };
    parts = makeParts(quality);
    triangles = countTriangles(parts);
  }
  if (triangles > MAX_TRIANGLES) throw new Error("The generated model is too complex; try a simpler description.");
  const placed = normalizePlacement(parts);
  return { glb: encodeGlb(placed.parts), parts: placed.parts.length, triangles, family: "AI-designed prop", size: placed.size, warnings: placementWarnings(parts) };
}

/** Assembled parts for a prompt, before the GLB writer re-seats them. */
function createMeshParts(prompt: string, detail: LocalMeshDetail): { parts: Part[]; family: string } {
  const { build, family } = chooseRecipe(prompt);
  const look = lookFromPrompt(prompt);
  let quality = QUALITY[detail];
  let parts: Part[] = [];
  let triangles = 0;
  // A busy prop steps down its surface resolution rather than producing a file Studio rejects.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    parts = build(makeRng(hashPrompt(prompt)), quality, look);
    triangles = countTriangles(parts);
    if (triangles <= MAX_TRIANGLES) break;
    quality = {
      segments: Math.max(8, Math.round(quality.segments * 0.72)),
      rings: Math.max(6, Math.round(quality.rings * 0.72)),
      extra: quality.extra,
    };
  }
  // Last resort: shed the trailing dressing (moss, stones, mushrooms) and keep the structure.
  while (triangles > MAX_TRIANGLES && parts.length > 4) {
    parts = parts.slice(0, -1);
    triangles = countTriangles(parts);
  }
  return { parts, family };
}

/** Builds the .glb bytes for a prompt. Pure and synchronous, so it also runs in tests. */
export function buildLocalMeshGlb(options: LocalMeshOptions): LocalMeshResult {
  const prompt = options.prompt.trim();
  if (!prompt) throw new Error("Describe the 3D model you want to create.");
  if (prompt.length > 800) throw new Error("Model descriptions must be 800 characters or shorter.");
  if (!Object.hasOwn(QUALITY, options.detail)) throw new Error("Choose a supported mesh detail level.");

  const { parts, family } = createMeshParts(prompt, options.detail);
  const placed = normalizePlacement(parts);
  return { glb: encodeGlb(placed.parts), parts: placed.parts.length, triangles: countTriangles(parts), family, size: placed.size };
}

/**
 * The same authored surfaces as the preview, flattened into one indexed mesh for Studio.
 * Vertices shared by position and normal are welded, quad-built faces stay quads, and the
 * grayscale detail texture is baked into per-corner colours so the MeshPart keeps the look
 * without needing an uploaded texture asset.
 */
export type StudioMeshResult = {
  family: string;
  size: { x: number; y: number; z: number };
  parts: number;
  triangles: number;
  quads: number;
  vertices: number;
  positions: number[];
  cornerColors: number[];
  faceSizes: number[];
  faces: number[];
};

function triplanarUv(positions: Float32Array, normals: Float32Array, at: number, repeat: number): [number, number] {
  const x = positions[at], y = positions[at + 1], z = positions[at + 2];
  const nx = Math.abs(normals[at]), ny = Math.abs(normals[at + 1]), nz = Math.abs(normals[at + 2]);
  if (nx >= ny && nx >= nz) return [z * repeat, y * repeat];
  if (ny >= nz) return [x * repeat, z * repeat];
  return [x * repeat, y * repeat];
}

function averagedNormals(positions: Float32Array, normals: Float32Array): Float32Array {
  const sums = new Map<string, Vec3>();
  const keyAt = (at: number) => `${Math.round(positions[at] * 2000)},${Math.round(positions[at + 1] * 2000)},${Math.round(positions[at + 2] * 2000)}`;
  for (let at = 0; at < positions.length; at += 3) {
    const key = keyAt(at);
    const sum = sums.get(key) ?? [0, 0, 0];
    sum[0] += normals[at];
    sum[1] += normals[at + 1];
    sum[2] += normals[at + 2];
    sums.set(key, sum);
  }
  const out = new Float32Array(normals.length);
  for (let at = 0; at < positions.length; at += 3) {
    const sum = sums.get(keyAt(at))!;
    const length = Math.hypot(sum[0], sum[1], sum[2]);
    if (length > 1e-6) {
      out[at] = sum[0] / length;
      out[at + 1] = sum[1] / length;
      out[at + 2] = sum[2] / length;
    } else {
      out[at] = normals[at];
      out[at + 1] = normals[at + 1];
      out[at + 2] = normals[at + 2];
    }
  }
  return out;
}

/** Builds the indexed topology the Studio MeshPart is created from. Pure, like the GLB path. */
export function buildLocalMeshStudio(options: LocalMeshOptions): StudioMeshResult {
  const prompt = options.prompt.trim();
  if (!prompt) throw new Error("Describe the 3D model you want to create.");
  if (prompt.length > 800) throw new Error("Model descriptions must be 800 characters or shorter.");
  if (!Object.hasOwn(QUALITY, options.detail)) throw new Error("Choose a supported mesh detail level.");

  const { parts, family } = createMeshParts(prompt, options.detail);
  const placed = normalizePlacement(parts);
  const positions: number[] = [];
  const faces: number[] = [];
  const faceSizes: number[] = [];
  const cornerColors: number[] = [];
  let quads = 0;
  let triangleFaces = 0;
  const round = (value: number) => Math.round(value * 1000) / 1000;

  for (const item of placed.parts) {
    const sourcePositions = Float32Array.from(item.geometry.positions);
    const normals = item.smooth
      ? averagedNormals(sourcePositions, Float32Array.from(item.geometry.normals))
      : Float32Array.from(item.geometry.normals);
    const indices = item.geometry.indices;
    const repeat = item.texture ? TEXTURE_REPEAT[item.texture] : 1;
    const baseColor = item.color;
    const welded = new Map<string, number>();

    const vertexAt = (corner: number): number => {
      const at = corner * 3;
      const key = `${Math.round(sourcePositions[at] * 1000)},${Math.round(sourcePositions[at + 1] * 1000)},${Math.round(sourcePositions[at + 2] * 1000)},${Math.round(normals[at] * 100)},${Math.round(normals[at + 1] * 100)},${Math.round(normals[at + 2] * 100)}`;
      const held = welded.get(key);
      if (held !== undefined) return held;
      const id = positions.length / 3 + 1;
      positions.push(round(sourcePositions[at]), round(sourcePositions[at + 1]), round(sourcePositions[at + 2]));
      welded.set(key, id);
      return id;
    };

    const colorAt = (corner: number): [number, number, number] => {
      let shade = 1;
      if (item.texture) {
        const at = corner * 3;
        const [u, v] = triplanarUv(sourcePositions, normals, at, repeat);
        shade = meshTextureValue(item.texture, u, v);
      }
      return [
        Math.max(0, Math.min(255, Math.round(baseColor[0] * shade * 255))),
        Math.max(0, Math.min(255, Math.round(baseColor[1] * shade * 255))),
        Math.max(0, Math.min(255, Math.round(baseColor[2] * shade * 255))),
      ];
    };

    for (let i = 0; i + 2 < indices.length;) {
      const base = indices[i];
      const quad = i + 5 < indices.length
        && indices[i] === base
        && indices[i + 1] === base + 1
        && indices[i + 2] === base + 2
        && indices[i + 3] === base
        && indices[i + 4] === base + 2
        && indices[i + 5] === base + 3;
      const corners = quad ? [base, base + 1, base + 2, base + 3] : [indices[i], indices[i + 1], indices[i + 2]];
      // EditableMesh rejects degenerate faces; the GLB tolerates them, but a Studio mesh must not.
      const unique = new Set(corners).size === corners.length;
      let area = 0;
      if (unique) {
        const p = corners.map((corner) => [sourcePositions[corner * 3], sourcePositions[corner * 3 + 1], sourcePositions[corner * 3 + 2]] as Vec3);
        for (let k = 1; k + 1 < p.length; k += 1) {
          const u = subV(p[k], p[0]);
          const v = subV(p[k + 1], p[0]);
          const n = crossV(u, v);
          area += Math.hypot(n[0], n[1], n[2]) / 2;
        }
      }
      if (!unique || area < 1e-8) {
        i += quad ? 6 : 3;
        continue;
      }
      for (const corner of corners) {
        faces.push(vertexAt(corner));
        const [r, g, b] = colorAt(corner);
        cornerColors.push(r, g, b);
      }
      faceSizes.push(corners.length);
      if (quad) quads += 1;
      else triangleFaces += 1;
      i += quad ? 6 : 3;
    }
  }

  return {
    family,
    size: placed.size,
    parts: placed.parts.length,
    triangles: quads * 2 + triangleFaces,
    quads,
    vertices: positions.length / 3,
    positions,
    cornerColors,
    faceSizes,
    faces,
  };
}

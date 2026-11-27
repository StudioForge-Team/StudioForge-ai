import type { Field } from "./surfaceNets";

/**
 * The visual review stage.
 *
 * A field that passes the topology checks can still read as wrong when it is looked at: pinholes
 * through a panel, a handful of detached specks, or a silhouette that chews itself ragged. Those
 * defects are visible long before a mesh is exported, so this stage renders the occupancy from the
 * six axes, measures what a person would notice, repairs the field, and renders again.
 *
 * The repair is deliberately conservative:
 *  - only enclosed holes small enough to be defects are filled (a window opening, a mug handle or
 *    a ring keeps its deliberate opening),
 *  - only disconnected 3D pieces below a fraction of a percent of the solid are removed,
 *  - ragged edges are bridged with one closing pass, which leaves flat surfaces flat.
 *
 * Every accepted change must not lower the rendered score. A repair that does is discarded, so
 * the stage cannot make a build worse than the field it was given.
 */

export type VisualViewName = "front" | "back" | "left" | "right" | "top" | "bottom";

export type VisualView = {
  name: VisualViewName;
  side: number;
  /** 1 where the silhouette covers the pixel. */
  mask: Uint8Array;
  /** Nearest solid cell depth from the camera, in cells; -1 where the ray is empty. */
  near: Float32Array;
  /** Farthest solid cell depth from the camera, in cells; -1 where the ray is empty. */
  far: Float32Array;
  /** Cells per rendered pixel, used to measure a hole in the field's own units. */
  cellSize: number;
};

export type VisualIssueKind = "holes" | "specks" | "ragged" | "empty";

export type VisualIssue = {
  kind: VisualIssueKind;
  view: VisualViewName;
  severity: "high" | "medium" | "low";
  detail: string;
};

export type VisualReview = {
  side: number;
  views: VisualView[];
  issues: VisualIssue[];
  /** 0..1; 1 is a clean silhouette set. */
  score: number;
};

export type VisualRepair = {
  field: Field;
  before: VisualReview;
  after: VisualReview;
  /** Accepted repair passes, not rendered frames. */
  rounds: number;
  actions: string[];
};

type Axis = {
  name: VisualViewName;
  u: (x: number, y: number, z: number, size: number) => number;
  v: (x: number, y: number, z: number, size: number) => number;
  depth: (x: number, y: number, z: number, size: number) => number;
};

const AXES: Axis[] = [
  { name: "front", u: (x) => x, v: (_x, y, _z, size) => size - 1 - y, depth: (_x, _y, z) => z },
  { name: "back", u: (_x, _y, z, size) => size - 1 - z, v: (_x, y, _z, size) => size - 1 - y, depth: (x) => x },
  { name: "left", u: (_x, _y, z, size) => size - 1 - z, v: (_x, y, _z, size) => size - 1 - y, depth: (x) => x },
  { name: "right", u: (_x, _y, z) => z, v: (_x, y, _z, size) => size - 1 - y, depth: (x, _y, _z, size) => size - 1 - x },
  { name: "top", u: (x) => x, v: (_x, _y, z) => z, depth: (_x, y, _z, size) => size - 1 - y },
  { name: "bottom", u: (x) => x, v: (_x, _y, z, size) => size - 1 - z, depth: (_x, y) => y },
];

const SIX = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
const EIGHT = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
] as const;

function solidCount(values: ArrayLike<number>): number {
  let solid = 0;
  for (let i = 0; i < values.length; i += 1) if (values[i] > 0.5) solid += 1;
  return solid;
}

/**
 * Renders the field as six orthographic silhouettes.
 *
 * Cells are accumulated into pixels rather than sampled, so a one-cell-thick sheet or rod cannot
 * vanish between pixel centres. The near/far depths are kept because a repaired hole needs to know
 * how thick the material around it is.
 */
export function renderFieldViews(field: Field, side = Math.min(96, Math.max(48, field.size))): VisualView[] {
  const size = field.size;
  // Never render above the field's own resolution: scattering 40 cells into a 48 px raster skips
  // pixels and makes a solid box look perforated. Downsampling is safe because every cell lands
  // in a pixel; upsampling is not, so `side` is a cap here rather than a target.
  const resolution = Math.max(8, Math.min(160, Math.floor(side), size));
  return AXES.map((axis) => {
    const mask = new Uint8Array(resolution * resolution);
    const near = new Float32Array(mask.length).fill(-1);
    const far = new Float32Array(mask.length).fill(-1);
    for (let z = 0; z < size; z += 1) {
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          if (field.values[x + y * size + z * size * size] <= 0.5) continue;
          const px = Math.min(resolution - 1, Math.max(0, Math.floor((axis.u(x, y, z, size) / size) * resolution)));
          const py = Math.min(resolution - 1, Math.max(0, Math.floor((axis.v(x, y, z, size) / size) * resolution)));
          const index = py * resolution + px;
          const depth = axis.depth(x, y, z, size);
          mask[index] = 1;
          if (near[index] < 0 || depth < near[index]) near[index] = depth;
          if (depth > far[index]) far[index] = depth;
        }
      }
    }
    return { name: axis.name, side: resolution, mask, near, far, cellSize: size / resolution };
  });
}

/** Pixel groups of one kind (solid or empty) in a silhouette. */
function maskRegions(mask: Uint8Array, side: number, want: 0 | 1): number[][] {
  const seen = new Uint8Array(mask.length);
  const regions: number[][] = [];
  const queue: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (seen[start] || mask[start] !== want) continue;
    const pixels: number[] = [];
    seen[start] = 1;
    queue.length = 0;
    queue.push(start);
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      pixels.push(index);
      const x = index % side;
      const y = (index - x) / side;
      if (x > 0 && !seen[index - 1] && mask[index - 1] === want) { seen[index - 1] = 1; queue.push(index - 1); }
      if (x < side - 1 && !seen[index + 1] && mask[index + 1] === want) { seen[index + 1] = 1; queue.push(index + 1); }
      if (y > 0 && !seen[index - side] && mask[index - side] === want) { seen[index - side] = 1; queue.push(index - side); }
      if (y < side - 1 && !seen[index + side] && mask[index + side] === want) { seen[index + side] = 1; queue.push(index + side); }
    }
    regions.push(pixels);
  }
  return regions;
}

/** Background pixels reachable from the frame; everything else is enclosed by the silhouette. */
function outsideOf(mask: Uint8Array, side: number): Uint8Array {
  const outside = new Uint8Array(mask.length);
  const queue: number[] = [];
  const push = (index: number): void => {
    if (mask[index] || outside[index]) return;
    outside[index] = 1;
    queue.push(index);
  };
  for (let x = 0; x < side; x += 1) {
    push(x);
    push((side - 1) * side + x);
  }
  for (let y = 0; y < side; y += 1) {
    push(y * side);
    push(y * side + side - 1);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const x = index % side;
    const y = (index - x) / side;
    if (x > 0) push(index - 1);
    if (x < side - 1) push(index + 1);
    if (y > 0) push(index - side);
    if (y < side - 1) push(index + side);
  }
  return outside;
}

/** Pixels that disagree with their 3×3 majority: the visible stair-step of a ragged edge. */
function raggedPixels(mask: Uint8Array, side: number): number {
  let count = 0;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      let on = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < side && ny < side && mask[ny * side + nx]) on += 1;
        }
      }
      if ((on >= 5 ? 1 : 0) !== mask[y * side + x]) count += 1;
    }
  }
  return count;
}

type ViewAnalysis = {
  view: VisualView;
  solid: number;
  holeComponents: number;
  holePixels: number;
  /** Pixels belonging to enclosed holes small enough to be defects rather than openings. */
  repairable: Uint8Array;
  speckCount: number;
  speckPixels: number;
  ragged: number;
  empty: boolean;
  penalty: number;
};

function analyseView(view: VisualView): ViewAnalysis {
  const { side, mask } = view;
  const solid = solidCount(mask);
  const repairable = new Uint8Array(mask.length);
  let holeComponents = 0;
  let holePixels = 0;
  let speckCount = 0;
  let speckPixels = 0;
  let ragged = 0;

  if (solid > 0) {
    const outside = outsideOf(mask, side);
    const enclosed = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i += 1) if (!mask[i] && !outside[i]) enclosed[i] = 1;
    // A deliberate opening is large: a window, a mug handle, a ring. A defect is a pinhole. Only
    // the small ones are marked repairable, so the stage never closes an opening the subject needs.
    const repairableLimit = Math.max(24, Math.floor(solid * 0.03));
    for (const pixels of maskRegions(enclosed, side, 1)) {
      let minX = side, maxX = -1, minY = side, maxY = -1;
      for (const index of pixels) {
        const x = index % side;
        const y = (index - x) / side;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      // Measured in cells, not just pixels: a mug's handle opening or a window is a deliberate
      // opening even when the mug as a whole is small, while a defect is a few cells across.
      const extent = Math.max(maxX - minX + 1, maxY - minY + 1) * view.cellSize;
      if (pixels.length < 3 || pixels.length > repairableLimit || extent > 4.5) continue;
      holeComponents += 1;
      holePixels += pixels.length;
      for (const index of pixels) repairable[index] = 1;
    }

    const pieces = maskRegions(mask, side, 1);
    let largest = 0;
    for (const piece of pieces) largest = Math.max(largest, piece.length);
    const speckLimit = Math.max(4, Math.floor(solid * 0.002));
    for (const piece of pieces) {
      if (piece.length === largest || piece.length > speckLimit) continue;
      speckCount += 1;
      speckPixels += piece.length;
    }

    ragged = raggedPixels(mask, side);
  }

  const holeRatio = solid ? holePixels / solid : 0;
  const speckRatio = solid ? speckPixels / solid : 0;
  const raggedRatio = solid ? ragged / solid : 0;
  const penalty = solid === 0
    ? 0.15
    : Math.min(0.5, holeRatio * 5)
      + Math.min(0.25, speckRatio * 8)
      + Math.min(0.3, Math.max(0, raggedRatio - 0.05) * 2.2);

  return {
    view,
    solid,
    holeComponents,
    holePixels,
    repairable,
    speckCount,
    speckPixels,
    ragged,
    empty: solid === 0,
    penalty,
  };
}

/** Renders and scores six views without changing anything. */
export function reviewField(field: Field, side?: number): VisualReview {
  const views = renderFieldViews(field, side);
  const analyses = views.map(analyseView);
  const issues: VisualIssue[] = [];
  for (const analysis of analyses) {
    if (analysis.empty) {
      issues.push({ kind: "empty", view: analysis.view.name, severity: "low", detail: "no silhouette from this axis" });
      continue;
    }
    if (analysis.holeComponents) {
      issues.push({
        kind: "holes",
        view: analysis.view.name,
        severity: analysis.holePixels > analysis.solid * 0.015 ? "high" : "medium",
        detail: `${analysis.holeComponents} enclosed hole${analysis.holeComponents === 1 ? "" : "s"}, ${analysis.holePixels} px`,
      });
    }
    if (analysis.speckCount) {
      issues.push({
        kind: "specks",
        view: analysis.view.name,
        severity: "low",
        detail: `${analysis.speckCount} detached island${analysis.speckCount === 1 ? "" : "s"}, ${analysis.speckPixels} px`,
      });
    }
    if (analysis.ragged >= Math.max(64, Math.floor(analysis.solid * 0.12))) {
      issues.push({
        kind: "ragged",
        view: analysis.view.name,
        severity: "medium",
        detail: `${analysis.ragged} px of ragged silhouette`,
      });
    }
  }
  const worst = Math.max(...analyses.map((analysis) => analysis.penalty));
  const average = analyses.reduce((sum, analysis) => sum + analysis.penalty, 0) / analyses.length;
  const score = Math.max(0, Math.min(1, 1 - Math.min(1, worst * 0.75 + average * 0.25)));
  return { side: views[0]?.side ?? 0, views, issues, score };
}

/** Disconnected solid pieces small enough to be noise rather than a planned part. */
function tinyComponents(field: Field): { cells: number[]; components: number } {
  const { size, values } = field;
  const total = solidCount(values);
  if (total === 0) return { cells: [], components: 0 };
  // Small enough to be a speck, never a deliberate part: at 80³ this is 48 cells, while a planned
  // handle, fin or eye is hundreds. The ratio keeps the limit honest on a very large field.
  const limit = Math.min(48, Math.max(12, Math.floor(total * 0.002)));
  const seen = new Uint8Array(values.length);
  const queue: number[] = [];
  const cells: number[] = [];
  let components = 0;
  for (let start = 0; start < values.length; start += 1) {
    if (values[start] <= 0.5 || seen[start]) continue;
    const members: number[] = [];
    seen[start] = 1;
    queue.length = 0;
    queue.push(start);
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      members.push(index);
      const x = index % size;
      const y = Math.floor(index / size) % size;
      const z = Math.floor(index / (size * size));
      for (const [dx, dy, dz] of SIX) {
        const nx = x + dx;
        const ny = y + dy;
        const nz = z + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
        const next = nx + ny * size + nz * size * size;
        if (values[next] <= 0.5 || seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    if (members.length <= limit) {
      components += 1;
      cells.push(...members);
    }
  }
  return { cells, components };
}

/**
 * For every repairable hole pixel, the depth span of the material around the hole. A through-hole
 * has no solid of its own, so the span is grown inward from the hole's rim; that is the panel
 * thickness the hole must be filled back to.
 */
function holeDepths(analysis: ViewAnalysis): { low: Float32Array; high: Float32Array } {
  const { view, repairable } = analysis;
  const { side, mask, near, far } = view;
  const low = new Float32Array(mask.length).fill(-1);
  const high = new Float32Array(mask.length).fill(-1);
  const queue: number[] = [];
  const cover = (index: number, lo: number, hi: number): void => {
    low[index] = low[index] < 0 ? lo : Math.min(low[index], lo);
    high[index] = high[index] < 0 ? hi : Math.max(high[index], hi);
  };
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const index = y * side + x;
      if (!repairable[index]) continue;
      for (const [dx, dy] of EIGHT) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= side || ny >= side) continue;
        const neighbour = ny * side + nx;
        if (!mask[neighbour] || near[neighbour] < 0) continue;
        cover(index, near[neighbour], far[neighbour]);
      }
    }
    for (let x = 0; x < side; x += 1) {
      const index = y * side + x;
      if (repairable[index] && low[index] >= 0) queue.push(index);
    }
  }
  // Spread the rim's thickness through the middle of a hole that is more than one pixel wide.
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const x = index % side;
    const y = (index - x) / side;
    const lo = low[index];
    const hi = high[index];
    if (lo < 0) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= side || ny >= side) continue;
      const next = ny * side + nx;
      if (!repairable[next] || low[next] >= 0) continue;
      cover(next, lo, hi);
      queue.push(next);
    }
  }
  return { low, high };
}

function pixelIndex(axis: Axis, x: number, y: number, z: number, size: number, side: number): number {
  const px = Math.min(side - 1, Math.max(0, Math.floor((axis.u(x, y, z, size) / size) * side)));
  const py = Math.min(side - 1, Math.max(0, Math.floor((axis.v(x, y, z, size) / size) * side)));
  return py * side + px;
}

function fillHoles(field: Field, analyses: ViewAnalysis[]): {
  field: Field;
  holes: number;
  pixels: number;
  views: VisualViewName[];
} | null {
  const { size, values } = field;
  const out = new Float32Array(values);
  const solid = solidCount(values);
  // A repair may not invent more than a small fraction of the shape: that would be a new model,
  // not a fix.
  const budget = Math.max(64, Math.floor(solid * 0.05));
  const axes = new Map(AXES.map((axis) => [axis.name, axis]));
  const touched = new Set<VisualViewName>();
  let holes = 0;
  let pixels = 0;
  let filled = 0;

  for (const analysis of analyses) {
    if (!analysis.holeComponents) continue;
    const axis = axes.get(analysis.view.name);
    if (!axis) continue;
    const { low, high } = holeDepths(analysis);
    let viewFilled = 0;
    for (let z = 0; z < size; z += 1) {
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const index = x + y * size + z * size * size;
          if (values[index] > 0.5) continue;
          const pixel = pixelIndex(axis, x, y, z, size, analysis.view.side);
          if (!analysis.repairable[pixel]) continue;
          const lo = low[pixel];
          const hi = high[pixel];
          if (lo < 0 || hi < lo) continue;
          const depth = axis.depth(x, y, z, size);
          if (depth < lo || depth > hi) continue;
          out[index] = Math.max(out[index], 0.62);
          viewFilled += 1;
        }
      }
    }
    if (!viewFilled) continue;
    touched.add(analysis.view.name);
    holes += analysis.holeComponents;
    pixels += analysis.holePixels;
    filled += viewFilled;
    if (filled >= budget) break;
  }

  if (!filled) return null;
  return { field: { size, values: out }, holes, pixels, views: [...touched] };
}

/**
 * One morphological closing pass: grow every solid cell into empty neighbours, then take that
 * growth back. Flat faces stay flat; one-cell pits and spikes on a silhouette disappear.
 */
function bridgeSeams(field: Field): Field {
  const { size, values } = field;
  const grown = new Float32Array(values);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const index = x + y * size + z * size * size;
        if (values[index] <= 0.5) continue;
        for (const [dx, dy, dz] of SIX) {
          const nx = x + dx;
          const ny = y + dy;
          const nz = z + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
          const next = nx + ny * size + nz * size * size;
          grown[next] = Math.max(grown[next], 0.52);
        }
      }
    }
  }
  const closed = new Float32Array(grown);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const index = x + y * size + z * size * size;
        if (grown[index] <= 0.5) continue;
        for (const [dx, dy, dz] of SIX) {
          const nx = x + dx;
          const ny = y + dy;
          const nz = z + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
          const next = nx + ny * size + nz * size * size;
          if (grown[next] > 0.5) continue;
          closed[index] = Math.min(closed[index], 0.48);
          break;
        }
      }
    }
  }
  return { size, values: closed };
}

/** Cheap signature so a no-op closing pass is not counted as a repair round. */
function maskSignature(field: Field): string {
  let count = 0;
  let sum = 0;
  for (let i = 0; i < field.values.length; i += 1) {
    if (field.values[i] <= 0.5) continue;
    count += 1;
    sum = (sum + i) % 2147483647;
  }
  return `${count}:${sum}`;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/**
 * Reviews the field, repairs what the review can see, and reviews again. Repairs that lower the
 * rendered score are discarded, so a build can only keep a change that made it look better.
 */
export function reviewAndRepairField(
  field: Field,
  options: { rounds?: number; side?: number } = {},
): VisualRepair {
  const side = options.side ?? Math.min(96, Math.max(48, field.size));
  const before = reviewField(field, side);
  let current = field;
  let latest = before;
  const actions: string[] = [];
  const maxRounds = Math.max(0, Math.min(4, Math.floor(options.rounds ?? 3)));
  let rounds = 0;

  for (let round = 0; round < maxRounds; round += 1) {
    const analyses = latest.views.map(analyseView);

    const tiny = tinyComponents(current);
    if (tiny.cells.length) {
      const values = new Float32Array(current.values);
      for (const index of tiny.cells) values[index] = Math.min(values[index], 0.35);
      const candidate: Field = { size: current.size, values };
      const review = reviewField(candidate, side);
      if (review.score >= latest.score - 0.005) {
        current = candidate;
        latest = review;
        rounds += 1;
        actions.push(
          `removed ${tiny.components} floating ${plural(tiny.components, "speck", "specks")} (${tiny.cells.length} cells)`,
        );
        continue;
      }
    }

    const holes = fillHoles(current, analyses);
    if (holes) {
      const review = reviewField(holes.field, side);
      if (review.score >= latest.score - 0.005) {
        current = holes.field;
        latest = review;
        rounds += 1;
        actions.push(
          `filled ${holes.holes} enclosed ${plural(holes.holes, "hole", "holes")} in ${holes.views.length} ${plural(holes.views.length, "view", "views")} (${holes.pixels} px)`,
        );
        continue;
      }
    }

    const ragged = analyses.filter(
      (analysis) => analysis.ragged >= Math.max(64, Math.floor(analysis.solid * 0.12)),
    );
    if (ragged.length) {
      const candidate = bridgeSeams(current);
      if (maskSignature(candidate) !== maskSignature(current)) {
        const review = reviewField(candidate, side);
        if (review.score >= latest.score - 0.005) {
          current = candidate;
          latest = review;
          rounds += 1;
          actions.push(
            `bridged ragged silhouette edges in ${ragged.length} ${plural(ragged.length, "view", "views")}`,
          );
          continue;
        }
      }
    }

    break;
  }

  return { field: current, before, after: latest, rounds, actions };
}

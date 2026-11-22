/** The two meshoptimizer calls used here, kept local because the package is ESM-only in a CJS process. */
type MeshoptSimplifier = {
  supported: boolean;
  ready: Promise<void>;
  simplify: (
    indices: Uint32Array,
    positions: Float32Array,
    positionsStride: number,
    targetIndexCount: number,
    targetError: number,
    flags?: string[],
  ) => [Uint32Array<ArrayBufferLike>, number];
  compactMesh: (indices: Uint32Array<ArrayBufferLike>) => [Uint32Array<ArrayBufferLike>, number];
};

let simplifierPromise: Promise<MeshoptSimplifier> | null = null;

/** The simplifier ships as ESM, so load it lazily from this CommonJS main process. */
function loadSimplifier(): Promise<MeshoptSimplifier> {
  if (!simplifierPromise) {
    try {
      // Electron 45's Node runtime supports require() of this ESM module, and unlike an
      // import() URL it works from inside the packaged app.asar.
      const loaded = require("meshoptimizer/simplifier") as { MeshoptSimplifier: MeshoptSimplifier };
      simplifierPromise = Promise.resolve(loaded.MeshoptSimplifier);
    } catch (error) {
      simplifierPromise = Promise.reject(error);
    }
  }
  return simplifierPromise;
}

export type IndexedMesh = { positions: ArrayLike<number>; indices: ArrayLike<number> };

/**
 * Reduces a dense reconstructed surface to a hard triangle budget while preserving its
 * silhouette and sharp features. The old local path lowered the sampling resolution when it
 * hit 20k, which threw away detail across the whole subject. Meshoptimizer's quadric
 * simplifier spends the 20k triangles where the surface needs them instead.
 *
 * The returned mesh is compacted: unused vertices are removed and every index refers to the
 * returned positions buffer.
 */
export async function simplifyMeshToBudget(mesh: IndexedMesh, maxTriangles: number): Promise<IndexedMesh> {
  const triangles = Math.floor(mesh.indices.length / 3);
  const budget = Math.floor(maxTriangles);
  if (!Number.isFinite(budget) || budget < 1) throw new Error("The triangle budget must be a positive number.");
  if (triangles <= budget) return mesh;
  const MeshoptSimplifier = await loadSimplifier();
  if (!MeshoptSimplifier.supported) throw new Error("Feature-preserving mesh simplification is not supported here.");
  await MeshoptSimplifier.ready;

  // The Hunyuan contour already owns typed arrays; keep them instead of copying the whole
  // surface back through number[] just to enter the simplifier.
  const positions = mesh.positions instanceof Float32Array ? mesh.positions : new Float32Array(mesh.positions);
  const source: Uint32Array<ArrayBufferLike> = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices);
  const targetIndexCount = budget * 3;
  let best: Uint32Array<ArrayBufferLike> = source;

  // Start tight to preserve the reconstruction, then allow more deviation only if the
  // topology cannot reach the budget. The caller falls back to lower-resolution sampling if
  // even the last pass cannot fit.
  for (const targetError of [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.02, 0.05, 0.1]) {
    const [candidate] = MeshoptSimplifier.simplify(
      source,
      positions,
      3,
      targetIndexCount,
      targetError,
      ["Prune", "Permissive"],
    );
    if (candidate.length < best.length) best = candidate;
    if (best.length <= targetIndexCount) break;
  }
  if (best.length > targetIndexCount || best.length < 3) {
    throw new Error("The reconstructed surface could not be reduced to the triangle budget.");
  }

  const compactedIndices = new Uint32Array(best);
  const [remap, unique] = MeshoptSimplifier.compactMesh(compactedIndices);
  if (!unique) throw new Error("The simplified surface came out empty.");
  const compactedPositions = new Float32Array(unique * 3);
  for (let old = 0; old < remap.length; old += 1) {
    const next = remap[old];
    if (next === 0xffff_ffff) continue;
    compactedPositions[next * 3] = positions[old * 3];
    compactedPositions[next * 3 + 1] = positions[old * 3 + 1];
    compactedPositions[next * 3 + 2] = positions[old * 3 + 2];
  }
  return { positions: compactedPositions, indices: compactedIndices };
}

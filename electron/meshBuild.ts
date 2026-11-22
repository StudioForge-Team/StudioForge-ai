import { randomInt } from "node:crypto";
import { disposeHunyuanWorker, generateHunyuanMeshInWorker } from "./hunyuanWorkerClient";
import { generateNeuralMesh, neuralAvailable } from "./meshGeneratorNeural";
import { hunyuanAvailable } from "./meshGeneratorHunyuan";
import { produceReferenceImage } from "./meshGeneratorImage";
import { resolveWorldKnowledge } from "./worldKnowledge";
import { researchSubject, type SubjectReference } from "./reference";
import { buildMeshBrief, readMeshTraining, type MeshBrief } from "./meshUnderstanding";
import type { NeuralBuild, NeuralProgress } from "./meshGeneratorNeural";

export type MeshDetail = "Balanced" | "Game-ready" | "Detailed";
export const MESH_DETAILS: MeshDetail[] = ["Balanced", "Game-ready", "Detailed"];

export type LocalModelName = "Hunyuan3D-2mini" | "TripoSR";
export type LocalModelChoice = { name: LocalModelName };

/** The installed Hunyuan model, or the older TripoSR fallback when it is present. */
export function localModelChoice(): LocalModelChoice | null {
  if (hunyuanAvailable()) return { name: "Hunyuan3D-2mini" };
  return neuralAvailable() ? { name: "TripoSR" } : null;
}

/** Triangle count from the glTF document, so a generated GLB reports a real number. */
export function glbTriangles(glb: Buffer): number {
  try {
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength)) as {
      accessors?: Array<{ count?: number }>;
      meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number>; indices?: number }> }>;
    };
    let rows = 0;
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        const index = primitive.indices;
        const count = index !== undefined ? json.accessors?.[index]?.count : json.accessors?.[primitive.attributes?.POSITION ?? -1]?.count;
        if (typeof count === "number" && Number.isFinite(count)) rows += count;
      }
    }
    return Math.round(rows / 3);
  } catch {
    return 0;
  }
}

export function meshBuildAbortError(): Error {
  const error = new Error("Build stopped.");
  error.name = "AbortError";
  return error;
}

export function isMeshBuildAborted(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
}

export function throwIfMeshBuildAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw meshBuildAbortError();
}

/** A request that cannot be built until the user adds the missing visual detail. */
export class MeshBuildClarificationError extends Error {
  readonly brief: MeshBrief;
  readonly reference: SubjectReference | null;

  constructor(message: string, brief: MeshBrief, reference: SubjectReference | null) {
    super(message);
    this.name = "MeshBuildClarificationError";
    this.brief = brief;
    this.reference = reference;
  }
}

export type PcMeshBuild = {
  glb: Buffer;
  baseGlb: Buffer;
  size: { x: number; y: number; z: number };
  triangles: number;
  vertices: number;
  modelName: LocalModelName;
  reference: SubjectReference | null;
  brief: MeshBrief;
  paintedReference: boolean;
};

export type PcMeshBuildOptions = {
  prompt: string;
  detail: MeshDetail;
  image?: { bytes: Buffer; mimeType: string };
  knowledgeFile: string;
  trainingFile: string;
  signal?: AbortSignal;
  report?: (stage: string, progress: number, message: string) => void;
};

/**
 * The shared local AI mesh pipeline used by the generator window and the chat tool.
 * It owns the reference lookup, local painter/matte, reconstruction and brief; callers only
 * decide where the returned GLB goes. Cancellation stops the disposable Hunyuan worker and is
 * checked between the network/reference stages as well, so Stop does not fall through to the
 * legacy fallback model.
 */
export async function buildPcMesh(options: PcMeshBuildOptions): Promise<PcMeshBuild> {
  const local = localModelChoice();
  if (!local) throw new Error("The on-PC 3D model files are not present on this PC.");

  const signal = options.signal;
  const report = options.report ?? (() => undefined);
  const bundledKnowledge = resolveWorldKnowledge(options.prompt);
  const training = readMeshTraining(options.trainingFile);
  let reference: SubjectReference | null = null;
  let image = options.image;
  let paintedReference = false;

  throwIfMeshBuildAborted(signal);
  if (image) {
    report("image", 8, "Using the uploaded reference image on this PC…");
  } else {
    report("research", 7, "Preparing a reference for the on-PC sculptor…");
    if (bundledKnowledge) {
      report("research", 16, `Using bundled knowledge for ${bundledKnowledge.subject}.`);
    } else {
      try {
        reference = await researchSubject(options.prompt, { cacheFile: options.knowledgeFile, signal });
        if (reference) report("research", 16, `Found ${reference.title} on ${reference.source} — using it as a reference.`);
      } catch (error) {
        if (isMeshBuildAborted(error, signal)) throw meshBuildAbortError();
        // Research is only a reference aid; the image painter can still make one.
      }
    }
  }

  throwIfMeshBuildAborted(signal);
  const brief = buildMeshBrief(options.prompt, reference, training, { hasUploadedImage: !!options.image });
  report("design", 18, `Reasoned read: ${brief.summary} (${Math.round(brief.reasoning.confidence * 100)}% confidence)`);
  if (brief.reasoning.status !== "ready") {
    throw new MeshBuildClarificationError(
      brief.reasoning.clarification ?? "The request needs one more visual detail before I can build it.",
      brief,
      reference,
    );
  }

  if (!image) {
    // Paint a plain-background reference first: it gives the local matte a clean subject.
    // A researched photo is only a fallback, because busy photo backgrounds can fool the
    // segmentation model and end up reconstructed as part of the mesh.
    const chosen = await produceReferenceImage(
      {
        prompt: options.prompt,
        reference,
        preferPainted: true,
        brief,
        compare: true,
        variationSeed: randomInt(1, 0x7fffffff),
      },
      {
        onProgress: (progress) => report(progress.stage, progress.progress, progress.message),
        signal,
      },
    );
    image = { bytes: chosen.bytes, mimeType: chosen.mimeType };
    paintedReference = chosen.painted;
  }
  throwIfMeshBuildAborted(signal);
  if (!image) throw new Error("No reference image was available for this sculpt.");

  let modelName: LocalModelName = local.name;
  let sculpt: NeuralBuild;
  if (local.name === "Hunyuan3D-2mini") {
    try {
      sculpt = await generateHunyuanMeshInWorker(
        { prompt: options.prompt, image, detail: options.detail, maxTriangles: 20_000, brief, cleanWatermark: paintedReference },
        (progress) => report(progress.stage, progress.progress, progress.message),
        signal,
      );
    } catch (error) {
      // Stop must not turn into a slow TripoSR fallback after the user pressed Stop.
      if (isMeshBuildAborted(error, signal)) throw meshBuildAbortError();
      // A partial/corrupt Hunyuan install or a GPU runtime failure must not break the
      // generator when the previously working TripoSR files are still present.
      if (!neuralAvailable()) throw error;
      disposeHunyuanWorker();
      modelName = "TripoSR";
      report("sculpt", 30, "Hunyuan3D could not start; using the installed TripoSR fallback…");
      sculpt = await generateNeuralMesh(
        { prompt: options.prompt, image, detail: options.detail, maxTriangles: 20_000, brief, cleanWatermark: paintedReference },
        (progress: NeuralProgress) => report(progress.stage, progress.progress, progress.message),
      );
      throwIfMeshBuildAborted(signal);
    }
  } else {
    sculpt = await generateNeuralMesh(
      { prompt: options.prompt, image, detail: options.detail, maxTriangles: 20_000, brief, cleanWatermark: paintedReference },
      (progress: NeuralProgress) => report(progress.stage, progress.progress, progress.message),
    );
    throwIfMeshBuildAborted(signal);
  }

  return {
    glb: sculpt.glb,
    baseGlb: sculpt.baseGlb,
    size: sculpt.size,
    triangles: sculpt.triangles,
    vertices: sculpt.vertices,
    modelName,
    reference,
    brief,
    paintedReference,
  };
}

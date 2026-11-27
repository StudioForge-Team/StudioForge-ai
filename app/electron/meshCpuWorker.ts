/**
 * The background half of the local modeler.
 *
 * This process owns every long CPU stage: the neural field, the surface bake, the procedural
 * texture map, and the atlas QA pass. Electron's main process only routes messages, so its window
 * and progress stream remain responsive even while a build takes tens of seconds.
 */
import { generateOwnModel, setActiveModel } from "./ownVoxelModel";
import { generateSurfaceTexture } from "./surfaceTexture";
import { generateTextureModel } from "./textureModel";
import { createTexturePreview, verifyTextureGlb } from "./meshTextureQa";
import type {
  MeshCpuRequest,
  MeshCpuResponse,
  MeshShapeJob,
  MeshTextureJob,
  ShapePayload,
  TextureModelPayload,
  TexturePayload,
} from "./meshCpuTypes";

type ParentPort = {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  start?: () => void;
  postMessage(message: unknown): void;
};

const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;

function send(message: MeshCpuResponse): void {
  port?.postMessage(message);
}

/** Reuse the decoded checkpoint while the same installed model is in use. */
let activeWeights = "";
function useModel(job: MeshShapeJob): void {
  const key = `${job.model.meta?.trainedAt ?? ""}:${job.model.meta?.steps ?? ""}:${job.model.weights.length}:${job.model.vocab.length}`;
  if (key === activeWeights) return;
  setActiveModel(job.model);
  activeWeights = key;
}

function shapePayload(result: ReturnType<typeof generateOwnModel>): ShapePayload {
  const { glb, ...rest } = result;
  return { ...rest, glb: new Uint8Array(glb) };
}

function texturePayload(result: ReturnType<typeof generateSurfaceTexture>): TexturePayload {
  const { glb, ...rest } = result;
  return { ...rest, glb: new Uint8Array(glb) };
}

function textureModelPayload(result: ReturnType<typeof generateTextureModel>): TextureModelPayload {
  const { glb, baseGlb, ...rest } = result;
  return { ...rest, glb: new Uint8Array(glb), baseGlb: new Uint8Array(baseGlb) };
}

function run(job: MeshCpuRequest): MeshCpuResponse {
  if (job.type === "shape") {
    useModel(job);
    return {
      id: job.id,
      ok: true,
      kind: "shape",
      result: shapePayload(generateOwnModel(
        job.prompt,
        job.detail,
        job.style,
        job.silhouette,
        job.imageTint,
        job.textureInput,
        job.hull,
        job.imageInput,
        job.study,
        job.variationSeed,
        job.referencePriority,
        job.shapeSilhouette,
        job.shapeSilhouetteSize,
        job.preferReferenceShape,
        job.preferPlan,
        job.applyCoarse,
      )),
    };
  }
  if (job.type === "texture") {
    return {
      id: job.id,
      ok: true,
      kind: "texture",
      result: texturePayload(generateSurfaceTexture(
        Buffer.from(job.glb),
        job.prompt,
        job.options,
      )),
    };
  }
  if (job.type === "textureModel") {
    return {
      id: job.id,
      ok: true,
      kind: "textureModel",
      result: textureModelPayload(generateTextureModel(
        Buffer.from(job.glb),
        job.prompt,
        job.options,
      )),
    };
  }
  const glb = Buffer.from(job.glb);
  const qa = verifyTextureGlb(glb, job.size ?? 512);
  return {
    id: job.id,
    ok: true,
    kind: "verifyTexture",
    result: { ...qa, preview: createTexturePreview(glb) },
  };
}

if (!port) {
  console.error("The local mesh CPU process started without a parent message port.");
  process.exitCode = 1;
} else {
  port.on("message", (event) => {
    const job = event.data as Partial<MeshCpuRequest> | null;
    const valid = job && typeof job === "object" && typeof job.id === "number"
      && (job.type === "shape" || job.type === "texture" || job.type === "textureModel" || job.type === "verifyTexture");
    if (!valid) {
      send({ id: typeof job?.id === "number" ? job.id : 0, ok: false, message: "The local mesh worker received an invalid job." });
      return;
    }
    try {
      // Keep the response inside the handler's try so a model or texture failure is reported to
      // the window instead of looking like a crashed worker.
      send(run(job as MeshCpuRequest));
    } catch (error) {
      send({
        id: typeof job.id === "number" ? job.id : 0,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

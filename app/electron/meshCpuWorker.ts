/**
 * The background half of the local modeler.
 *
 * This process owns every long CPU stage: the 32³ neural field and the (up to) 4096 px surface
 * bake. Electron's main process only routes messages, so its window and progress stream remain
 * responsive even while a build takes tens of seconds.
 */
import { generateOwnModel, setActiveModel } from "./ownVoxelModel";
import { generateSurfaceTexture } from "./surfaceTexture";
import type {
  MeshCpuRequest,
  MeshCpuResponse,
  MeshShapeJob,
  MeshTextureJob,
  ShapePayload,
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
  const textureJob = job as MeshTextureJob & { id: number };
  return {
    id: textureJob.id,
    ok: true,
    kind: "texture",
    result: texturePayload(generateSurfaceTexture(
      Buffer.from(textureJob.glb),
      textureJob.prompt,
      textureJob.options,
    )),
  };
}

if (!port) {
  console.error("The local mesh CPU process started without a parent message port.");
  process.exitCode = 1;
} else {
  port.on("message", (event) => {
    const job = event.data as Partial<MeshCpuRequest> | null;
    if (!job || typeof job !== "object" || typeof job.id !== "number" || (job.type !== "shape" && job.type !== "texture")) {
      send({ id: typeof job?.id === "number" ? job.id : 0, ok: false, message: "The local mesh worker received an invalid job." });
      return;
    }
    try {
      // Keep the response inside the handler's try so a model or texture failure is reported to
      // the window instead of looking like a crashed worker.
      send(run(job as MeshCpuRequest));
    } catch (error) {
      send({
        id: job.id,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

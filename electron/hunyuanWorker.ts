/**
 * One disposable Hunyuan build.
 *
 * ONNX Runtime keeps large native allocations after a session is released. Running the build in
 * this short-lived utility process means Windows reclaims the DINO, DiT and VAE arenas when the
 * job finishes, instead of leaving them in the main app for the rest of the day.
 */
import os from "node:os";
import { generateHunyuanMesh, type HunyuanInput } from "./meshGeneratorHunyuan";
import type { NeuralBuild } from "./meshGeneratorNeural";
import type { RgbaImage } from "./meshTexture";

// The parent also sets this, but doing it inside the worker guarantees that a CPU fallback
// yields to the desktop even if Windows ignored the parent's priority call.
try {
  os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // Priority control is best effort; a build must still run.
}

type WorkerInput = Omit<HunyuanInput, "image" | "decodedImage"> & {
  image: { bytes: Uint8Array; mimeType: string };
  decodedImage?: RgbaImage;
};

type GenerateRequest = {
  type: "generate";
  input: WorkerInput;
};

type ParentPort = {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  start?: () => void;
  postMessage(message: unknown): void;
};

const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;

function send(message: unknown): void {
  port?.postMessage(message);
}

async function build(request: GenerateRequest): Promise<NeuralBuild> {
  const input = request.input;
  return generateHunyuanMesh(
    {
      ...input,
      image: { bytes: Buffer.from(input.image.bytes), mimeType: input.image.mimeType },
      decodedImage: input.decodedImage
        ? { width: input.decodedImage.width, height: input.decodedImage.height, data: new Uint8Array(input.decodedImage.data) }
        : undefined,
    },
    (progress) => send({ type: "progress", progress }),
  );
}

if (!port) {
  console.error("The local 3D worker started without a parent message port.");
  process.exitCode = 1;
} else {
  port.on("message", (event) => {
    const request = event.data as Partial<GenerateRequest> | null;
    if (!request || request.type !== "generate" || !request.input || typeof request.input !== "object") {
      send({ type: "error", message: "The local 3D worker received an invalid job." });
      return;
    }
    void build(request as GenerateRequest)
      .then((result) => {
        send({
          type: "result",
          glb: result.glb,
          baseGlb: result.baseGlb,
          size: result.size,
          triangles: result.triangles,
          vertices: result.vertices,
        });
      })
      .catch((error: unknown) => {
        send({ type: "error", message: error instanceof Error ? error.message : String(error) });
      });
  });
  port.start?.();
}

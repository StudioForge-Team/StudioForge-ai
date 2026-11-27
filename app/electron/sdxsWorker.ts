/**
 * Background host for the local SDXS reference painter.
 *
 * Prompt painting loads a 690 MB ONNX UNet and runs it before the 3D shape pass can start. Doing
 * that in Electron's main process left the window marked "Not Responding" and blocked every IPC
 * message, including Stop. This process owns the whole inference; main only forwards progress and
 * the finished PNG.
 */
import { generatePromptReference } from "./textureModelSDXS";

type ParentPort = {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  start?: () => void;
  postMessage(message: unknown): void;
};

type Job = {
  id: number;
  prompt: string;
  seed: number;
  modelDir: string;
};

type Reply =
  | {
    id: number;
    ok: true;
    result: {
      bytes: Uint8Array;
      mimeType: "image/png";
      prompt: string;
      seed: number;
      generatedInMs: number;
      gpu: boolean;
    };
  }
  | { id: number; ok: false; message: string }
  | { id: number; progress: { message: string; percent: number } };

const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;

function send(message: Reply): void {
  port?.postMessage(message);
}

/** Known content failures: retrying on the CPU would repeat the same answer, only slower. */
const CONTENT_FAILURE = /empty subject|unusable image|Describe the subject|300 characters/i;

async function paint(job: Job): Promise<void> {
  const progress = (message: string, percent: number): void => {
    send({ id: job.id, progress: { message, percent } });
  };
  try {
    const result = await generatePromptReference({
      prompt: job.prompt,
      seed: job.seed,
      modelDir: job.modelDir,
      onProgress: progress,
    });
    send({
      id: job.id,
      ok: true,
      result: { ...result, bytes: new Uint8Array(result.bytes) },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (CONTENT_FAILURE.test(message)) {
      send({ id: job.id, ok: false, message });
      return;
    }
    // The utility process has no display GPU context on every machine. The graph is the same on
    // the CPU, so retry there rather than dropping the local painter entirely.
    progress("The local GPU pass was unavailable; retrying the reference on the CPU…", 6);
    try {
      const result = await generatePromptReference({
        prompt: job.prompt,
        seed: job.seed,
        modelDir: job.modelDir,
        provider: "cpu",
        onProgress: progress,
      });
      send({
        id: job.id,
        ok: true,
        result: { ...result, bytes: new Uint8Array(result.bytes) },
      });
    } catch (retryError) {
      send({
        id: job.id,
        ok: false,
        message: retryError instanceof Error ? retryError.message : String(retryError),
      });
    }
  }
}

if (!port) {
  console.error("The local reference painter started without a parent message port.");
  process.exitCode = 1;
} else {
  port.on("message", (event) => {
    const job = event.data as Partial<Job> | null;
    if (!job || typeof job !== "object" || typeof job.id !== "number"
      || typeof job.prompt !== "string" || typeof job.seed !== "number" || typeof job.modelDir !== "string") {
      send({ id: typeof job?.id === "number" ? job.id : 0, ok: false, message: "The local reference painter received an invalid job." });
      return;
    }
    void paint(job as Job);
  });
}

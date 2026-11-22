import { parentPort, workerData } from "node:worker_threads";
import { designSound, type SoundOptions } from "./soundDesign";

/** Sound synthesis is CPU-heavy for long ambience loops, so it runs off the Electron main thread. */
try {
  const design = designSound(workerData as SoundOptions);
  parentPort?.postMessage({
    ok: true,
    design: {
      ...design,
      wav: design.wav,
    },
  });
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  });
}

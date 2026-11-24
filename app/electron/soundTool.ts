import { app } from "electron";
import { Worker } from "node:worker_threads";
import path from "node:path";
import {
  SOUND_KINDS,
  SOUND_STYLES,
  designSound,
  soundKindLabel,
  type SoundDesign,
} from "./soundDesign";
import { writeSoundOutput } from "./soundOutput";

/** The always-available local sound-design tool. It needs no Studio connection or API key. */
export const AI_SOUND_TOOL_NAME = "generate_sound";

export const AI_SOUND_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_SOUND_TOOL_NAME,
    description:
      "Design and render an original game-ready sound on this PC: UI sounds, impacts, weapons, magic, ambience loops, creature vocalizations (growls and roars, not speech) or a short instrumental loop. Produces a 48 kHz 16-bit stereo WAV and saves it in Downloads/StudioForge AI/Sounds. This is a synthesizer, not a text-to-speech or singing model. It does not upload to Roblox; the WAV must be uploaded once before a Roblox Sound can reference its asset id. Use it when the user asks for a new sound; for adjusting an existing Roblox sound's volume/group, use the normal Studio tools instead.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "A specific description of the sound: what makes it, its weight, length, tone and style. Examples: 'heavy stone golem footstep on gravel, deep and dry' or 'soft glass UI confirm, bright and short'. Maximum 600 characters.",
        },
        kind: {
          type: "string",
          enum: SOUND_KINDS,
          description: "The closest recipe. Use auto to infer it from the prompt.",
        },
        style: {
          type: "string",
          enum: SOUND_STYLES,
          description: "Sound-design direction. clean is balanced, punchy emphasizes transients, cinematic adds size and tail, retro is chiptune-adjacent, organic is softer/natural, sci-fi uses synthetic/metallic motion.",
        },
        duration: {
          type: "number",
          description: "Length in seconds. Defaults depend on the kind; clamps to a safe range for that kind (UI 0.08–1.5s, impacts 0.15–3.5s, ambience 2–12s, music 4–12s).",
        },
        loop: {
          type: "boolean",
          description: "Render a seamless loop. Defaults to true for ambience and music, false for one-shots.",
        },
      },
      required: ["prompt"],
    },
  },
};

export type AiSoundResult = {
  path: string;
  bytes: number;
  design: Omit<SoundDesign, "wav">;
};

type WorkerReply =
  | { ok: true; design: Omit<SoundDesign, "wav"> & { wav: Uint8Array } }
  | { ok: false; message: string };

export type RunSoundOptions = {
  signal?: AbortSignal;
  /** Tests can force the synchronous path or supply a different output folder. */
  directory?: string;
  workerPath?: string;
};

function runInWorker(
  input: { prompt: string; kind: string; style: string; duration?: number; loop?: boolean },
  options: RunSoundOptions,
): Promise<SoundDesign> {
  return new Promise((resolve, reject) => {
    // Worker threads cannot reliably read a file from inside app.asar. Packaging unpacks these
    // two files; the sync fallback still covers an unexpected worker startup failure.
    const workerPath = options.workerPath ?? (app.isPackaged
      ? path.join(process.resourcesPath, "app.asar.unpacked", "dist-electron", "soundWorker.js")
      : path.join(__dirname, "soundWorker.js"));
    const worker = new Worker(workerPath, {
      workerData: input,
    });
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", abort);
      worker.terminate().catch(() => undefined);
      action();
    };
    const abort = () => finish(() => reject(new Error("Sound generation stopped.")));
    if (options.signal?.aborted) {
      abort();
      return;
    }
    options.signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (reply: WorkerReply) => {
      if (!reply || typeof reply !== "object") {
        finish(() => reject(new Error("The sound worker returned no result.")));
        return;
      }
      if (!reply.ok) {
        finish(() => reject(new Error(reply.message || "The sound could not be generated.")));
        return;
      }
      finish(() =>
        resolve({
          ...reply.design,
          wav: Buffer.from(reply.design.wav),
        }),
      );
    });
    worker.once("error", (error) => {
      finish(() => reject(new Error(`The sound worker failed: ${error instanceof Error ? error.message : String(error)}`)));
    });
    worker.once("exit", (code) => {
      if (!settled) finish(() => reject(new Error(code === 0 ? "The sound worker exited before returning a result." : `The sound worker exited with code ${code}.`)));
    });
  });
}

/**
 * Generates the WAV off the main thread, then writes it into the app's Downloads folder. The
 * renderer only needs the path and stats, not the audio bytes.
 */
export async function runAiSoundTool(
  input: { prompt?: unknown; kind?: unknown; style?: unknown; duration?: unknown; loop?: unknown },
  options: RunSoundOptions = {},
): Promise<AiSoundResult> {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new Error("The sound prompt was empty.");
  if (prompt.length > 600) throw new Error("The sound prompt must be 600 characters or shorter.");
  const kind = typeof input.kind === "string" ? input.kind : "auto";
  const style = typeof input.style === "string" ? input.style : "";
  const duration = typeof input.duration === "number" ? input.duration : undefined;
  const loop = typeof input.loop === "boolean" ? input.loop : undefined;
  const request = { prompt, kind, style, duration, loop };

  let design: SoundDesign;
  if (process.env.SF_SOUND_SYNC === "1" || process.env.NODE_TEST_CONTEXT) {
    design = designSound(request);
  } else {
    try {
      design = await runInWorker(request, options);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // A worker startup failure must not make the feature unusable; the visual freeze is bounded.
      design = designSound(request);
    }
  }

  const output = writeSoundOutput({
    wav: design.wav,
    prompt,
    kind: design.kind,
    directory: options.directory ?? path.join(app.getPath("downloads"), "StudioForge AI", "Sounds"),
  });
  return {
    path: output.wavPath,
    bytes: output.bytes,
    design: {
      sampleRate: design.sampleRate,
      channels: design.channels,
      duration: design.duration,
      kind: design.kind,
      style: design.style,
      loop: design.loop,
      seed: design.seed,
      layers: design.layers,
      peakDb: design.peakDb,
      rmsDb: design.rmsDb,
    },
  };
}

export function aiSoundResultText(prompt: string, result: AiSoundResult): string {
  const d = result.design;
  const kind = soundKindLabel(d.kind);
  return [
    `Designed a ${kind} (${d.style}${d.loop ? ", loop" : ""}) for: ${prompt}`,
    `Saved: ${result.path}`,
    `Audio: ${d.sampleRate.toLocaleString()} Hz, stereo WAV, ${d.duration.toFixed(2)}s, ${(result.bytes / 1024).toFixed(0)} KB.`,
    `Layers: ${d.layers.join(" + ")}.`,
    "The WAV is local. To use it in Roblox, upload it in Creator Dashboard → Development Items → Audio (or Studio's Asset Manager), then set a Sound's SoundId to the returned asset id. Roblox has no local-file SoundId, so this was not inserted automatically.",
  ].join("\n");
}

/**
 * A prompt-specific training target.
 *
 * The corpus is mostly furniture and everyday objects, so an arbitrary prompt ("a red dragon")
 * often has no matching scene. The local planner already knows how to turn a prompt into a
 * deliberate part layout, so use that layout as the target occupancy: the trainer then learns the
 * prompt the user actually typed instead of guessing from unrelated corpus text.
 *
 * The file is deliberately small (base64 voxels + a coarse colour volume) and lives beside the
 * contribution output. The Python trainer only needs the prompt and this one scene; it still mixes
 * in general rehearsal so a focused pass cannot replace the model with a one-prompt special case.
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { planPromptField } from "./meshMaker";
import { contributeDir } from "./storagePaths";
import { studySubject } from "./subjectStudy";

const GRID = 32;
const COLOUR_GRID = 16;

export type FocusScene = {
  file: string;
  prompt: string;
  subject: string;
  family: string;
  parts: number;
  cells: number;
  recognised: boolean;
};

export function normalizeFocusPrompt(raw: string): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
}

function promptSeed(prompt: string): number {
  let value = 0x811c9dc5;
  for (const byte of Buffer.from(prompt, "utf8")) {
    value = ((value ^ byte) * 0x01000193) >>> 0;
  }
  return value;
}

function downsampleColours(colours: Float32Array | undefined): Float32Array {
  const out = new Float32Array(COLOUR_GRID ** 3 * 3);
  if (!colours || colours.length < GRID ** 3 * 3) {
    // The model's colour head is not what makes a prompt shape work; a neutral target is safer
    // than treating missing planner colours as black.
    out.fill(0.58);
    return out;
  }
  const ratio = GRID / COLOUR_GRID;
  for (let z = 0; z < COLOUR_GRID; z += 1) {
    for (let y = 0; y < COLOUR_GRID; y += 1) {
      for (let x = 0; x < COLOUR_GRID; x += 1) {
        let red = 0, green = 0, blue = 0, count = 0;
        for (let dz = 0; dz < ratio; dz += 1) {
          for (let dy = 0; dy < ratio; dy += 1) {
            for (let dx = 0; dx < ratio; dx += 1) {
              const source = ((x * ratio + dx) + (y * ratio + dy) * GRID + (z * ratio + dz) * GRID * GRID) * 3;
              red += colours[source];
              green += colours[source + 1];
              blue += colours[source + 2];
              count += 1;
            }
          }
        }
        const target = (x + y * COLOUR_GRID + z * COLOUR_GRID * COLOUR_GRID) * 3;
        out[target] = red / count;
        out[target + 1] = green / count;
        out[target + 2] = blue / count;
      }
    }
  }
  return out;
}

/** Generates and writes the prompt target. Throws with a user-readable reason on failure. */
export async function buildFocusScene(rawPrompt: string): Promise<FocusScene> {
  const prompt = normalizeFocusPrompt(rawPrompt);
  if (prompt.length < 3) throw new Error("Type a prompt with at least a subject.");
  // Prompt training must learn the researched subject, not a family fallback. A missing lookup is
  // still allowed: the planner then falls back to its authored knowledge exactly as a build does.
  const studied = await studySubject(prompt, {
    studyFile: path.join(app.getPath("userData"), "mesh-study.json"),
    cacheFile: path.join(app.getPath("userData"), "mesh-knowledge.json"),
  });
  const plan = planPromptField(prompt, "Balanced", GRID, {
    generic: true,
    variationSeed: promptSeed(prompt),
    ...(studied ? { study: { study: studied.record.study, lesson: studied.record.lesson }, description: studied.record.study.extract } : {}),
  });
  if (!plan) throw new Error("StudioForge could not plan a target shape for that prompt.");

  const occupancy = new Uint8Array(GRID ** 3);
  let cells = 0;
  for (let index = 0; index < occupancy.length; index += 1) {
    if (plan.values[index] > 0.5) {
      occupancy[index] = 1;
      cells += 1;
    }
  }
  if (cells < 32) throw new Error("That prompt produced an empty target shape. Try a more specific subject.");

  const colours = downsampleColours(plan.colours);
  const directory = contributeDir();
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "focus-scene.json");
  const payload = {
    kind: "studioforge-focus-scene",
    version: 1,
    prompt,
    subject: plan.subject,
    family: plan.family,
    recognised: plan.recognised,
    grid: GRID,
    colourGrid: COLOUR_GRID,
    cells,
    occupancy: Buffer.from(occupancy).toString("base64"),
    colours: Buffer.from(colours.buffer, colours.byteOffset, colours.byteLength).toString("base64"),
  };
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(payload));
  fs.renameSync(temporary, file);
  return {
    file,
    prompt,
    subject: plan.subject,
    family: plan.family,
    parts: plan.parts,
    cells,
    recognised: plan.recognised,
  };
}

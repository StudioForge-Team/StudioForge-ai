/**
 * Assets that ship inside the installer but are used from the read-only resources directory.
 *
 * u2netp is read directly from resources. SDXS is an optional download, so a clean profile no
 * longer needs a 900 MB copy in either resources or AppData. The trainer cache is different:
 * Python writes and extends it, so it is copied into LocalAppData once, and only when the user
 * has no file of their own.
 */
import fs from "node:fs";
import path from "node:path";
import { trainerDir } from "./storagePaths";

const bundledRoot = (): string => {
  if (process.env.SF_RESOURCES_PATH) return process.env.SF_RESOURCES_PATH;
  // In `electron .` and `npm start`, process.resourcesPath points inside the Electron
  // package, not at this checkout's build/bundle folder. Packaged builds have no defaultApp.
  if (process.defaultApp) return path.join(process.cwd(), "build", "bundle");
  return process.resourcesPath || path.join(process.cwd(), "build", "bundle");
};

export function bundledAssetPath(...parts: string[]): string {
  return path.join(bundledRoot(), ...parts);
}

export function bundledSdxsModelDir(): string {
  return bundledAssetPath("addons", "local-3d", "models", "sdxs-texture");
}

export function bundledMatteModelPath(): string {
  return bundledAssetPath("addons", "local-3d", "models", "u2netp.onnx");
}

export function bundledTrainerPath(name: string): string {
  return bundledAssetPath("trainer", name);
}

const SDXS_REQUIRED = [
  "unet/model.fp16.onnx",
  "text_encoder/model.fp16.onnx",
  "vae_decoder/model.fp16.onnx",
  "tokenizer/vocab.json",
  "tokenizer/merges.txt",
];

function fileBytes(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

export function bundledSdxsComplete(): boolean {
  const dir = bundledSdxsModelDir();
  return SDXS_REQUIRED.every((relative) => fileBytes(path.join(dir, relative)) > 1_000);
}

export function bundledMatteComplete(): boolean {
  return fileBytes(bundledMatteModelPath()) > 1_000_000;
}

export type SeededTrainerAssets = {
  copied: string[];
  alreadyPresent: string[];
  missing: string[];
};

/**
 * Copies the corpus and the latest U-Net checkpoint into the writable training directory.
 * Existing files always win: a user's newer cache/checkpoint is never replaced by the build's.
 */
export function seedBundledTrainerAssets(platform: NodeJS.Platform = process.platform): SeededTrainerAssets {
  const result: SeededTrainerAssets = { copied: [], alreadyPresent: [], missing: [] };
  // The trainer corpus and checkpoint ship only in the Windows package. Creating an empty
  // training folder in a macOS profile would imply a trainer is available when it is not.
  if (platform !== "win32") return result;
  const dest = trainerDir();
  try {
    fs.mkdirSync(dest, { recursive: true });
  } catch {
    result.missing.push(dest);
    return result;
  }
  // The SQLite mirror is built lazily from the npz by the trainer; shipping it duplicated 27 MB.
  for (const name of ["scenes_cache.npz", "own-unet.pt"]) {
    const source = bundledTrainerPath(name);
    const target = path.join(dest, name);
    if (fileBytes(source) <= 0) {
      result.missing.push(name);
      continue;
    }
    if (fileBytes(target) > 0) {
      result.alreadyPresent.push(name);
      continue;
    }
    try {
      fs.copyFileSync(source, target);
      result.copied.push(name);
    } catch {
      result.missing.push(name);
    }
  }
  return result;
}

/**
 * The old build downloaded SDXS/u2netp into AppData. Once the same complete assets are in the
 * installer, that copy is pure duplication. Remove only the exact app-managed files, and only
 * when the bundled originals are complete. A locked file is left alone and costs nothing.
 */
export async function pruneBundledAddonDuplicates(
  userDataDir: string,
): Promise<{ sdxsBytes: number; matteBytes: number }> {
  const result = { sdxsBytes: 0, matteBytes: 0 };
  const modelRoot = path.join(userDataDir, "addons", "local-3d", "models");

  if (bundledSdxsComplete()) {
    const duplicate = path.join(modelRoot, "sdxs-texture");
    try {
      if (fs.existsSync(duplicate)) {
        result.sdxsBytes = directoryBytes(duplicate);
        await fs.promises.rm(duplicate, { recursive: true, force: true });
      }
    } catch {
      // A running ONNX session can hold one of the files; skip it this launch.
    }
  }

  if (bundledMatteComplete()) {
    const duplicate = path.join(modelRoot, "u2netp.onnx");
    try {
      if (fs.existsSync(duplicate)) {
        result.matteBytes = fileBytes(duplicate);
        await fs.promises.rm(duplicate, { force: true });
      }
    } catch {
      // Same: leave a locked file in place.
    }
  }

  return result;
}

function directoryBytes(root: string): number {
  let total = 0;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop()!;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      try {
        for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry));
      } catch {
        // Ignore a disappearing cache entry.
      }
    } else {
      total += stat.size;
    }
  }
  return total;
}

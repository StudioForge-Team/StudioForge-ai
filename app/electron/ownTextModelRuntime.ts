import type { OwnModel } from "./ownVoxelModel";
import { OWN_VOXEL_MODEL } from "./ownVoxelWeights";

/**
 * The bundled text model is generated into ownVoxelWeights.ts at packaging time, so the
 * downloaded override lives here instead. Keeping it in a separate module means a release build
 * cannot erase the runtime hooks when it regenerates the baked-in weights.
 */
let runtimeTextModel: OwnModel | null = null;
let runtimeTextModelLoader: (() => OwnModel | null) | null = null;
let runtimeTextModelResolved = false;

/** Installs a verified text model downloaded from the public trained-data release. */
export function setRuntimeTextModel(model: OwnModel | null): void {
  runtimeTextModel = model;
  runtimeTextModelLoader = null;
  runtimeTextModelResolved = true;
}

/**
 * Registers a lazy reader for the downloaded text model. Parsing its ~55 MB payload during startup
 * would hitch the window; the first ensemble build resolves it instead.
 */
export function setRuntimeTextModelLoader(loader: (() => OwnModel | null) | null): void {
  runtimeTextModel = null;
  runtimeTextModelLoader = loader;
  runtimeTextModelResolved = false;
}

export function getTextModel(): OwnModel {
  if (!runtimeTextModelResolved) {
    runtimeTextModelResolved = true;
    try {
      runtimeTextModel = runtimeTextModelLoader?.() ?? null;
    } catch {
      runtimeTextModel = null;
    }
  }
  return runtimeTextModel ?? (OWN_VOXEL_MODEL as OwnModel);
}

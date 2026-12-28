import { FORGE_3D_NAME } from "./modelBrand";

/**
 * The two local training targets.
 *
 * Forge 3D is the 3D modeler: one spatial U-Net trained on every 3D scene in the local corpus.
 * Forge V1.0 is the app's own local model, trained on lessons and finished chats. They train separate
 * models and never share a batch or a progress target.
 */
export const FORGE_CHAT_TARGET_NAME = "Forge V1.0";

export type TrainingTargets = {
  forge: boolean;
  chat: boolean;
};

export const DEFAULT_TRAINING_TARGETS: TrainingTargets = { forge: true, chat: true };

export function normalizeTrainingTargets(value: unknown): TrainingTargets {
  if (!value || typeof value !== "object") return { ...DEFAULT_TRAINING_TARGETS };
  const row = value as Record<string, unknown>;
  // Older settings stored { modeler, forge }, where modeler meant the library-based model.
  // Both old 3D data sets now belong to the single Forge 3D target, and chat starts on.
  if (row.chat === undefined && (row.modeler !== undefined || row.forge !== undefined)) {
    const legacy3d = row.modeler === true || row.forge === true;
    return legacy3d ? { forge: true, chat: true } : { ...DEFAULT_TRAINING_TARGETS };
  }
  const targets = {
    forge: row.forge === undefined ? DEFAULT_TRAINING_TARGETS.forge : row.forge === true,
    chat: row.chat === undefined ? DEFAULT_TRAINING_TARGETS.chat : row.chat === true,
  };
  // The master training switch is the off button. A target pair with both sides off would make
  // "training is on" mean nothing, so keep the last usable choice instead.
  if (!targets.forge && !targets.chat) return { ...DEFAULT_TRAINING_TARGETS };
  return targets;
}

/** The Python U-Net pass runs only for Forge 3D; Forge chat trains inside the app. */
export function trainingTargetArg(targets: TrainingTargets): string {
  return targets.forge ? "forge" : "";
}

export function trainingTargetLabel(targets: TrainingTargets): string {
  if (targets.forge && targets.chat) return `${FORGE_3D_NAME} + ${FORGE_CHAT_TARGET_NAME}`;
  return targets.chat ? `${FORGE_CHAT_TARGET_NAME} only` : `${FORGE_3D_NAME} only`;
}

import { FORGE_3D_NAME } from "./modelBrand";

/**
 * The two data sets the shared spatial U-Net learns from.
 *
 * The 3D modeler uses the general scene library. Forge 3D uses scene rows whose ids start with
 * `forge:` and come from Roblox places. Both switches feed one model; when both are on the
 * trainer balances batches 50/50 instead of letting the larger library drown out Roblox.
 */
export type TrainingTargets = {
  modeler: boolean;
  forge: boolean;
};

export type TrainingTargetShares = {
  modeler: number;
  forge: number;
};

export const DEFAULT_TRAINING_TARGETS: TrainingTargets = { modeler: true, forge: true };

export function normalizeTrainingTargets(value: unknown): TrainingTargets {
  if (!value || typeof value !== "object") return { ...DEFAULT_TRAINING_TARGETS };
  const row = value as Record<string, unknown>;
  const targets = {
    modeler: row.modeler === undefined ? DEFAULT_TRAINING_TARGETS.modeler : row.modeler === true,
    forge: row.forge === undefined ? DEFAULT_TRAINING_TARGETS.forge : row.forge === true,
  };
  // The master training switch is the off button. A target pair with both sides off would make
  // "training is on" mean nothing, so keep the last usable choice instead.
  if (!targets.modeler && !targets.forge) return { ...DEFAULT_TRAINING_TARGETS };
  return targets;
}

export function trainingTargetArg(targets: TrainingTargets): string {
  return [targets.modeler ? "modeler" : "", targets.forge ? "forge" : ""].filter(Boolean).join(",");
}

/** Equal batch duty when both are on; a single target owns the whole pass when the other is off. */
export function trainingTargetShares(targets: TrainingTargets): TrainingTargetShares {
  const active = Number(targets.modeler) + Number(targets.forge);
  if (active === 0) return { modeler: 0, forge: 0 };
  return {
    modeler: targets.modeler ? 100 / active : 0,
    forge: targets.forge ? 100 / active : 0,
  };
}

export function trainingTargetLabel(targets: TrainingTargets): string {
  if (targets.modeler && targets.forge) return `3D modeler + ${FORGE_3D_NAME} · 50/50`;
  return targets.forge ? `${FORGE_3D_NAME} only` : "3D modeler only";
}

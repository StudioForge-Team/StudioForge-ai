/**
 * One payload for the Forge Add-ons card, preload bridge and renderer.
 *
 * installed: a Forge 3D checkpoint file exists in the app's installed-model slot.
 * enabled: the owner wants Forge to be the active local model.
 * active: the model store is actually serving the installed Forge 3D checkpoint.
 */
export type ForgeStatus = {
  supported: boolean;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  folder: string;
  modelId: string;
  modelName: string;
  modelSteps: number;
  modelScenes: number;
  imageIou: number | null;
  textIou: number | null;
  corpusScenes: number;
  files: number;
  scenes: number;
  lastImportAt: string;
  lastSource: string;
  message: string;
};

export type ForgeChatSmartsPoint = {
  at: number;
  /** Measured local lookup score, 0–100. Not answer quality. */
  smarts: number;
  examples: number;
  chatLessons: number;
};

export type ForgeChatTrainingStatus = {
  folder: string;
  examples: number;
  /** Examples learned from finished chats on this PC. */
  chatLessons: number;
  /** When true, chat references come only from finished chats, not built-in patterns. */
  teacherOnly?: boolean;
  coding: number;
  planning: number;
  speech: number;
  building: number;
  /** Distinct local sources that contributed at least one example. */
  files: number;
  /** Files offered by the last import, before empty files were skipped. */
  selectedFiles: number;
  /** Files from the last import that had at least one usable example. */
  contributedFiles: number;
  trainedAt: string;
  lastSource: string;
  /** 0–100 local lookup score. */
  quality: number;
  /** SMARTS after each rebuild, oldest first. */
  smartsHistory: ForgeChatSmartsPoint[];
  /** Score from before the latest rebuild, used to warn about a regression. */
  previousQuality: number;
  /** Number of coverage prompts in the reference check. */
  checks: number;
  message: string;
};

export type ForgeResult = {
  ok: boolean;
  canceled?: boolean;
  message: string;
  status: ForgeStatus;
};

export type ForgeLifecycle = {
  installed: boolean;
  enabled: boolean;
  active: boolean;
};

/** The one rule that turns the saved intent and the model store into card state. */
export function forgeLifecycle(
  state: { installed?: boolean; enabled?: boolean },
  model: { hasInstalledCopy: boolean; selectionId: string },
  activeId: string,
): ForgeLifecycle {
  const installed = state.installed === true && model.hasInstalledCopy;
  // activeId is what the model store is serving. selectionId is only the remembered choice;
  // after a restart or a later model pick, the two can differ.
  const active = installed && activeId === "installed";
  return { installed, enabled: installed && state.enabled !== false, active };
}

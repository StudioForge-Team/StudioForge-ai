/**
 * One payload for the Forge 3D model card, preload bridge and renderer.
 *
 * installed: a Forge 3D checkpoint file exists in the app's installed-model slot.
 * enabled: the owner wants Forge 3D to be the active local 3D model.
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
  /** Lessons learned from finished chats on this PC. */
  examples: number;
  /** Lessons learned from finished chats on this PC. */
  chatLessons: number;
  /** When true, chat lessons come only from finished chats, not built-in patterns. */
  teacherOnly?: boolean;
  /** Separate model that refines finished chats into chat lessons. */
  teacherModel?: string;
  /** Best keyless AI uses a free online route; Local AI uses the on-PC engine. */
  teacherMode?: "best" | "local";
  /** True when the on-PC local engine server and model files are present. */
  teacherLocalReady?: boolean;
  /** False when the installed local engine reports no GPU offload device. */
  teacherLocalGpu?: boolean;
  /** Folder that holds llama-server and the Qwen model for Local AI. */
  teacherLocalFolder?: string;
  /** True while the teacher is refining a lesson. */
  teacherRunning?: boolean;
  /** Active Local AI engine limits, for example CPU threads or GPU layers. */
  teacherEngine?: string;
  /** Chat lessons refined by the teacher model. */
  teacherCurated?: number;
  /** Chat lessons waiting for their first teacher pass. */
  teacherPending?: number;
  /** Disk size of the compact chat-training folder in bytes. */
  storageBytes?: number;
  /** Short state of the teacher pass, for example waiting or route unavailable. */
  teacherStatus?: string;
  coding: number;
  planning: number;
  speech: number;
  building: number;
  trainedAt: string;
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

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

/** Live state of one in-app own-model training pass (training, then the gate check). */
export type ForgeOwnModelJob = {
  running: boolean;
  phase: "idle" | "training" | "checking" | "done" | "error";
  step: number;
  target: number;
  loss: number | null;
  rate: number;
  lessons: number;
  chatLessons: number;
  /** Chat lessons whose kind is speech. */
  chatSpeech: number;
  /** Chat lessons with a first-person thinking plan. */
  chatPlans: number;
  threads: number;
  startedAt: number;
  finishedAt: number;
  /** Gate result of the last finished pass: true passed, false rejected, null not checked. */
  passed: boolean | null;
  /** True when the last finished pass replaced the active checkpoint. */
  promoted: boolean | null;
  message: string;
};

/** One finished own-model pass, kept so the Trainer shows recent results after a restart. */
export type ForgeOwnModelPass = {
  /** When the pass finished, in milliseconds since the epoch. */
  at: number;
  steps: number;
  lessons: number;
  /** Lessons in that pass that came from the user's finished chats. */
  chatLessons: number;
  /** Speech lessons learned from the user's finished chats. */
  chatSpeech: number;
  /** Chat lessons with a thinking plan that Forge V1.0 learns to write before its answer. */
  chatPlans: number;
  loss: number | null;
  /** True when the pass passed the gate and replaced the active checkpoint. */
  passed: boolean;
};

/** Which own-model checkpoint answers Forge V1.0 chat, and how to train a new one. */
export type ForgeStudentModelStatus = {
  /** True when a checkpoint trained in the Trainer exists for this user. */
  trained: boolean;
  /** Active checkpoint path (user-trained first, bundled seed second), or "". */
  checkpoint: string;
  /** Size and modification time of the active checkpoint; changes after a new training pass. */
  checkpointStamp?: string;
  /** Writable folder where the Trainer saves the user's own checkpoint. */
  folder: string;
  /** True when the student server script and a checkpoint are ready. */
  available: boolean;
  /** Progress and result of the in-app own-model training job. */
  job?: ForgeOwnModelJob;
  /** Recent finished passes, newest first, read from training-state.json. */
  history?: ForgeOwnModelPass[];
};

/** Forge V1.0's own model status. Kept under both names for older callers. */
export type ForgeOwnModelStatus = ForgeStudentModelStatus;

/** Facts from the PyTorch verification of the active Forge V1.0 checkpoint. */
export type ForgeOwnModelInfo = {
  engine: string;
  architecture: string;
  framework: string;
  params: number;
  layers: number;
  heads: number;
  dim: number;
  hidden: number;
  context: number;
  vocab: number;
  planStage: boolean;
  initialization: string;
  baseModel: string | null;
  targetModel: string;
  method: string;
  trainedSteps: number;
  weightsSha256: string;
  forwardOk: boolean;
  inputDependent: boolean;
  generationOk: boolean;
  finiteWeights: boolean;
  nonzeroWeights: boolean;
  checkpoint: string;
};

export type ForgeOwnModelVerifyResult = {
  ok: boolean;
  message: string;
  info?: ForgeOwnModelInfo;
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

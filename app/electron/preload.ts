import { contextBridge, ipcRenderer } from "electron";
import type { ModelGenerationOptions } from "./modelGenerator";
import type { MeshBrief } from "./meshUnderstanding";
import type { MeshProfile } from "./meshProfile";
import type { UninstallInfo, UninstallResult } from "./uninstall";
import type { UninstallDataOptions } from "./uninstallPlan";
import type { SdxsStatus } from "./textureModelSDXS";
import type { ChatMode } from "./modes";
import type { ReasoningCapability } from "./modelList";
import type { ForgeChatTrainingStatus, ForgeOwnModelVerifyResult, ForgeResult, ForgeStatus, ForgeStudentModelStatus } from "./forgeTypes";

type SaveStatus = {
  configured: boolean;
  signedIn: boolean;
  /** The account owner's local theme entitlement; ordinary accounts always receive false. */
  owner: boolean;
  email: string;
  displayName: string;
  avatarUrl: string;
  lastSavedAt: number | null;
  autoSave: boolean;
  secureStorage: boolean;
};

export type AdminCommand =
  | { action: "show"; popup: "signin" | "contribution" | "update" }
  | { action: "set"; popup: "signin" | "contribution" | "update"; enabled: boolean };

/** Commands can arrive before React mounts; hold them until the window subscribes. */
const adminListeners = new Set<(command: AdminCommand) => void>();
const pendingAdminCommands: AdminCommand[] = [];
ipcRenderer.on("admin:command", (_event, command: AdminCommand) => {
  if (adminListeners.size === 0) {
    pendingAdminCommands.push(command);
    return;
  }
  for (const listener of adminListeners) listener(command);
});

const api = {
  admin: {
    onCommand: (fn: (command: AdminCommand) => void) => {
      adminListeners.add(fn);
      for (const command of pendingAdminCommands.splice(0)) fn(command);
      return () => {
        adminListeners.delete(fn);
      };
    },
  },
  trained: {
    status: () => ipcRenderer.invoke("model:status") as Promise<import("./modelStore").ModelStatus>,
    list: () => ipcRenderer.invoke("model:list") as Promise<import("./modelStore").ModelList>,
    select: (id: string) =>
      ipcRenderer.invoke("model:select", id) as Promise<{
        ok: boolean;
        message?: string;
        status: import("./modelStore").ModelStatus;
      }>,
    useAuto: () =>
      ipcRenderer.invoke("model:auto") as Promise<{
        ok: boolean;
        message?: string;
        status: import("./modelStore").ModelStatus;
      }>,
    onChange: (fn: (status: import("./modelStore").ModelStatus) => void) => {
      const handler = (_event: unknown, status: import("./modelStore").ModelStatus) => fn(status);
      ipcRenderer.on("model:changed", handler);
      return () => ipcRenderer.removeListener("model:changed", handler);
    },
    import: () =>
      ipcRenderer.invoke("model:import") as Promise<{
        ok: boolean;
        canceled?: boolean;
        message?: string;
        status: import("./modelStore").ModelStatus;
      }>,
    remove: () => ipcRenderer.invoke("model:remove") as Promise<{ ok: boolean; status: import("./modelStore").ModelStatus }>,
    reveal: () => ipcRenderer.invoke("model:reveal") as Promise<{ ok: boolean }>,
    styles: () => ipcRenderer.invoke("model:styles") as Promise<{ styles: Array<"smooth" | "block"> }>,
    importPath: (file: string) =>
      ipcRenderer.invoke("model:importPath", file) as Promise<{ ok: boolean; message?: string; status?: import("./modelStore").ModelStatus }>,
    revealImports: () =>
      ipcRenderer.invoke("model:revealImports") as Promise<{ ok: boolean; message?: string; path: string }>,
  },
  runs: {
    list: () => ipcRenderer.invoke("runs:list") as Promise<Array<{
      id: string;
      kind: "local" | "shared";
      label: string;
      displayName: string;
      provider: string;
      gpu: string;
      steps: number;
      smooth: number | null;
      block: number | null;
      scenes: number;
      rate: number;
      batch: number;
      samplesPerSec: number;
      updated: string;
      modelPath: string;
      modelMB: number;
      stale: boolean;
    }>>,
  },
  /** Account identity used by the leaderboards; the auth session itself stays in the main process. */
  account: {
    profile: () =>
      ipcRenderer.invoke("account:profile") as Promise<{
        ok: boolean;
        signedIn: boolean;
        email: string;
        name: string;
        avatar: string;
        message?: string;
      }>,
    saveProfile: (input: { name: string; avatar: string }) =>
      ipcRenderer.invoke("account:saveProfile", input) as Promise<{
        ok: boolean;
        signedIn: boolean;
        email: string;
        name: string;
        avatar: string;
        message?: string;
      }>,
  },
  leaderboard: {
    get: () => ipcRenderer.invoke("leaderboard:get") as Promise<{ entries: import("./leaderboard").LeaderboardEntry[] }>,
    donations: () => ipcRenderer.invoke("leaderboard:donations") as Promise<{ entries: import("./leaderboard").DonationEntry[] }>,
    saveDonation: (status: import("./leaderboard").DonationStatus) =>
      ipcRenderer.invoke("leaderboard:saveDonation", status) as Promise<{ ok: boolean; path: string; message?: string }>,
  },
  monitor: {
    state: () => ipcRenderer.invoke("monitor:state") as Promise<import("./trainerMonitor").MonitorState>,
    runs: () => ipcRenderer.invoke("monitor:runs") as Promise<import("./trainerMonitor").MonitorRunsState>,
    reveal: (which: "contribute" | "trainer") =>
      ipcRenderer.invoke("monitor:reveal", which) as Promise<{ ok: boolean; path: string; message?: string }>,
  },
  training: {
    status: () => ipcRenderer.invoke("training:status") as Promise<import("./trainingData").TrainingDataStatus>,
    import: () => ipcRenderer.invoke("training:import") as Promise<import("./trainingData").TrainingDataStatus>,
    grow: (count?: number) => ipcRenderer.invoke("training:grow", count) as Promise<import("./trainingData").TrainingDataStatus>,
    reveal: () => ipcRenderer.invoke("training:reveal") as Promise<{ ok: boolean; path: string; message?: string }>,
    onImported: (fn: (status: import("./trainingData").TrainingDataStatus) => void) => {
      const handler = (_event: unknown, status: import("./trainingData").TrainingDataStatus) => fn(status);
      ipcRenderer.on("training:dataImported", handler);
      return () => ipcRenderer.removeListener("training:dataImported", handler);
    },
  },
  contribute: {
    status: () =>
      ipcRenderer.invoke("contribute:status") as Promise<import("./contribute").ContributionStatus>,
    save: (input: Partial<import("./contribute").ContributionSettings>) =>
      ipcRenderer.invoke("contribute:save", input) as Promise<import("./contribute").ContributionStatus>,
    focus: (prompt: string) =>
      ipcRenderer.invoke("contribute:focus", prompt) as Promise<import("./contribute").ContributionStatus>,
    stop: () => ipcRenderer.invoke("contribute:stop") as Promise<import("./contribute").ContributionStatus>,
  },
  settings: {
    get: () => ipcRenderer.invoke("settings:get"),
    save: (input: { baseUrl: string; model: string; thinking?: string; ultracode?: boolean; ultracodeMinutes?: number }) => ipcRenderer.invoke("settings:save", input),
    setDisplayName: (input: { displayName: string }) =>
      ipcRenderer.invoke("settings:setDisplayName", input) as Promise<{ ok: boolean; displayName: string; message?: string }>,
    setGuard: (input: { askBeforeEdits: boolean }) =>
      ipcRenderer.invoke("settings:setGuard", input) as Promise<{ ok: boolean; askBeforeEdits: boolean }>,
    setAiMeshTool: (input: { allowAiMeshTool: boolean }) =>
      ipcRenderer.invoke("settings:setAiMeshTool", input) as Promise<{ ok: boolean; allowAiMeshTool: boolean }>,
    setTips: (input: { showTips: boolean }) =>
      ipcRenderer.invoke("settings:setTips", input) as Promise<{ ok: boolean; showTips: boolean }>,
    setPopup: (input: { name: "signin" | "contribution" | "update"; enabled: boolean }) =>
      ipcRenderer.invoke("settings:setPopup", input) as Promise<{
        ok: boolean;
        name?: string;
        enabled?: boolean;
        message?: string;
      }>,
    select: (input: {
      providerId: string;
      baseUrl: string;
      model: string;
      name?: string;
      reasoning?: ReasoningCapability;
      vision?: boolean;
      /** The provider's published input window for this model, in tokens. */
      context?: number;
    }) => ipcRenderer.invoke("settings:select", input),
  },
  /** "Save your progress": emailed sign-in code or password account, plus per-chat cloud sync. */
  save: {
    status: () => ipcRenderer.invoke("save:status") as Promise<SaveStatus>,
    signUp: (email: string, password: string) =>
      ipcRenderer.invoke("save:signUp", { email, password }) as Promise<{ ok: boolean; message?: string } & SaveStatus>,
    signIn: (email: string, password: string) =>
      ipcRenderer.invoke("save:signIn", { email, password }) as Promise<{ ok: boolean; message?: string } & SaveStatus>,
    sendEmailCode: (email: string) =>
      ipcRenderer.invoke("save:sendEmailCode", { email }) as Promise<{ ok: boolean; message?: string }>,
    verifyEmailCode: (email: string, code: string) =>
      ipcRenderer.invoke("save:verifyEmailCode", { email, code }) as Promise<{ ok: boolean; message?: string } & SaveStatus>,
    signOut: () => ipcRenderer.invoke("save:signOut") as Promise<{ ok: boolean } & SaveStatus>,
    probe: () => ipcRenderer.invoke("save:probe") as Promise<{
      ok: boolean;
      found?: boolean;
      updatedAt?: number | null;
      message?: string;
    }>,
    pull: (chats?: Array<{ id: string; updatedAt: number }>) => ipcRenderer.invoke("save:pull", { chats }) as Promise<{
      ok: boolean;
      code?: "error";
      message?: string;
      payload?: import("./saveData").CloudPayload | null;
    }>,
    push: (input: { chats: unknown; themes?: unknown; shell?: unknown; deletedChats?: unknown; pinnedChats?: unknown }) =>
      ipcRenderer.invoke("save:push", input) as Promise<{
        ok: boolean;
        code?: "error";
        message?: string;
        payload?: import("./saveData").CloudPayload;
        merged?: boolean;
        savedAt?: number;
        lastSavedAt?: number | null;
      }>,
    setAutoSave: (enabled: boolean) =>
      ipcRenderer.invoke("save:setAutoSave", enabled) as Promise<{ ok: boolean; autoSave: boolean }>,
    deleteCloud: () => ipcRenderer.invoke("save:deleteCloud") as Promise<{ ok: boolean; message?: string }>,
    exportSave: () => ipcRenderer.invoke("save:export") as Promise<{ ok: boolean; canceled?: boolean; path?: string; message?: string }>,
    restoreSettings: () => ipcRenderer.invoke("save:restoreSettings") as Promise<{ ok: boolean; message?: string }>,
  },
  uninstall: {
    info: () => ipcRenderer.invoke("uninstall:info") as Promise<UninstallInfo>,
    run: (options: UninstallDataOptions) =>
      ipcRenderer.invoke("uninstall:run", options) as Promise<UninstallResult>,
  },
  updates: {
    status: () => ipcRenderer.invoke("updates:status") as Promise<import("./updateState").UpdateStatus>,
    check: () => ipcRenderer.invoke("updates:check") as Promise<import("./updateState").UpdateStatus>,
    install: () =>
      ipcRenderer.invoke("updates:install") as Promise<{ ok: boolean; message?: string }>,
    log: () =>
      ipcRenderer.invoke("updates:log") as Promise<{ path: string; lines: string[] }>,
    onStatus: (fn: (status: import("./updateState").UpdateStatus) => void) => {
      const handler = (_event: unknown, status: import("./updateState").UpdateStatus) => fn(status);
      ipcRenderer.on("updates:status", handler);
      return () => ipcRenderer.removeListener("updates:status", handler);
    },
  },
  skills: {
    list: () =>
      ipcRenderer.invoke("skills:list") as Promise<{
        studio: Array<{ name: string; summary: string; short: string }>;
        training: Array<{ name: string; summary: string; short: string; enabled: boolean; chars: number }>;
        custom: Array<{ id: string; name: string; description: string; body: string; enabled: boolean }>;
        limits: { bodyMax: number; descriptionMax: number };
      }>,
    save: (input: { id?: string; name: string; description: string; body: string; enabled: boolean }) =>
      ipcRenderer.invoke("skills:save", input) as Promise<{ ok: boolean; message: string; skill?: { id: string } }>,
    delete: (id: string) => ipcRenderer.invoke("skills:delete", id),
    readStudio: (name: string) =>
      ipcRenderer.invoke("skills:readStudio", name) as Promise<{ ok: boolean; message?: string; text?: string }>,
    readTraining: (name: string) =>
      ipcRenderer.invoke("skills:readTraining", name) as Promise<{ ok: boolean; message?: string; text?: string }>,
    setTraining: (name: string, enabled: boolean) =>
      ipcRenderer.invoke("skills:setTraining", { name, enabled }) as Promise<{ ok: boolean; message: string }>,
  },

  files: {
    pickImage: () => ipcRenderer.invoke("files:pickImage") as Promise<{ name: string; dataUrl: string } | null>,
  },
  clipboard: {
    write: (text: string) => ipcRenderer.invoke("clipboard:write", text) as Promise<boolean>,
  },
  sound: {
    open: (file: string) => ipcRenderer.invoke("sound:open", file) as Promise<{ ok: boolean; message?: string }>,
    reveal: (file: string) => ipcRenderer.invoke("sound:reveal", file) as Promise<{ ok: boolean; message?: string }>,
    read: (file: string) => ipcRenderer.invoke("sound:read", file) as Promise<{ ok: boolean; message?: string; dataUrl?: string }>,
  },
  image: {
    open: (file: string) => ipcRenderer.invoke("image:open", file) as Promise<{ ok: boolean; message?: string }>,
    reveal: (file: string) => ipcRenderer.invoke("image:reveal", file) as Promise<{ ok: boolean; message?: string }>,
    preview: (file: string) => ipcRenderer.invoke("image:preview", file) as Promise<{ ok: boolean; message?: string; dataUrl?: string }>,
  },
  provider: {
    test: (input?: { providerId?: string; baseUrl?: string; model?: string }) =>
      ipcRenderer.invoke("provider:test", input) as Promise<{ ok: boolean; message: string; code?: string; retrySeconds?: number }>,
    models: (input: { baseUrl: string; providerId: string }) =>
      ipcRenderer.invoke("provider:models", input) as Promise<{
        ok: boolean;
        message: string;
        code?: string;
        models?: Array<{
          id: string;
          name?: string;
          streaming: boolean;
          toolCalls: boolean;
          free: boolean;
          reasoning?: ReasoningCapability;
        }>;
      }>,
  },
  chat: {
    send: (messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>, requestId: string, mode?: ChatMode) =>
      ipcRenderer.invoke("chat:send", messages, requestId, mode),
    stop: (requestId: string) => ipcRenderer.invoke("chat:stop", requestId),
    approve: (approvalId: string, approved: boolean) => ipcRenderer.invoke("chat:approve", approvalId, approved) as Promise<{ ok: boolean }>,
    answer: (questionId: string, answer: string) => ipcRenderer.invoke("chat:answer", questionId, answer) as Promise<{ ok: boolean }>,
    onEvent: (fn: (e: unknown) => void) => {
      const h = (_: unknown, e: unknown) => fn(e);
      ipcRenderer.on("chat:event", h);
      return () => {
        ipcRenderer.removeListener("chat:event", h);
      };
    },
  },
  mesh: {
    status: () =>
      ipcRenderer.invoke("mesh:status") as Promise<{ engine: "local"; localSculptor: boolean }>,
    capabilities: () => ipcRenderer.invoke("mesh:capabilities") as Promise<MeshProfile>,
    setEngine: (engine: "local") =>
      ipcRenderer.invoke("mesh:setEngine", engine) as Promise<{ ok: boolean; message?: string }>,
    reveal: (file: string) => ipcRenderer.invoke("mesh:reveal", file) as Promise<{ ok: boolean; message?: string }>,
    generate: (input: { prompt: string; detail: "Balanced" | "Game-ready" | "Detailed"; engine: "local" }) =>
      ipcRenderer.invoke("mesh:generate", input) as Promise<{
        ok: boolean;
        message?: string;
        path?: string;
        scriptPath?: string;
        engine?: "studioforge" | "local";
        bytes?: number;
        parts?: number;
        triangles?: number;
        family?: string;
        warnings?: string[];
        /** Base64 GLB for the in-app viewport, when the file is small enough to decode. */
        preview?: string;
        /** Bounding size in studs, for models the local builder placed for us. */
        size?: { x: number; y: number; z: number };
      }>,
    build: (input: { prompt: string; detail: "Balanced" | "Game-ready" | "Detailed"; engine?: "local" | "offline"; style?: "smooth" | "block"; referenceImage?: { name: string; dataUrl: string }; referenceImages?: Array<{ name: string; dataUrl: string; view?: "front" | "right" | "back" | "left" }>; texture?: boolean; skipReference?: boolean; textureSettings?: { resolution?: number; quality?: "standard" | "high" | "ultra"; materialDetail?: number; roughness?: number; realism?: number; variation?: number } }) =>
      ipcRenderer.invoke("mesh:build", input) as Promise<{
        ok: boolean;
        canceled?: boolean;
        message?: string;
        id?: string;
        engine?: "local" | "offline";
        model?: string;
        reference?: { title: string; extract: string; description?: string; url?: string; source: string } | null;
        brief?: MeshBrief | null;
        preview?: string;
        path?: string;
        scriptPath?: string;
        bytes?: number;
        parts?: number;
        painted?: boolean;
        textured?: boolean;
        textureQa?: { ok: boolean; triangles: number; uvTriangles: number; charts: number; maxStretch: number; overlapRatio?: number; views?: Array<{ name: string; triangles: number; uvArea: number }>; issues: string[] };
        visualQa?: { score: number; rounds: number; issues: Array<{ kind: string; view: string; severity: string; detail: string }>; fixed: string[] };
        /** Base64 PNG UV coverage diagnostic for the result panel. */
        textureDiagnostic?: string;
        /** Base64 PNG of the baked albedo embedded in the result GLB. */
        texturePreview?: string;
        triangles?: number;
        vertices?: number;
        faces?: number;
        quads?: number;
        family?: string;
        subject?: string;
        category?: string;
        insertAs?: "tool" | "accessory" | "model";
        palette?: string;
        materials?: Array<{ material: string; parts: number }>;
        notes?: string[];
        attachments?: string[];
        size?: { x: number; y: number; z: number };
        warnings?: string[];
      }>,
    /** Rebuilds the held model with rig-ready anatomy and replaces the previewed GLB in place. */
    humanoid: (input: { id: string; texture?: boolean; textureSettings?: { resolution?: number; quality?: "standard" | "high" | "ultra"; materialDetail?: number; roughness?: number; realism?: number; variation?: number } }) =>
      ipcRenderer.invoke("mesh:humanoid", input) as Promise<{
        ok: boolean;
        message?: string;
        id?: string;
        engine?: "offline";
        model?: string;
        preview?: string;
        bytes?: number;
        parts?: number;
        triangles?: number;
        vertices?: number;
        quads?: number;
        family?: string;
        textured?: boolean;
        subject?: string;
        category?: string;
        insertAs?: "tool" | "accessory" | "model";
        size?: { x: number; y: number; z: number };
        notes?: string[];
      }>,
    /** Stops the StudioForge build and prevents a fallback build after the user cancels. */
    cancel: () => ipcRenderer.invoke("mesh:cancel") as Promise<{ ok: boolean; canceled: boolean; message: string }>,
    retexture: (input: {
      id: string;
      prompt: string;
      size?: number;
      style?: {
        pattern?: string;
        colors?: Array<[number, number, number]>;
        roughness?: number;
        metallic?: number;
        relief?: number;
      };
    }) =>
      ipcRenderer.invoke("mesh:retexture", input) as Promise<{
        ok: boolean;
        message?: string;
        id?: string;
        preview?: string;
        bytes?: number;
        triangles?: number;
        method?: string;
      }>,
    texturePreview: (input: {
      id: string;
      prompt: string;
      size?: number;
    }) =>
      ipcRenderer.invoke("mesh:texturePreview", input) as Promise<{
        ok: boolean;
        message?: string;
        id?: string;
        preview?: string;
        bytes?: number;
        method?: string;
      }>,
    edit: (input: { id: string; change: string }) =>
      ipcRenderer.invoke("mesh:edit", input) as Promise<{
        ok: boolean;
        message?: string;
        id?: string;
        preview?: string;
        bytes?: number;
        triangles?: number;
        size?: { x: number; y: number; z: number };
        applied?: string[];
      }>,
    replaceGlb: (input: { id: string; glb: string }) =>
      ipcRenderer.invoke("mesh:replaceGlb", input) as Promise<{
        ok: boolean;
        message?: string;
        id?: string;
        preview?: string;
        bytes?: number;
        triangles?: number;
      }>,
    textureStyle: (prompt: string) =>
      ipcRenderer.invoke("mesh:textureStyle", { prompt }) as Promise<{
        ok: boolean;
        message?: string;
        style?: {
          label: string;
          pattern: string;
          colors: Array<[number, number, number]>;
          roughness: number;
          metallic: number;
          relief: number;
        };
      }>,
    insert: (input: { id: string }) =>
      ipcRenderer.invoke("mesh:insert", input) as Promise<{
        ok: boolean;
        message?: string;
        family?: string;
        parts?: number;
        triangles?: number;
        quads?: number;
        vertices?: number;
        faces?: number;
        size?: { x: number; y: number; z: number };
        subject?: string;
        category?: string;
        insertAs?: "tool" | "accessory" | "model";
        material?: string;
        needsMeshApi?: boolean;
      }>,
    save: (id: string, format?: "glb" | "obj" | "fbx") =>
      ipcRenderer.invoke("mesh:save", { id, format }) as Promise<{ ok: boolean; message?: string; canceled?: boolean; path?: string; bytes?: number; sidecars?: string[] }>,
    teach: (input: { id: string; verdict: "approved" | "corrected"; notes?: string }) =>
      ipcRenderer.invoke("mesh:teach", input) as Promise<{ ok: boolean; message: string; count?: number }>,
    onProgress: (fn: (p: { stage: string; progress: number; message: string }) => void) => {
      const h = (_: unknown, p: { stage: string; progress: number; message: string }) => fn(p);
      ipcRenderer.on("mesh:progress", h);
      return () => {
        ipcRenderer.removeListener("mesh:progress", h);
      };
    },
  },
  model: {
    preview: (input: ModelGenerationOptions) =>
      ipcRenderer.invoke("model:preview", input) as Promise<{
        ok: boolean;
        message?: string;
        category?: string;
        partCount?: number;
        preview?: string;
        triangles?: number;
        bytes?: number;
        warnings?: string[];
      }>,
    build: (input: ModelGenerationOptions) =>
      ipcRenderer.invoke("model:build", input) as Promise<{
        ok: boolean;
        message?: string;
        category?: string;
        partCount?: number;
      }>,
  },
  forge: {
    status: () => ipcRenderer.invoke("forge:status") as Promise<ForgeStatus>,
    pick: () =>
      ipcRenderer.invoke("forge:pick") as Promise<{
        ok: boolean;
        canceled?: boolean;
        message: string;
        status: ForgeStatus;
      }>,
    use: () => ipcRenderer.invoke("forge:use") as Promise<ForgeResult>,
    install: (file?: string) => ipcRenderer.invoke("forge:install", file) as Promise<ForgeResult>,
    disable: () => ipcRenderer.invoke("forge:disable") as Promise<ForgeResult>,
    remove: () => ipcRenderer.invoke("forge:remove") as Promise<ForgeResult>,
    reveal: () => ipcRenderer.invoke("forge:reveal") as Promise<{ ok: boolean; message?: string }>,
    chatStatus: () => ipcRenderer.invoke("forge:chatStatus") as Promise<ForgeChatTrainingStatus>,
    setChatTeacherOnly: (enabled: boolean) =>
      ipcRenderer.invoke("forge:setChatTeacherOnly", enabled) as Promise<ForgeChatTrainingStatus>,
    setChatTeacherMode: (mode: "best" | "local") =>
      ipcRenderer.invoke("forge:setChatTeacherMode", mode) as Promise<ForgeChatTrainingStatus>,
    retryChatTeacher: () =>
      ipcRenderer.invoke("forge:retryChatTeacher") as Promise<ForgeChatTrainingStatus>,
    openLocalEngineFolder: () =>
      ipcRenderer.invoke("forge:openLocalEngineFolder") as Promise<{ ok: boolean; path: string; message?: string }>,
    ownModelStatus: () =>
      ipcRenderer.invoke("forge:ownModelStatus") as Promise<ForgeStudentModelStatus>,
    openOwnModelFolder: () =>
      ipcRenderer.invoke("forge:openOwnModelFolder") as Promise<{ ok: boolean; path: string; message?: string }>,
    trainOwnModel: () =>
      ipcRenderer.invoke("forge:trainOwnModel") as Promise<{ ok: boolean; message: string }>,
    verifyOwnModel: () =>
      ipcRenderer.invoke("forge:verifyOwnModel") as Promise<ForgeOwnModelVerifyResult>,
    cancelOwnModelTraining: () =>
      ipcRenderer.invoke("forge:cancelOwnModelTraining") as Promise<ForgeStudentModelStatus>,
    // Legacy names stay on the bridge so older callers keep working.
    studentStatus: () =>
      ipcRenderer.invoke("forge:studentStatus") as Promise<ForgeStudentModelStatus>,
    openStudentFolder: () =>
      ipcRenderer.invoke("forge:openStudentFolder") as Promise<{ ok: boolean; path: string; message?: string }>,
    trainStudent: () =>
      ipcRenderer.invoke("forge:trainStudent") as Promise<{ ok: boolean; message: string }>,
    retrainChat: () =>
      ipcRenderer.invoke("forge:retrainChat") as Promise<{
        ok: boolean;
        message: string;
        status: ForgeChatTrainingStatus;
      }>,
    learnChats: (turns: Array<{ user: string; assistant: string }>) =>
      ipcRenderer.invoke("forge:learnChats", turns) as Promise<ForgeChatTrainingStatus>,
    onChatChange: (fn: (status: ForgeChatTrainingStatus) => void) => {
      const handler = (_event: unknown, status: ForgeChatTrainingStatus) => fn(status);
      ipcRenderer.on("forge:chatChanged", handler);
      return () => ipcRenderer.removeListener("forge:chatChanged", handler);
    },
    onChange: (fn: (status: ForgeStatus) => void) => {
      const handler = (_event: unknown, status: ForgeStatus) => fn(status);
      ipcRenderer.on("forge:changed", handler);
      return () => ipcRenderer.removeListener("forge:changed", handler);
    },
  },
  localReference: {
    status: () => ipcRenderer.invoke("reference:status") as Promise<SdxsStatus>,
    download: () =>
      ipcRenderer.invoke("reference:download") as Promise<{ ok: boolean; message?: string; status: SdxsStatus }>,
    cancel: () =>
      ipcRenderer.invoke("reference:cancel") as Promise<{ ok: boolean; status: SdxsStatus }>,
    remove: () =>
      ipcRenderer.invoke("reference:remove") as Promise<{ ok: boolean; message?: string; status: SdxsStatus }>,
    reveal: () => ipcRenderer.invoke("reference:reveal") as Promise<{ ok: boolean; message?: string }>,
    onProgress: (fn: (p: { stage: string; percent: number; message: string; received?: number; total?: number }) => void) => {
      const h = (_: unknown, p: { stage: string; percent: number; message: string; received?: number; total?: number }) => fn(p);
      ipcRenderer.on("reference:progress", h);
      return () => {
        ipcRenderer.removeListener("reference:progress", h);
      };
    },
  },
  studio: {
    connect: () => ipcRenderer.invoke("studio:connect"),
    disconnect: () => ipcRenderer.invoke("studio:disconnect"),
    state: () => ipcRenderer.invoke("studio:state"),
    tools: () =>
      ipcRenderer.invoke("studio:tools") as Promise<{ tools: Array<{ name: string; description: string }>; total: number }>,
    setActive: (id: string) => ipcRenderer.invoke("studio:setActive", id),
    devices: () =>
      ipcRenderer.invoke("studio:devices") as Promise<
        Array<{ id: string; label: string; form: string; width: number; height: number; core: boolean }>
      >,
    diagnose: () => ipcRenderer.invoke("studio:diagnose"),
    openStudio: () => ipcRenderer.invoke("studio:openStudio") as Promise<{ ok: boolean; message: string }>,
    refresh: () => ipcRenderer.invoke("studio:refresh") as Promise<{ ok: boolean; message: string }>,
    onState: (fn: (s: unknown) => void) => {
      const h = (_: unknown, s: unknown) => fn(s);
      ipcRenderer.on("studio:state-changed", h);
      return () => {
        ipcRenderer.removeListener("studio:state-changed", h);
      };
    },
  },
  train: {
    status: () => ipcRenderer.invoke("train:status") as Promise<{
      running: boolean;
      profile: { cores: number; ramGb: number; batch: number; label: string; note: string };
      weights: { file: string; iou: number; epochs: number } | null;
      candidates: string[];
      output: string;
      texture: {
        trained: boolean;
        bundled: boolean;
        file: string;
        version: number;
        metrics: { trainMae: number; heldOutMae: number; baselineMae: number };
        samples: number;
        trainedAt: string;
      };
      textureOutput: string;
    }>,
    start: (samples: number, epochs: number) =>
      ipcRenderer.invoke("train:start", { samples, epochs }) as Promise<{ ok: boolean; message?: string; samples?: number; epochs?: number; texture?: boolean }>,
    cancel: () => ipcRenderer.invoke("train:cancel") as Promise<{ ok: boolean }>,
    onProgress: (handler: (event: Record<string, unknown>) => void) => {
      const listener = (_event: unknown, data: unknown): void => handler(data as Record<string, unknown>);
      ipcRenderer.on("train:progress", listener);
      return () => {
        ipcRenderer.removeListener("train:progress", listener);
      };
    },
  },
};

// The bridge is a fixed capability surface; do not let page code replace or extend it.
Object.freeze(api);
contextBridge.exposeInMainWorld("sf", api);

export type SfApi = typeof api;

import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./redesign.css";
import "./update-flow.css";
import "./popup-polish.css";
import "./motion.css";
import "./theme-premium.css";
import "./sponsor.css";
import "./community.css";
import "./account.css";
import "./theme-sponsor.css";
import "./theme-leaderboard.css";
import "./theme-signature.css";
import "./theme-streak.css";
import "./streak.css";
import "./chat-mission.css";
import "./polish.css";
import { FORGE_CHAT_BASE_URL, FORGE_CHAT_MODEL, FORGE_CHAT_NAME, FORGE_CHAT_PROVIDER, FORGE_CHAT_REASONING, FORGE_CHAT_REQUEST_CONTEXT } from "./chat/forgeChatModel";

const params = new URLSearchParams(location.search);
const state = params.get("state") ?? "story";
const flow = params.get("flow") ?? "";
const keep = params.get("keep") === "1";
const theme = params.get("theme") === "light" ? "light" : "dark";
const themeId = params.get("themeId") ?? "studioforge-default";
const signedIn = params.get("signedIn") === "1";
const demoBoard = params.get("board") ?? "";
const image = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ff8a4c"/><stop offset="1" stop-color="#ff2e6e"/></linearGradient></defs><rect width="640" height="400" fill="#0b1020"/><path d="M0 310 C90 210 150 360 240 260 S390 210 640 290 V400 H0Z" fill="url(#g)" opacity=".9"/><circle cx="480" cy="110" r="54" fill="#ffcf70" opacity=".9"/><text x="32" y="70" fill="#f8fbff" font-family="system-ui" font-size="28" font-weight="700">Lava Cavern</text><text x="32" y="104" fill="#aab8d8" font-family="system-ui" font-size="15">harness reference frame</text></svg>`,
)}`;

const isModelFlow = state === "flow" && (flow === "models" || flow === "forge" || flow === "ultracode");
const isUltracodeFlow = state === "flow" && flow === "ultracode";
const isStudioFlow = state === "flow" && flow === "studio";
const settings = {
  baseUrl: isModelFlow ? FORGE_CHAT_BASE_URL : "https://openrouter.ai/api/v1",
  model: isModelFlow ? FORGE_CHAT_MODEL : "anthropic/claude-sonnet-4",
  modelName: isModelFlow ? FORGE_CHAT_NAME : "Claude Sonnet 4",
  providerId: isModelFlow ? FORGE_CHAT_PROVIDER : "openrouter",
  thinking: isUltracodeFlow ? "ultra" : isModelFlow ? "max" : "high",
  ultracode: isUltracodeFlow,
  ultracodeMinutes: isUltracodeFlow ? 45 : 30,
  modelContext: isModelFlow ? FORGE_CHAT_REQUEST_CONTEXT : 1_048_576,
  modelReasoning: isModelFlow
    ? FORGE_CHAT_REASONING
    : { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "provider" as const },
  imageInput: true,
  allowAiMeshTool: true,
  aiMeshToolAvailable: true,
  showTips: false,
  showContributionPrompt: false,
};

const tools = [
  ["read_script", "Read script", "Read ServerScriptService.CaveController", "ok", "42 lines · found the lava damage loop and its debounce guard"],
  ["search_files", "Search place", "Searched for Touched handlers", "ok", "8 matches across 3 scripts; CaveController owns the only server-side damage path"],
  ["studio_snapshot", "Capture viewport", "Captured the cavern from the player spawn", "ok", "viewport 1440×900 · Studio device frame · lighting pass visible"],
  ["write_script", "Edit script", "Updated CaveController", "ok", "Added a per-humanoid cooldown, guarded the touch handler, and cleared stale debounce entries"],
  ["run_script", "Re-run check", "Ran the cave damage test", "ok", "5/5 assertions passed · cooldown 0.85s · no duplicate damage events"],
  ["read_console", "Read console", "Checked Studio output after the fix", "ok", "0 errors · 0 warnings · CaveController ready"],
].map(([name, label, detail, status, extra], index) => ({
  id: `tool-${index}`,
  name,
  label,
  status,
  detail: extra ? `${detail} · ${extra}` : detail,
  startedAt: Date.now() - (18 - index) * 9_000,
  endedAt: Date.now() - (17 - index) * 9_000,
  ...(name === "studio_snapshot" ? { image } : {}),
}));

const story = [
  {
    role: "user",
    content: "The lava cave kills players twice and sometimes not at all. Trace the damage loop and fix the cause, then show me the place after the change.",
    image: { name: "cavern-reference.png", dataUrl: image },
    startedAt: Date.now() - 300_000,
    endedAt: Date.now() - 290_000,
  },
  {
    role: "assistant",
    content:
      "I found the double-hit in `CaveController`. The touch handler grants a cooldown before the damage call, but the stale entry is keyed by the character instead of the humanoid, so respawning reuses the old window. I moved the key to the humanoid, cleared entries on death, and added a server-side debounce. The re-run passed all five checks.",
    reasoning: "The console showed two damage events in the same frame. I need to inspect the touch handler before changing anything.",
    tools,
    usage: { prompt_tokens: 1842, completion_tokens: 622, total_tokens: 2464 },
    startedAt: Date.now() - 289_000,
    endedAt: Date.now() - 262_000,
  },
  {
    role: "user",
    content: "Good. Now make the warning sign readable from the spawn point and keep the neon glow subtle.",
    startedAt: Date.now() - 260_000,
    endedAt: Date.now() - 252_000,
  },
  {
    role: "assistant",
    content:
      "The sign now uses a warmer warning palette with a thin emissive rim. I kept the glow below the bloom threshold so it reads at spawn without washing out the cave. The viewport capture is from the player camera at default FOV.",
    reasoning: "The sign was competing with the lava bloom. I reduced the emissive intensity and increased the text contrast.",
    tools: [
      {
        id: "tool-sign",
        name: "write_script",
        label: "Edit sign",
        status: "ok",
        detail: "Updated WarningSign.SurfaceGui.TextLabel · 22px → 28px · contrast 7.1:1",
        startedAt: Date.now() - 240_000,
        endedAt: Date.now() - 237_000,
      },
      {
        id: "tool-shot",
        name: "studio_snapshot",
        label: "Capture viewport",
        status: "ok",
        detail: "Captured from player spawn · neon rim visible, no bloom clipping",
        image,
        startedAt: Date.now() - 236_000,
        endedAt: Date.now() - 234_000,
      },
    ],
    usage: { prompt_tokens: 2604, completion_tokens: 438, total_tokens: 3042 },
    startedAt: Date.now() - 251_000,
    endedAt: Date.now() - 224_000,
  },
  {
    role: "user",
    content: "Run the device pass on the cave UI and make sure the warning panel fits a phone.",
    startedAt: Date.now() - 220_000,
    endedAt: Date.now() - 214_000,
  },
  {
    role: "assistant",
    content:
      "Phone and laptop layouts are clean. The panel now wraps the description under the title below 520px, and the dismiss target stays at 44px. I re-audited the smallest phone and the laptop size after the change.",
    tools: [
      {
        id: "tool-device",
        name: "run_device_pass",
        label: "Device pass",
        status: "ok",
        detail: "Phone 390×844 · tablet 820×1180 · laptop 1366×768 · no overflow",
        startedAt: Date.now() - 210_000,
        endedAt: Date.now() - 198_000,
      },
    ],
    usage: { prompt_tokens: 3102, completion_tokens: 304, total_tokens: 3406 },
    startedAt: Date.now() - 213_000,
    endedAt: Date.now() - 190_000,
  },
];

const storyChat = { id: "harness-story", title: "Fix the lava cave ambience", updatedAt: Date.now() - 190_000, messages: story };
const secondChat = {
  id: "harness-second",
  title: "Second mission",
  updatedAt: Date.now() - 120_000,
  messages: [
    { role: "user", content: "Second mission", startedAt: Date.now() - 120_000, endedAt: Date.now() - 118_000 },
    { role: "assistant", content: "This is the second conversation. It must stay separate when switching.", startedAt: Date.now() - 117_000, endedAt: Date.now() - 110_000 },
  ],
};
const chats = flow === "switch"
  ? [storyChat, secondChat]
  : state === "empty" || state === "flow"
    ? []
    : [storyChat];

try {
  if (!keep) {
    localStorage.setItem("sf.chats.v1", JSON.stringify(chats));
    if (state === "empty" || state === "flow") localStorage.removeItem("sf.activeChat.v1");
    else localStorage.setItem("sf.activeChat.v1", storyChat.id);
  }
  localStorage.setItem("sf.shell.v1", JSON.stringify({
    sidebarW: 240,
    showSidebar: true,
    theme,
    themeId,
  }));
  localStorage.setItem("sf.themes.owned.v2", JSON.stringify([
    "studioforge-default",
    "studioforge-og",
    "studioforge-classic",
    "studioforge-classic-gold",
  ]));
  localStorage.setItem("sf.contributionPrompt.v1", String(Date.now()));
  localStorage.setItem("sf.sponsor.prompt.v1", String(Date.now()));
  sessionStorage.setItem("sf.skipOnboarding", "1");
} catch {
  // The harness still renders if storage is unavailable.
}

const connectedStudio = {
  status: "connected",
  instances: [{ id: "harness-place", name: "Lava Cavern" }],
  activeId: "harness-place",
  checkedAt: Date.now() - 8_000,
};

type MockStudioState = {
  status: string;
  stage?: string;
  step?: string;
  instances?: Array<{ id: string; name: string; placeId?: string }>;
  activeId?: string | null;
  checkedAt?: number;
};
type MockStudioWindow = { id: string; name: string; placeId?: string };

// Scripted Studio bridge for the `studio` flow: starts idle, waits after Connect (like the real
// bridge while Studio's plugin has not attached), then reports two windows so the panel's window
// chooser and the HUD/sidebar/composer entry points can be driven end to end.
const studioMock = (() => {
  const listeners = new Set<(s: unknown) => void>();
  const windows: MockStudioWindow[] = [
    { id: "harness-place", name: "Lava Cavern", placeId: "7421906351" },
    { id: "harness-place-2", name: "Obby Prototype", placeId: "7421906999" },
  ];
  const tools = [
    { name: "execute_luau", description: "Run Luau in a datamodel" },
    { name: "multi_edit", description: "Apply edits to one script" },
    { name: "script_read", description: "Read a script" },
    { name: "get_console_output", description: "Read Studio output" },
    { name: "get_studio_state", description: "Read the Studio state" },
    { name: "screen_capture", description: "Capture the viewport" },
  ];
  let state: MockStudioState = { status: "idle" };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const emit = (next: MockStudioState): MockStudioState => {
    state = { ...next, checkedAt: Date.now() };
    for (const fn of listeners) fn(state);
    return state;
  };
  const waiting = () => state.status === "connecting" && state.stage === "wait";
  return {
    tools,
    listeners,
    getState: () => state,
    windows,
    connect: async () => {
      if (timer) clearTimeout(timer);
      emit({ status: "connecting", stage: "check", step: "Checking Roblox Studio installation" });
      emit({ status: "connecting", stage: "bridge", step: "Starting the Studio MCP bridge" });
      emit({ status: "connecting", stage: "wait", step: "Waiting for Roblox Studio — open your place, then it connects on its own" });
      timer = setTimeout(() => {
        timer = null;
        emit({ status: "connected", instances: windows, activeId: windows[0].id });
      }, 4000);
      return state;
    },
    disconnect: async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      return emit({ status: "idle" });
    },
    setActive: (id: string) => {
      if (state.status !== "connected") return state;
      return emit({ ...state, activeId: id });
    },
    diagnose: () => [
      { name: "Platform", ok: true, detail: "win32 x64" },
      { name: "Roblox Studio installed", ok: true, detail: "Roblox Studio 0.751" },
      { name: "Studio open", ok: state.status === "connected" || waiting(), detail: state.status === "connected" || waiting() ? "Studio is running" : "Studio is not running" },
      { name: "MCP launcher (mcp.bat)", ok: true, detail: "AppData\\Local\\Roblox\\mcp.bat" },
      { name: "Bridge running", ok: state.status === "connected" || state.status === "connecting", detail: state.status === "idle" ? "Not started" : "Connected to the Studio bridge" },
      {
        name: "MCP server enabled",
        ok: state.status === "connected",
        detail:
          state.status === "connected"
            ? "Studio answered a read-only request"
            : waiting()
              ? "The bridge is running and waiting for Roblox Studio to attach; check that the MCP server is on in Studio"
              : "Unknown until the bridge connects",
      },
    ],
  };
})();

const account = {
  configured: signedIn,
  signedIn,
  owner: false,
  email: signedIn ? "studioforge@example.com" : "",
  displayName: signedIn ? "StudioForge AI" : "Harness",
  avatarUrl: "",
  lastSavedAt: null,
  autoSave: true,
  secureStorage: true,
};

const empty = async () => ({ ok: true });
const emptyList = async () => ({ entries: [] });

type HarnessChatEvent = { requestId: string; type: string; [key: string]: unknown };
type HarnessSend = { requestId: string; text: string; mode: string; messages: unknown[] };
type HarnessReasoning = {
  supported: boolean;
  efforts?: string[];
  defaultEffort?: string;
  source?: "provider" | "model";
  mandatory?: boolean;
};
const chatListeners = new Set<(event: HarnessChatEvent) => void>();
const chatSends: HarnessSend[] = [];
const chatStops: string[] = [];
const failedProviders = new Set<string>();
const settingsSelects: Array<{ providerId?: string; baseUrl?: string; model?: string; name?: string; vision?: boolean; context?: number; reasoning?: HarnessReasoning }> = [];
const thinkingSaves: string[] = [];
const ultracodeSaves: Array<{ ultracode: boolean; ultracodeMinutes: number }> = [];
const chatRequests = new Map<string, { cancelled: boolean }>();
const flowMode = state === "flow";
let failedOnce = false;
const chatTimers = new Set<number>();
const emitChat = (event: HarnessChatEvent) => {
  for (const listener of [...chatListeners]) listener(event);
};
const chatLater = (requestId: string, ms: number, run: () => void) => {
  const timer = window.setTimeout(() => {
    chatTimers.delete(timer);
    if (!chatRequests.get(requestId)?.cancelled) run();
  }, ms);
  chatTimers.add(timer);
};
function chatContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "text"
      ? String((part as { text?: unknown }).text ?? "")
      : "")
    .filter(Boolean)
    .join("\n");
}
let failSettingsSelect = false;
let failNextSettingsGet = false;
(window as unknown as { __chatHarness: unknown }).__chatHarness = {
  sends: chatSends,
  stops: chatStops,
  selects: settingsSelects,
  thinkingSaves,
  ultracodeSaves,
  listeners: chatListeners,
  failProvider: (providerId: string, failed = true) => {
    if (failed) failedProviders.add(providerId);
    else failedProviders.delete(providerId);
  },
  failSettingsSelect: (failed = true) => {
    failSettingsSelect = failed;
  },
  failNextSettingsGet: () => {
    failNextSettingsGet = true;
  },
};
const profile = { detail: "Balanced", maxTextureResolution: 2048, maxTextureBytes: 0, freeDiskBytes: 0, cores: 8, ramGb: 16, note: "harness" };
const storyContributeStatus = () => ({
  supported: true, enabled: false, share: 25, startAtLogin: false, runWhenClosed: false,
  deviceMode: "auto", cpuThreadsOverride: 0, gpuMemoryShare: 80, batchSize: 0,
  targets: { forge: true, chat: true }, state: "off", nextRunAt: 0, lastPassAt: 0, lastExitCode: null,
  running: false, steps: 0, target: 0, loss: null, validation: null, history: [], passStartedAt: 0,
  batch: 8, rate: 0, gpu: "", device: "CPU", cpuThreads: 6, duty: 0.25, machineShare: 25,
  message: "", lastModel: "", focusPrompt: "", focusMatches: 0, focusIou: null, manual: false,
  focusSubject: "", focusFamily: "", focusRecognised: false,
});
let harnessContribute = storyContributeStatus();
const copyContributeStatus = () => ({
  ...harnessContribute,
  targets: { ...harnessContribute.targets },
  history: [...harnessContribute.history],
});
const api = {
  admin: { onCommand: () => () => undefined },
  settings: {
    get: async () => {
      if (failNextSettingsGet) {
        failNextSettingsGet = false;
        throw new Error("Harness settings refresh failed.");
      }
      // IPC hands the renderer a fresh copy; do the same so React sees each settings update.
      return { ...settings, modelReasoning: { ...settings.modelReasoning } };
    },
    save: async (input: { thinking?: string; ultracode?: boolean; ultracodeMinutes?: number; [key: string]: unknown } = {}) => {
      if (input.thinking) {
        settings.thinking = input.thinking;
        thinkingSaves.push(input.thinking);
        // Leaving Ultra switches Ultracode off, exactly as the main process does.
        if (!(settings.providerId === FORGE_CHAT_PROVIDER && settings.thinking === "ultra")) settings.ultracode = false;
      }
      if (typeof input.ultracode === "boolean") settings.ultracode = settings.providerId === FORGE_CHAT_PROVIDER && settings.thinking === "ultra" && input.ultracode;
      if (typeof input.ultracodeMinutes === "number" && Number.isFinite(input.ultracodeMinutes)) {
        settings.ultracodeMinutes = Math.min(480, Math.max(1, Math.round(input.ultracodeMinutes)));
      }
      if ("ultracode" in input || "ultracodeMinutes" in input || input.thinking) {
        ultracodeSaves.push({ ultracode: settings.ultracode, ultracodeMinutes: settings.ultracodeMinutes });
      }
      return { ok: true, ultracode: settings.ultracode, ultracodeMinutes: settings.ultracodeMinutes };
    },
    setDisplayName: async () => ({ ok: true, displayName: "Harness" }),
    setGuard: async (input: { askBeforeEdits?: boolean } = {}) => ({ ok: true, askBeforeEdits: input.askBeforeEdits === true }),
    setAiMeshTool: async (input: { allowAiMeshTool?: boolean } = {}) => {
      if (typeof input.allowAiMeshTool === "boolean") settings.allowAiMeshTool = input.allowAiMeshTool;
      return { ok: true, allowAiMeshTool: settings.allowAiMeshTool };
    },
    setTips: async (input: { showTips?: boolean } = {}) => {
      if (typeof input.showTips === "boolean") settings.showTips = input.showTips;
      return { ok: true, showTips: settings.showTips };
    },
    setPopup: async () => ({ ok: true }),
    select: async (input: { providerId?: string; baseUrl?: string; model?: string; name?: string; vision?: boolean; context?: number; reasoning?: HarnessReasoning }) => {
      if (failSettingsSelect) return { ok: false, message: "Harness select failed." };
      settingsSelects.push(input);
      if (input.providerId && input.model) {
        settings.providerId = input.providerId;
        settings.baseUrl = input.baseUrl ?? settings.baseUrl;
        settings.model = input.model;
        settings.modelName = input.name ?? input.model;
        settings.imageInput = input.vision === true;
        settings.modelContext = input.context ?? 0;
        settings.modelReasoning = (input.reasoning ?? { supported: false }) as typeof settings.modelReasoning;
      }
      if (!(settings.providerId === FORGE_CHAT_PROVIDER && settings.thinking === "ultra")) settings.ultracode = false;
      return { ok: true };
    },
  },
  save: {
    status: async () => account,
    pull: async () => ({ ok: true, payload: null }),
    push: async () => ({ ok: true }),
    probe: async () => ({ ok: true, found: false }),
    restoreSettings: empty,
    setAutoSave: async () => ({ ok: true, autoSave: true }),
    signOut: async () => ({ ok: true, ...account }),
    signIn: async () => ({ ok: false, message: "Harness", ...account }),
    signUp: async () => ({ ok: false, message: "Harness", ...account }),
    sendEmailCode: empty,
    verifyEmailCode: async () => ({ ok: false, message: "Harness", ...account }),
    deleteCloud: empty,
    exportSave: empty,
  },
  studio: {
    state: async () => (isStudioFlow ? studioMock.getState() : connectedStudio),
    onState: (fn: (s: unknown) => void) => {
      if (!isStudioFlow) return () => undefined;
      studioMock.listeners.add(fn);
      return () => { studioMock.listeners.delete(fn); };
    },
    tools: async () => (isStudioFlow ? { tools: studioMock.tools, total: 50 } : { tools: [], total: 0 }),
    devices: async () => [],
    diagnose: async () => (isStudioFlow ? studioMock.diagnose() : { ok: true }),
    connect: async () => (isStudioFlow ? studioMock.connect() : { ok: true }),
    disconnect: async () => (isStudioFlow ? studioMock.disconnect() : { ok: true }),
    setActive: async (id: string) => {
      if (isStudioFlow) studioMock.setActive(id);
      return { ok: true };
    },
    openStudio: async () => ({ ok: true, message: "Roblox Studio opened." }),
    refresh: async () => ({ ok: true, message: isStudioFlow ? `${studioMock.windows.length} Studio windows connected.` : "1 Studio window connected." }),
  },
  chat: {
    onEvent: (fn: (event: HarnessChatEvent) => void) => {
      chatListeners.add(fn);
      return () => { chatListeners.delete(fn); };
    },
    send: async (messages: unknown, requestId: string, mode: string) => {
      if (!flowMode) return { ok: true };
      const list = Array.isArray(messages) ? messages : [];
      const lastUser = [...list].reverse().find((message) =>
        Boolean(message) && typeof message === "object" && (message as { role?: unknown }).role === "user",
      ) as { content?: unknown } | undefined;
      const text = chatContentText(lastUser?.content);
      chatSends.push({ requestId, text, mode, messages: list });
      chatRequests.set(requestId, { cancelled: false });
      if (flow === "forge") {
        // Forge V1.0 on this PC: the work strip names our own model, then its live thought and plan stream in.
        chatLater(requestId, 60, () => emitChat({ requestId, type: "status", message: "Forge V1.0 is thinking on this PC…" }));
        chatLater(requestId, 900, () => emitChat({ requestId, type: "reasoning", text: "You asked: \"make a coin pickup\". I am checking my local lessons and drafting the answer on this PC with StudioForge's own model…" }));
        chatLater(requestId, 1300, () => emitChat({ requestId, type: "reasoning", text: "\n\nYou asked for a coin pickup. I put a server Script inside the coin Part that gives 10 Coins in a server-owned leaderstats value on touch." }));
        chatLater(requestId, 1500, () => emitChat({ requestId, type: "delta", text: "Place this server Script inside the coin Part. Set the Part's `Anchored` property to true and keep it slightly raised so players can touch it." }));
        chatLater(requestId, 1700, () => emitChat({ requestId, type: "usage", usage: { prompt_tokens: 24, completion_tokens: 12, total_tokens: 36 } }));
        chatLater(requestId, 1850, () => emitChat({ requestId, type: "done" }));
      } else if (/slow/i.test(text)) {
        chatLater(requestId, 120, () => emitChat({ requestId, type: "delta", text: "Partial reply that is still streaming." }));
      } else if (/fail once/i.test(text) && !failedOnce) {
        failedOnce = true;
        chatLater(requestId, 180, () => emitChat({ requestId, type: "error", message: "Provider returned 503: the free model is temporarily unavailable." }));
      } else if (/substitute/i.test(text)) {
        chatLater(requestId, 90, () => emitChat({
          requestId,
          type: "notice",
          message: "BlockRun was busy and answered with nvidia/nemotron-3-nano-omni-30b-a3b-reasoning, not MiniMax M3.1 Flash. Retry if you need the selected model.",
        }));
        chatLater(requestId, 180, () => emitChat({ requestId, type: "delta", text: "Streamed reply from the harness." }));
        chatLater(requestId, 700, () => emitChat({ requestId, type: "done" }));
      } else {
        chatLater(requestId, 90, () => emitChat({ requestId, type: "reasoning", text: "Reading the harness transcript." }));
        chatLater(requestId, 180, () => emitChat({ requestId, type: "delta", text: "Streamed reply from the harness." }));
        chatLater(requestId, 320, () => emitChat({ requestId, type: "tool", id: "harness-read", name: "read_script", label: "Read script", status: "loaded", detail: "Read the harness transcript", at: Date.now() }));
        chatLater(requestId, 520, () => emitChat({ requestId, type: "usage", usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } }));
        chatLater(requestId, 700, () => emitChat({ requestId, type: "done" }));
      }
      return { ok: true };
    },
    stop: async (requestId: string) => {
      chatStops.push(requestId);
      const request = chatRequests.get(requestId);
      if (request) request.cancelled = true;
      return { ok: true };
    },
    approve: empty,
    answer: empty,
  },
  updates: {
    status: async () => ({
      phase: "idle", version: "0.1.27", availableVersion: null, percent: 0, transferred: 0, total: 0,
      bytesPerSecond: 0, releaseName: null, releaseNotes: "", releaseDate: null,
      message: "Updates are checked automatically, and you can check now.", canCheck: true, canInstall: false,
    }),
    check: async () => ({
      phase: "up-to-date", version: "0.1.27", availableVersion: null, percent: 0, transferred: 0, total: 0,
      bytesPerSecond: 0, releaseName: null, releaseNotes: "", releaseDate: null,
      message: "StudioForge AI is up to date.", canCheck: true, canInstall: false,
    }),
    install: empty,
    log: async () => ({ path: "", lines: [] }),
    onStatus: () => () => undefined,
  },
  contribute: {
    status: async () => copyContributeStatus(),
    save: async (patch: Partial<ReturnType<typeof storyContributeStatus>> = {}) => {
      harnessContribute = {
        ...harnessContribute,
        ...patch,
        targets: { ...harnessContribute.targets, ...(patch.targets ?? {}) },
      };
      return copyContributeStatus();
    },
    focus: async () => copyContributeStatus(),
    stop: async () => copyContributeStatus(),
  },
  leaderboard: {
    get: async () => ({
      entries: demoBoard === "one"
        ? [{ id: "local", name: "StudioForge AI", avatar: "", gpu: "CPU", steps: 42707, updated: new Date().toISOString(), me: true }]
        : [],
    }),
    donations: emptyList,
    saveDonation: empty,
  },
  account: {
    profile: async () => ({ ok: true, signedIn, email: account.email, name: account.displayName, avatar: account.avatarUrl }),
    saveProfile: async () => ({ ok: true, signedIn, email: account.email, name: account.displayName, avatar: account.avatarUrl }),
  },
  trained: {
    status: async () => ({
      installed: true, hasInstalledCopy: true, name: "Forge 3D", grid: 32, mode: "auto", selectionId: "",
      imageIou: 0.664, textIou: null, source: "installed", summary: "smooth 32³ · image 32³×3 · 606 words", bytes: 6500000,
      steps: 17714, loss: 0, scenes: 13982, trainedAt: "2026-12-14T10:00:00.000Z",
      trainerRunning: false, trainerExportPath: "", trainerExportAt: "", trainerSteps: 0, trainerLoss: 0,
      styles: ["smooth", "block"], blockLoss: 0, texturePrior: true, modelRevision: 3, loadError: "",
    }),
    list: async () => ({
      models: [{
        id: "installed", name: "Forge 3D", kind: "installed", file: "", builtIn: false, grid: 32, colourGrid: 32,
        steps: 17714, imageIou: 0.664, textIou: null, modelRevision: 3, active: true,
      }],
      mode: "auto", activeId: "installed",
    }),
    select: async () => ({ ok: true, status: await api.trained.status() }),
    useAuto: async () => ({ ok: true, status: await api.trained.status() }),
    onChange: () => () => undefined,
    import: async () => ({ ok: false, canceled: true, status: await api.trained.status() }),
    remove: async () => ({ ok: true, status: await api.trained.status() }),
    reveal: empty,
    styles: async () => ({ styles: ["smooth", "block"] }),
    importPath: empty,
    revealImports: async () => ({ ok: true, path: "" }),
  },
  mesh: {
    status: async () => ({ engine: "local", localSculptor: true }),
    capabilities: async () => profile,
    setEngine: empty,
    onProgress: () => () => undefined,
    generate: empty,
    build: empty,
    humanoid: empty,
    cancel: empty,
    retexture: empty,
    texturePreview: empty,
    replaceGlb: empty,
    textureStyle: empty,
    insert: empty,
    save: empty,
    teach: empty,
    reveal: empty,
  },
  files: { pickImage: async () => ({ name: "cavern-reference.png", dataUrl: image }) },
  clipboard: { write: async () => true },
  sound: { open: empty, reveal: empty, read: async () => ({ ok: false }) },
  image: { open: empty, reveal: empty, preview: async () => ({ ok: false }) },
  provider: {
    test: async () => ({ ok: true, message: "Harness" }),
    models: async (request: { providerId?: string } = {}) => {
      if (request.providerId && failedProviders.has(request.providerId)) {
        return { ok: false, code: "network", message: "Harness provider is offline." };
      }
      const catalogues: Record<string, Array<{ id: string; name?: string; streaming: boolean; toolCalls: boolean; free?: boolean; vision?: boolean; contextWindow?: number; trainsOnPrompts?: boolean; reasoning?: HarnessReasoning }>> = {
        aihorde: [
          { id: "Qwen/Qwen4-35B-A3B", name: "Qwen4 35B", streaming: true, toolCalls: true, free: true, contextWindow: 160_000, reasoning: { supported: true, source: "provider" } },
          { id: "Qwen/Qwen3.8-Flash-Next", name: "Qwen3.8 Flash Next", streaming: true, toolCalls: true, free: true, contextWindow: 65_000 },
        ],
        pollinations: [
          { id: "openai-fast", name: "GPT-6 Luna", streaming: true, toolCalls: true, free: true, contextWindow: 128_000 },
        ],
        llm7: [
          { id: "gemma4:31b", name: "Gemma 4 31B", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 256_000, reasoning: { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "model" } },
          { id: "gpt-oss:20b", name: "GPT OSS 20B", streaming: true, toolCalls: true, free: true, contextWindow: 128_000 },
          { id: "mistral-Nemo-Instruct-2407", name: "Mistral Nemo", streaming: true, toolCalls: false, free: true, contextWindow: 128_000 },
        ],
        kilo: [
          { id: "reflection/beam-contributor", name: "Reflection: Beam 1.0 Contributor", streaming: true, toolCalls: true, free: true, contextWindow: 1_048_576, trainsOnPrompts: true, reasoning: { supported: true, source: "provider" } },
          { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "NVIDIA: Nemotron 3 Ultra (free)", streaming: true, toolCalls: true, free: true, contextWindow: 1_000_000, trainsOnPrompts: true, reasoning: { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "provider" } },
          { id: "meta/muse-ember-1.1:free", name: "Meta: Muse Ember 1.1 (free)", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 1_048_576, trainsOnPrompts: true },
          { id: "nvidia/nemotron-3.5-super-vl:free", name: "NVIDIA: Nemotron 3.5 Super VL (free)", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 1_000_000, trainsOnPrompts: true },
          { id: "nvidia/nemotron-3.5-lightning:free", name: "NVIDIA: Nemotron 3.5 Lightning (free)", streaming: true, toolCalls: true, free: true, contextWindow: 1_000_000, trainsOnPrompts: true, reasoning: { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "low", source: "provider" } },
          { id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", name: "NVIDIA: Nemotron 3 Nano Omni (free)", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 256_000, trainsOnPrompts: true, reasoning: { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "provider" } },
          { id: "particle-ai/particle-1:free", name: "Particle AI: Particle-1 (free)", streaming: true, toolCalls: true, free: true, vision: true, trainsOnPrompts: true },
          { id: "recursive/flint-v1.1:free", name: "Recursive: Flint 1.1 (free)", streaming: true, toolCalls: true, free: true, contextWindow: 262_144, trainsOnPrompts: true, reasoning: { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "provider" } },
        ],
        ovh: [
          { id: "DeepSeek-V4.1-Flash-1017", name: "DeepSeek V4.1 Flash 1017", streaming: true, toolCalls: true, free: true, contextWindow: 1_048_576 },
          { id: "Qwen3.8-27B", name: "Qwen3.8 27B", streaming: true, toolCalls: true, free: true, contextWindow: 262_144, reasoning: { supported: true, source: "model" } },
          { id: "Qwen3.6-27B", name: "Qwen3.6 27B", streaming: true, toolCalls: true, free: true, contextWindow: 262_144 },
          { id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", streaming: true, toolCalls: true, free: true, contextWindow: 262_144 },
          { id: "gpt-oss-120b", name: "GPT OSS 120B", streaming: true, toolCalls: true, free: true, contextWindow: 131_072 },
        ],
        blockrun: [
          { id: "stepfun/step-5-preview", name: "StepFun: Step 5 Preview (Free)", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 1_048_576, trainsOnPrompts: true, reasoning: { supported: true, source: "model" } },
          { id: "thinkingmachines/inkling-2-small", name: "Thinking Machines: Inkling 2 Small (Free)", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 1_048_576, trainsOnPrompts: true, reasoning: { supported: true, source: "model" } },
          { id: "nvidia/minimax-m3.1-flash", name: "MiniMax: MiniMax M3.1 Flash (Free)", streaming: true, toolCalls: true, free: true, contextWindow: 1_048_576, trainsOnPrompts: true, reasoning: { supported: true, source: "model" } },
          { id: "nvidia/nemotron-3.5-bolt", name: "NVIDIA: Nemotron 3.5 Bolt (Free)", streaming: true, toolCalls: true, free: true, vision: true, contextWindow: 131_072, trainsOnPrompts: true },
        ],
        ollama: [{ id: "qwen3:8b", name: "Qwen 3 8B", streaming: true, toolCalls: true, free: true }],
      };
      return { ok: true, message: "Harness", models: catalogues[request.providerId ?? ""] ?? [] };
    },
  },
  skills: {
    list: async () => ({ studio: [], training: [], custom: [], limits: { bodyMax: 10000, descriptionMax: 500 } }),
    save: async () => ({ ok: true, message: "Harness" }),
    delete: empty,
    readStudio: async () => ({ ok: true, text: "" }),
    readTraining: async () => ({ ok: true, text: "" }),
    setTraining: async () => ({ ok: true, message: "Harness" }),
  },
  forge: {
    status: async () => ({
      supported: true, installed: true, enabled: true, active: false, folder: "", modelId: "bundled", modelName: "Forge 3D",
      modelSteps: 17714, modelScenes: 13982, imageIou: 0.664, textIou: null, corpusScenes: 13982, files: 0, scenes: 0,
      lastImportAt: "", lastSource: "", message: "",
    }),
    pick: async () => ({ ok: false, canceled: true, message: "Harness", status: await api.forge.status() }),
    use: async () => ({ ok: true, message: "Harness", status: await api.forge.status() }),
    install: async () => ({ ok: true, message: "Harness", status: await api.forge.status() }),
    disable: async () => ({ ok: true, message: "Harness", status: await api.forge.status() }),
    remove: async () => ({ ok: true, message: "Harness", status: await api.forge.status() }),
    reveal: async () => ({ ok: true, message: "Harness" }),
    onChange: () => () => undefined,
    chatStatus: async () => ({ folder: "", examples: 0, chatLessons: 0, teacherOnly: true, teacherModel: "Nemotron 3.5 Super VL", teacherMode: "best" as const, teacherLocalReady: true, teacherCurated: 0, teacherPending: 0, teacherStatus: "", coding: 0, planning: 0, speech: 0, building: 0, storageBytes: 0, trainedAt: "", quality: 0, smartsHistory: [], previousQuality: 0, checks: 0, message: "" }),
    setChatTeacherOnly: async () => ({ folder: "", examples: 0, chatLessons: 0, teacherOnly: true, teacherModel: "Nemotron 3.5 Super VL", teacherMode: "best" as const, teacherLocalReady: true, teacherCurated: 0, teacherPending: 0, teacherStatus: "", coding: 0, planning: 0, speech: 0, building: 0, storageBytes: 0, trainedAt: "", quality: 0, smartsHistory: [], previousQuality: 0, checks: 0, message: "" }),
    setChatTeacherMode: async (mode: "best" | "local") => ({ folder: "", examples: 0, chatLessons: 0, teacherOnly: true, teacherModel: mode === "local" ? "Local Qwen2.5 Coder 1.5B" : "Nemotron 3.5 Super VL", teacherMode: mode, teacherLocalReady: true, teacherCurated: 0, teacherPending: 0, teacherStatus: "", coding: 0, planning: 0, speech: 0, building: 0, storageBytes: 0, trainedAt: "", quality: 0, smartsHistory: [], previousQuality: 0, checks: 0, message: "" }),
    retryChatTeacher: async () => await api.forge.chatStatus(),
    openLocalEngineFolder: async () => ({ ok: true, path: "C:\\Users\\you\\AppData\\Local\\StudioForge\\local-engine" }),
    ownModelStatus: async () => ({
      trained: true,
      checkpoint: "C:\\Program Files\\StudioForge AI\\resources\\trainer\\forge-student.pt",
      checkpointStamp: "1798721460000-984",
      folder: "C:\\Users\\you\\AppData\\Local\\StudioForge AI\\student",
      available: true,
      history: [
        { at: 1798721460000, steps: 60, lessons: 984, chatLessons: 12, chatSpeech: 21, chatPlans: 60, loss: 0.0526, passed: true },
        { at: 1798635000000, steps: 60, lessons: 972, chatLessons: 0, chatSpeech: 0, chatPlans: 0, loss: 0.0812, passed: true },
        { at: 1798552200000, steps: 60, lessons: 970, chatLessons: 0, chatSpeech: 0, chatPlans: 0, loss: 0.0934, passed: false },
      ],
    }),
    openOwnModelFolder: async () => ({ ok: true, path: "C:\\Users\\you\\AppData\\Local\\StudioForge AI\\student" }),
    trainOwnModel: async () => ({ ok: true, message: "Forge V1.0 training started." }),
    verifyOwnModel: async () => ({ ok: false, message: "Model verification runs in the desktop app." }),
    cancelOwnModelTraining: async () => ({ trained: false, checkpoint: "", folder: "", available: true }),
    studentStatus: async () => ({ trained: false, checkpoint: "C:\\Program Files\\StudioForge AI\\resources\\trainer\\forge-student.pt", folder: "C:\\Users\\you\\AppData\\Local\\StudioForge AI\\student", available: true }),
    openStudentFolder: async () => ({ ok: true, path: "C:\\Users\\you\\AppData\\Local\\StudioForge AI\\student" }),
    trainStudent: async () => ({ ok: true, message: "The own-model trainer opened in a new window." }),
    retrainChat: empty,
    learnChats: async () => ({ folder: "", examples: 0, chatLessons: 0, teacherOnly: true, teacherModel: "Nemotron 3.5 Super VL", teacherMode: "best" as const, teacherLocalReady: true, teacherCurated: 0, teacherPending: 0, teacherStatus: "", coding: 0, planning: 0, speech: 0, building: 0, storageBytes: 0, trainedAt: "", quality: 0, smartsHistory: [], previousQuality: 0, checks: 0, message: "" }),
    onChatChange: () => () => undefined,
  },
  localReference: {
    status: async () => ({ state: "idle", installed: false, supported: true, message: "", totalBytes: 0 }),
    download: async () => ({ ok: true, message: "Harness", status: await api.localReference.status() }),
    cancel: async () => ({ ok: true, status: await api.localReference.status() }),
    remove: async () => ({ ok: true, message: "Harness", status: await api.localReference.status() }),
    reveal: empty,
    onProgress: () => () => undefined,
  },
  train: {
    status: async () => ({ running: false, profile: { cores: 8, ramGb: 16, batch: 1, label: "Harness", note: "" }, weights: null, candidates: [], output: "", texture: { trained: false, bundled: false, file: "", version: 0, metrics: { trainMae: 0, heldOutMae: 0, baselineMae: 0 }, samples: 0, trainedAt: "" }, textureOutput: "" }),
    start: empty,
    cancel: empty,
    onProgress: () => () => undefined,
  },
  runs: { list: async () => [] },
  monitor: {
    state: async () => ({ live: false, displayName: "StudioForge AI", active: null, runs: [], history: [], updatedAt: "" }),
    runs: async () => ({ live: false, displayName: "StudioForge AI", active: null, runs: [], history: [], updatedAt: "" }),
    reveal: async () => ({ ok: true, path: "" }),
  },
  training: {
    status: async () => ({ samples: 0, scenes: 0 }),
    import: async () => ({ samples: 0, scenes: 0 }),
    grow: async () => ({ samples: 0, scenes: 0 }),
    reveal: async () => ({ ok: true, path: "" }),
    onImported: () => () => undefined,
  },
  uninstall: {
    info: async () => ({ supported: false, version: "0.1.27", installDir: null, platform: "win32", reason: "The uninstaller is not available in this build." }),
    run: async () => ({ ok: false, message: "The uninstaller is not available in this build." }),
  },
};

(window as unknown as { sf: unknown }).sf = api;

async function boot() {
  const { App } = await import("./App");
  createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
}

void boot();

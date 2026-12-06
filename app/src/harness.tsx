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

const params = new URLSearchParams(location.search);
const state = params.get("state") ?? "story";
const theme = params.get("theme") === "light" ? "light" : "dark";
const themeId = params.get("themeId") ?? "studioforge-default";
const image = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ff8a4c"/><stop offset="1" stop-color="#ff2e6e"/></linearGradient></defs><rect width="640" height="400" fill="#0b1020"/><path d="M0 310 C90 210 150 360 240 260 S390 210 640 290 V400 H0Z" fill="url(#g)" opacity=".9"/><circle cx="480" cy="110" r="54" fill="#ffcf70" opacity=".9"/><text x="32" y="70" fill="#f8fbff" font-family="system-ui" font-size="28" font-weight="700">Lava Cavern</text><text x="32" y="104" fill="#aab8d8" font-family="system-ui" font-size="15">harness reference frame</text></svg>`,
)}`;

const settings = {
  baseUrl: "https://openrouter.ai/api/v1",
  model: "anthropic/claude-sonnet-4",
  modelName: "Claude Sonnet 4",
  providerId: "openrouter",
  thinking: "medium",
  modelReasoning: {
    supported: true,
    efforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    source: "provider" as const,
  },
  imageInput: true,
  allowAiMeshTool: false,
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

const chats = state === "empty"
  ? []
  : [{ id: "harness-story", title: "Fix the lava cave ambience", updatedAt: Date.now() - 190_000, messages: story }];

try {
  localStorage.setItem("sf.chats.v1", JSON.stringify(chats));
  localStorage.setItem("sf.shell.v1", JSON.stringify({
    sidebarW: 240,
    studioW: 320,
    showSidebar: true,
    showStudio: true,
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
  if (state === "empty") localStorage.removeItem("sf.activeChat.v1");
  else localStorage.setItem("sf.activeChat.v1", "harness-story");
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

const account = {
  configured: false,
  signedIn: false,
  owner: false,
  email: "",
  displayName: "Harness",
  avatarUrl: "",
  lastSavedAt: null,
  autoSave: false,
  secureStorage: true,
};

const empty = async () => ({ ok: true });
const emptyList = async () => ({ entries: [] });
const profile = { detail: "Balanced", maxTextureResolution: 2048, maxTextureBytes: 0, freeDiskBytes: 0, cores: 8, ramGb: 16, note: "harness" };
const api = {
  admin: { onCommand: () => () => undefined },
  settings: {
    get: async () => settings,
    save: empty,
    setDisplayName: async () => ({ ok: true, displayName: "Harness" }),
    setGuard: async () => ({ ok: true, askBeforeEdits: false }),
    setAiMeshTool: async () => ({ ok: true, allowAiMeshTool: false }),
    setTips: async () => ({ ok: true, showTips: false }),
    setPopup: async () => ({ ok: true }),
    select: empty,
    saveKey: async () => ({ ok: true }),
    listKeys: async () => ({ active: "", items: [] }),
    removeKey: async () => ({ ok: true }),
  },
  save: {
    status: async () => account,
    pull: async () => ({ ok: true, payload: null }),
    push: async () => ({ ok: true }),
    probe: async () => ({ ok: true, found: false }),
    restoreSettings: empty,
    setAutoSave: async () => ({ ok: true, autoSave: false }),
    signOut: async () => ({ ok: true, ...account }),
    signIn: async () => ({ ok: false, message: "Harness", ...account }),
    signUp: async () => ({ ok: false, message: "Harness", ...account }),
    sendEmailCode: empty,
    verifyEmailCode: async () => ({ ok: false, message: "Harness", ...account }),
    deleteCloud: empty,
    exportSave: empty,
  },
  studio: {
    state: async () => connectedStudio,
    onState: () => () => undefined,
    tools: async () => ({ tools: [], total: 0 }),
    devices: async () => [],
    diagnose: async () => ({ ok: true }),
    connect: empty,
    disconnect: empty,
    setActive: empty,
    openStudio: empty,
    refresh: empty,
  },
  chat: {
    onEvent: () => () => undefined,
    send: empty,
    stop: empty,
    approve: empty,
    answer: empty,
  },
  updates: {
    status: async () => ({ state: "idle", currentVersion: "0.1.25" }),
    check: async () => ({ state: "idle", currentVersion: "0.1.25" }),
    install: empty,
    log: async () => ({ path: "", lines: [] }),
    onStatus: () => () => undefined,
  },
  contribute: {
    status: async () => ({ supported: true, enabled: false, steps: 0, history: [] }),
    save: async () => ({ supported: true, enabled: false, steps: 0, history: [] }),
    focus: async () => ({ supported: true, enabled: false, steps: 0, history: [] }),
    stop: async () => ({ supported: true, enabled: false, steps: 0, history: [] }),
  },
  leaderboard: { get: emptyList, donations: emptyList, saveDonation: empty },
  account: {
    profile: async () => ({ ok: true, signedIn: false, email: "", name: "Harness", avatar: "" }),
    saveProfile: async () => ({ ok: true, signedIn: false, email: "", name: "Harness", avatar: "" }),
  },
  trained: {
    status: async () => ({ installed: true, steps: 48, source: "bundled", summary: "harness" }),
    list: async () => ({ models: [] }),
    select: empty,
    useAuto: empty,
    onChange: () => () => undefined,
    import: empty,
    remove: empty,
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
    models: async () => ({ ok: true, message: "Harness", models: [] }),
  },
  skills: {
    list: async () => ({ studio: [], training: [], custom: [], limits: { bodyMax: 10000, descriptionMax: 500 } }),
    save: async () => ({ ok: true, message: "Harness" }),
    delete: empty,
    readStudio: async () => ({ ok: true, text: "" }),
    readTraining: async () => ({ ok: true, text: "" }),
    setTraining: async () => ({ ok: true, message: "Harness" }),
  },
  localAI: {
    status: async () => ({ supported: false, installed: false, running: false, starting: false, modelId: null, modelName: null, alias: null, baseUrl: "", dir: "", bytes: 0, progress: null, message: null, models: [] }),
    install: empty,
    cancel: empty,
    start: empty,
    stop: empty,
    use: empty,
    remove: empty,
    reveal: empty,
    onProgress: () => () => undefined,
  },
  localReference: {
    status: async () => ({ state: "idle" }),
    download: empty,
    cancel: empty,
    remove: empty,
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
    state: async () => ({ running: false }),
    runs: async () => ({ runs: [] }),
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
    info: async () => ({ appData: "", userData: "", install: "" }),
    run: async () => ({ ok: false }),
  },
};

(window as unknown as { sf: unknown }).sf = api;

async function boot() {
  const { App } = await import("./App");
  createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
}

void boot();

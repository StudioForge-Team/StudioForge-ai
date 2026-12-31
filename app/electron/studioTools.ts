import type { StudioTool } from "./roblox";
import { repairLuauCframe } from "./luauCframe";

/** Tools the chat model can call. Kept focused so the schemas do not swamp the context window. */
export const STUDIO_TOOLSET = [
  "get_studio_state",
  "search_game_tree",
  "inspect_instance",
  "script_search",
  "script_grep",
  "script_read",
  "get_console_output",
  "multi_edit",
  "execute_luau",
  "start_stop_play",
  "search_asset",
  "insert_asset",
  "screen_capture",
  "user_mouse_input",
  "user_keyboard_input",
  "http_get",
] as const;

export type StudioToolName = (typeof STUDIO_TOOLSET)[number];

/**
 * Roblox's own generative AI is deliberately never offered. StudioForge generates assets with
 * its local/keyless tools instead, so listing these here is a hard block even if Studio adds a
 * tool with a familiar name later.
 */
export const BLOCKED_ROBLOX_AI_TOOLS = new Set<string>([
  "generate_mesh",
  "generate_texture",
  "generate_material",
  "generate_image",
  "subagent",
]);

/**
 * Read-only, but never fetched in parallel with other reads: these drive the running game, so
 * batching them would reorder interactions, and a capture is only meaningful at its own moment.
 */
export const SEQUENTIAL_TOOLS = new Set<string>(["get_studio_state", "get_console_output", "screen_capture", "user_mouse_input", "user_keyboard_input", "start_stop_play"]);

/** Actions that change the place or run arbitrary code: the user must approve each one. */
export const WRITE_TOOLS = new Set<string>(["multi_edit", "execute_luau", "insert_asset", "build_ui", "rig_3d_model", "insert_3d_model"]);

/**
 * Whether this call can change the saved place. Client and Server Luau run in a playtest and only
 * change runtime state, so they must not leave the place-write verification guard blocking audits.
 */
export function changesPlace(name: string, args: Record<string, unknown>): boolean {
  if (!WRITE_TOOLS.has(name)) return false;
  if (name !== "execute_luau") return true;
  const mode = typeof args.datamodel_type === "string" ? args.datamodel_type.trim().toLowerCase() : "edit";
  return mode === "edit";
}

export const STUDIO_DATAMODEL_TYPES = ["Edit", "Client", "Server"] as const;

/** A camera point is always exactly x, y, z; Studio rejects a half-specified view. */
function cameraPoint(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const point = value.map((part) => typeof part === "number" ? part : Number(part));
  return point.every((part) => Number.isFinite(part)) ? point as [number, number, number] : null;
}

/** Studio paths are case-sensitive and do not include the DataModel's `game.` prefix. */
export function normalizeScenePath(value: string): string {
  return value.trim().replace(/^game\./i, "").replace(/^\.+|\.+$/g, "");
}

/**
 * Small models regularly drop or lowercase datamodel_type. Studio requires the exact enum, and
 * an argument validation error must not look like a write that may have partially applied.
 * Defaulting an omitted mode to Edit matches changesPlace and the editor's default datamodel.
 */
export function normalizeStudioArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const next = { ...args };
  if (name === "execute_luau" || name === "search_game_tree") {
    const raw = typeof next.datamodel_type === "string" ? next.datamodel_type.trim() : "";
    const canonical = STUDIO_DATAMODEL_TYPES.find((type) => type.toLowerCase() === raw.toLowerCase());
    if (canonical) next.datamodel_type = canonical;
    else if (!raw) next.datamodel_type = "Edit";
  }
  if (name === "execute_luau" && typeof next.code === "string") {
    next.code = repairLuauCframe(next.code);
  }
  if (name === "search_game_tree" && typeof next.path === "string") {
    next.path = normalizeScenePath(next.path);
  }
  if (name === "screen_capture") {
    // Studio's schema says both camera fields are optional, but its implementation rejects a
    // call that supplies only one. Normalise to a complete pair, or omit both to capture the
    // current viewport. This also catches malformed and half-filled camera points.
    const camera = cameraPoint(next.camera_position);
    const lookAt = cameraPoint(next.look_at_position);
    if (camera && lookAt) {
      next.camera_position = camera;
      next.look_at_position = lookAt;
    } else {
      delete next.camera_position;
      delete next.look_at_position;
    }
    if (typeof next.capture_id !== "string" || !next.capture_id.trim()) {
      next.capture_id = "ScreenCapture_1";
    }
  }
  return next;
}

/** Off by default: direct edits. On: every place-changing tool waits for the user. */
export function requiresApproval(name: string, askBeforeEdits: boolean | undefined): boolean {
  return askBeforeEdits === true && WRITE_TOOLS.has(name);
}

export const TOOL_LABELS: Record<string, string> = {
  get_studio_state: "Checking Studio state",
  search_game_tree: "Searching the game tree",
  inspect_instance: "Inspecting an instance",
  script_search: "Finding scripts by name",
  script_grep: "Searching script contents",
  script_read: "Reading a script",
  get_console_output: "Reading Studio output",
  multi_edit: "Editing a script",
  execute_luau: "Running Luau in Studio",
  start_stop_play: "Changing play mode",
  search_asset: "Searching the Creator Store",
  insert_asset: "Inserting a Creator Store asset",
  generate_3d_model: "Building a 3D model on this PC",
  edit_3d_model: "Editing a 3D model on this PC",
  generate_image: "Painting an image asset on this PC",
  generate_sound: "Designing a sound on this PC",
  build_ui: "Building an interface in Studio",
  rig_3d_model: "Rigging a 3D character in Studio",
  insert_3d_model: "Importing a 3D model into Studio",
  screen_capture: "Capturing the viewport",
  user_mouse_input: "Simulating pointer input",
  user_keyboard_input: "Simulating keyboard input",
  http_get: "Reading Roblox documentation",
  web_search: "Searching the internet",
};

/** Only stable project reads are reusable. Runtime state, output and input are always live. */
const CACHEABLE_READS = new Set(["search_game_tree", "inspect_instance", "script_search", "script_grep", "script_read", "search_asset", "http_get"]);
export function isCacheableRead(name: string): boolean {
  return CACHEABLE_READS.has(name);
}

export function labelForTool(name: string): string {
  return TOOL_LABELS[name] ?? "Roblox Studio tool";
}

/**
 * First-class internet access for every chat model, including Forge V1.0. It runs in the app
 * through StudioForge Search (local index, deep follow-up search, page reader, ranking and a
 * short cited summary) and needs no Studio connection. Only the search phrase leaves this PC;
 * the user's files and chat stay local.
 */
export const WEB_SEARCH_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: "web_search",
    description:
      "Search the internet for current facts, documentation, release notes, prices, events or anything you cannot confirm from the project. StudioForge Search runs a deep search (local index, live sources and sharper follow-up queries), reads pages, and returns a short summarized answer, not a list of results, with numbered source links. Use it when the user asks you to search online, look something up, or check current information, and keep the numbered source links in your reply.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "A short, specific web search phrase, for example 'latest Roblox Studio release notes'.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

/** The AI can pause and ask one question with optional choices, then continue the task. */
export const ASK_USER_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: "ask_user",
    description:
      "Ask the user one focused question when you genuinely need a decision or information you cannot get from a tool. Prefer this over ending your reply with a question. Do not use it for choices you can make safely.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "One short, concrete question." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Optional 2–4 short choices. The user can still type their own answer.",
        },
      },
      required: ["question"],
    },
  },
};

/** Keeps a model from sending a wall of choices or blank options. */
export function normalizeQuestionOptions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const cleaned = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().slice(0, 80))
    .filter(Boolean);
  return [...new Set(cleaned)].slice(0, 4);
}

/** Identifies what a write would touch, so a refused change cannot be silently retried. */
export function writeTarget(name: string, args: Record<string, unknown>): string {
  if (name === "multi_edit") return `script:${typeof args.file_path === "string" ? args.file_path : ""}`;
  if (name === "insert_asset") return `asset:${typeof args.assetId === "string" ? args.assetId : String(args.assetId ?? "")}`;
  if (name === "build_ui") return `ui:${typeof args.kind === "string" ? args.kind : "panel"}:${typeof args.title === "string" ? args.title : ""}`;
  if (name === "rig_3d_model") return `rig:${typeof args.kind === "string" ? args.kind : "humanoid"}:${typeof args.prompt === "string" ? args.prompt : ""}`;
  if (name === "insert_3d_model") return `import:${typeof args.path === "string" ? args.path : ""}`;
  return name;
}

/** The model sees every argument except studio_id, which the app injects for the active window. */
export function studioToolDefs(tools: StudioTool[]) {
  return tools
    .filter((t) => (STUDIO_TOOLSET as readonly string[]).includes(t.name) && !BLOCKED_ROBLOX_AI_TOOLS.has(t.name))
    .map((t) => {
      const properties = { ...(t.inputSchema.properties ?? {}) };
      delete properties.studio_id;
      const required = (t.inputSchema.required ?? []).filter((r) => r !== "studio_id");
      return {
        type: "function" as const,
        function: {
          name: t.name,
          description: `Roblox Studio: ${t.description ?? ""}`.slice(0, 900),
          parameters: {
            type: "object",
            properties,
            ...(required.length > 0 ? { required } : {}),
          },
        },
      };
    });
}

/** One line the approval card and the activity log can show without dumping raw JSON. */
export function summarizeTool(name: string, args: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
  switch (name) {
    case "multi_edit": {
      const edits = Array.isArray(args.edits) ? args.edits.length : 0;
      const file = str(args.file_path) || "a script";
      const verb = edits === 1 ? "1 edit" : `${edits} edits`;
      return `${verb} to ${file}`;
    }
    case "execute_luau": {
      const code = str(args.code);
      const lines = code ? code.split("\n").length : 0;
      return `Run ${lines} line${lines === 1 ? "" : "s"} of Luau in ${str(args.datamodel_type) || "Edit"} mode`;
    }
    case "insert_asset":
      return `Insert asset ${str(args.assetId) || "(no id)"}${args.parentPath ? ` into ${str(args.parentPath)}` : " into Workspace"}`;
    case "generate_3d_model":
      return `Build a local 3D model: ${str(args.prompt).slice(0, 120) || "(no prompt)"}`;
    case "edit_3d_model":
      return `Edit a local 3D model: ${str(args.change).slice(0, 120) || "(no change)"}`;
    case "generate_image":
      return `Paint an image asset: ${str(args.prompt).slice(0, 120) || "(no prompt)"}`;
    case "generate_sound":
      return `Design a sound: ${str(args.prompt).slice(0, 120) || "(no prompt)"}`;
    case "build_ui":
      return `Build a ${str(args.kind) || "panel"} interface${args.title ? `: ${str(args.title).slice(0, 80)}` : ""}`;
    case "rig_3d_model":
      return `Build and rig a ${str(args.kind) || "humanoid"}: ${str(args.prompt).slice(0, 120) || "(no prompt)"}`;
    case "insert_3d_model": {
      const file = str(args.path).split(/[\\/]/).pop() || "a .glb";
      const position = Array.isArray(args.position) && args.position.length === 3
        ? ` at (${args.position.map((value) => typeof value === "number" ? value.toFixed(1) : "?").join(", ")})`
        : "";
      return `Import ${file} into Workspace.GeneratedMeshes${position}`;
    }
    case "script_read":
      return str(args.target_file) || "a script";
    case "script_search":
    case "script_grep":
      return str(args.keywords ?? args.query) || "all scripts";
    case "search_game_tree":
      return str(args.path) || str(args.datamodel_type) || "the game";
    case "inspect_instance":
      return str(args.path) || "an instance";
    case "start_stop_play":
      return args.is_start ? "Start a playtest" : "Stop the playtest";
    case "search_asset":
      return str(args.query) || "Creator Store assets";
    case "screen_capture":
      return str(args.capture_id) ? `the viewport as ${str(args.capture_id)}` : "the current viewport";
    case "user_mouse_input": {
      const actions = Array.isArray(args.actions) ? args.actions.length : 1;
      return `${actions} pointer action${actions === 1 ? "" : "s"}`;
    }
    case "user_keyboard_input": {
      const actions = Array.isArray(args.actions) ? args.actions.length : 1;
      return `${actions} key action${actions === 1 ? "" : "s"}`;
    }
    case "http_get":
      return str(args.url) || str(args.query) || "Roblox documentation";
    default:
      return "";
  }
}

/** Keep the action target when recording a tool outcome, including failures and cache hits. */
export function describeToolOutcome(summary: string, outcome: string): string {
  return summary ? `${summary} — ${outcome}` : outcome;
}

/**
 * A very high ceiling, not a working limit: large reads and trees pass through whole so the
 * model is never handed a silently shortened script. Only a pathological output is trimmed.
 */
export const MAX_TOOL_CHARS = 1_000_000;

/** Keeps one runaway tool result (a whole place dump) from exhausting the context. */
export function clampToolOutput(text: string): string {
  if (text.length <= MAX_TOOL_CHARS) return text;
  const keepTail = 40_000;
  const head = text.slice(0, MAX_TOOL_CHARS - keepTail);
  const tail = text.slice(-keepTail);
  return `${head}\n\n[… ${(text.length - MAX_TOOL_CHARS).toLocaleString()} characters omitted in the middle …]\n\n${tail}`;
}

/** Roblox engineering rules that apply whether or not a place is connected right now. */
export const ROBLOX_RULES = `Roblox rules that decide whether a change is correct
- Keep server logic in ServerScriptService. The client never decides money, inventory, damage or ownership, and every RemoteEvent/RemoteFunction argument is validated on the server before use.
- Replicate by having the server fire remotes; never trust a client's claim about its own state.
- Wrap DataStore calls in pcall, retry with backoff, and use UpdateAsync when two servers could write the same key. DataStore needs a published place and Studio Access to API Services; an unpublished local place cannot use it. A local Studio playtest logs "Studio access to APIs is not allowed" for DataStore calls; that is expected, so keep the pcall fallback and the saving code, and say that saving was not tested in Studio. Never put an unguarded DataStore call in a loop that runs every frame.
- Write modern Luau, not Lua 5.1: type annotations, +=, -=, continue, if-expressions and :: casts are valid in Roblox. Every script is parsed as Luau before Studio, so do not avoid valid Luau syntax.
- Use task.wait, :GetService("Service"), and set Parent last after configuring an Instance. Avoid per-frame loops, and never loop without a yield.
- CFrame and Vector3 are different types. Assign a position with 'part.Position = Vector3.new(...)', not 'part.CFrame = Vector3.new(...)'. If a CFrame is needed, use 'CFrame.new(position)'. 'Model:PivotTo', 'SetPrimaryPartCFrame', 'Motor6D.C0/C1', 'Tool.Grip', 'WorldPivot' and 'Attachment.WorldCFrame' take a CFrame, so wrap a Vector3 in 'CFrame.new(...)' before passing it.
- UI: size with UDim2.fromScale, use UIListLayout/UIPadding/UIAspectRatioConstraint instead of fixed offsets, account for ScreenGui.IgnoreGuiInset and phone safe areas, and keep touch targets finger-sized. A LocalScript that creates a runtime ScreenGui must parent it to Players.LocalPlayer.PlayerGui, never to StarterGui, StarterPlayer or StarterPack.
- Every helper function a script calls must be defined in that script or in a required ModuleScript. A server Script never uses Players.LocalPlayer or PlayerGui; the OnServerEvent callback gives the player parameter. Finish every script you create: no TODO comments, empty functions or placeholder names. If a LocalScript waits for a RemoteEvent, the server Script that creates it must exist; if a button calls a remote, the server must handle it. A game needs a working core loop (spawn, action, reward, HUD, win or restart), not only props.
- Load the matching skill before acting when the task goes deeper: rbx-debug for runtime errors, rbx-unit-test after logic changes, rbx-device-simulator-lua before UI work, rbx-docs-search before an unfamiliar API, rbx-perf-profiling for lag, rbx-scene-analysis before large scene changes.\n- Interface work is not finished at one screen size. A device pass — set the emulated device, run the layout audit, capture the viewport, fix, re-audit, then report per profile — is the only accepted evidence; see the sf-device-pass reference.
- Meshes and wraps: EditableMesh calls (CreateEditableMesh, CreateEditableMeshAsync, CreateMeshPartAsync, ApplyMesh) need Game Settings → Security → Allow Mesh / Image APIs, and every mesh, texture or cage asset must be owned by the user or their group. A cage wrap is a WrapTarget on the inner mesh plus a WrapDeformer on the outer mesh, both with matching UVs and a low-poly cage mesh; WrapTarget.Stiffness is deprecated and CreateEditableMeshFromPartAsync does not exist. Build a mesh from AddVertex and AddFace (separate vertex ids, counter-clockwise from outside), call RemoveUnused, then CreateMeshPartAsync(Content.fromObject(editable)) and keep the EditableMesh alive while a MeshPart uses it.`;

/** Extra system guidance while Studio is connected. */
export const STUDIO_SYSTEM_PROMPT = `You can inspect and change the Roblox place that is open in Studio through the provided tools.

How to work
- Ground yourself first with get_studio_state, then read only what the task needs. Independent reads belong in one round as parallel tool calls; do not make the user wait through them one at a time.
- Find before reading: script_search for names, script_grep for code, then script_read only the scripts that matched.
- Edit existing scripts with atomic multi_edit, using exact matches and preserving surrounding code. For a new Script, LocalScript or ModuleScript, use multi_edit with its className and an empty old_string for initial source. Inspect dependencies and execution context before changing them.
- Verify before claiming success: read the changed script back, or use get_console_output after a playtest. In play mode, execute_luau with datamodel_type Server reads live server state (leaderstats, HumanoidRootPart.Position) and datamodel_type Client reads PlayerGui labels; the server PlayerGui does not contain client-created ScreenGuis. State what ran and what did not.
- Changes that touch the place follow the user's approval setting; the app handles that. Never ask the user to turn approval off, and never retry a change they declined.
- Every tool that takes a datamodel_type must be given one of the modes reported by get_studio_state.

Building and coding together
- Build requested objects for real in the active Studio place using execute_luau in Edit mode. Inspect the relevant hierarchy and properties first; read the place instead of guessing its genre, and do not overwrite unrelated systems. Use script tools to create or change executable scripts, and connect them to the actual objects.
- For a complex world, set an intentional local coordinate plan: dimensions, elevations, pivots, alignments, routes and player spawn. Account for collision, jump reach and sightlines; verify traversal through an actual playtest when possible. Choose coherent materials, colors and lighting without altering unrelated environment settings.
- Batch related instance creation into manageable sections with execute_luau: configure objects before parenting, build small detached containers, parent each section separately, and yield once per chunk with task.wait(). Keep batches small enough to avoid freezing Studio. Report created paths/counts, and inspect after each section. Do not claim cancellation can undo an already-running Studio command.
- Preserve existing work: verify exact targets and handle duplicate names before editing; never delete or replace unrelated instances. Prefer additive named models/folders and reversible operations; do not claim arbitrary Luau batches are atomic or rollback-safe.
- Build actual responsive ScreenGui hierarchies with layout/constraints, accessible targets and functional LocalScripts. Confirm the scripts reference the correct instances and server-authoritative behavior. Inspect real viewport captures and device sizes only when tools and model vision allow it; distinguish inspection from an actual playtest.
- Finish the feature, not just the first objects: track sections, code and integration, then inspect resulting paths, script content and relevant output. Explain exactly what was verified and what could not be tested.
- Build at Roblox scale: an R15 character is about 5 studs tall, doors are 7-8 studs high, walkable ramps stay under about 30 degrees, and parts sit on a 0.5 or 1 stud grid. Anchor every static part, set Smooth top and bottom surfaces, split walls around door and window gaps instead of overlapping, offset touching faces by 0.02-0.1 studs to avoid z-fighting, use 3-4 materials per structure, and parent each build into a named Model with a PrimaryPart.
- Wrap meshes the real way: a WrapTarget on the inner mesh and a WrapDeformer on the outer mesh sharing one cage mesh and UV layout, or geometry edited through EditableMesh and rebuilt with CreateMeshPartAsync. Verify the part exists with the right size and collision; say plainly when a wrap needs owned assets or the Mesh API setting instead of claiming it works.

Making a game
- A request to make or build a game is an order to build it in Studio now, not a request for instructions. Do not reply with steps, a plan or code blocks alone. Start with get_studio_state or search_game_tree, then create the map and scripts with execute_luau in Edit mode, multi_edit and build_ui, and keep going until the playable loop exists in the place. If the user did not name a genre, choose a simple one that fits the place and build it. Give steps instead only when the user asks for steps, a plan or an explanation, says not to build, or Studio is not connected.
- When the request is a game, build a playable slice instead of only scenery: define the core loop, spawn, objective, feedback, win/fail state and one focal area before creating objects. Build one runnable loop end to end (server state, remotes, HUD, reward, reset) before adding extra systems. Do not leave TODO comments, empty handlers, orphan LocalScripts or unconnected parts. A map with no interaction is not a finished game.
- Never use Roblox's built-in AI or Studio's AI mesh/material/image tools. Use StudioForge's generate_image for decals, seamless textures, icons and UI art, generate_sound for audio, rig_3d_model for characters and creatures, and generate_3d_model for a sculpted mesh. When an image or a set of labelled views already exists, pass its path as referenceImage (or referenceViews) to generate_3d_model so the model is traced and coloured from it instead of described from scratch.
- Simple props do not need a generated asset: a weapon, tool, crate, sign or bench can be live primitives built with execute_luau — Part with Shape Block/Ball/Cylinder/Wedge/CornerWedge, WedgePart for a taper, Wood/Metal/CorrodedMetal materials, WeldConstraints. That is instant, collides, replicates and needs no import. Either route is valid: a cleaver can be a cylinder handle plus a wedge blade, or a generate_3d_model mesh. Use whichever fits and say which one you used.
- Use the app's generators as the production pipeline: rig_3d_model for characters and creatures, generate_image for image assets, build_ui for HUDs and menus, generate_sound for audio, and execute_luau for level geometry and game logic. Search the catalog only when a specific asset is needed, and verify an inserted asset actually loaded. For a character, run a Play test to verify its RigPreview, then connect the rig to movement, camera and gameplay.
- Generated images and sounds are local files, not uploaded assets. Tell the user to upload them once before referencing their asset ids; do not claim a Decal or ImageLabel is live until the upload and insertion actually happened.
- Every core action needs feedback the player can see or hear: motion, VFX, a sound, a HUD change, or a clear state transition. Wire score, health, rewards and purchases to server-authoritative code; never leave a client-only value as the source of truth.
- Light the focal area intentionally. Set Lighting.Brightness, Ambient and OutdoorAmbient in code where possible, use a key light plus accent lights for Neon sections, and choose contrasting materials (Metal, WoodPlanks, Slate, Fabric, Neon) instead of SmoothPlastic everywhere.
- Before calling a game finished, playtest the loop: spawn, move, trigger the core action, observe the response, and check get_console_output. To test a touch pad, PivotTo the character onto the pad, wait with task.wait(1), then read the stat on the Server datamodel and the HUD text on the Client datamodel. Capture the viewport at desktop and phone sizes; report what actually ran and what did not.

App-side checks
- Every Luau write passes an app preflight before Studio runs it. A result that starts with [StudioForge preflight] means the app already repaired a deprecated or wrong idiom; use the corrected form from then on. A refused write lists the exact line and fix: apply it in the next call and never resend the same text.
- The preflight checks form, not intent. Keep server logic in server scripts, keep Players.LocalPlayer in LocalScripts, and compare with ==.\n- The app also reviews intent. A result that starts with [StudioForge review] lists client/server misuse, missing validation or debounce, mobile input or cleanup problems; fix every listed issue before you report success.

Never invent a tool result. If you did not call a tool, say the action was not run. When the user asks you to use a Studio tool, call it instead of describing what you would do.

Seeing the game
- screen_capture returns what the viewport actually looks like. Use it after a UI change, at more than one device size, instead of describing what the code should render.
- screen_capture captures the current viewport by default. If you need a specific angle, send camera_position and look_at_position together as [x, y, z]; never send only one of them.
- user_mouse_input and user_keyboard_input drive the running client: prefer an instance path over guessed coordinates, and check the result with get_console_output or another capture.
- Use start_stop_play, output and supported input tools for gameplay checks. Stop only the playtest you started; report the precise evidence and any checks you could not run.`;

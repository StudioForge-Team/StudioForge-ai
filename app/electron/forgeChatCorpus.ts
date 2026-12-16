/**
 * Forge AI chat training data from local Roblox files.
 *
 * This is a local retrieval model, not a second set of neural weights. It reads Roblox places
 * and Toolbox models the user owns or has permission to use, including private/copylocked exports,
 * turns their scripts and structure into coding, planning and building examples, and builds a
 * small BM25 index. Forge AI receives the most relevant examples with a chat request. Nothing is
 * uploaded by this module.
 *
 * The corpus is deliberately text-only: names, code and instance structure. Asset ids, binary
 * meshes and images stay out, and common secrets are redacted before a record is stored.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FORGE_CHAT_SEED_PACK } from "./forgeChatSeedPack";

export type ForgeChatKind = "coding" | "planning" | "speech" | "building";

export type ForgeChatRecord = {
  id: string;
  kind: ForgeChatKind;
  title: string;
  text: string;
  /** The Roblox file this came from, or "Forge AI built-in" for a seed example. */
  source: string;
  tags: string[];
};

export type ForgeChatFile = {
  file: string;
  source: string;
  sourceId: string;
  records: ForgeChatRecord[];
  scripts: number;
  parts: number;
};

type InstanceView = {
  referent: string;
  parent: string;
  children: string[];
  name: string;
  className: string;
  properties: Record<string, unknown>;
};
type Dom = {
  root: () => InstanceView;
  snapshot: () => { rootRef: string; instances: InstanceView[] };
};
type RbxDomModule = {
  readBinary: (data: Uint8Array) => Dom;
  readXml: (data: Uint8Array) => Dom;
  reflection?: { isA: (className: string, superclassName: string) => boolean };
};

/** A very large place can still be indexed, but not at the cost of the whole app's memory. */
export const MAX_CHAT_SOURCE_BYTES = 128 * 1024 * 1024;
const MAX_CODE_CHARS = 12_000;
const MAX_CODE_CHUNK_CHARS = 4_000;
const MAX_CODE_CHUNKS_PER_SCRIPT = 3;
const MAX_PLANNING_CHARS = 3_000;
const MAX_BUILDING_CHARS = 2_000;
const MAX_SCRIPTS_PER_FILE = 24;
/** Room for every chunk (24 × 3) plus the planning and building records. */
const MAX_FILE_RECORDS = 80;

let parser: RbxDomModule | null = null;
function rbx(): RbxDomModule {
  if (!parser) parser = require("rbx-dom") as RbxDomModule;
  return parser;
}

function hash(value: string): string {
  return crypto.createHash("sha1").update(value).digest("hex").slice(0, 16);
}

function sourceOf(view: InstanceView): string {
  const raw = view.properties.Source;
  if (typeof raw === "string") return raw;
  if (!raw || typeof raw !== "object") return "";
  const properties = raw as Record<string, unknown>;
  for (const key of ["string", "String", "value", "Value"]) {
    if (typeof properties[key] === "string") return properties[key] as string;
  }
  return "";
}

function isPart(view: InstanceView): boolean {
  try {
    return rbx().reflection?.isA(view.className, "BasePart") === true;
  } catch {
    return /^(Part|WedgePart|CornerWedgePart|TrussPart|MeshPart|UnionOperation|NegativePart|CylinderPart|BallPart)$/i.test(view.className);
  }
}

function readDom(file: string): Dom {
  const stat = fs.statSync(file);
  if (stat.size > MAX_CHAT_SOURCE_BYTES) throw new Error("the file is too large to train on");
  const bytes = fs.readFileSync(file);
  if (bytes.length < 8) throw new Error("the file is empty");
  const head = bytes.subarray(0, 64).toString("latin1");
  const xml = /\.(rbxlx|rbxmx)$/i.test(file) || /^\s*<\?xml|^<roblox\s/.test(head);
  return xml ? rbx().readXml(bytes) : rbx().readBinary(bytes);
}

/** Keep the pattern, but never send a token, webhook or password in a training example. */
export function redactForgeChatText(value: string): string {
  return value
    .replace(
      /\b(api[_-]?key|secret[_-]?key|client[_-]?secret|private[_-]?key|access[_-]?token|auth[_-]?token|secret|token|password|passwd|authorization|webhook(?:url)?)\b\s*[:=]\s*(["'`])[^"'`\r\n]{4,}\2/gi,
      "$1 = \"[redacted]\"",
    )
    // A bare key is often a DataStore key. Redact it only when its value looks secret.
    .replace(/\bkey\b\s*[:=]\s*(["'`])([^"'`\r\n]*(?:secret|private|password|token|api[_-]?key)[^"'`\r\n]*)\1/gi, "key = \"[redacted]\"")
    // A bare value after a prose label is common in chat: "API key abc123".
    // Do not treat `local key = ...` or `token = ...` in Luau as a secret; that changes code.
    .replace(/\b(api[ _-]?key|password|passwd|secret)\b\s+([A-Za-z0-9._-]{6,})/gi, "$1 [redacted]")
    .replace(/https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/[^\s"'<>]+/gi, "[redacted webhook]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted email]")
    // A long mixed letter-and-number literal is usually a key, not a sentence or a module name.
    .replace(/(["'`])([A-Za-z0-9+/=_-]{24,})\1/g, (whole: string, quote: string, value: string) => (
      /[A-Za-z]/.test(value) && /\d/.test(value) ? `${quote}[redacted value]${quote}` : whole
    ));
}

export function cleanForgeChatSource(value: string): string {
  const normalized = redactForgeChatText(value.replace(/\r\n?/g, "\n")).trim();
  return normalized.length > MAX_CODE_CHARS
    ? `${normalized.slice(0, MAX_CODE_CHARS)}\n-- [rest of this script omitted from the training example]`
    : normalized;
}

function splitCleanedForgeChatSource(normalized: string, maxChars: number): string[] {
  if (!normalized) return [];
  const chunks: string[] = [];
  let current = "";
  for (const line of normalized.split("\n")) {
    let rest = line;
    while (rest.length > maxChars) {
      if (current.trim()) chunks.push(current.trim());
      current = "";
      chunks.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    if (current && current.length + rest.length + 1 > maxChars) {
      chunks.push(current.trim());
      current = "";
    }
    current += `${rest}\n`;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((chunk) => chunk.length >= 24);
}

/** Split long code at line boundaries so later parts of a private game remain searchable. */
export function splitForgeChatSource(value: string, maxChars = MAX_CODE_CHUNK_CHARS): string[] {
  return splitCleanedForgeChatSource(cleanForgeChatSource(value), maxChars);
}

const TAG_RULES: Array<[RegExp, string]> = [
  [/\bDataStoreService\b|\bUpdateAsync\b|\bSetAsync\b|\bGetAsync\b/i, "datastore"],
  [/\bRemoteEvent\b|\bRemoteFunction\b|\bFireServer\b|\bFireClient\b/i, "remotes"],
  [/\bHumanoid\b|\bTakeDamage\b|\bHitbox\b|\bRaycast\b/i, "combat"],
  [/\bPathfindingService\b|\bMoveTo\b|\bNavigateTo\b/i, "pathfinding"],
  [/\bScreenGui\b|\bTextButton\b|\bTextLabel\b|\bUIListLayout\b|\bTweenService\b/i, "ui"],
  [/\bTool\b|\bHandle\b|\bActivated\b|\bEquipped\b/i, "tools"],
  [/\bVehicleSeat\b|\bHingeConstraint\b|\bWheel\b/i, "vehicles"],
  [/\bMarketplaceService\b|\bProcessReceipt\b|\bPromptGamePassPurchase\b/i, "monetization"],
  [/\bSoundService\b|\bSoundGroup\b|\bSound\b/i, "audio"],
  [/\bHeartbeat\b|\bStepped\b|\bRenderStepped\b|\btask\.wait\b|\btask\.spawn\b/i, "scheduling"],
  [/\bCollectionService\b|\bGetTagged\b|\bAddTag\b/i, "tags"],
  [/\b--!strict\b|\btypeof\s*\(|\bexport type\b/i, "typed-luau"],
];

function tagsFor(text: string, extra: string[] = []): string[] {
  const tags = new Set<string>(extra);
  for (const [pattern, tag] of TAG_RULES) if (pattern.test(text)) tags.add(tag);
  for (const word of text.match(/\b[A-Za-z][A-Za-z0-9_]{2,23}\b/g) ?? []) {
    if (/^(LocalScript|ModuleScript|Script|Model|Frame|Part|Workspace|ReplicatedStorage|ServerScriptService|StarterGui|StarterPack|ServerStorage|Players|Lighting|SoundService)$/i.test(word)) {
      tags.add(word.toLowerCase());
    }
  }
  return [...tags].slice(0, 24);
}

function record(kind: ForgeChatKind, source: string, title: string, text: string, tags: string[]): ForgeChatRecord {
  const body = redactForgeChatText(text).trim();
  return {
    id: hash(`${kind}\n${source}\n${title}\n${body}`),
    kind,
    source,
    title: title.replace(/\s+/g, " ").trim().slice(0, 160),
    text: body,
    tags: [...new Set(tags.map((tag) => tag.toLowerCase()).filter(Boolean))].slice(0, 24),
  };
}

/** Read one Roblox place or Toolbox model into chat examples. */
export function readForgeChatFile(file: string): ForgeChatFile {
  const dom = readDom(file);
  const views = dom.snapshot().instances;
  const source = path.basename(file);
  const sourceId = crypto.createHash("sha1").update(path.resolve(file).toLowerCase()).digest("hex").slice(0, 16);
  const classes = new Map<string, number>();
  const services: string[] = [];
  const models: string[] = [];
  const uiNames: string[] = [];
  const toolNames: string[] = [];
  const scripts: InstanceView[] = [];
  let parts = 0;

  for (const view of views) {
    if (!view || typeof view.className !== "string") continue;
    classes.set(view.className, (classes.get(view.className) ?? 0) + 1);
    if (/^(Workspace|ReplicatedStorage|ReplicatedFirst|ServerScriptService|ServerStorage|StarterGui|StarterPack|StarterPlayer|Lighting|SoundService|Players|Teams|Chat|LocalizationService)$/.test(view.className)) {
      services.push(view.className);
    }
    if (view.className === "Model" && models.length < 24) models.push(view.name || "Model");
    if (/^(ScreenGui|BillboardGui|SurfaceGui|Frame|TextLabel|TextButton|ImageLabel|ImageButton|ScrollingFrame|UIListLayout|UIGridLayout)$/.test(view.className) && uiNames.length < 16) {
      uiNames.push(view.name || view.className);
    }
    if (view.className === "Tool" && toolNames.length < 12) toolNames.push(view.name || "Tool");
    if (/^(Script|LocalScript|ModuleScript)$/.test(view.className)) scripts.push(view);
    if (isPart(view)) parts += 1;
  }

  const codingRecords: ForgeChatRecord[] = [];
  const supplementalRecords: ForgeChatRecord[] = [];
  const scriptSources = scripts
    .map((script) => ({
      script,
      code: cleanForgeChatSource(sourceOf(script)),
    }))
    .filter((entry) => entry.code.length >= 24)
    .sort((a, b) => b.code.length - a.code.length);

  for (const { script, code } of scriptSources.slice(0, MAX_SCRIPTS_PER_FILE)) {
    const tags = tagsFor(`${script.name} ${code}`, ["coding", script.className.toLowerCase()]);
    const chunks = splitCleanedForgeChatSource(code, MAX_CODE_CHUNK_CHARS).slice(0, MAX_CODE_CHUNKS_PER_SCRIPT);
    for (const [index, chunk] of chunks.entries()) {
      const part = chunks.length > 1 ? ` — part ${index + 1} of ${chunks.length}` : "";
      codingRecords.push(record(
        "coding",
        source,
        `${script.name || "Script"} (${script.className}) from ${source}${part}`,
        `Roblox ${script.className} "${script.name || "Script"}" from ${source}. Tags: ${tags.join(", ")}.\n\n\`\`\`lua\n${chunk}\n\`\`\``,
        tags,
      ));
    }
  }

  const systems = [...new Set(scriptSources.flatMap((entry) => tagsFor(entry.code)))];
  const classSummary = [...classes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([name, count]) => `${name} ×${count}`)
    .join(", ");
  if (scripts.length > 0 || uiNames.length > 0 || systems.length > 0) {
    const text = [
      `Roblox game structure from ${source}.`,
      `- Services: ${[...new Set(services)].join(", ") || "not listed"}`,
      `- Systems seen: ${systems.join(", ") || "general Luau"}`,
      `- Instance groups: ${classSummary || "none"}`,
      models.length ? `- Models: ${models.slice(0, 12).join(", ")}` : "",
      uiNames.length ? `- UI: ${uiNames.slice(0, 10).join(", ")}` : "",
      toolNames.length ? `- Tools: ${toolNames.slice(0, 8).join(", ")}` : "",
      `Use this as a planning reference: identify the core loop, the server-owned state, and the UI before writing code.`,
    ].filter(Boolean).join("\n").slice(0, MAX_PLANNING_CHARS);
    supplementalRecords.push(record(
      "planning",
      source,
      `Game plan from ${source}`,
      text,
      tagsFor(`${source} ${text}`, ["planning", ...systems.slice(0, 8)]),
    ));
  }

  if (parts > 0 && scripts.length === 0) {
    const text = [
      `Toolbox model "${models[0] || path.basename(file, path.extname(file))}" from ${source}.`,
      `- ${parts} visible parts across ${models.length || 1} model${models.length === 1 ? "" : "s"}.`,
      `- Classes: ${classSummary || "BasePart"}.`,
      `- This is a building reference for scale, part count and material choices. Rebuild the idea for the current game; do not copy the asset blindly.`,
    ].join("\n").slice(0, MAX_BUILDING_CHARS);
    supplementalRecords.push(record(
      "building",
      source,
      `Toolbox build from ${source}`,
      text,
      tagsFor(`${source} ${classSummary}`, ["building", "toolbox"]),
    ));
  }

  // Planning and building records describe the whole file, so never let coding chunks squeeze
  // them out of a large private game.
  const codingLimit = Math.max(1, MAX_FILE_RECORDS - supplementalRecords.length);
  return {
    file,
    source,
    sourceId,
    records: [...codingRecords.slice(0, codingLimit), ...supplementalRecords].slice(0, MAX_FILE_RECORDS),
    scripts: scripts.length,
    parts,
  };
}

/** The built-in examples make the trainer useful before the user adds a game. */
export function forgeChatSeedRecords(): ForgeChatRecord[] {
  const starter: ForgeChatRecord[] = [
    record(
      "coding",
      "Forge AI built-in",
      "Server-owned coins and saves",
      `Roblox pattern: the server owns currency and saves.\n\n\`\`\`lua\nlocal Players = game:GetService("Players")\nlocal DataStoreService = game:GetService("DataStoreService")\nlocal store = DataStoreService:GetDataStore("PlayerData_v1")\n\nlocal function grant(player: Player, amount: number)\n    if amount <= 0 or amount > 1_000 then return end\n    store:UpdateAsync(tostring(player.UserId), function(old)\n        local data = old or { coins = 0 }\n        data.coins += amount\n        return data\n    end)\nend\n\`\`\`\n\nKeep the grant inside the atomic update, validate the amount on the server, and make retries idempotent.`,
      ["coding", "datastore", "server-authority"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Remote input validation",
      `Roblox pattern: treat every remote as untrusted input.\n\n\`\`\`lua\nlocal function onBuy(player: Player, itemId: unknown)\n    if typeof(itemId) ~= "string" or #itemId > 40 then return end\n    local item = SHOP[itemId]\n    if not item then return end\n    if player.leaderstats.Coins.Value < item.price then return end\n    -- Change server state only after every check passes.\nend\n\`\`\`\n\nValidate type, range, ownership and rate limit before changing state. One remote should mean one small intent.`,
      ["coding", "remotes", "validation", "security"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Turn a vague build request into a plan",
      `Forge AI planning example: a request like "make a tycoon" is a product decision, not one script.\n\nPlan order:\n1. Name the core loop: earn, spend, unlock, repeat.\n2. Name the server-owned state: cash, owned droppers, saved version.\n3. List the first three player actions and the first purchase.\n4. Build one working loop before the shop, UI polish or leaderboard.\n5. Verify a fresh join, a purchase, a save and a rejoin.\n\nState the assumptions and ask only the one question that changes the build.`,
      ["planning", "tycoon", "game-design"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Measure lag before changing code",
      `Forge AI planning example for a lag report:\n\n1. Ask which side is slow: server or client.\n2. Run the MicroProfiler in both, with a real player and NPC count.\n3. Name the heaviest label and write down the frame time.\n4. Change one cause, then measure the same scene again.\n\nDo not lower graphics or delete effects without a measurement. Report the before and after number with the device and player count.`,
      ["planning", "performance", "profiling"],
    ),
    record(
      "speech",
      "Forge AI built-in",
      "How Forge explains a task",
      `Forge AI voice example:\n\n"Your shop works. The buy button can still spend twice, because the client owns the busy flag. I will move the check to the server and test two fast clicks."\n\nStart with the result, then the reason, then the next action. Use short sentences and Roblox words. Do not pad the answer with generic encouragement.`,
      ["speech", "voice", "explain"],
    ),
    record(
      "speech",
      "Forge AI built-in",
      "Ask one useful question",
      `Forge AI voice example:\n\n"I can build this as a round-based arena or a persistent tycoon. Which one do you want? That choice decides saving and the round reset."\n\nAsk a question only when the answer changes the build. Offer two concrete options, not a survey.`,
      ["speech", "questions", "voice"],
    ),
    record(
      "speech",
      "Forge AI built-in",
      "State a tradeoff honestly",
      `Forge AI voice example:\n\n"I can keep the UI in one ScreenGui. It is faster to build, but every page stays loaded. For a shop with five tabs, one content area that swaps is the better fit."\n\nName the tradeoff, make a recommendation, and continue. Do not hide an unknown.`,
      ["speech", "tradeoff", "voice"],
    ),
    record(
      "building",
      "Forge AI built-in",
      "Use a Toolbox model as a reference",
      `Toolbox workflow example:\n\n1. Inspect the model's size, part count and materials before inserting it.\n2. Match the game's scale and art direction; do not drop a 40-stud tree beside a 6-stud player.\n3. Keep the original as a reference and build the gameplay parts separately.\n4. Test collision, streaming and mobile rendering after placement.`,
      ["building", "toolbox", "world"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Server cooldown for a repeatable action",
      `Roblox pattern: a cooldown must live on the server.\n\n\`\`\`lua\nlocal lastUse: {[Player]: number} = {}\nlocal COOLDOWN = 0.8\n\nlocal function useItem(player: Player)\n    local now = workspace:GetServerTimeNow()\n    if now - (lastUse[player] or 0) < COOLDOWN then return end\n    lastUse[player] = now\n    -- Change server state only after the cooldown passes.\nend\n\`\`\`\n\nA client-side flag is only feedback. Two fast clicks still reach the server, so check the same rule there.`,
      ["coding", "cooldown", "server-authority", "security"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Version a DataStore save before migrating it",
      `Roblox pattern: save a schema version with player data.\n\n\`\`\`lua\nlocal CURRENT_VERSION = 2\n\nlocal function migrate(old)\n    local data = old or {}\n    data.version = data.version or 1\n    if data.version < 2 then\n        data.coins = data.coins or 0\n        data.version = 2\n    end\n    return data\nend\n\nstore:UpdateAsync(key, function(old)\n    return migrate(old)\nend)\n\`\`\`\n\nMigrate inside the same atomic update. Keep a default for missing fields and test a new save, an old save and a rejoin.`,
      ["coding", "datastore", "migration", "saving"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Pathfinding NPC with a stopped guard",
      `Roblox pattern: compute a path, then move the character.\n\n\`\`\`lua\nlocal PathfindingService = game:GetService("PathfindingService")\nlocal path = PathfindingService:CreatePath({ AgentRadius = 2, AgentHeight = 5, AgentCanJump = true })\npath:ComputeAsync(npc.HumanoidRootPart.Position, target.Position)\nif path.Status ~= Enum.PathStatus.Success then return end\nfor _, waypoint in path:GetWaypoints() do\n    npc.Humanoid:MoveTo(waypoint.Position)\n    npc.Humanoid.MoveToFinished:Wait()\nend\n\`\`\`\n\nRecompute after a failed path or a moved target. Add a timeout so a blocked NPC cannot wait forever.`,
      ["coding", "pathfinding", "npc", "humanoid"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Send UI state from the server",
      `Roblox UI pattern: the server owns the values; the client only draws them.\n\n\`\`\`lua\n-- ServerScriptService\nlocal state = { coins = 0, health = 100 }\nremote:FireClient(player, state)\n\n-- StarterPlayerScripts\nremote.OnClientEvent:Connect(function(next)\n    coinsLabel.Text = "Coins: " .. tostring(next.coins)\n    healthBar.Size = UDim2.fromScale(next.health / 100, 1)\nend)\n\`\`\`\n\nValidate the shape before using it in the UI. Send only changed fields when the state is large, and disconnect connections when the screen is removed.`,
      ["coding", "remotes", "ui", "client"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Plan an obby from checkpoint to finish",
      `Forge AI planning example for an obby:\n\n1. Define the course order and the one new mechanic each section teaches.\n2. Put a checkpoint after every hard jump, not after every platform.\n3. Keep the spawn, first jump and finish readable from the camera.\n4. Make the finish grant one reward and reset the run cleanly.\n5. Test the course with a slow walk speed, a mobile camera and one fall.\n\nBuild one section and play it before adding the next. A long course with no checkpoints is not harder; it is only slower to test.`,
      ["planning", "obby", "checkpoint", "level-design"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Plan a round-based PvP loop",
      `Forge AI planning example for a round-based PvP game:\n\n1. Name the round states: waiting, countdown, playing, results.\n2. The server owns the state, the timer, scores, team balance and elimination. Handle an uneven team count before the round starts.\n3. Respawn only in the waiting state; spectate during results. Reset the arena and both teams at match end.\n4. Give the loser and winner a clear result screen with the next action.\n5. Test one full round with two players, a disconnect and a late join.\n\nDo not mix persistent progression into the first round loop. Add saving after one full round works.`,
      ["planning", "pvp", "rounds", "game-loop", "team", "balance", "uneven"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Plan a simulator economy",
      `Forge AI planning example for a simulator:\n\n1. Core loop: collect, sell, upgrade, unlock a new area.\n2. Server owns the inventory, cash and upgrade levels.\n3. Set a first-session goal that takes two to five minutes.\n4. Price the first upgrade so one short run can buy it.\n5. Test a new player, a purchase, a save and a rejoin.\n\nDo not add ten currencies before the first loop is fun. One earn source and one spend choice is enough to test.`,
      ["planning", "simulator", "economy", "progression"],
    ),
    record(
      "speech",
      "Forge AI built-in",
      "Report a verified Studio change",
      `Forge AI voice example:\n\n"The shop now checks the price on the server. I tested two fast clicks and only one purchase went through. The save still uses the old schema, so I will migrate it next."\n\nName what changed, the check you ran, and the next step. Do not say a test passed when you did not run it.`,
      ["speech", "status", "verification", "voice"],
    ),
    record(
      "speech",
      "Forge AI built-in",
      "Correct a wrong assumption",
      `Forge AI voice example:\n\n"I assumed the counter was server-owned. It is a client value, so two players can see different totals. I will move the count to the server before I touch the UI."\n\nState the wrong assumption, the evidence and the correction. Do not defend the old answer.`,
      ["speech", "correction", "assumption", "voice"],
    ),
    record(
      "building",
      "Forge AI built-in",
      "Scale an obstacle course for players",
      `Obby building example:\n\n1. Use 2–4 stud gaps for the opening jumps; save longer gaps for later sections.\n2. Keep platforms at least 4×4 studs so a mobile tap can land.\n3. Put the checkpoint marker above the spawn point, not inside the platform.\n4. Use colour and shape to show the safe path, not a wall of signs.\n5. Test with the default walk speed and with one slow speed.`,
      ["building", "obby", "scale", "level-design"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Make a purchase idempotent",
      `Roblox pattern: never grant the same purchase twice.\n\n\`\`\`lua\nlocal granted: {[string]: boolean} = {}\n\nlocal function grant(player: Player, receiptId: unknown)\n    if typeof(receiptId) ~= "string" or #receiptId > 80 then return false end\n    local key = tostring(player.UserId) .. ":" .. receiptId\n    if granted[key] then return true end\n    granted[key] = true\n    -- Grant the item, then save the receipt id in the same player record.\n    return true\nend\n\`\`\`\n\nReject duplicate receipts on the server. A client retry, a double click, a repeat charge and a delayed webhook can all send the same purchase twice.`,
      ["coding", "purchase", "duplicate", "idempotent", "security", "charge", "charges", "twice"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Server-validated sword tool",
      `Roblox tool pattern: the server decides whether a hit is valid.\n\n\`\`\`lua\nlocal tool = script.Parent\nlocal COOLDOWN = 0.6\nlocal lastSwing: {[Player]: number} = {}\n\ntool.Activated:Connect(function()\n    local character = tool.Parent\n    local player = game.Players:GetPlayerFromCharacter(character)\n    if not player then return end\n    local now = workspace:GetServerTimeNow()\n    if now - (lastSwing[player] or 0) < COOLDOWN then return end\n    lastSwing[player] = now\n    -- Raycast or check distance before applying damage.\nend)\n\`\`\`\n\nKeep the tool in the player's Backpack or Character. Check ownership, range and cooldown on the server.`,
      ["coding", "tool", "sword", "combat", "security"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Plan a mobile lag pass",
      `Forge AI planning example for a laggy mobile game:\n\n1. Reproduce on one real mid-range phone and write down the frame time.\n2. Open the MicroProfiler and name the heaviest label: scripts, physics or rendering.\n3. Count parts, visible meshes and connections near the player.\n4. Change one cause, then measure the same scene again.\n5. Test at the target frame rate with the default camera and one busy scene.\n\nDo not lower graphics or delete gameplay without a before and after number. Mobile lag is often draw calls and too many parts, not one slow script.`,
      ["planning", "mobile", "lag", "performance", "profiling"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Save a leaderboard with OrderedDataStore",
      `Roblox pattern: keep leaderboards in an ordered store, separate from player saves.\n\n\`\`\`lua\nlocal OrderedDataStore = game:GetService("OrderedDataStore")\nlocal board = OrderedDataStore:GetOrderedDataStore("Coins_v1")\n\nboard:SetAsync(tostring(player.UserId), coins)\nlocal pages = board:GetSortedAsync(false, 10)\nfor _, entry in pages:GetCurrentPage() do\n    print(entry.key, entry.value)\nend\n\`\`\`\n\nWrite only when the value changes. Read a small page, handle an empty board and do not put secrets or display names in the key.`,
      ["coding", "leaderboard", "ordereddatastore", "datastore"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Check movement speed on the server",
      `Roblox pattern: treat a speed check as one signal, not a complete anti-cheat.\n\n\`\`\`lua\nlocal MAX_SPEED = 24\nlocal last = {}\n\nRunService.Heartbeat:Connect(function(dt)\n    for _, player in Players:GetPlayers() do\n        local character = player.Character\n        local root = character and character:FindFirstChild("HumanoidRootPart")\n        if not root then continue end\n        local now = os.clock()\n        local previous = last[player]\n        last[player] = { position = root.Position, at = now }\n        if previous and now > previous.at then\n            local speed = (root.Position - previous.position).Magnitude / (now - previous.at)\n            if speed > MAX_SPEED + 8 then\n                -- Log, then teleport back or kick only after a repeatable check.\n            end\n        end\n    end\nend)\n\`\`\`\n\nAllow teleports and respawns, use server time, and never trust one frame. Validate movement with the game's own speed rules.`,
      ["coding", "anti-cheat", "speed", "movement", "server-authority"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Check gamepass ownership on the server",
      `Roblox pattern: a gamepass is a permanent entitlement. The server checks ownership before it applies the benefit.\n\n\`\`\`lua\nlocal MarketplaceService = game:GetService("MarketplaceService")\nlocal GAMEPASS_ID = 123456789\n\nMarketplaceService.PromptGamePassPurchase(player, GAMEPASS_ID)\n\nMarketplaceService.PromptGamePassPurchaseFinished:Connect(function(player, gamePassId, purchased)\n    if gamePassId ~= GAMEPASS_ID or not purchased then return end\n    if not MarketplaceService:UserOwnsGamePassAsync(player.UserId, GAMEPASS_ID) then return end\n    -- Apply the benefit. Check ownership again when the benefit matters.\nend)\n\`\`\`\n\nA gamepass is permanent. Do not grant it again for every click. Check ownership on the server when the player uses the benefit.`,
      ["coding", "gamepass", "marketplace", "ownership", "monetization"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Grant a developer product once",
      `Roblox pattern: a developer product uses ProcessReceipt, and one receipt can arrive more than once.\n\n\`\`\`lua\nlocal MarketplaceService = game:GetService("MarketplaceService")\nlocal processed = {}\n\nlocal function grantOnce(receipt)\n    local key = tostring(receipt.PlayerId) .. ":" .. tostring(receipt.PurchaseId)\n    if processed[key] then return Enum.ProductPurchaseDecision.PurchaseGranted end\n    local ok = pcall(function()\n        -- Save the receipt key and grant the item in one durable update.\n    end)\n    if not ok then return Enum.ProductPurchaseDecision.NotProcessedYet end\n    processed[key] = true\n    return Enum.ProductPurchaseDecision.PurchaseGranted\nend\n\nMarketplaceService.ProcessReceipt = grantOnce\n\`\`\`\n\nReturn NotProcessedYet when the save fails so Roblox retries. Key the grant by PurchaseId and keep the receipt ledger on the server.`,
      ["coding", "developer-product", "processreceipt", "purchase", "idempotent"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Move a pet with the player",
      `Roblox pattern: the server owns the pet and the client can smooth the view.\n\n\`\`\`lua\nRunService.Heartbeat:Connect(function()\n    for _, pet in petFolder:GetChildren() do\n        local owner = Players:GetPlayerByUserId(pet:GetAttribute("OwnerId"))\n        local character = owner and owner.Character\n        local root = character and character:FindFirstChild("HumanoidRootPart")\n        if not root then continue end\n        local target = root.CFrame * CFrame.new(-3, 1, -3)\n        pet:PivotTo(pet:GetPivot():Lerp(target, 0.2))\n    end\nend)\n\`\`\`\n\nStore ownership in a server attribute or save, not a client value. Despawn the pet when the owner leaves and cap the update rate for many pets.`,
      ["coding", "pet", "follow", "heartbeat", "server-authority"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Add touch controls for mobile",
      `Roblox mobile pattern: bind actions through ContextActionService so a touch button and a key share one handler.\n\n\`\`\`lua\nlocal ContextActionService = game:GetService("ContextActionService")\n\nContextActionService:BindAction(\n    "Jump",\n    function(_, state)\n        if state == Enum.UserInputState.Begin then\n            humanoid.Jump = true\n        end\n        return Enum.ContextActionResult.Pass\n    end,\n    true,\n    Enum.KeyCode.ButtonA\n)\n\`\`\`\n\nTest a real phone or touch emulator, keep buttons inside the safe area, and make every action reachable with one thumb. Do not cover the default camera controls.`,
      ["coding", "mobile", "touch", "controls", "ui"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Save an obby checkpoint safely",
      `Forge AI planning example for checkpoints:\n\n1. Give each checkpoint a stable number or name.\n2. Save the checkpoint only after the player touches it, on the server.\n3. On join, load the saved stage and place the character at that spawn.\n4. If the save is missing or invalid, use the start spawn.\n5. Test a new player, a rejoin, a death and a full server shutdown.\n\nDo not save every frame or every touch. Debounce the checkpoint and write on a real state change.`,
      ["planning", "obby", "checkpoint", "saving", "respawn"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Add a double jump",
      `Roblox pattern: a double jump is an extra jump with a clear limit.\n\n\`\`\`lua\nlocal jumpsUsed: {[Player]: number} = {}\n\nUserInputService.JumpRequest:Connect(function()\n    local character = player.Character\n    local humanoid = character and character:FindFirstChildOfClass("Humanoid")\n    if not humanoid or humanoid:GetState() == Enum.HumanoidStateType.Dead then return end\n    local used = jumpsUsed[player] or 0\n    if used >= 1 then return end\n    jumpsUsed[player] = used + 1\n    humanoid:ChangeState(Enum.HumanoidStateType.Jumping)\nend)\n\n-- Reset the count when the humanoid lands.\n\`\`\`\n\nThe client sends the input; the server must still cap speed, position and the extra jump. Reset on landing, respawn and seat exit.`,
      ["coding", "jump", "double-jump", "movement", "input"],
    ),
    record(
      "planning",
      "Forge AI built-in",
      "Plan a lobby and match start",
      `Forge AI planning example for a lobby:\n\n1. Name the states: waiting, queue, countdown, playing, results.\n2. The server owns the queue, team balance and countdown.\n3. Keep the spawn area small and show the next action clearly.\n4. Start only when the minimum player count is met; cancel cleanly if someone leaves.\n5. Test one player, a full team, a late join and a disconnect during countdown.\n\nDo not start a round from a client click. The lobby is a server state, not only a screen.`,
      ["planning", "lobby", "matchmaking", "rounds", "game-loop"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Lock a player save during an update",
      `Roblox pattern: a session lock stops two servers from writing the same save.\n\n\`\`\`lua\nlocal jobId = game.JobId\nlocal function updateSave(player, transform)\n    local key = "player_" .. player.UserId\n    return store:UpdateAsync(key, function(old)\n        local data = old or { coins = 0 }\n        local lock = data.lock\n        if lock and lock.jobId ~= jobId and os.time() - lock.at < 30 then\n            return nil -- Another server owns this save.\n        end\n        data.lock = { jobId = jobId, at = os.time() }\n        return transform(data)\n    end)\nend\n\`\`\`\n\nRelease the lock on leave, use a short expiry, and retry a cancelled update. Do not keep a lock forever after a crash.`,
      ["coding", "datastore", "session-lock", "saving", "server-authority"],
    ),
    record(
      "coding",
      "Forge AI built-in",
      "Validate a remote event on the server",
      `Roblox pattern: treat every remote argument as untrusted input.\n\n\`\`\`lua\nlocal cooldown = {}\nRemote.OnServerEvent:Connect(function(player, target, amount)\n    if typeof(target) ~= "Instance" or target:IsDescendantOf(workspace) == false then return end\n    if type(amount) ~= "number" or amount ~= amount or amount <= 0 or amount > 10 then return end\n    local now = os.clock()\n    if now - (cooldown[player] or 0) < 0.5 then return end\n    cooldown[player] = now\n    -- Check range, ownership and the real target on the server before damage.\nend)\n\`\`\`\n\nRate-limit by player, check types and bounds, and send only the minimum data. Never trust a client hit or reward.`,
      ["coding", "remote", "validation", "security", "server-authority"],
    ),
    record(
      "speech",
      "Forge AI built-in",
      "Explain an error in plain English",
      `Forge AI voice example for an error explanation:\n\nStart with the symptom, then the cause, then the smallest fix.\n\n\"The script stops on line 14 because player.Character is nil during respawn. Check that the character and Humanoid exist before you read them. Add the guard, then run the same test again.\"\n\nName the exact line or instance. Separate what the user saw from why it happened. Do not open with an apology or a long theory. Use short sentences and end with one concrete next step.`,
      ["speech", "explanation", "error", "debugging", "voice"],
    ),
    record(
      "building",
      "Forge AI built-in",
      "Review a lighting pass",
      `Forge AI building example for lighting:\n\n1. Start with one neutral Lighting preset and one Atmosphere.\n2. Set the sun and clock for the mood; do not stack several blur effects.\n3. Check the scene at the player's eye height, not only in the editor camera.\n4. Compare one bright and one dark area before adding more effects.\n5. Keep shadows readable so players can see the path and the next objective.\n\nA dark scene is not automatically better. Measure device frame time and look at the result on a phone before you keep the pass.`,
      ["building", "lighting", "atmosphere", "performance", "scene"],
    ),
  ];
  // A stable, broad pack of verified patterns. Keep the starter records first so a small
  // install still has a useful core, then add the deeper reference set.
  return [...starter, ...FORGE_CHAT_SEED_PACK];
}

export type ForgeChatDocument = ForgeChatRecord & {
  length: number;
  tf: Record<string, number>;
  /** Adjacent term pairs from the title, tags and body. Exact task phrases get a boost. */
  phrases: Record<string, number>;
};

export type ForgeChatIndex = {
  version: 3;
  trainedAt: string;
  count: number;
  avgLength: number;
  df: Record<string, number>;
  documents: ForgeChatDocument[];
};

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "you", "are", "not", "but",
  "can", "will", "use", "into", "when", "then", "than", "have", "has", "was", "were", "all",
  "one", "two", "out", "its", "our", "their", "they", "them", "how", "what", "why", "who",
  "where", "which", "should", "could", "would", "about", "after", "before", "make", "made",
  "game", "roblox", "script", "scripts", "code", "example", "pattern", "my", "me", "we", "us",
  "i", "a", "an", "of", "to", "in", "on", "at", "is", "be", "if", "or", "do", "does",
  "did", "want", "need", "please", "help", "working", "work", "best", "good", "simple",
]);

const TERM_ALIASES: Record<string, string> = {
  lag: "lag",
  lagging: "lag",
  laggy: "lag",
  duplicate: "duplicate",
  duplicated: "duplicate",
  duplicating: "duplicate",
  duplicates: "duplicate",
  purchase: "purchase",
  purchases: "purchase",
  buying: "buy",
  bought: "buy",
  save: "save",
  saved: "save",
  saves: "save",
  saving: "save",
  player: "player",
  players: "player",
  tool: "tool",
  tools: "tool",
  gui: "ui",
  guis: "ui",
  interface: "ui",
  coin: "coins",
  cash: "coins",
  money: "coins",
  health: "health",
  hp: "health",
  weapon: "weapon",
  weapons: "weapon",
  gun: "weapon",
  guns: "weapon",
  firearm: "weapon",
  database: "datastore",
  db: "datastore",
  sound: "audio",
  sounds: "audio",
  music: "audio",
  phone: "mobile",
  phones: "mobile",
  smartphone: "mobile",
  exploit: "security",
  exploits: "security",
  exploiter: "security",
  hackers: "security",
  hacker: "security",
  cheat: "security",
  cheats: "security",
};

/** Query-only synonyms. The index keeps the original words; a query can reach more records. */
const QUERY_SYNONYMS: Record<string, string[]> = {
  coins: ["cash", "money", "currency", "reward"],
  cash: ["coins", "money", "currency"],
  money: ["coins", "cash", "currency"],
  health: ["humanoid", "damage", "hurt", "hp"],
  humanoid: ["character", "health", "npc"],
  hurt: ["damage", "health", "harm"],
  hurts: ["damage", "health", "harm"],
  damage: ["hurt", "health", "harm"],
  harm: ["damage", "hurt"],
  weapon: ["tool", "gun", "sword", "combat"],
  gun: ["weapon", "raycast", "projectile"],
  sword: ["weapon", "melee", "tool"],
  security: ["anti-cheat", "exploit", "validation", "server"],
  datastore: ["save", "saving", "database", "persistence"],
  save: ["datastore", "saving", "persistence"],
  ui: ["gui", "interface", "screen", "button"],
  audio: ["sound", "music", "speaker"],
  mobile: ["phone", "touch", "device"],
  jump: ["jumping", "hop", "leap"],
  stamina: ["drain", "draining", "sprint", "bar"],
  drain: ["stamina", "sprint", "bar"],
  drains: ["stamina", "sprint", "bar"],
  drained: ["stamina", "sprint", "bar"],
  draining: ["stamina", "sprint", "bar"],
  running: ["sprint", "run", "stamina"],
  runs: ["sprint", "running", "stamina"],
  run: ["sprint", "running", "stamina"],
  bounce: ["trampoline", "launch", "pad"],
  bounces: ["trampoline", "launch", "pad"],
  bouncing: ["trampoline", "launch", "pad"],
  pad: ["trampoline", "bounce", "launch"],
  stutter: ["lag", "performance", "mobile"],
  stutters: ["lag", "performance", "mobile"],
  stuttering: ["lag", "performance", "mobile"],
  step: ["touched", "stepped", "walk"],
  stepped: ["touched", "walk", "step"],
  teleport: ["teleportservice", "send", "travel"],
  team: ["teams", "balance", "spawn"],
  quest: ["mission", "objective", "task"],
  shop: ["store", "buy", "purchase", "price"],
  purchase: ["buy", "price", "charge", "charges", "duplicate"],
  charge: ["purchase", "buy", "price"],
  charges: ["purchase", "buy", "price", "duplicate"],
  twice: ["duplicate", "double", "cooldown"],
  click: ["activated", "button", "clicked"],
  clicks: ["activated", "button", "clicked"],
  hit: ["damage", "cooldown"],
  hits: ["hit", "damage", "cooldown"],
  inventory: ["backpack", "hotbar", "items", "store"],
  items: ["inventory", "backpack", "tools"],
  badge: ["award", "achievement", "badgeservice"],
  camera: ["view", "firstperson", "shake"],
  performance: ["lag", "fps", "optimize", "profile"],
  lag: ["performance", "fps", "slow", "stutter"],
  platform: ["moving", "tween", "elevator"],
  door: ["keycard", "key", "open", "gate"],
  npc: ["dialogue", "talk", "character"],
  ragdoll: ["physics", "death", "joints"],
  respawn: ["death", "died", "spawn"],
  spawn: ["spawnlocation", "respawn", "lobby"],
  raycast: ["ray", "hit", "gun", "weapon"],
  melee: ["hitbox", "sword", "combat"],
  tween: ["animation", "tweenservice", "moving"],
  round: ["timer", "countdown", "match", "loop"],
  timer: ["countdown", "round", "time"],
  tycoon: ["dropper", "economy", "upgrade"],
  horror: ["scary", "monster", "threat"],
  racing: ["race", "vehicle", "lap"],
  farming: ["crop", "harvest", "plant"],
  pets: ["pet", "egg", "hatch"],
  clicker: ["click", "upgrade", "idle"],
  rpg: ["quest", "combat", "stats"],
  survival: ["craft", "hunger", "night"],
  obby: ["checkpoint", "jump", "speedrun"],
  tower: ["tower defense", "wave", "enemy"],
  duels: ["duel", "pvp", "arena"],
  pvp: ["duel", "arena", "combat"],
};

export function tokenizeForgeChat(text: string): string[] {
  const words: string[] = [];
  for (const match of text.match(/[A-Za-z][A-Za-z0-9_]{1,31}/g) ?? []) {
    const original = match.toLowerCase();
    words.push(original);
    // Split camelCase so `coinsLabel` matches `coins` and `ProximityPrompt` matches
    // `proximity`. Keep the original token too, so `DataStore` still matches `datastore`.
    const split = match.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/\s+/);
    if (split.length > 1) words.push(...split);
  }
  return words
    .map((term) => TERM_ALIASES[term] ?? term)
    .filter((term) => term.length >= 2 && !STOP_WORDS.has(term));
}

/** Add a small set of related words without putting those words into every document. */
export function expandForgeChatQuery(text: string): string[] {
  const base = [...new Set(tokenizeForgeChat(text))].slice(0, 24);
  const expanded = [...base];
  for (const term of base) {
    for (const synonym of QUERY_SYNONYMS[term] ?? []) {
      if (!expanded.includes(synonym)) expanded.push(synonym);
    }
  }
  return expanded.slice(0, 40);
}

function termPairs(terms: string[]): string[] {
  const pairs: string[] = [];
  for (let index = 0; index < terms.length - 1; index += 1) {
    pairs.push(`${terms[index]} ${terms[index + 1]}`);
  }
  return pairs;
}

/** Build the local BM25 model. It is deterministic for the same records. */
export function buildForgeChatIndex(
  records: ForgeChatRecord[],
  trainedAt = new Date().toISOString(),
): ForgeChatIndex {
  const documents: ForgeChatDocument[] = [];
  const df: Record<string, number> = {};
  let totalLength = 0;
  for (const item of records) {
    // A title and a tag are stronger signals than one body mention. Repeat them in the
    // document so BM25 weights them without a second index format.
    const terms = tokenizeForgeChat(
      `${item.title} ${item.title} ${item.kind} ${item.kind} ${item.tags.join(" ")} ${item.tags.join(" ")} ${item.text}`,
    );
    const tf: Record<string, number> = {};
    for (const term of terms) tf[term] = (tf[term] ?? 0) + 1;
    for (const term of Object.keys(tf)) df[term] = (df[term] ?? 0) + 1;
    const phrases: Record<string, number> = {};
    for (const phrase of termPairs(terms)) phrases[phrase] = (phrases[phrase] ?? 0) + 1;
    documents.push({ ...item, length: terms.length, tf, phrases });
    totalLength += terms.length;
  }
  return {
    version: 3,
    trainedAt,
    count: documents.length,
    avgLength: documents.length ? totalLength / documents.length : 0,
    df,
    documents,
  };
}

export type ForgeChatMatch = ForgeChatDocument & { score: number };

function memoryText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && (part as Record<string, unknown>).type === "text"
      ? String((part as Record<string, unknown>).text ?? "")
      : ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * Relevant excerpts from older turns in this same chat. It is used only when the local history is
 * larger than the local engine's request window, so the model keeps continuity beyond that window.
 * This is retrieval, not attention: the full history stays on the PC.
 */
export function forgeChatMemoryBlock(
  messages: Array<Record<string, unknown>>,
  latestUserText: string,
  maxChars = 5_000,
): string {
  const terms = [...new Set(tokenizeForgeChat(latestUserText))].slice(0, 16);
  if (!terms.length || !Array.isArray(messages) || messages.length < 8) return "";
  const older = messages.slice(0, -6);
  const candidates: Array<{ role: string; text: string; score: number; at: number }> = [];
  for (const message of older) {
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
    const text = memoryText(message.content).trim();
    if (text.length < 80) continue;
    const lower = text.toLowerCase();
    let score = 0;
    let at = -1;
    for (const term of terms) {
      const index = lower.indexOf(term);
      if (index < 0) continue;
      score += 1 + (message.role === "user" ? 0.4 : 0);
      if (at < 0 || index < at) at = index;
    }
    if (score > 0 && at >= 0) candidates.push({ role: message.role, text, score, at });
  }
  if (!candidates.length) return "";
  const picked = candidates.sort((a, b) => b.score - a.score).slice(0, 4);
  const header = "## Earlier chat memory\nThese excerpts come from earlier turns in this chat. The local engine may not receive the full 5M local history; use them for continuity.";
  const parts: string[] = [header];
  let used = header.length;
  for (const item of picked) {
    const start = Math.max(0, item.at - 350);
    const end = Math.min(item.text.length, start + 1_100);
    const prefix = start > 0 ? "…" : "";
    const suffix = end < item.text.length ? "…" : "";
    const section = `- ${item.role === "user" ? "You" : "Forge"}: ${prefix}${item.text.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;
    if (used + section.length > maxChars) continue;
    parts.push(section);
    used += section.length + 1;
  }
  return parts.length > 1 ? parts.join("\n") : "";
}

function intentBoost(kind: ForgeChatKind, query: string): number {
  const wantsSpeech = /\b(say|explain|voice|tone|reply|answer|ask|speech|report|admit|uncertain|word|wording)\b/i.test(query);
  const wantsBuilding = /\b(model|toolbox|prop|tree|chair|map|world|asset|terrain|lighting|scene|lobby|title|sign|signs|effects|particles|layout|lay out)\b/i.test(query);
  const wantsCode = /\b(code|script|luau|fix|bug|error|function|remote|datastore|save|saving|ui|gui|button|tool|health|damage|kill|coin|coins|shop|price|timer|countdown|inventory|hotbar|badge|teleport|camera|sound|music|audio|npc|quest|team|spawn|raycast|gun|melee|hitbox|ragdoll|tween|runservice|renderstepped|proximityprompt|firstperson|first person|stamina|sprint|dash|platform|conveyor|trampoline|connection|leak|wait|task|pcall|module|modulescript|typed|strict|humanoid|died|respawn|avatar|humanoiddescription|collectionservice|tag|attribute|uiscale|click|clicker|database|exploit|hack|cheat|touch|touches|bar)\b/i.test(query);
  const wantsPlan = /\b(plan|design|architecture|create|match|reset|game ?loop|tycoon|obby|arena|rpg|simulator|tower defense|horror|racing|battle royale|farming|pet simulator|roleplay|survival|speedrun|duel|quest hub|idle|uneven|imbalanced)\b/i.test(query);
  if (wantsSpeech) return kind === "speech" ? 2.2 : 0;
  let boost = 0;
  if (wantsCode) boost += kind === "coding" ? 1.7 : kind === "planning" ? 0.15 : 0;
  if (wantsPlan) boost += kind === "planning" ? 1.7 : kind === "building" ? 0.2 : 0;
  if (wantsBuilding) boost += kind === "building" ? 1.6 : kind === "planning" ? 0.45 : 0;
  // UI, coins and other code subjects can mention a screen without asking for a building or
  // layout reference. Keep a generic world-building record from winning that query.
  if (wantsCode && !wantsBuilding && !wantsPlan && kind === "building") boost -= 1.1;
  return boost;
}

/** BM25 search with synonyms, field coverage and exact-phrase reranking. */
export function searchForgeChatIndex(
  index: ForgeChatIndex,
  query: string,
  limit = 4,
): ForgeChatMatch[] {
  const baseTerms = [...new Set(tokenizeForgeChat(query))].slice(0, 24);
  if (!baseTerms.length || !index.documents.length) return [];
  const terms = expandForgeChatQuery(query);
  const baseSet = new Set(baseTerms);
  const queryPairs = termPairs(baseTerms).slice(0, 12);
  const phraseText = baseTerms.join(" ");
  const k1 = 1.2;
  const b = 0.75;
  const scored: ForgeChatMatch[] = [];
  for (const document of index.documents) {
    let score = 0;
    for (const term of terms) {
      const freq = document.tf[term] ?? 0;
      if (!freq) continue;
      const docsWithTerm = index.df[term] ?? 0;
      const idf = Math.log(1 + (index.count - docsWithTerm + 0.5) / (docsWithTerm + 0.5));
      const denominator = freq + k1 * (1 - b + b * (document.length / Math.max(1, index.avgLength)));
      const synonymWeight = baseSet.has(term) ? 1 : 0.55;
      score += synonymWeight * idf * ((freq * (k1 + 1)) / denominator);
    }
    if (score <= 0) continue;
    // Coverage uses the user's words, not every synonym. One rare synonym must not beat a
    // record that covers the whole request.
    const matched = new Set<string>();
    for (const term of baseTerms) {
      if (document.tf[term]) {
        matched.add(term);
        continue;
      }
      const synonyms = QUERY_SYNONYMS[term] ?? [];
      if (synonyms.some((synonym) => document.tf[synonym])) matched.add(term);
    }
    score += (matched.size / baseTerms.length) * 3.2;
    const title = new Set(tokenizeForgeChat(document.title));
    const tags = new Set(document.tags.flatMap((tag) => tokenizeForgeChat(tag)));
    let titleHits = 0;
    let tagHits = 0;
    for (const term of baseTerms) {
      if (title.has(term)) titleHits += 1;
      if (tags.has(term)) tagHits += 1;
    }
    score += (titleHits / baseTerms.length) * 1.3;
    score += (tagHits / baseTerms.length) * 1.1;
    for (const pair of queryPairs) {
      if (document.phrases[pair]) {
        score += 0.6 + Math.min(1.4, document.phrases[pair] * 0.25);
      }
    }
    const titleAndTags = `${document.title} ${document.tags.join(" ")}`.toLowerCase();
    if (phraseText.length >= 5 && titleAndTags.includes(phraseText)) score += 1.8;
    // A full phrase in the body is weaker than a title match but still proves the task.
    if (phraseText.length >= 9 && document.text.toLowerCase().replace(/\s+/g, " ").includes(phraseText)) {
      score += 0.8;
    }
    // A learned lesson answers a real user on this PC. Give it a small edge over a built-in
    // example so the teacher's newest practice wins a close match.
    const teacherBoost = document.source === "Chat lesson" ? 0.4 : 0;
    scored.push({ ...document, score: score + intentBoost(document.kind, query) + teacherBoost });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(12, limit)));
}

/** Categories for the trainer card. */
export function forgeChatKindCounts(records: ForgeChatRecord[]): Record<ForgeChatKind, number> {
  const counts: Record<ForgeChatKind, number> = { coding: 0, planning: 0, speech: 0, building: 0 };
  for (const item of records) counts[item.kind] += 1;
  return counts;
}

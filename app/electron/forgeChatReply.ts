/**
 * Fast local checks for a finished chat reply from any model.
 *
 * Free models write good Luau most of the time, but they can leave `wait()`, a lowercase
 * method name, a missing bracket, a missing helper or client-only code on the server. This
 * module runs the same Luau preflight that guards Studio writes on the fenced code in a chat
 * answer. Safe repairs are applied in place; a definite error gives the turn one clear
 * correction request. A check failure must never break a reply.
 */
import { preflightLuau, type LuauContext } from "./luauPreflight";
import { reviewRobloxCode } from "./robloxReview";

export type ForgeChatReplyCheck = {
  /** The reply with safe Luau repairs applied. */
  text: string;
  fixes: string[];
  errors: string[];
};

export type ForgeChatReplyOptions = {
  /** The user request this reply answers, for code-need and follow-up checks. */
  request?: string;
  /** Recent chat before the request, so a short follow-up keeps its subject. */
  context?: string;
  /** False when a Studio write already did the work for this turn. */
  codeExpected?: boolean;
};

const WANTS_CODE_EXCLUDE = /\b(?:plan|planning|steps|step[- ]by[- ]step|checklist|roadmap|outline|explain|explanation|what is(?!\s+(?:wrong|broken|bad|the (?:error|bug|problem)))|what are(?!\s+wrong)|what does|difference|compare|comparison|review|feedback|opinion|how should (?:i|you|forge)|wording|tone|voice|say|tell me about|describe|overview|guide)\b/i;
const PLAIN_QUESTION = /\b(?:how many|how much|calculate|solve|what(?:'s| is) the (?:answer|result|total|sum|difference)|in plain (?:english|words)|step[- ]by[- ]step|without (?:writing )?code|no code)\b/i;
const CODE_WORD = /\b(?:script|luau|lua|code|function|module|snippet)\b/i;
const CODE_VERB = /\b(?:how (?:do|can|would|should) (?:i|you|we)|make|create|build|add|write|implement|show me|give me|need|fix|repair|debug|solve|stop|prevent|validate|save)\b/i;
const CODE_EVIDENCE = /\b(?:code|script|luau|lua|function|module|modulescript|snippet|remote ?event|remotes?|datastore|data ?store|gui|screen ?gui|ui|tool|sword|gun|raycast|hitbox|tween|tweenservice|cframe|vector3|model|models|runs?service|humanoid|leaderstats|touch controls|touch|touched|button|kill brick|stamina|sprint|jump|jumping|progress|blocks?|basepart|(?:disappear\w*|vanish\w*|fall(?:ing)?)\s+parts?|part\s+(?:disappear|vanish|fall|move|spin|touch|kill)|anchored|pads?|reward\s*parts?|dash|keycard|platform|conveyor|trampoline|coins?|cash|money|health\s*bar|hp\s*bar|hotbar|inventory|npc|quests?|shop|timers?|round timer|rounds?|teams?|teleport(?:er)?|badge|sound|music|camera|first person|local ?player|leaderboard|pet|double jump|melee|ragdoll|spawn|avatar|collectionservice|attribute|cooldown|mobile|gamepass|developer product|purchase|proximity ?prompt|safe ?zone|damag(?:e|es|ed|ing)|hurt|waves?|enem(?:y|ies)|waypoints?|day ?night|day and night|night cycle|multiple values|player data|per player|data\s+sav(?:e|es|ed|ing)|sav(?:e|es|ed|ing)\s+(?:data|progress|coins|values|player)|projectile|flashlight|dialogue|findfirstchild|waitforchild|attempt to index|nil|health\s*bar|speed\s*(?:boost\s*)?pad|boost\s*pad|speed\s*boost|checkpoint|door|trap|spikes?|ladder|medkit|health\s*pack|heal(?:ing)?\s*(?:pad|pack)|regen\w*|moving\s+platform|platform\s+that\s+moves|moving\s+part|conveyor|belt|player\s+(?:joins?|leaves?|leaving|joining|joined)|playeradded|playerremoving|getplayers|kill\s*wall|death\s*wall|wall\s+that\s+kills|ores?|gems?|crystals?|spin\w*|rotat\w*|kill\s+counter|death\s+counter|unable\s+to\s+cast|cast\s+value|script\s+timeout|exhausted\s+allowed|httpservice|http\s*403|\b403\b|infinite\s+yield|valid\s+member|argument\s*#?\d*\s*missing|missing\s+or\s+nil)\b/i;
const PROBLEM_SIGNAL = /\b(?:error|errors|bug|bugs|broken|crash(?:es|ed)?|nil|duplicat(?:e|es|ed|ing)|spam(?:med|ming)?|leak(?:s|ing)?|twice|not working|doesn'?t|does not|didn'?t|did not|won'?t|will not|can'?t|cannot|disappear(?:s|ed)?|lose|loses|lost|stuck|freeze|frozen|fail(?:s|ed|ing)?|wrong|invalid|hurt|hurts|harm|damage|damages|bounce|bounces|falls? through|clips? through|not follow\w*|never (?:plays?|works?|stops?|fires?|shows?|saves?|loads?|spawns?|ends?|finishes?|opens?|closes?)|infinite\s+yield|not\s+a\s+valid\s+member|missing\s+argument|unable\s+to\s+cast|cast\s+value|http\s*403|forbidden|exhausted\s+allowed|script\s+timeout)\b/i;
const PLACEMENT_NOTE = /\b(?:LocalScript|local ?script|ModuleScript|module ?script|client ?script|server ?script|StarterPlayerScripts|StarterCharacterScripts|StarterGui|StarterPack|ServerScriptService|ServerStorage|ReplicatedStorage|PlayerGui)\b/i;
// Requests that a StudioForge tool performs (assets, Studio actions, Studio reads).
// They get a tool result, not a Luau code block, so a prose summary is the right answer.
const TOOL_ACTION_ONLY = /\b(?:3d\s+(?:model|mesh|prop|asset)|3-d\s+model|three[- ]?d\s+(?:model|mesh|prop)|generate_3d_model|edit_3d_model|generate_image|generate_sound|build_ui|rig_3d_model|insert_3d_model|execute_luau|insert\s+(?:it|the\s+model|this\s+model|the\s+glb|it\s+into\s+studio)|import\s+(?:it|the\s+model|this\s+model|the\s+glb)|\brig(?:ged)?\s+(?:a|an|the|my)?\s*\w*\s*(?:character|creature|model|dragon|humanoid|npc|robot|mech|dog|cat|wolf|fox|bear|bird|monster|animal|quadruped)|\bskeleton\b|playtest|play\s+test|screenshot|screen\s+capture|console\s+output|studio\s+state|viewport\s+capture|script_read|script_grep|search_game_tree|get_studio_state|get_console_output|screen_capture|start_stop_play)\b/i;
// An asset noun close after a make verb ("create a shop icon", "make a sword sound") means an
// asset request, even when the noun is modified by a game word such as shop or character.
const ASSET_MAKE = /\b(?:generate|build|make|create|sculpt|paint|draw|design|render|synthesize)\s+(?:me\s+)?(?:a\s+|an\s+|some\s+|the\s+|new\s+)?(?:[a-z0-9'-]+\s+){0,5}?(?:image|decal|texture|sprite|icon|art|artwork|background|banner|sound(?:\s+effect)?|music|audio|sfx|ambient\s+loop|music\s+loop|wav)\b/i;
// Structural code words keep real system requests ("make a sound system", "create a teleport
// pad with a cooldown and sound") as coding requests.
const ASSET_BLOCKERS = /\b(?:script|code|luau|lua|function|system|event|handler|save|datastore|leaderboard|cooldown|teleport\w*|pads?|keycard|quest|health\s*bar|hud|button|toggle|slider|tabs?|part|when\s+(?:clicked|touched|pressed|activated))\b/i;

/** True when the request asks for working code, not only a plan, review or explanation. */
export function forgeChatWantsCode(request: string, context = ""): boolean {
  const text = (request ?? "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (WANTS_CODE_EXCLUDE.test(text)) return false;
  // Tool requests are handled by tools that return real results, not by a code reply.
  if (TOOL_ACTION_ONLY.test(text)) return false;
  if (ASSET_MAKE.test(text) && !ASSET_BLOCKERS.test(text)) return false;
  // A help request with no shared code or error asks for debugging guidance first,
  // not a generated script.
  if (/\b(?:script|code)\b/i.test(text) && /\bhelps?\b/i.test(text) && /\b(?:does not|doesn't|isn't|is not|won't|not)\s+work/i.test(text)) return false;
  // Vague quality follow-ups ask for an upgrade plan first, not a rewrite yet.
  if (/^(?:please\s+|can\s+you\s+(?:please\s+)?|could\s+you\s+(?:please\s+)?)?(?:make\s+(?:it|this)\s+(?:better|shorter|simpler|cleaner|faster|more\s+readable)|improve\s+(?:it|this)|optimize\s+(?:it|this)|clean\s+(?:it|this)\s+up|refine\s+(?:it|this))(?:\s+please)?[!.? ]*$/i.test(text)) return false;
  const full = `${text}\n${context ?? ""}`;
  // A logic or arithmetic question is answered in words unless it also names code.
  if (PLAIN_QUESTION.test(text) && !CODE_WORD.test(full)) return false;
  const asks = CODE_VERB.test(text) || PROBLEM_SIGNAL.test(text);
  return asks && CODE_EVIDENCE.test(full);
}

type CodeBlock = {
  language: string;
  code: string;
  bodyStart: number;
  bodyEnd: number;
  before: string;
  after: string;
};

const LUAU_TAG = /^(?:lua|luau|roblox|lua5(?:\d+)?)$/i;
const CLIENT_PROSE = /\b(local\s?script|starterplayer(?:scripts)?|startergui|starterpack|playergui|client(?:-side)?|on the client)\b/i;
const SERVER_PROSE = /\b(server\s?script|serverscriptservice|serverstorage|server(?:-side)?|on the server)\b/i;
const CLIENT_CODE = /\b(?:Players\.LocalPlayer|LocalPlayer|UserInputService|ContextActionService|RenderStepped|PlayerGui|CurrentCamera|ScreenGui|TextButton|ImageButton|FireServer|InvokeServer)\b/i;
// PlayerAdded and PlayerRemoving are left out on purpose: LocalScripts use Players.PlayerAdded
// and Players.PlayerRemoving to list players, and treating those as server-only marked a correct
// client player list as a server Script ("Players.LocalPlayer is nil on the server").
const SERVER_CODE = /\b(?:DataStoreService|MemoryStoreService|MessagingService|ServerScriptService|ServerStorage|BindToClose|OnServerEvent|OnServerInvoke|FireClient|FireAllClients)\b/i;
const INVALID_API = ["StarterPlayer.StarterScript", ".ScriptContent", ".ExecutesInEditMode"];
// Code shown as the old, buggy or quoted line is evidence, not a generated answer. Do not
// rewrite it or report its deliberate defects; a block labeled as the fixed version is checked.
// Keep the labels specific: "instead of" or "use this" can appear in normal instructions for a
// generated block, so they must not mark the block as quoted.
const QUOTED_BEFORE = /\b(?:the bug|bug is|old (?:line|code|version)|current (?:line|code|version)|existing (?:line|code|version)|original (?:line|code|version)|broken (?:code|version|line)|buggy (?:code|version|line)|incorrect (?:code|line)|wrong (?:code|line)|missing (?:an? )?(?:end|then|do|in|parenthesis|bracket|quote)|(?:is|are) (?:wrong|incorrect|broken)|(?:is|are) missing\b|the (?:problem|issue) is|here(?:'s| is) the (?:bug|problem|issue)|causes? (?:the |this )?error|throws? (?:an? )?error)\b/i;
const QUOTED_AFTER = /^\s*(?:this|that|it)?\s*(?:causes?|throws?|gives?)\b[^.\n]{0,60}\berror\b/i;
const REPLACEMENT_EXPLANATION = /\b(?:fixed|corrected|working (?:code|version)|replacement|should be|use this|updated (?:code|version))\b/i;

/** Find fenced code blocks with their exact text positions. Inline triple backticks are ignored. */
function readCodeBlocks(text: string): { blocks: CodeBlock[]; unclosed: boolean } {
  const blocks: CodeBlock[] = [];
  let open: { lang: string; bodyStart: number; before: string } | null = null;
  let unclosed = false;
  const fence = /```([^\n`]*)(?:\r?\n|$)/g;
  for (const match of text.matchAll(fence)) {
    const index = match.index ?? 0;
    const info = match[1].trim();
    if (!open) {
      open = {
        lang: (info.split(/\s+/)[0] ?? "").toLowerCase(),
        bodyStart: index + match[0].length,
        before: text.slice(Math.max(0, index - 320), index),
      };
      continue;
    }
    const raw = text.slice(open.bodyStart, index);
    const trailing = raw.endsWith("\r\n") ? "\r\n" : raw.endsWith("\n") ? "\n" : "";
    const code = trailing ? raw.slice(0, -trailing.length) : raw;
    const closingEnd = index + match[0].length;
    blocks.push({
      language: open.lang,
      code,
      bodyStart: open.bodyStart,
      bodyEnd: open.bodyStart + code.length,
      before: open.before,
      after: text.slice(closingEnd, closingEnd + 240),
    });
    open = null;
  }
  if (open) unclosed = true;
  return { blocks, unclosed };
}

function isLuauBlock(block: CodeBlock): boolean {
  if (LUAU_TAG.test(block.language)) return true;
  if (block.language && !/^(?:txt|text|plain|code)$/i.test(block.language)) return false;
  return /\b(?:local\s+[A-Za-z_]\w*\s*=|game:GetService|Instance\.new|task\.(?:wait|spawn|delay)|function\s+[A-Za-z_]*\s*\()|:Connect\s*\(|\.(?:Touched|Activated)\b/.test(block.code);
}

/** Small code samples and snippets with an ellipsis line are not expected to be whole scripts. */
function isCompleteEnough(block: CodeBlock): boolean {
  if (block.code.trim().length < 40) return false;
  if (/(^|\n)\s*(?:--\s*)?(?:\.\.\.|…)\s*(?:\n|$)/.test(block.code)) return false;
  return true;
}

function isQuotedExplanation(block: CodeBlock): boolean {
  const before = block.before.slice(-240);
  if (REPLACEMENT_EXPLANATION.test(before.slice(-140))) return false;
  if (QUOTED_BEFORE.test(before)) return true;
  return QUOTED_AFTER.test(block.after);
}

/** Remove comments and string literals so a fake API in prose or a comment is not a code error. */
function stripLuauCommentsAndStrings(code: string): string {
  let out = "";
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    const next = code[index + 1];
    if (char === "-" && next === "-") {
      const long = /^--\[(=*)\[/.exec(code.slice(index));
      if (long) {
        const close = `]${long[1]}]`;
        const end = code.indexOf(close, index + long[0].length);
        index = end < 0 ? code.length : end + close.length;
      } else {
        while (index < code.length && code[index] !== "\n") index += 1;
      }
      out += " ";
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      index += 1;
      while (index < code.length && code[index] !== quote) {
        if (code[index] === "\\") index += 1;
        index += 1;
      }
      index += 1;
      out += " ";
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

function inferContext(block: CodeBlock): LuauContext {
  const prose = block.before.slice(-260);
  // Comments and strings can mention the other side ("the server will FireClient back"); only
  // the live code decides which script side this block is.
  const code = stripLuauCommentsAndStrings(block.code);
  const lastAt = (pattern: RegExp): number => {
    const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let last = -1;
    for (const match of prose.matchAll(global)) last = match.index ?? -1;
    return last;
  };
  const clientAt = lastAt(CLIENT_PROSE);
  const serverAt = lastAt(SERVER_PROSE);
  const clientProse = clientAt >= 0;
  const serverProse = serverAt >= 0;
  const clientCode = CLIENT_CODE.test(code);
  const serverCode = SERVER_CODE.test(code);
  // A block with both kinds of API is a split error. Run it as server code so the preflight
  // names the client-only line; the correction prompt then asks for separate scripts.
  if (clientCode && serverCode) return "Server";
  // A reply that names both sides uses the side named nearest to this block.
  if (clientProse && serverProse) return clientAt > serverAt ? "LocalScript" : "Server";
  if (clientProse) return "LocalScript";
  if (serverProse) return "Server";
  if (/\bmodule\s?script\b/i.test(prose)) return "ModuleScript";
  if (serverCode) return "Server";
  if (clientCode) return "Client";
  return "Edit";
}

/** Luau-looking lines outside any fence: a script the user cannot copy as one block. */
function unfencedLuauLines(text: string): number {
  const stripped = text.replace(/```[\s\S]*?```/g, "\n").replace(/`[^`\n]+`/g, " ");
  let count = 0;
  for (const line of stripped.split(/\r?\n/)) {
    if (/^\s*(?:local\s+[A-Za-z_]\w*\s*=|function\s+[A-Za-z_][\w.:]*\s*\(|game:GetService\s*\(|[A-Za-z_][\w.:]*\s*:\s*(?:Connect|FireServer|FireClient|OnServerEvent)\s*\(|end\s*\)?\s*$)/.test(line)) {
      count += 1;
    }
  }
  return count;
}

/** A reply that stops on a colon or right after promising the next script is unfinished. */
function unfinishedReplyIssue(text: string): string {
  const fences = [...text.matchAll(/```/g)];
  const tailStart = fences.length >= 2 && fences.length % 2 === 0
    ? (fences[fences.length - 1].index ?? text.length) + 3
    : 0;
  const tail = text.slice(tailStart).trim();
  if (!tail) return "";
  const lines = tail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? "";
  if (/:\s*$/.test(lastLine) && lastLine.length <= 180) {
    return "The reply stops after a colon and gives no content for it. Finish that part of the answer.";
  }
  const scriptPromise = /^(?:#{1,4}\s+|\*\*)?(?:now\s+|next,?\s+|then,?\s+)?(?:here(?:'s| is)\s+)?(?:(?:add|create|make|write|put|give me)\s+)?(?:the\s+|your\s+)?(?:client|server|next|second|final)\s+(?:(?:client|server)\s+)?(?:script|localscript|code|file|part)\.?\**$/i;
  if (scriptPromise.test(lastLine) && /\b(?:script|code|localscript|file)\b/i.test(lastLine)) {
    return "The reply promises a client or server script but gives no code block for it. Finish the answer with that script.";
  }
  return "";
}

/** Check the fenced Luau code in a finished reply. Safe repairs are returned in `text`. */
export function reviewForgeChatReply(text: string, options: ForgeChatReplyOptions = {}): ForgeChatReplyCheck {
  const probed = /```/.test(text)
    ? readCodeBlocks(text)
    : { blocks: [] as CodeBlock[], unclosed: false };
  const { blocks, unclosed } = probed;
  const luauBlocks = blocks.filter(isLuauBlock);
  if (!text.trim()) return { text, fixes: [], errors: [] };
  const wantsCode = options.codeExpected === true && forgeChatWantsCode(options.request ?? "", options.context ?? "");
  let checkedLuau = 0;
  const fixes: string[] = [];
  const errors: string[] = [];
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  for (const [index, block] of blocks.entries()) {
    if (!isLuauBlock(block)) continue;
    if (isQuotedExplanation(block)) continue;
    if (block.code.trim().length >= 80) checkedLuau += 1;
    const position = index + 1;
    const complete = isCompleteEnough(block);
    const context = inferContext(block);
    let check: ReturnType<typeof preflightLuau>;
    try {
      check = preflightLuau(block.code, context, { wholeScript: true });
    } catch {
      // The reply must still reach the user when a checker dependency fails.
      continue;
    }
    if (check.code !== block.code) {
      replacements.push({ start: block.bodyStart, end: block.bodyEnd, text: check.code });
    }
    for (const fix of check.fixes) {
      const label = `Block ${position}: ${fix}`;
      if (!fixes.includes(label)) fixes.push(label);
    }
    if (!complete) continue;
    // The Studio write path has a higher-level Roblox review: missing helpers, side mistakes,
    // missing pcall around DataStore work, client-owned health or leaderstats, placeholder
    // stubs and unsafe patterns. Review the repaired code so safe fixes are visible to it.
    let review: ReturnType<typeof reviewRobloxCode> = { errors: [], warnings: [] };
    try {
      review = reviewRobloxCode(check.code, context, true);
    } catch {
      // Keep the syntax findings when the higher-level review cannot run.
    }
    for (const error of check.errors) errors.push(`Block ${position} (${context}): ${error}`);
    for (const error of review.errors) errors.push(`Block ${position} (${context}): ${error}`);
    for (const warning of review.warnings) errors.push(`Block ${position} (${context}): ${warning}`);
    const executable = stripLuauCommentsAndStrings(check.code);
    for (const name of INVALID_API) {
      if (executable.includes(name)) {
        errors.push(`Block ${position} (${context}): ${name} is not a real Roblox API. Use the real property or method.`);
      }
    }
  }
  if (unclosed) errors.push("A code fence is not closed. End the code block with ``` on its own line.");
  if (!unclosed) {
    const unfinished = unfinishedReplyIssue(text);
    if (unfinished) errors.push(unfinished);
  }
  // A prose-only answer to a coding request is the most common weak-model miss. Ask once for
  // the working example instead of accepting steps or a description as the answer.
  if (wantsCode && luauBlocks.length === 0) {
    if (unfencedLuauLines(text) >= 2) {
      errors.push("The Luau code is outside a code fence. Put every script in a ```lua block so it is easy to copy and check.");
    } else if (!unclosed) {
      errors.push("The user asked for code, but the reply has no fenced Luau code block. Add a complete ```lua script and name its script type and location.");
    }
  }
  if (wantsCode && !unclosed && checkedLuau > 0 && !PLACEMENT_NOTE.test(text) && !PLACEMENT_NOTE.test(options.context ?? "")) {
    errors.push("The reply does not say which script type to use or where it goes. Name the script type and its parent service before the code.");
  }
  let output = text;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    output = output.slice(0, replacement.start) + replacement.text + output.slice(replacement.end);
  }
  return {
    text: output,
    fixes: [...new Set(fixes)],
    errors: [...new Set(errors)],
  };
}

/** One hidden repair pass is enough to fix a reply without trapping the user in a loop. */
export const CHAT_REPLY_REPAIR_ROUNDS = 1;

export function shouldRepairChatReply(
  check: Pick<ForgeChatReplyCheck, "errors">,
  roundsUsed: number,
): boolean {
  return check.errors.length > 0 && roundsUsed < CHAT_REPLY_REPAIR_ROUNDS;
}

/** A reply that still has a code defect is shown, but it must not become a local lesson. */
export function canLearnChatReply(check: Pick<ForgeChatReplyCheck, "errors">): boolean {
  return check.errors.length === 0;
}

/** One clear correction request for a reply whose Luau still has a definite error. */
export function forgeChatReplyRepairPrompt(check: Pick<ForgeChatReplyCheck, "errors" | "fixes">): string {
  const lines = [
    "The app checked your last reply with its Luau preflight. Fix every issue below and rewrite the complete answer for the user's request.",
  ];
  if (check.errors.length) {
    lines.push("", "Problems found:");
    for (const error of check.errors.slice(0, 12)) lines.push(`- ${error}`);
  }
  if (check.fixes.length) {
    lines.push("", "Small fixes the app already knows:");
    for (const fix of check.fixes.slice(0, 12)) lines.push(`- ${fix}`);
  }
  lines.push(
    "",
    "Keep the same task and useful content. If the user asked for code and the reply has none, add a complete fenced Luau example with the script type and location. If the answer stops early, finish every promised part. Make every code block complete and syntactically valid, with the correct script type and location. Apply these corrections directly. Return the full corrected reply. Do not mention this check or the preflight.",
  );
  return lines.join("\n");
}

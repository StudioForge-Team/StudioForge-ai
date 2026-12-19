/**
 * App-side Luau preflight.
 *
 * Weak free models regularly send Luau that cannot run: unclosed brackets, an `=` used as a
 * comparison, `wait()` instead of `task.wait()`, a CFrame assigned to Position, or `LocalPlayer`
 * in server code. Studio then answers with a generic error, the model retries the same shape and
 * the turn burns rounds. This module decides those cases itself, outside the model: harmless
 * idioms are repaired in place, and a definite error is refused with the exact line and fix so
 * the next attempt starts from the corrected text instead of from a guess.
 *
 * Every scan below ignores strings and comments, so `-- text` or a quoted name can never cause a
 * false report. The mask keeps character positions, which lets a repair land on the original code.
 */

import { luauExpressionEnd } from "./luauCframe";

export type LuauContext = "Edit" | "Server" | "Client" | "Script" | "LocalScript" | "ModuleScript";

/** A plain source copy with strings and comments blanked, for app-side reviews. */
export function luauSourceWithoutComments(code: string): string {
  return maskLuau(code).text;
}

export type LuauCheck = {
  /** The corrected code, even when errors were found (the caller decides whether to send it). */
  code: string;
  /** Short notes about changes the app made, for the model and the tool log. */
  fixes: string[];
  /** Definite problems that would stop the code from running. */
  errors: string[];
};

type Mask = { text: string; unterminated: { line: number; quote: string } | null };

type Replacement = { start: number; end: number; text: string };

/** Line numbers in messages are 1-based, like Studio's own errors. */
function lineAt(code: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < code.length; i += 1) if (code[i] === "\n") line += 1;
  return line;
}

function blank(chars: string[], from: number, to: number): void {
  for (let i = from; i < to; i += 1) if (chars[i] !== "\n") chars[i] = " ";
}

/** Replaces the contents of strings and comments with spaces, keeping length and newlines. */
function maskLuau(code: string): Mask {
  const chars = code.split("");
  let unterminated: Mask["unterminated"] = null;
  let i = 0;
  while (i < code.length) {
    const c = code[i];

    if (c === "-" && code[i + 1] === "-") {
      // Long comment: --[[ ... ]] and --[=[ ... ]=].
      const long = /^--\[(=*)\[/.exec(code.slice(i));
      if (long) {
        const close = `]${long[1]}]`;
        const end = code.indexOf(close, i + long[0].length);
        if (end === -1) {
          blank(chars, i, code.length);
          unterminated = { line: lineAt(code, i), quote: "long comment" };
          break;
        }
        blank(chars, i, end + close.length);
        i = end + close.length;
        continue;
      }
      const newline = code.indexOf("\n", i);
      const end = newline === -1 ? code.length : newline;
      blank(chars, i, end);
      i = end;
      continue;
    }

    // Long string: [[ ... ]] and [=[ ... ]=].
    if (c === "[") {
      const long = /^\[(=*)\[/.exec(code.slice(i));
      if (long) {
        const close = `]${long[1]}]`;
        const end = code.indexOf(close, i + long[0].length);
        if (end === -1) {
          blank(chars, i, code.length);
          unterminated = { line: lineAt(code, i), quote: "long string" };
          break;
        }
        blank(chars, i, end + close.length);
        i = end + close.length;
        continue;
      }
    }

    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      let closed = false;
      while (j < code.length) {
        if (code[j] === "\\") {
          // Luau's \z escape skips following whitespace, so the string may legally span lines.
          if (code[j + 1] === "z") {
            j += 2;
            while (j < code.length && /\s/.test(code[j])) j += 1;
            continue;
          }
          j += 2;
          continue;
        }
        if (code[j] === c) {
          closed = true;
          break;
        }
        // A short string cannot span a line; stop there so an unclosed quote reports early.
        if ((c === '"' || c === "'") && code[j] === "\n") break;
        j += 1;
      }
      if (!closed) {
        blank(chars, i + 1, code.length);
        unterminated = { line: lineAt(code, i), quote: c === "`" ? "backtick string" : "string" };
        break;
      }
      blank(chars, i + 1, j);
      i = j + 1;
      continue;
    }

    i += 1;
  }
  return { text: chars.join(""), unterminated };
}

const CLOSE_FOR: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const OPEN_FOR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Every definite bracket error, with the line of the offending bracket. */
function bracketErrors(code: string, masked: string): string[] {
  const stack: Array<{ char: string; index: number }> = [];
  for (let i = 0; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") {
      stack.push({ char: c, index: i });
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      const top = stack.pop();
      if (!top || top.char !== OPEN_FOR[c]) {
        return [`Line ${lineAt(code, i)}: "${c}" has no matching "${OPEN_FOR[c]}". Fix the brackets before this code can run.`];
      }
    }
  }
  if (stack.length > 0) {
    const top = stack[stack.length - 1];
    return [`Line ${lineAt(code, top.index)}: "${top.char}" is never closed. Add "${CLOSE_FOR[top.char]}" before the code ends.`];
  }
  return [];
}

/**
 * Block balance, but only where the count is exact.
 *
 * A Luau if-expression (`local x = if c then a else b`) has a then/else and no end. When one is
 * present, a plain open/close count is not exact, so the check stays conservative and skips.
 * A plain statement if/else has no if-expression and is counted like any other block; this is
 * what catches an if/else with a missing function end.
 */
function blockErrors(code: string, masked: string): string[] {
  type Block = { kind: string; line: number };
  const tokens = [...masked.matchAll(/[A-Za-z_][A-Za-z0-9_]*|[^\s]/g)]
    .map((match) => ({ value: match[0], index: match.index ?? 0 }));
  const EXPRESSION_BEFORE = new Set([
    "=", "(", "[", "{", ",", "return", "and", "or", "not",
    "..", "+", "-", "*", "/", "%", "^", "#", "<", ">", "~=", "==", "<=", ">=",
  ]);
  const hasIfExpression = tokens.some((token, index) => token.value === "if"
    && EXPRESSION_BEFORE.has(tokens[index - 1]?.value ?? ""));
  if (/\belse\b/.test(masked) && hasIfExpression) return [];
  const stack: Block[] = [];
  let expectDo = false;

  for (const token of tokens) {
    const word = token.value;
    const line = lineAt(code, token.index);
    if (word === "function") {
      stack.push({ kind: "function", line });
      expectDo = false;
    } else if (word === "for" || word === "while") {
      stack.push({ kind: word, line });
      expectDo = true;
    } else if (word === "do") {
      if (expectDo) expectDo = false;
      else stack.push({ kind: "do", line });
    } else if (word === "repeat") {
      stack.push({ kind: "repeat", line });
      expectDo = false;
    } else if (word === "if") {
      stack.push({ kind: "if", line });
      expectDo = false;
    } else if (word === "end") {
      const open = stack.pop();
      if (!open) return [`Line ${line}: "end" closes no block. Remove it or add the block it belongs to.`];
      if (open.kind === "repeat") return [`Line ${line}: "end" cannot close the repeat on line ${open.line}. Use "until" for a repeat loop.`];
      expectDo = false;
    } else if (word === "until") {
      const open = stack.pop();
      if (!open || open.kind !== "repeat") return [`Line ${line}: "until" has no matching "repeat".`];
      expectDo = false;
    }
  }

  if (stack.length > 0) {
    const open = stack[stack.length - 1];
    return [open.kind === "repeat"
      ? `Line ${open.line}: this "repeat" is never closed. Add "until <condition>" for it.`
      : `Line ${open.line}: this "${open.kind}" block is never closed. Add the missing "end".`];
  }
  return [];
}

function applyReplacements(code: string, replacements: Replacement[]): string {
  const sorted = [...replacements].sort((a, b) => b.start - a.start);
  let out = code;
  let lastStart = Infinity;
  for (const item of sorted) {
    if (item.end > lastStart) continue;
    out = out.slice(0, item.start) + item.text + out.slice(item.end);
    lastStart = item.start;
  }
  return out;
}

/** `if x = y then` is never valid Lua; `==` is the comparison the model meant. */
function fixConditionEquals(code: string): { code: string; changed: boolean } {
  const { text: masked } = maskLuau(code);
  const replacements: Replacement[] = [];
  const keywords = /\b(if|elseif|while)\b/g;
  for (let match = keywords.exec(masked); match; match = keywords.exec(masked)) {
    let depth = 0;
    for (let i = match.index + match[0].length; i < masked.length; i += 1) {
      const c = masked[i];
      if (c === "(" || c === "[" || c === "{") {
        depth += 1;
        continue;
      }
      if (c === ")" || c === "]" || c === "}") {
        depth = Math.max(0, depth - 1);
        continue;
      }
      if (depth !== 0) continue;
      // The condition ends at `then` (if) or `do` (while). Word check avoids `todo`.
      if ((masked.startsWith("then", i) || masked.startsWith("do", i))
        && !/[A-Za-z0-9_]/.test(masked[i - 1] ?? "")
        && !/[A-Za-z0-9_]/.test(masked[i + (masked.startsWith("then", i) ? 4 : 2)] ?? "")) break;
      if (c !== "=") continue;
      const before = masked[i - 1] ?? "";
      const after = masked[i + 1] ?? "";
      if (after === "=" || after === ">") continue;
      if ("=<>~!+-*/%^".includes(before)) continue;
      replacements.push({ start: i, end: i + 1, text: "==" });
    }
  }
  return { code: applyReplacements(code, replacements), changed: replacements.length > 0 };
}

/** Global `wait`, `spawn` and `delay` are deprecated and lose errors; the task library replaces them. */
function fixDeprecatedGlobals(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  const table: Array<{ pattern: RegExp; prefix: string; note: string }> = [
    { pattern: /(?<![.:\w])wait(\s*)\(/g, prefix: "task.wait", note: "wait() changed to task.wait()" },
    { pattern: /(?<![.:\w])spawn(\s*)\(/g, prefix: "task.spawn", note: "spawn() changed to task.spawn()" },
    { pattern: /(?<![.:\w])delay(\s*)\(/g, prefix: "task.delay", note: "delay() changed to task.delay()" },
  ];
  for (const entry of table) {
    const globalName = entry.prefix.split(".")[1];
    // A script that declares its own wait/spawn/delay is not calling the deprecated global.
    const declared = new RegExp(`\\b(?:local\\s+function|function|local)\\s+${globalName}\\b`).test(masked);
    if (declared) continue;
    for (let match = entry.pattern.exec(masked); match; match = entry.pattern.exec(masked)) {
      replacements.push({ start: match.index, end: match.index + match[0].length, text: `${entry.prefix}${match[1] ?? ""}(` });
      if (!fixes.includes(entry.note)) fixes.push(entry.note);
    }
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/** Small, unambiguous API idioms that Studio accepts but that waste a lookup or a call. */
function fixRobloxNames(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  // The lookbehind keeps `mygame.Workspace` and `obj.game.Workspace` untouched.
  const workspacePattern = /(?<![\w.])game\.Workspace\b/g;
  for (let match = workspacePattern.exec(masked); match; match = workspacePattern.exec(masked)) {
    replacements.push({ start: match.index, end: match.index + match[0].length, text: "workspace" });
    if (!fixes.includes("game.Workspace changed to workspace")) fixes.push("game.Workspace changed to workspace");
  }
  // The old lowercase method name is gone from Roblox; the capitalised one is the current API.
  const connectPattern = /:connect(\s*)\(/g;
  for (let match = connectPattern.exec(masked); match; match = connectPattern.exec(masked)) {
    replacements.push({ start: match.index, end: match.index + match[0].length, text: `:Connect${match[1] ?? ""}(` });
    if (!fixes.includes(":connect() changed to :Connect()")) fixes.push(":connect() changed to :Connect()");
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/**
 * Roblox methods cannot be called with a dot. A weak model writes `remote.FireServer()` or
 * `store.GetAsync()`, which fails at runtime with a call error. The exact API name in the
 * lowercase table makes the repair safe; a dot field that is not called is left alone.
 */
const ROBLOX_DOT_METHODS = [
  "GetService", "FireServer", "InvokeServer", "FireClient", "FireAllClients", "InvokeClient",
  "GetDataStore", "GetOrderedDataStore", "GetAsync", "SetAsync", "UpdateAsync", "RemoveAsync", "GetSortedAsync",
  "GetPlayers", "GetPlayerFromCharacter", "GetPlayerByUserId", "UserOwnsGamePassAsync",
  "WaitForChild", "FindFirstChild", "FindFirstChildOfClass", "FindFirstChildWhichIsA", "GetChildren", "GetDescendants",
  "GetAttribute", "SetAttribute", "IsDescendantOf", "IsA", "GetPivot", "PivotTo", "Destroy", "Clone",
  "BindToClose", "TakeDamage", "MoveTo", "Connect", "Disconnect", "Play",
];
const ROBLOX_DOT_METHOD_BY_LOWER = new Map(ROBLOX_DOT_METHODS.map((name) => [name.toLowerCase(), name]));

function fixDotMethodCalls(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  // A helper the script defines with a dot name (`function M.FireServer()`) or as a table field
  // (`{ Destroy = function() end }`) keeps its own name. Compare without case: `M.destroy` and
  // `M.Destroy` are the same user helper.
  const userDefined = new Set<string>();
  for (const match of masked.matchAll(/\bfunction\s+[A-Za-z_][\w.:]*\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    userDefined.add(match[1].toLowerCase());
  }
  for (const match of masked.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*function\b/g)) {
    userDefined.add(match[1].toLowerCase());
  }
  // A table built here (a table literal or a required module such as a Signal library) is not a
  // Roblox instance, so its dot calls stay as written.
  const plainTables = new Set<string>();
  for (const match of masked.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:require\s*\(|\{)/g)) {
    plainTables.add(match[1]);
  }
  const pattern = /\.(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*)\(/g;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    const typed = match[2];
    const canonical = ROBLOX_DOT_METHOD_BY_LOWER.get(typed.toLowerCase());
    if (!canonical || userDefined.has(typed.toLowerCase())) continue;
    // A function defined with a dot is the user's own name, not an API call.
    const lineStart = code.lastIndexOf("\n", match.index - 1) + 1;
    const before = masked.slice(lineStart, match.index);
    if (/\bfunction\s+[A-Za-z_][\w.:]*$/.test(before)) continue;
    const receiver = match.index > 0 ? code[match.index - 1] : "";
    if (/[0-9]/.test(receiver)) continue;
    let receiverStart = match.index - 1;
    while (receiverStart > 0 && /[A-Za-z0-9_]/.test(code[receiverStart - 1])) receiverStart -= 1;
    const receiverName = code.slice(receiverStart, match.index);
    if (receiverName && plainTables.has(receiverName)) continue;
    // `anim.Play(anim, 2)` already passes self; a colon would pass it twice.
    const firstArg = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*[,)]/.exec(masked.slice(match.index + match[0].length))?.[1];
    if (firstArg && (firstArg === "self" || (receiverName && firstArg === receiverName))) continue;
    const nameStart = match.index + 1 + match[1].length;
    replacements.push({ start: match.index, end: nameStart + typed.length, text: `:${canonical}` });
    const note = `.${typed}() changed to :${canonical}()`;
    if (!fixes.includes(note)) fixes.push(note);
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/** Service names are case-sensitive in Roblox; a wrong case returns nil from GetService. */
const SERVICE_NAMES = [
  "Players", "ReplicatedStorage", "ReplicatedFirst", "ServerScriptService", "ServerStorage",
  "StarterPlayer", "StarterGui", "StarterPack", "Workspace", "Teams", "DataStoreService",
  "MemoryStoreService", "MessagingService", "TweenService", "RunService", "ContextActionService",
  "UserInputService", "HttpService", "MarketplaceService", "TeleportService", "CollectionService",
  "Lighting", "SoundService", "PhysicsService", "PathfindingService", "TextService", "GuiService",
  "LocalizationService", "BadgeService", "GroupService", "InsertService", "JointsService",
  "Chat", "TextChatService", "VRService", "HapticService", "SocialService", "PolicyService",
  "AnalyticsService", "AssetService", "ContentProvider", "Debris", "LogService",
  "NetworkClient", "NetworkServer", "ProximityPromptService", "ScriptContext", "Selection",
  "Stats", "TestService", "TouchInputService", "VoiceChatService", "WebSocketService",
];
const SERVICE_BY_LOWER = new Map(SERVICE_NAMES.map((name) => [name.toLowerCase(), name]));

function fixServiceNames(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  const call = /\bGetService\s*\(/g;
  for (let match = call.exec(masked); match; match = call.exec(masked)) {
    const from = match.index;
    const parsed = /^GetService\s*\(\s*(["'])([A-Za-z0-9_]+)\1\s*\)/.exec(code.slice(from));
    if (!parsed) continue;
    const canonical = SERVICE_BY_LOWER.get(parsed[2].toLowerCase());
    if (!canonical || canonical === parsed[2]) continue;
    const nameStart = from + parsed[0].indexOf(parsed[1]) + 1;
    replacements.push({ start: nameStart, end: nameStart + parsed[2].length, text: canonical });
    const note = `GetService("${parsed[2]}") changed to "${canonical}"`;
    if (!fixes.includes(note)) fixes.push(note);
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/** Operators and values from other languages that Luau does not accept. */
function fixLuauOperators(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  const add = (pattern: RegExp, text: string, note: string): void => {
    for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
      replacements.push({ start: match.index, end: match.index + match[0].length, text });
      if (!fixes.includes(note)) fixes.push(note);
    }
  };
  add(/!=/g, "~=", "!= changed to ~=");
  add(/[ \t]*&&[ \t]*/g, " and ", "&& changed to and");
  add(/[ \t]*\|\|[ \t]*/g, " or ", "|| changed to or");
  // `null` is not a Luau value; replace it only when the script does not declare that name.
  const declaresNull = /\blocal\b[^\n=]*\bnull\b/.test(masked)
    || /\bfor\b[^\n]*\bnull\b[^\n]*\b(?:in|=)\b/.test(masked)
    || /\bfunction\b[^()\n]*\([^)]*\bnull\b/.test(masked)
    || /(?:^|[;\n])\s*null\s*=(?!=)/m.test(masked);
  if (!declaresNull) {
    const nullPattern = /(?<![\w.:])null\b(?!\s*=(?!=))/g;
    for (let match = nullPattern.exec(masked); match; match = nullPattern.exec(masked)) {
      replacements.push({ start: match.index, end: match.index + 4, text: "nil" });
      if (!fixes.includes("null changed to nil")) fixes.push("null changed to nil");
    }
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/** Roblox API method names are case-sensitive; repair the common lowercase spellings. */
const METHOD_CASE: Record<string, string> = {
  connect: "Connect",
  disconnect: "Disconnect",
  getService: "GetService",
  findFirstChild: "FindFirstChild",
  findFirstChildOfClass: "FindFirstChildOfClass",
  findFirstChildWhichIsA: "FindFirstChildWhichIsA",
  waitForChild: "WaitForChild",
  getChildren: "GetChildren",
  getDescendants: "GetDescendants",
  getPlayers: "GetPlayers",
  getPlayerFromCharacter: "GetPlayerFromCharacter",
  getPlayerByUserId: "GetPlayerByUserId",
  getUserOwnsGamePassAsync: "UserOwnsGamePassAsync",
  promptGamePassPurchase: "PromptGamePassPurchase",
  awardBadge: "AwardBadge",
  getSortedAsync: "GetSortedAsync",
  isDescendantOf: "IsDescendantOf",
  getPivot: "GetPivot",
  fireServer: "FireServer",
  invokeServer: "InvokeServer",
  fireClient: "FireClient",
  fireAllClients: "FireAllClients",
  invokeClient: "InvokeClient",
  bindToClose: "BindToClose",
  getDataStore: "GetDataStore",
  getOrderedDataStore: "GetOrderedDataStore",
  getAsync: "GetAsync",
  setAsync: "SetAsync",
  updateAsync: "UpdateAsync",
  removeAsync: "RemoveAsync",
  setAttribute: "SetAttribute",
  getAttribute: "GetAttribute",
  pivotTo: "PivotTo",
  loadCharacter: "LoadCharacter",
  takeDamage: "TakeDamage",
  isA: "IsA",
  destroy: "Destroy",
  clone: "Clone",
};

const METHOD_CASE_BY_LOWER = new Map(
  Object.entries(METHOD_CASE).map(([name, canonical]) => [name.toLowerCase(), canonical]),
);

function fixMethodCase(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  const pattern = /:(\s*)([A-Za-z_][A-Za-z0-9_]*)\b/g;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    const canonical = METHOD_CASE_BY_LOWER.get(match[2].toLowerCase());
    if (!canonical || canonical === match[2]) continue;
    // Only a call: `obj:destroy(...)`, not a type annotation such as `x: clone`.
    let after = match.index + match[0].length;
    while (masked[after] === " " || masked[after] === "\t") after += 1;
    if (masked[after] !== "(") continue;
    // A method definition `function obj:destroy()` is the user's own name; keep it.
    const lineStart = code.lastIndexOf("\n", match.index - 1) + 1;
    const before = masked.slice(lineStart, match.index);
    if (/\bfunction\s+[A-Za-z_][\w.]*\s*$/.test(before)) continue;
    const nameStart = match.index + 1 + match[1].length;
    replacements.push({ start: nameStart, end: nameStart + match[2].length, text: canonical });
    const note = `:${match[2]}() changed to :${canonical}()`;
    if (!fixes.includes(note)) fixes.push(note);
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/** Deprecated raycast filter enum names still appear in older examples. */
function fixEnumNames(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  const table: Array<{ pattern: RegExp; text: string; note: string }> = [
    { pattern: /Enum\.RaycastFilterType\.Blacklist\b/g, text: "Enum.RaycastFilterType.Exclude", note: "Enum.RaycastFilterType.Blacklist changed to Exclude" },
    { pattern: /Enum\.RaycastFilterType\.Whitelist\b/g, text: "Enum.RaycastFilterType.Include", note: "Enum.RaycastFilterType.Whitelist changed to Include" },
  ];
  for (const entry of table) {
    for (let match = entry.pattern.exec(masked); match; match = entry.pattern.exec(masked)) {
      replacements.push({ start: match.index, end: match.index + match[0].length, text: entry.text });
      if (!fixes.includes(entry.note)) fixes.push(entry.note);
    }
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/** UDim2.fromOffset and fromScale take two arguments; four arguments mean UDim2.new. */
function fixUdim2Calls(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const fixes: string[] = [];
  const replacements: Replacement[] = [];
  const pattern = /\bUDim2\.(fromOffset|fromScale)\s*\(/g;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < masked.length; i += 1) {
      const c = masked[i];
      if (c === "(" || c === "[" || c === "{") depth += 1;
      else if (c === ")" || c === "]" || c === "}") {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close < 0) continue;
    let commas = 0;
    let innerDepth = 0;
    for (let i = open + 1; i < close; i += 1) {
      const c = masked[i];
      if (c === "(" || c === "[" || c === "{") innerDepth += 1;
      else if (c === ")" || c === "]" || c === "}") innerDepth -= 1;
      else if (c === "," && innerDepth === 0) commas += 1;
    }
    if (commas !== 3) continue;
    const nameStart = match.index + "UDim2.".length;
    replacements.push({ start: nameStart, end: nameStart + match[1].length, text: "new" });
    const note = `UDim2.${match[1]} with 4 arguments changed to UDim2.new`;
    if (!fixes.includes(note)) fixes.push(note);
  }
  return { code: applyReplacements(code, replacements), fixes };
}

/**
 * Position takes a Vector3. `part.Position = CFrame.new(...)` is the mirror of the CFrame case
 * already repaired in luauCframe.ts, and it fails the same way: a type cast error from Studio.
 */
function fixPositionFromCFrame(code: string): { code: string; fixes: string[] } {
  const { text: masked } = maskLuau(code);
  const replacements: Replacement[] = [];
  const property = /\.Position\b/g;
  for (let match = property.exec(masked); match; match = property.exec(masked)) {
    let i = match.index + match[0].length;
    while (masked[i] === " " || masked[i] === "\t") i += 1;
    if (masked[i] !== "=" || masked[i + 1] === "=") continue;
    let start = i + 1;
    while (masked[start] === " " || masked[start] === "\t") start += 1;
    if (!masked.startsWith("CFrame", start)) continue;
    // Use the shared scanner: it stops before a trailing comment instead of swallowing it.
    const end = luauExpressionEnd(code, start);
    const raw = code.slice(start, end);
    const expression = raw.trim();
    if (!expression) continue;
    // Keep the whitespace before a trailing comment so the repaired line reads normally.
    const trailing = raw.slice(raw.trimEnd().length);
    replacements.push({ start, end, text: `(${expression}).Position${trailing}` });
  }
  return {
    code: applyReplacements(code, replacements),
    fixes: replacements.length > 0 ? ["a CFrame assigned to Position was wrapped with .Position"] : [],
  };
}

export function luauContextErrors(code: string, context: LuauContext): string[] {
  const { text: masked } = maskLuau(code);
  const errors: string[] = [];
  const serverLike = context === "Edit" || context === "Server" || context === "Script";
  if (serverLike) {
    // Only the real singleton is a mistake. A local table field named LocalPlayer is allowed.
    // The service name is inside a string, which the mask blanks, so check the original code
    // and confirm the match is not inside a comment.
    const serviceCall = /GetService\(\s*["']Players["']\s*\)\s*\.\s*LocalPlayer/.exec(code);
    const liveServiceCall = serviceCall && masked[serviceCall.index] !== " " ? serviceCall : null;
    const localPlayer = /\bPlayers\s*\.\s*LocalPlayer\b/.exec(masked) ?? liveServiceCall;
    if (localPlayer) {
      errors.push(`Line ${lineAt(code, localPlayer.index)}: Players.LocalPlayer is nil on the server and in Edit mode. Remove Players.LocalPlayer and PlayerGui lines from a server Script; the OnServerEvent callback gives you the player parameter from the RemoteEvent. Put client-only code in a LocalScript.`);
    }
  }
  if (context === "Client" || context === "LocalScript") {
    const identifier = /\b(DataStoreService|MemoryStoreService|MessagingService)\b/.exec(masked);
    const serviceCall = /:GetService\(\s*["'](DataStoreService|MemoryStoreService|MessagingService)["']\s*\)/.exec(code);
    const liveCall = serviceCall && masked[serviceCall.index] !== " " ? serviceCall : null;
    if (identifier || liveCall) {
      const name = identifier?.[1] ?? liveCall?.[1] ?? "DataStoreService";
      errors.push(`${name} does not work in a LocalScript. Move this data work to a server Script and ask it through a RemoteEvent.`);
    }
  }
  return errors;
}

/**
 * A real Luau parser is the final syntax gate. The hand-written checks above are deliberately
 * conservative; this catches valid-Luau-only syntax and errors those checks cannot see. The
 * parser is loaded lazily so a missing optional package does not stop the app.
 */
type LuauParser = { parse: (source: string) => unknown };
let cachedLuauParser: LuauParser | null | undefined;
let warnedMissingParser = false;

function luauParser(): LuauParser | null {
  if (cachedLuauParser !== undefined) return cachedLuauParser;
  try {
    // Require keeps this a runtime dependency lookup, not an ESM import that changes the app build.
    cachedLuauParser = require("luau-parser") as LuauParser;
  } catch {
    cachedLuauParser = null;
  }
  return cachedLuauParser;
}

function luauSyntaxErrors(code: string): string[] {
  const parser = luauParser();
  if (!parser) {
    if (!warnedMissingParser) {
      warnedMissingParser = true;
      console.warn("[StudioForge] luau-parser is not available; the Luau syntax gate is skipped. Reinstall the app.");
    }
    return [];
  }
  try {
    parser.parse(code);
    return [];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return [`Luau syntax error: ${detail}. Fix this before Studio runs the script.`];
  }
}

function unterminatedMessage(unterminated: NonNullable<Mask["unterminated"]>): string {
  return unterminated.quote === "string" || unterminated.quote === "backtick string"
    ? `a ${unterminated.quote} that starts on line ${unterminated.line} never ends. Add the closing quote.`
    : `a ${unterminated.quote} that starts on line ${unterminated.line} never ends. Close it with the matching ]] or ]=].`;
}

/** True when the real Luau parser is available, so a candidate repair can be verified. */
function hasLuauParser(): boolean {
  return luauParser() !== null;
}

/** The first closing bracket with no open bracket left, or null for a real mismatch. */
function firstExtraClose(masked: string): { char: string; index: number } | null {
  const stack: string[] = [];
  for (let i = 0; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.length === 0) return { char: c, index: i };
      const top = stack.pop();
      if (top !== OPEN_FOR[c]) return null;
    }
  }
  return null;
}

/** The stack of open brackets that are never closed, innermost last. */
function unclosedBrackets(masked: string): Array<{ char: string; index: number }> {
  const stack: Array<{ char: string; index: number }> = [];
  for (let i = 0; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") stack.push({ char: c, index: i });
    else if (c === ")" || c === "]" || c === "}") {
      const top = stack.pop();
      if (!top || top.char !== OPEN_FOR[c]) return [];
    }
  }
  return stack;
}

function lineStartAt(code: string, index: number): number {
  return code.lastIndexOf("\n", index - 1) + 1;
}

function lineStartFor(code: string, line: number): number {
  let index = 0;
  for (let current = 1; current < line; current += 1) {
    const next = code.indexOf("\n", index);
    if (next < 0) return code.length;
    index = next + 1;
  }
  return index;
}

/** Index just after the last code character on the line, before any trailing comment. */
function lineCodeEnd(code: string, masked: string, start: number): number {
  const newline = masked.indexOf("\n", start);
  const end = newline < 0 ? masked.length : newline;
  let cursor = end;
  while (cursor > start && /\s/.test(masked[cursor - 1])) cursor -= 1;
  return cursor;
}

function insertAt(code: string, index: number, text: string): string {
  return code.slice(0, index) + text + code.slice(index);
}

/** Accepts a candidate only when the real Luau parser and the bracket check both accept it. */
function tryParserRepair(code: string, candidate: string, note: string): { code: string; note: string } | null {
  if (candidate === code || !hasLuauParser()) return null;
  const mask = maskLuau(candidate);
  if (mask.unterminated) return null;
  if (bracketErrors(candidate, mask.text).length > 0) return null;
  if (luauSyntaxErrors(candidate).length > 0) return null;
  return { code: candidate, note };
}

/** Structural repairs that do not need the parser: stray end, missing final end, unclosed brackets. */
function repairLuauStructure(code: string): { code: string; fixes: string[] } {
  const fixes: string[] = [];
  let working = code;

  // 1. A stray `end` that closes no block is removed when the block count improves.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mask = maskLuau(working);
    if (mask.unterminated) break;
    const blocks = blockErrors(working, mask.text);
    const stray = blocks.map((error) => /^Line (\d+): "end" closes no block/.exec(error)).find(Boolean);
    if (!stray) break;
    const line = Number(stray[1]);
    const start = lineStartFor(working, line);
    const newline = working.indexOf("\n", start);
    const lineEnd = newline < 0 ? working.length : newline;
    const lineText = working.slice(start, lineEnd);
    const candidates: string[] = [];
    if (/^\s*end\s*(?:--.*)?$/.test(lineText)) {
      candidates.push(working.slice(0, start) + working.slice(newline < 0 ? working.length : newline + 1));
    } else {
      const matches = [...lineText.matchAll(/\bend\b/g)].map((match) => start + (match.index ?? 0));
      const positions = matches.length > 1 ? [matches[matches.length - 1], matches[0]] : matches;
      for (const position of positions) {
        candidates.push(working.slice(0, position) + working.slice(position + 3));
      }
    }
    let changed = false;
    for (const candidate of candidates) {
      const candidateMask = maskLuau(candidate);
      if (candidateMask.unterminated) continue;
      if (bracketErrors(candidate, candidateMask.text).length > 0) continue;
      const nextBlocks = blockErrors(candidate, candidateMask.text);
      if (nextBlocks.length >= blocks.length) continue;
      working = candidate;
      fixes.push(`stray "end" on line ${line} removed`);
      changed = true;
      break;
    }
    if (!changed) break;
  }

  // 2. Missing final `end` lines are added only when the script ends inside the block: the
  // last non-empty line is indented, so top-level code after the block is not swallowed.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mask = maskLuau(working);
    if (mask.unterminated) break;
    const blocks = blockErrors(working, mask.text);
    if (!blocks.some((error) => /block is never closed/.test(error))) break;
    const lines = working.split("\n");
    let last = lines.length - 1;
    while (last >= 0 && !lines[last].trim()) last -= 1;
    if (last < 0 || !/^[ \t]+\S/.test(lines[last])) break;
    const candidate = `${working.replace(/\s*$/, "")}\nend`;
    const candidateMask = maskLuau(candidate);
    if (candidateMask.unterminated || bracketErrors(candidate, candidateMask.text).length > 0) break;
    const nextBlocks = blockErrors(candidate, candidateMask.text);
    if (nextBlocks.length >= blocks.length) break;
    working = candidate;
    fixes.push('missing final "end" added at the end of the script');
  }

  // 3. Unclosed brackets: close them at the end of the opening line, a nearby line, or the end
  // of the script. When the parser is available it picks the first candidate that parses.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mask = maskLuau(working);
    if (mask.unterminated) break;
    const stack = unclosedBrackets(mask.text);
    if (stack.length === 0) break;
    const top = stack[stack.length - 1];
    const openLine = lineAt(working, top.index);
    const closes = stack.slice().reverse().map((entry) => CLOSE_FOR[entry.char]).join("");
    const candidates: Array<{ index: number; note: string }> = [];
    let cursor = lineStartAt(working, top.index);
    for (let offset = 0; offset <= 6; offset += 1) {
      const newline = mask.text.indexOf("\n", cursor);
      candidates.push({
        index: lineCodeEnd(working, mask.text, cursor),
        note: `missing "${closes}" added at the end of line ${openLine + offset}`,
      });
      if (newline < 0) break;
      cursor = newline + 1;
    }
    candidates.push({ index: working.length, note: `missing "${closes}" added at the end of the script` });
    let repaired: { code: string; note: string } | null = null;
    if (hasLuauParser()) {
      for (const candidate of candidates) {
        repaired = tryParserRepair(working, insertAt(working, candidate.index, closes), candidate.note);
        if (repaired) break;
      }
    } else {
      // Without the parser, only the safe end-of-script case is repaired.
      const lines = working.split("\n");
      let last = lines.length - 1;
      while (last >= 0 && !lines[last].trim()) last -= 1;
      if (last >= 0 && /^[ \t]+\S/.test(lines[last])) {
        const candidate = insertAt(working, working.length, closes);
        const candidateMask = maskLuau(candidate);
        if (!candidateMask.unterminated && bracketErrors(candidate, candidateMask.text).length === 0) {
          repaired = { code: candidate, note: `missing "${closes}" added at the end of the script` };
        }
      }
    }
    if (!repaired) break;
    working = repaired.code;
    fixes.push(repaired.note);
  }

  // 4. An extra closing bracket with no open bracket left is removed when the parser accepts.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mask = maskLuau(working);
    if (mask.unterminated) break;
    const extra = firstExtraClose(mask.text);
    if (!extra) break;
    const candidate = working.slice(0, extra.index) + working.slice(extra.index + 1);
    const repaired = tryParserRepair(working, candidate, `extra "${extra.char}" removed on line ${lineAt(working, extra.index)}`);
    if (!repaired) break;
    working = repaired.code;
    fixes.push(repaired.note);
  }

  return { code: working, fixes };
}

/** Parser-guided repairs for the remaining syntax error, verified by the real Luau parser. */
function repairLuauParser(code: string): { code: string; fixes: string[] } {
  const fixes: string[] = [];
  let working = code;
  if (!hasLuauParser()) return { code, fixes };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const errors = luauSyntaxErrors(working);
    if (errors.length === 0) break;
    const message = errors[0];
    const position = /\((\d+):(\d+)\)/.exec(message);
    if (!position) break;
    const line = Number(position[1]);
    const column = Number(position[2]);
    const start = lineStartFor(working, line);
    const lineEnd = working.indexOf("\n", start);
    const errorIndex = Math.min(working.length, start + Math.max(0, column - 1));
    const masked = maskLuau(working).text;
    const previousEnd = line > 1 ? lineCodeEnd(working, masked, lineStartFor(working, line - 1)) : -1;
    const candidates: Array<{ code: string; note: string }> = [];
    const add = (candidate: string, note: string): void => {
      if (candidate !== working) candidates.push({ code: candidate, note });
    };

    const errorChar = working[errorIndex] ?? "";
    const errorToken = /^[A-Za-z_][A-Za-z0-9_]*|^[0-9]+|^./.exec(working.slice(errorIndex))?.[0] ?? "";
    if (/Expected '\)'/.test(message)) {
      // When the next token is `end`, the close belongs at the end of the line before it:
      //     end
      //     end
      // becomes `end)` before the line that starts with `end`.
      if (/^end\b/.test(working.slice(errorIndex)) && previousEnd >= 0) {
        add(insertAt(working, previousEnd, ")"), `missing ")" added at the end of line ${line - 1}`);
        add(insertAt(working, errorIndex, ")"), `missing ")" added on line ${line}`);
      } else {
        add(insertAt(working, errorIndex, ")"), `missing ")" added on line ${line}`);
        if (previousEnd >= 0) add(insertAt(working, previousEnd, ")"), `missing ")" added at the end of line ${line - 1}`);
      }
      // A common shape puts the call's closing paren after the next `end`:
      //     end
      // end)
      // Move that `)` to the end of the previous line instead.
      const lineText = working.slice(start, lineEnd < 0 ? working.length : lineEnd);
      const endParen = /^(\s*end)\s*\)/.exec(lineText);
      if (endParen && previousEnd >= 0) {
        const closeAt = start + endParen[0].lastIndexOf(")");
        const withoutClose = working.slice(0, closeAt) + working.slice(closeAt + 1);
        add(insertAt(withoutClose, previousEnd, ")"), `moved ")" from line ${line} to the end of line ${line - 1}`);
      }
      // A missing comma between two arguments or parameters: foo(1 2) or function f(a b).
      if (/^[A-Za-z0-9_"']/.test(errorToken)) {
        add(insertAt(working, errorIndex, ", "), `missing "," added on line ${line}`);
      }
    }
    if (/Expected (?:keyword )?'then'/.test(message)) {
      add(insertAt(working, errorIndex, "then "), `missing "then" added on line ${line}`);
      if (previousEnd >= 0) add(insertAt(working, previousEnd, " then"), `missing "then" added at the end of line ${line - 1}`);
    }
    if (/Expected (?:keyword )?'do'/.test(message)) {
      add(insertAt(working, errorIndex, "do "), `missing "do" added on line ${line}`);
      if (previousEnd >= 0) add(insertAt(working, previousEnd, " do"), `missing "do" added at the end of line ${line - 1}`);
    }
    if (/Expected (?:keyword )?'in'/.test(message)) {
      add(insertAt(working, errorIndex, "in "), `missing "in" added on line ${line}`);
    }
    if (/Expected '\}'/.test(message) && /^[A-Za-z_]/.test(errorToken)) {
      add(insertAt(working, errorIndex, ", "), `missing "," added on line ${line}`);
    }
    if (/Unexpected token in expression, got '='/.test(message) && errorChar === "=") {
      let removeStart = errorIndex;
      let before = removeStart - 1;
      while (before >= 0 && (working[before] === " " || working[before] === "\t")) before -= 1;
      if (before < removeStart - 1 && before >= 0 && "=(,:[{".includes(working[before])) removeStart = before + 1;
      add(working.slice(0, removeStart) + working.slice(errorIndex + 1), `stray "=" removed on line ${line}`);
    }
    if (/Unexpected token in expression, got ','/.test(message) && errorChar === ",") {
      add(working.slice(0, errorIndex) + working.slice(errorIndex + 1), `stray "," removed on line ${line}`);
    }
    if (/Expected identifier or '\('/.test(message)) {
      if (errorChar === "=") {
        let removeStart = errorIndex;
        let before = removeStart - 1;
        while (before >= 0 && (working[before] === " " || working[before] === "\t")) before -= 1;
        if (before >= 0 && "=(,:".includes(working[before])) {
          if (before < removeStart - 1) removeStart = before + 1;
          add(working.slice(0, removeStart) + working.slice(errorIndex + 1), `stray "=" removed on line ${line}`);
        }
      } else if (errorChar === ")") {
        add(working.slice(0, errorIndex) + working.slice(errorIndex + 1), `extra ")" removed on line ${line}`);
      } else if (errorToken) {
        // `local x 5` is missing `=`, while `local x = 5 5` has an extra token. Try both.
        add(insertAt(working, errorIndex, "= "), `missing "=" added on line ${line}`);
        add(working.slice(0, errorIndex) + working.slice(errorIndex + errorToken.length), `extra "${errorToken}" removed on line ${line}`);
      }
    }
    if (/Expected identifier, got '='/.test(message) && errorChar === "=") {
      // A default value in a parameter list is not Luau: remove `= value` up to the next `,` or `)`.
      let end = errorIndex + 1;
      let depth = 0;
      while (end < working.length) {
        const c = working[end];
        if (c === "(" || c === "[" || c === "{") depth += 1;
        else if (c === ")" || c === "]" || c === "}") {
          if (depth === 0) break;
          depth -= 1;
        } else if (c === "," && depth === 0) break;
        end += 1;
      }
      let removeStart = errorIndex;
      let before = removeStart - 1;
      while (before >= 0 && (working[before] === " " || working[before] === "\t")) before -= 1;
      if (before >= 0 && working[before] === ",") removeStart = before;
      add(working.slice(0, removeStart) + working.slice(end), `default value removed on line ${line}`);
    }
    if (/Expected '='(?!['=])/.test(message)) {
      add(insertAt(working, errorIndex, "= "), `missing "=" added on line ${line}`);
    }
    if (/Expected end of file, got 'end'/.test(message) && /^end\b/.test(working.slice(errorIndex))) {
      add(working.slice(0, errorIndex) + working.slice(errorIndex + 3), `stray "end" removed on line ${line}`);
    }
    if (/Expected '\)'/.test(message) && lineEnd < 0) {
      add(`${working})`, 'missing ")" added at the end of the script');
    }

    let repaired: { code: string; note: string } | null = null;
    let partial: { code: string; note: string } | null = null;
    for (const candidate of candidates) {
      repaired = tryParserRepair(working, candidate.code, candidate.note);
      if (repaired) break;
      // A missing `)` can be the only bracket problem, with a separate missing final `end` left
      // for the block check to report. Accept that close so the model only has to add the end.
      if (!partial) {
        const nextErrors = luauSyntaxErrors(candidate.code);
        if (nextErrors.length === 1 && /Expected (?:keyword )?'end', got '<eof>'/.test(nextErrors[0])) {
          partial = { code: candidate.code, note: candidate.note };
        }
      }
    }
    if (!repaired) repaired = partial;
    if (!repaired) break;
    working = repaired.code;
    fixes.push(repaired.note);
  }
  return { code: working, fixes };
}

/**
 * Checks generated Luau and returns corrected code with short notes. Repairs are limited to
 * cases with one correct reading; anything else is an error the model must fix itself.
 */
export function preflightLuau(code: string, context: string = "Edit", options: { wholeScript?: boolean } = {}): LuauCheck {
  if (!code.trim()) return { code, fixes: [], errors: [] };
  const mask = maskLuau(code);
  if (mask.unterminated) return { code, fixes: [], errors: [unterminatedMessage(mask.unterminated)] };

  const fixes: string[] = [];
  let working = code;
  // Known idiom repairs run first: they are independent of block structure, and the structural
  // repair below can then verify a candidate that also had a known idiom mistake.
  const condition = fixConditionEquals(working);
  working = condition.code;
  if (condition.changed) fixes.push('"=" in an if/while condition changed to "=="');
  const globals = fixDeprecatedGlobals(working);
  working = globals.code;
  fixes.push(...globals.fixes);
  const names = fixRobloxNames(working);
  working = names.code;
  fixes.push(...names.fixes);
  const dotMethods = fixDotMethodCalls(working);
  working = dotMethods.code;
  fixes.push(...dotMethods.fixes);
  const operators = fixLuauOperators(working);
  working = operators.code;
  fixes.push(...operators.fixes);
  const methods = fixMethodCase(working);
  working = methods.code;
  fixes.push(...methods.fixes);
  const services = fixServiceNames(working);
  working = services.code;
  fixes.push(...services.fixes);
  const enums = fixEnumNames(working);
  working = enums.code;
  fixes.push(...enums.fixes);
  const position = fixPositionFromCFrame(working);
  working = position.code;
  fixes.push(...position.fixes);
  const udim = fixUdim2Calls(working);
  working = udim.code;
  fixes.push(...udim.fixes);

  const typedContext = ["Edit", "Server", "Client", "Script", "LocalScript", "ModuleScript"].includes(context)
    ? context as LuauContext
    : "Edit";
  // An edit fragment may be one half of a block or a bracket pair that the rest of the file
  // closes. Only line-local idiom repairs and the side check are safe for a fragment.
  if (options.wholeScript === false) {
    return { code: working, fixes, errors: luauContextErrors(working, typedContext) };
  }

  const structural = repairLuauStructure(working);
  working = structural.code;
  fixes.push(...structural.fixes);
  // Parser-guided repairs are verified with the real Luau parser, so they run before the
  // bracket/block checks: one missing `)` can also leave a simple missing final `end`.
  const parserRepair = repairLuauParser(working);
  working = parserRepair.code;
  fixes.push(...parserRepair.fixes);
  const finalMask = maskLuau(working);
  if (finalMask.unterminated) return { code: working, fixes, errors: [unterminatedMessage(finalMask.unterminated)] };
  const bracket = bracketErrors(working, finalMask.text);
  if (bracket.length > 0) return { code: working, fixes, errors: bracket };
  const blocks = blockErrors(working, finalMask.text);
  if (blocks.length > 0) return { code: working, fixes, errors: blocks };

  return { code: working, fixes, errors: [...luauContextErrors(working, typedContext), ...luauSyntaxErrors(working)] };
}

/** A Luau write as the chat tool loop sees it: a script edit or a command block. */
export type WriteCheck = { args: Record<string, unknown>; fixes: string[]; errors: string[] };

/** A Script instance can carry RunContext = Client, even outside a client folder. */
function runContextSide(value: unknown): "client" | "server" | "" {
  if (typeof value !== "string") return "";
  const context = value.trim().toLowerCase().replace(/^enum\.runcontext\./, "");
  return context === "client" ? "client" : context === "server" ? "server" : "";
}

function scriptContext(className: unknown, filePath: unknown, runContext?: unknown): LuauContext {
  const kind = typeof className === "string" ? className.trim().toLowerCase() : "";
  const path = typeof filePath === "string" ? filePath.toLowerCase() : "";
  const run = runContextSide(runContext);
  // A modern Script can use RunContext = Client. The explicit property proves the side even when
  // the path is Workspace or ReplicatedStorage. Check it before the class so a Script is not
  // refused for using Players.LocalPlayer.
  if (run === "client") return "LocalScript";
  // A LocalScript is always client, and a client container proves that side even when the class
  // is Script. Do this before the class check so a Script under StarterPlayer is not refused.
  if (/(startergui|starterplayer|starterpack)/.test(path) || path.endsWith(".localscript.lua")) return "LocalScript";
  if (kind === "localscript") return "LocalScript";
  if (kind === "modulescript") return "ModuleScript";
  if (run === "server") return "Server";
  if (/(serverscriptservice|serverstorage)/.test(path)) return "Server";
  if (kind === "script") return "Script";
  if (path.endsWith(".modulescript.lua")) return "ModuleScript";
  // Without a class name or a path the side is unknown. A ModuleScript can be required from
  // either side, so do not refuse client calls that may legitimately live in a shared module.
  return "ModuleScript";
}

/**
 * The context of one write, shared by the preflight, the intent review and the tests. The side is
 * derived from the script class or path, not from the model's claim.
 */
export function studioWriteContext(name: string, args: Record<string, unknown>): LuauContext {
  if (name === "execute_luau") {
    const mode = typeof args.datamodel_type === "string" ? args.datamodel_type.trim().toLowerCase() : "";
    return mode === "client" ? "Client" : mode === "server" ? "Server" : "Edit";
  }
  if (name === "multi_edit") return scriptContext(
    args.className ?? args.class_name,
    args.file_path,
    args.runContext ?? args.RunContext ?? args.run_context,
  );
  return "Edit";
}

/**
 * Runs the preflight on an actual write. A full new script gets every check; a partial
 * replacement only gets repairs, because an edit fragment is allowed to contain one half of a
 * block and must not be rejected for it.
 */
export function preflightStudioWrite(name: string, rawArgs: Record<string, unknown>): WriteCheck {
  const args = { ...rawArgs };
  const fixes: string[] = [];
  const errors: string[] = [];

  if (name === "execute_luau" && typeof args.code === "string") {
    const context = studioWriteContext(name, args);
    const check = preflightLuau(args.code, context);
    args.code = check.code;
    fixes.push(...check.fixes);
    errors.push(...check.errors);
    return { args, fixes, errors };
  }

  if (name === "multi_edit" && Array.isArray(args.edits)) {
    const fullScript = args.edits.length === 1
      && typeof (args.edits[0] as Record<string, unknown>)?.old_string === "string"
      && (args.edits[0] as Record<string, unknown>).old_string === "";
    const context = studioWriteContext(name, args);
    args.edits = args.edits.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const edit = { ...(entry as Record<string, unknown>) };
      if (typeof edit.new_string !== "string") return edit;
      // A fragment may open a block that the surrounding file closes, so only a complete new
      // script gets structural and parser repairs. Context rules still apply: Players.LocalPlayer
      // or a DataStore call in the wrong script side is illegal whether it is a whole script or
      // one edited line.
      const check = preflightLuau(edit.new_string, context, { wholeScript: fullScript });
      edit.new_string = check.code;
      fixes.push(...check.fixes);
      errors.push(...check.errors);
      return edit;
    });
    // Only report each repair once even when several edits contained the same idiom.
    return { args, fixes: [...new Set(fixes)], errors };
  }

  return { args, fixes, errors };
}

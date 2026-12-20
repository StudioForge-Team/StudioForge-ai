/**
 * App-side intent review for Roblox scripts.
 *
 * The Luau preflight fixes syntax and wrong API names. This review looks one level higher: does
 * the code run on the side it was written for, and did it skip the failure handling a senior
 * Roblox build needs? Definite side mistakes stop the write. Risky patterns become a short,
 * specific note in the tool result, so the model can fix them before it claims the feature is
 * done.
 *
 * It deliberately warns instead of guessing for anything a valid design could do differently.
 * A review that refuses working code is worse than a review that misses a style choice.
 */

import { luauSourceWithoutComments, studioWriteContext, type LuauContext } from "./luauPreflight";

export type RobloxReview = {
  /** Definite mistakes that must stop the write before Studio sees it. */
  errors: string[];
  /** Specific issues the model should fix in the same turn. */
  warnings: string[];
};

type Finding = { index: number; text: string };

function lineAt(code: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < code.length; i += 1) if (code[i] === "\n") line += 1;
  return line;
}

/** Blank comments only, keeping strings and every character position for line numbers. */
function sourceWithoutComments(code: string): string {
  return code.replace(/--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*/g, (match) => match.replace(/[^\n]/g, " "));
}

function addFinding(list: Finding[], seen: Set<string>, code: string, index: number, text: string): void {
  const key = `${index}:${text}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push({ index, text: `Line ${lineAt(code, index)}: ${text}` });
}

/** Return a Connect callback body by matching Luau block openers and closers. */
function luauConnectBody(masked: string, from: number): string {
  const tokens = /\b(function|if|for|while|do|repeat|until|end)\b/g;
  tokens.lastIndex = from;
  let started = false;
  let depth = 0;
  let previous = "";
  for (let match = tokens.exec(masked); match; match = tokens.exec(masked)) {
    const word = match[1];
    if (!started) {
      if (word !== "function") continue;
      started = true;
      depth = 1;
      previous = word;
      continue;
    }
    if (word === "do" && (previous === "for" || previous === "while")) {
      previous = word;
      continue;
    }
    if (word === "function" || word === "if" || word === "for" || word === "while" || word === "do" || word === "repeat") {
      depth += 1;
    } else if (word === "end" || word === "until") {
      depth -= 1;
    }
    if (depth <= 0) return masked.slice(from, match.index + word.length);
    previous = word;
  }
  return masked.slice(from, from + 900);
}

type NamedFunctionBody = { name: string; body: string; start: number };

/** Named local, global and colon-method function bodies, for small whole-script logic checks. */
function namedFunctionBodies(masked: string): NamedFunctionBody[] {
  const result: NamedFunctionBody[] = [];
  const declaration = /\b(?:local\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*(?:[:.][A-Za-z_][A-Za-z0-9_]*)?)\s*\(/g;
  for (const match of masked.matchAll(declaration)) {
    const start = match.index ?? 0;
    const body = luauConnectBody(masked, start);
    if (!/\bend\b\s*$/.test(body)) continue;
    const name = match[1].split(/[:.]/).pop() ?? match[1];
    result.push({ name, body, start });
  }
  return result;
}

/**
 * Setting an end flag and then calling a start or next function guarded by that same flag is
 * dead on arrival: the guarded function returns at once, so the next round never starts. This
 * is a common state-machine bug in round scripts, and the fix is local and unambiguous.
 * Both bare functions/flags and OOP methods/self fields are checked.
 */
function deadGuardFindings(masked: string): Finding[] {
  const functions = namedFunctionBodies(masked);
  if (!functions.length) return [];
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const guarded: Array<{ name: string; flag: string }> = [];
  for (const fn of functions) {
    const guard = /\bif\s+((?:self\s*\.\s*)?[A-Za-z_][A-Za-z0-9_]*)\s+then\s+return\b\s+end\b/.exec(fn.body);
    if (!guard) continue;
    const rawFlag = guard[1];
    const flagName = rawFlag.replace(/^self\s*\.\s*/, "");
    if (!/(?:ended|finished|over|done|active|running|playing|started|stopped|cancelled|canceled|paused|locked|busy)$/i.test(flagName)) continue;
    const flag = /^self\s*\./.test(rawFlag) ? `self.${flagName}` : flagName;
    guarded.push({ name: fn.name, flag });
  }
  if (!guarded.length) return [];
  const findings: Finding[] = [];
  const seen = new Set<string>();
  for (const caller of functions) {
    for (const target of guarded) {
      if (target.name === caller.name) continue;
      if (!/^_*(?:start|next|begin|reset|restart|continue|tick|update|run)/i.test(target.name)) continue;
      const flag = escape(target.flag);
      const assignment = new RegExp(`(^|[^A-Za-z0-9_])${flag}\\s*=\\s*true\\b`, "g");
      for (const set of caller.body.matchAll(assignment)) {
        const after = (set.index ?? 0) + set[0].length;
        const call = new RegExp(`(^|[^A-Za-z0-9_])${escape(target.name)}\\s*\\(`).exec(caller.body.slice(after));
        if (!call) continue;
        const callOffset = (call.index ?? 0) + call[1].length;
        const between = caller.body.slice(after, after + callOffset);
        if (new RegExp(`(^|[^A-Za-z0-9_])${flag}\\s*=\\s*false\\b`).test(between)) continue;
        const index = caller.start + after + callOffset;
        const key = `${target.flag}:${target.name}:${index}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          index,
          text: `The code sets ${target.flag} = true and then calls ${target.name}(), but ${target.name} starts with "if ${target.flag} then return end". That call returns at once, so the next step never runs. Reset ${target.flag} to false before the call or remove the guard.`,
        });
      }
    }
  }
  return findings;
}

function collect(pattern: RegExp, code: string, masked: string, list: Finding[], seen: Set<string>, message: string): void {
  const expression = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  for (let match = expression.exec(masked); match; match = expression.exec(masked)) {
    addFinding(list, seen, code, match.index, message);
  }
}

function scriptParts(name: string, args: Record<string, unknown>): string[] {
  if (name === "execute_luau" && typeof args.code === "string") return [args.code];
  if (name !== "multi_edit" || !Array.isArray(args.edits)) return [];
  const parts: string[] = [];
  for (const entry of args.edits) {
    if (entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).new_string === "string") {
      parts.push((entry as Record<string, unknown>).new_string as string);
    }
  }
  return parts;
}

function isServerSide(context: LuauContext): boolean {
  // Edit is a server-side datamodel too. A command block that calls FireServer is wrong no
  // matter how it reached Studio.
  return context === "Server" || context === "Script" || context === "Edit";
}

function isClientSide(context: LuauContext): boolean {
  return context === "Client" || context === "LocalScript";
}

/** Globals Roblox and Luau provide. A bare call to anything else must be defined in this script. */
const LUAU_GLOBALS = new Set<string>([
  "_G", "_VERSION", "assert", "collectgarbage", "error", "gcinfo", "getfenv", "getmetatable",
  "ipairs", "loadstring", "newproxy", "next", "pairs", "pcall", "print", "rawequal", "rawget",
  "rawlen", "rawset", "require", "select", "setfenv", "setmetatable", "tonumber", "tostring",
  "type", "typeof", "unpack", "xpcall", "warn", "wait", "delay", "spawn", "tick", "time",
  "elapsedTime", "stats", "version", "printidentity", "ypcall", "LoadLibrary", "task", "math",
  "string", "table", "os", "coroutine", "bit32", "utf8", "debug", "buffer", "vector", "shared",
  "Instance", "Vector2", "Vector3", "Vector2int16", "Vector3int16", "CFrame", "UDim", "UDim2",
  "Color3", "BrickColor", "ColorSequence", "ColorSequenceKeypoint", "NumberRange", "NumberSequence",
  "NumberSequenceKeypoint", "Ray", "Rect", "Region3", "Region3int16", "TweenInfo",
  "PhysicalProperties", "Random", "Faces", "Axes", "RaycastParams", "OverlapParams", "Enum",
  "Font", "DateTime", "PathWaypoint", "CatalogSearchParams", "RotationCurveKey", "SharedTable",
  "DockWidgetPluginGuiInfo", "plugin", "settings", "UserSettings", "Game", "workspace", "game",
  "script",
]);
const LUAU_KEYWORDS = new Set<string>([
  "and", "break", "continue", "do", "else", "elseif", "end", "export", "false", "for", "function",
  "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "type", "until",
  "while",
]);

function terminatorAt(text: string, index: number, terminator: string): boolean {
  if (!text.startsWith(terminator, index)) return false;
  if (/^[A-Za-z_]/.test(terminator)) {
    return !/[A-Za-z0-9_]/.test(text[index - 1] ?? "") && !/[A-Za-z0-9_]/.test(text[index + terminator.length] ?? "");
  }
  return true;
}

/**
 * Reads a comma-separated name list with optional `: Type` annotations and adds each name to
 * `defined`. It stops at a top-level comma (after adding the next name), newline or terminator.
 * Types can hold brackets and arrows, so only top-level commas end a name.
 */
function readNameList(masked: string, from: number, terminators: string[], defined: Set<string>): void {
  let i = from;
  for (;;) {
    while (i < masked.length && /\s/.test(masked[i])) i += 1;
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(masked.slice(i));
    if (!name) return;
    defined.add(name[0]);
    i += name[0].length;
    let depth = 0;
    while (i < masked.length) {
      const c = masked[i];
      if (c === "(" || c === "[" || c === "{" || c === "<") {
        depth += 1;
        i += 1;
        continue;
      }
      if ((c === ")" || c === "]" || c === "}" || c === ">") && depth > 0) {
        depth -= 1;
        i += 1;
        continue;
      }
      if (depth === 0) {
        if (c === ",") {
          i += 1;
          break;
        }
        if (c === "\n") return;
        if (terminators.some((terminator) => terminatorAt(masked, i, terminator))) return;
      }
      i += 1;
    }
    if (i >= masked.length) return;
  }
}

/** Every name the script defines: locals, parameters, loop variables and global functions. */
function collectDefinedNames(masked: string): Set<string> {
  const defined = new Set<string>();
  // A generic function can put <T, U> between its name and its parameter list: function map<T>(x: T).
  const generic = "(?:<[^()\\n]*>)?";
  const localFunction = new RegExp(`\\blocal\\s+function\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*${generic}\\s*\\(`, "g");
  for (const match of masked.matchAll(localFunction)) {
    defined.add(match[1]);
  }
  for (const match of masked.matchAll(/\blocal\b(?!\s+function\b)/g)) {
    readNameList(masked, (match.index ?? 0) + match[0].length, ["="], defined);
  }
  const globalFunction = new RegExp(`\\bfunction\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*${generic}\\s*\\(`, "g");
  for (const match of masked.matchAll(globalFunction)) {
    defined.add(match[1]);
  }
  for (const match of masked.matchAll(/(?:^|[;\n])\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*function\b/g)) {
    defined.add(match[1]);
  }
  // Parameters of every function, including anonymous callbacks and generic functions.
  const functions = new RegExp(`\\bfunction\\b\\s*(?:[A-Za-z_][A-Za-z0-9_]*\\s*${generic}\\s*(?:[.:]\\s*[A-Za-z_][A-Za-z0-9_]*\\s*${generic}\\s*)*)?\\(`, "g");
  for (const match of masked.matchAll(functions)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    readNameList(masked, open + 1, [")"], defined);
  }
  for (const match of masked.matchAll(/\bfor\b/g)) {
    readNameList(masked, (match.index ?? 0) + 3, ["=", "in"], defined);
  }
  return defined;
}

/**
 * A bare call to a name the script never defines fails at runtime with "attempt to call a nil
 * value". Weak models often drop a helper they copied from a longer pattern, so this stops the
 * write and names the missing helper instead of letting a broken game reach Studio.
 */
function undefinedCallFindings(masked: string): Finding[] {
  // Dynamic globals can define helpers at runtime; do not guess when those APIs are present.
  if (/\b(?:loadstring|getfenv|setfenv)\b/.test(masked) || /\b_G\b/.test(masked)) return [];
  const defined = collectDefinedNames(masked);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const call = /(^|[^\w.:])([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  for (const match of masked.matchAll(call)) {
    const name = match[2];
    const index = (match.index ?? 0) + match[1].length;
    if (LUAU_KEYWORDS.has(name) || LUAU_GLOBALS.has(name) || defined.has(name) || seen.has(name)) continue;
    const prefix = masked.slice(0, index);
    if (/\bfunction\s+$/.test(prefix)) continue;
    // A member call with spaces before the dot: `obj . method()` or `obj : method()`.
    if (/[.:]\s*$/.test(prefix)) continue;
    seen.add(name);
    findings.push({
      index,
      text: `${name} is called here but is never defined in this script. Define local function ${name}(...) before it is used, or remove the call.`,
    });
  }
  return findings;
}

/** Missing helper calls in a complete script, for the review and the recipe helper restore. */
function missingHelperCalls(code: string): Array<{ name: string; index: number; text: string }> {
  const masked = luauSourceWithoutComments(code);
  return undefinedCallFindings(masked).map((finding) => ({
    name: /^([A-Za-z_][A-Za-z0-9_]*)/.exec(finding.text)?.[1] ?? "",
    index: finding.index,
    text: finding.text,
  }));
}

function reviewScript(name: string, code: string, context: LuauContext, wholeScript: boolean, errors: Finding[], warnings: Finding[], errorKeys: Set<string>, warningKeys: Set<string>): void {
  const masked = luauSourceWithoutComments(code);
  const plain = sourceWithoutComments(code);
  const sideCheck = name === "multi_edit" || name === "execute_luau";

  if (sideCheck && isClientSide(context)) {
    collect(
      /[:.]\s*OnServerEvent\s*:\s*Connect\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "OnServerEvent only runs in a server Script. Move this handler to ServerScriptService and have the LocalScript call it with FireServer.",
    );
    collect(
      /[:.]\s*OnServerInvoke\s*=(?!=)/,
      code,
      masked,
      errors,
      errorKeys,
      "OnServerInvoke only runs in a server Script. Move this handler to ServerScriptService.",
    );
    collect(
      /:\s*(?:FireAllClients|FireClient|InvokeClient)\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "FireClient, FireAllClients and InvokeClient are server-only. A LocalScript cannot send events to a client.",
    );
    collect(
      /:\s*BindToClose\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "game:BindToClose runs on the server only. Move this save to a server Script.",
    );
  }

  if (sideCheck && isServerSide(context)) {
    collect(
      /:\s*(?:FireServer|InvokeServer)\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "FireServer and InvokeServer only run in a LocalScript. The server handles OnServerEvent instead.",
    );
    collect(
      /[:.]\s*OnClientEvent\s*:\s*Connect\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "OnClientEvent only runs in a LocalScript. Move this handler to the client and use FireClient or FireAllClients from the server.",
    );
    collect(
      /[:.]\s*OnClientInvoke\s*=(?!=)/,
      code,
      masked,
      errors,
      errorKeys,
      "OnClientInvoke only runs in a LocalScript. Move this handler to the client; the server calls it with InvokeClient.",
    );
  }

  if (sideCheck) {
    collect(
      /\b[A-Za-z_][A-Za-z0-9_]*\s*\.\s*Removed\s*:\s*Connect\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "Roblox instances have no Removed event. Use Players.PlayerRemoving on the server to clean up a leaving player, and disconnect that player's connections there.",
    );
  }

  if (isClientSide(context)) {
    const clientDamageAt = masked.search(/:\s*TakeDamage\s*\(|\.Health\s*=(?!=)/);
    if (clientDamageAt >= 0) {
      addFinding(
        warnings,
        warningKeys,
        code,
        clientDamageAt,
        "Damage and health are owned by the server. A LocalScript cannot change the real health; send an attack intent with FireServer and apply damage in a server Script.",
      );
    }
  }

  if (wholeScript) {
    for (const finding of undefinedCallFindings(masked)) {
      addFinding(errors, errorKeys, code, finding.index, finding.text);
    }
    for (const finding of deadGuardFindings(masked)) {
      addFinding(warnings, warningKeys, code, finding.index, finding.text);
    }
  }

  // A stub left in a finished script is a broken feature, not a style issue. Warn so the model
  // finishes the missing behavior before it reports the game as done.
  const placeholderWords = "(?:\\bTODO\\b|\\bFIXME\\b|\\bplaceholder\\b|your code here|\\bimplement (?:this|it)\\b|\\bfill (?:this|it) in\\b|\\bfill in (?:here|later|the rest)\\b|\\bnot implemented\\b|\\bto be implemented\\b|\\b(?:validation|checks?|logic|code)\\s+(?:would\\s+)?go(?:es)?\\s+here\\b)";
  const placeholder = new RegExp(`--\\[(=*)\\[[\\s\\S]*?${placeholderWords}[\\s\\S]*?\\]\\1\\]|--[^\\n]*${placeholderWords}`, "i").exec(code);
  if (placeholder) {
    addFinding(
      warnings,
      warningKeys,
      code,
      placeholder.index,
      "This script still contains a TODO or placeholder. Finish the missing behavior before the feature can work.",
    );
  }

  // A tween that is created but never played does nothing. Catch the common weak-model shape.
  // A helper that returns a tween, and a tween played inline, are both fine.
  const tweenCreate = /\bTweenService\s*:\s*Create\s*\(/.exec(masked);
  if (tweenCreate && !/\breturn\s+TweenService\s*:\s*Create\s*\(/.test(masked)) {
    const assignedList = [...masked.matchAll(/(?:local\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*TweenService\s*:\s*Create\s*\(/g)];
    const unplayed = assignedList.find((match) => {
      const name = match[1];
      const played = new RegExp(`\\b${name}\\s*:\\s*Play\\s*\\(`).test(masked);
      const returned = new RegExp(`\\breturn\\s+${name}\\b`).test(masked);
      return !played && !returned;
    });
    const playedAny = /:\s*Play\s*\(/.test(masked);
    const firstUnplayed = unplayed ?? (assignedList.length === 0 && !playedAny ? tweenCreate : null);
    if (firstUnplayed) {
      const name = unplayed?.[1];
      addFinding(
        warnings,
        warningKeys,
        code,
        firstUnplayed.index ?? tweenCreate.index,
        name
          ? `The tween ${name} is created but :Play() is never called. Call ${name}:Play() or the animation will not run.`
          : "The tween is created but :Play() is never called. Call :Play() or the animation will not run.",
      );
    }
  }

  if (name !== "multi_edit") return;

  const dataStoreCall = /:\s*(?:GetAsync|SetAsync|UpdateAsync|RemoveAsync)\s*\(/.test(masked);
  if (dataStoreCall && !/\b(?:pcall|xpcall)\s*\(/.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      masked.search(/:\s*(?:GetAsync|SetAsync|UpdateAsync|RemoveAsync)\s*\(/),
      "DataStore work is not inside pcall. Wrap every read and write and log the real error, or one failure ends the script.",
    );
  }

  if (dataStoreCall && /PlayerRemoving\s*:\s*Connect\s*\(/.test(masked) && !/BindToClose\s*\(/.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      masked.search(/PlayerRemoving\s*:\s*Connect\s*\(/),
      "The save runs on PlayerRemoving but there is no game:BindToClose save. Add one so a server shutdown does not lose the last session.",
    );
  }

  const leaderstatsAt = plain.search(/["']leaderstats["']/);
  // A client HUD may read leaderstats and create its own GUI. Warn only when the client creates
  // or renames the leaderstats folder itself, which stays local to that player.
  const createsLeaderstats = /\.Name\s*=\s*["']leaderstats["']|Instance\.new\s*\(\s*["']Folder["']\s*\)[\s\S]{0,120}?\.Name\s*=\s*["']leaderstats["']/.test(plain);
  if (isClientSide(context) && leaderstatsAt >= 0 && createsLeaderstats) {
    addFinding(
      warnings,
      warningKeys,
      code,
      leaderstatsAt,
      "leaderstats created in a LocalScript is local to this client. Create it on the server so every player sees the same board.",
    );
  }

  const starterGuiParent = masked.search(/\.Parent\s*=\s*[^\n]*(?:StarterPlayer|StarterGui|StarterPack)/);
  if (isClientSide(context) && starterGuiParent >= 0) {
    addFinding(
      warnings,
      warningKeys,
      code,
      starterGuiParent,
      "A runtime GUI must be parented to Players.LocalPlayer.PlayerGui, not StarterPlayer, StarterGui or StarterPack. The Starter folders do not render at runtime.",
    );
  }
  const screenGuiAt = plain.search(/Instance\.new\s*\(\s*["']ScreenGui["']\s*\)/);
  if (isClientSide(context) && screenGuiAt >= 0 && !/\bPlayerGui\b/i.test(plain)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      screenGuiAt,
      "This ScreenGui is created without a PlayerGui parent. Parent it to Players.LocalPlayer.PlayerGui or it will not show.",
    );
  }

  const remoteAt = plain.search(/Instance\.new\s*\(\s*["'](?:RemoteEvent|RemoteFunction)["']\s*\)/);
  if (isClientSide(context) && remoteAt >= 0) {
    addFinding(
      warnings,
      warningKeys,
      code,
      remoteAt,
      "A LocalScript cannot create a server RemoteEvent or RemoteFunction. Create Remotes in a server Script and wait for them on the client.",
    );
  }

  const touchedAt = masked.search(/\.Touched\s*:\s*Connect\s*\(/);
  const touchedBody = touchedAt >= 0 ? luauConnectBody(masked, touchedAt) : "";
  const touchedGrant = touchedAt >= 0
    && /(?:\.Value\s*=\s*[^\n]*\.Value\s*\+|\.Value\s*\+=\s*)/.test(touchedBody);
  if (touchedGrant && !/\b(?:os\.clock|tick)\s*\(|\bcooldown\b|\bdebounce\b/i.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      touchedAt,
      "This Touched handler grants value without a cooldown. A character can touch a part many times in one second; add a per-player debounce.",
    );
  }

  if (/MouseButton1Click\s*:\s*Connect\s*\(/.test(masked)
    && /TextButton|ImageButton/.test(code)
    && !/Activated\s*:\s*Connect\s*\(/.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      masked.search(/MouseButton1Click\s*:\s*Connect\s*\(/),
      "MouseButton1Click misses touch and gamepad. Connect Activated on the button instead; it covers mouse, touch and controller activation.",
    );
  }

  if (/while\s+true\s+do/.test(masked) && !/task\.wait\s*\(|:\s*Wait\s*\(|\bwait\s*\(/.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      masked.search(/while\s+true\s+do/),
      "This infinite loop has no yield. Add task.wait() so the script cannot freeze the server.",
    );
  }

  // A handler that takes a number from the client and uses it to move money or health is the
  // classic exploit shape. The server must derive or clamp the value itself.
  const handler = /(?:OnServerEvent\s*:\s*Connect\s*\(\s*function|OnServerInvoke\s*=\s*function)\s*\(([^)]*)\)/g;
  for (let match = handler.exec(masked); match; match = handler.exec(masked)) {
    const names = match[1].split(",")
      .map((entry) => entry.trim().replace(/:.*$/, "").trim())
      .filter(Boolean)
      .slice(1);
    for (const parameter of names) {
      if (!/^(?:amount|value|price|coins?|cash|damage|dmg|hp|health|reward|xp|points|score|speed|walkspeed|jump|jumppower|jumpheight|lives|time|seconds)$/i.test(parameter)) continue;
      const escaped = parameter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const used = [
        new RegExp(`\\.Value\\s*[+-]=\\s*${escaped}\\b`),
        new RegExp(`\\.Value\\s*=(?!=)\\s*${escaped}\\b`),
        new RegExp(`\\.Value\\s*=(?!=)\\s*[^\\n]*\\.Value\\s*[+-]\\s*${escaped}\\b`),
        new RegExp(`\\.WalkSpeed\\s*=(?!=)\\s*[^\\n]*[+-]\\s*${escaped}\\b`),
        new RegExp(`\\.WalkSpeed\\s*=(?!=)\\s*${escaped}\\b`),
        new RegExp(`\\.JumpPower\\s*=(?!=)\\s*[^\\n]*[+-]\\s*${escaped}\\b`),
        new RegExp(`\\.JumpPower\\s*=(?!=)\\s*${escaped}\\b`),
        new RegExp(`\\.JumpHeight\\s*=(?!=)\\s*[^\\n]*[+-]\\s*${escaped}\\b`),
        new RegExp(`TakeDamage\\s*\\(\\s*${escaped}\\b`),
        new RegExp(`\\.Health\\s*=(?!=)\\s*[^\\n]*[+-]\\s*${escaped}\\b`),
      ].some((pattern) => pattern.test(masked));
      if (!used) continue;
      addFinding(
        errors,
        errorKeys,
        code,
        match.index,
        `The server changes state with the client-supplied ${parameter}. Validate it and derive the real amount, price or damage on the server before changing money or health.`,
      );
    }
  }
}

/**
 * Reviews one Studio write. The context comes from the same helper the preflight uses, so a
 * LocalScript is reviewed as Client code and a server Script as Server code.
 */
export function reviewRobloxWrite(name: string, args: Record<string, unknown>, context: LuauContext): RobloxReview {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const errorKeys = new Set<string>();
  const warningKeys = new Set<string>();
  const parts = scriptParts(name, args);
  const edit = name === "multi_edit" && Array.isArray(args.edits) && args.edits.length === 1
    && typeof (args.edits[0] as Record<string, unknown> | undefined)?.old_string === "string"
    && (args.edits[0] as Record<string, unknown>).old_string === "";
  // Only a complete script can be judged for missing helpers. An edit fragment may call a
  // helper that lives in the rest of the file.
  const wholeScript = name === "execute_luau" || edit;
  for (const code of parts) {
    if (code.trim()) reviewScript(name, code, context, wholeScript, errors, warnings, errorKeys, warningKeys);
  }
  const byLine = (left: Finding, right: Finding) => left.index - right.index || left.text.localeCompare(right.text);
  return {
    errors: errors.sort(byLine).map((entry) => entry.text),
    warnings: warnings.sort(byLine).map((entry) => entry.text),
  };
}

/** Review one complete code block or script without wrapping it in a Studio tool write. */
export function reviewRobloxCode(code: string, context: LuauContext, wholeScript = true): RobloxReview {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const errorKeys = new Set<string>();
  const warningKeys = new Set<string>();
  if (code.trim()) reviewScript("multi_edit", code, context, wholeScript, errors, warnings, errorKeys, warningKeys);
  const byLine = (left: Finding, right: Finding) => left.index - right.index || left.text.localeCompare(right.text);
  return {
    errors: errors.sort(byLine).map((entry) => entry.text),
    warnings: warnings.sort(byLine).map((entry) => entry.text),
  };
}

/** Convenience for tests and call sites that already have a raw write. */
export function reviewStudioWrite(name: string, args: Record<string, unknown>): RobloxReview {
  return reviewRobloxWrite(name, args, studioWriteContext(name, args));
}

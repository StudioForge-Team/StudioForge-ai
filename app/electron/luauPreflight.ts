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
  const keywords = /\b(if|while)\b/g;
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
      errors.push(`Line ${lineAt(code, localPlayer.index)}: Players.LocalPlayer is nil on the server and in Edit mode. Put this code in a LocalScript, or send the player from the server through a RemoteEvent.`);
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

/**
 * Checks generated Luau and returns corrected code with short notes. Repairs are limited to
 * cases with one correct reading; anything else is an error the model must fix itself.
 */
export function preflightLuau(code: string, context: string = "Edit"): LuauCheck {
  if (!code.trim()) return { code, fixes: [], errors: [] };
  const mask = maskLuau(code);
  if (mask.unterminated) {
    const what = mask.unterminated.quote === "string" || mask.unterminated.quote === "backtick string"
      ? `a ${mask.unterminated.quote} that starts on line ${mask.unterminated.line} never ends. Add the closing quote.`
      : `a ${mask.unterminated.quote} that starts on line ${mask.unterminated.line} never ends. Close it with the matching ]] or ]=].`;
    return { code, fixes: [], errors: [what] };
  }
  const bracket = bracketErrors(code, mask.text);
  if (bracket.length > 0) return { code, fixes: [], errors: bracket };
  const blocks = blockErrors(code, mask.text);
  if (blocks.length > 0) return { code, fixes: [], errors: blocks };

  const fixes: string[] = [];
  let working = code;
  const condition = fixConditionEquals(working);
  working = condition.code;
  if (condition.changed) fixes.push('"=" in an if/while condition changed to "=="');
  const globals = fixDeprecatedGlobals(working);
  working = globals.code;
  fixes.push(...globals.fixes);
  const names = fixRobloxNames(working);
  working = names.code;
  fixes.push(...names.fixes);
  const position = fixPositionFromCFrame(working);
  working = position.code;
  fixes.push(...position.fixes);

  const typedContext = ["Edit", "Server", "Client", "Script", "LocalScript", "ModuleScript"].includes(context)
    ? context as LuauContext
    : "Edit";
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
      const check = preflightLuau(edit.new_string, context);
      edit.new_string = check.code;
      fixes.push(...check.fixes);
      // A fragment may open a block that the surrounding file closes, so only a complete new
      // script is judged on structure. Context rules still apply: Players.LocalPlayer or a
      // DataStore call in the wrong script side is illegal whether it is a whole script or one
      // edited line.
      if (fullScript) errors.push(...check.errors);
      else errors.push(...luauContextErrors(check.code, context));
      return edit;
    });
    // Only report each repair once even when several edits contained the same idiom.
    return { args, fixes: [...new Set(fixes)], errors };
  }

  return { args, fixes, errors };
}

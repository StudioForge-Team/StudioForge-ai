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

function addFinding(list: Finding[], seen: Set<string>, code: string, index: number, text: string): void {
  const key = `${index}:${text}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push({ index, text: `Line ${lineAt(code, index)}: ${text}` });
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

function reviewScript(name: string, code: string, context: LuauContext, errors: Finding[], warnings: Finding[], errorKeys: Set<string>, warningKeys: Set<string>): void {
  const masked = luauSourceWithoutComments(code);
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
      /[:.]\s*OnServerInvoke\s*=/,
      code,
      masked,
      errors,
      errorKeys,
      "OnServerInvoke only runs in a server Script. Move this handler to ServerScriptService.",
    );
    collect(
      /:\s*(?:FireAllClients|FireClient)\s*\(/,
      code,
      masked,
      errors,
      errorKeys,
      "FireClient and FireAllClients are server-only. A LocalScript cannot send events to a client.",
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

  const leaderstatsAt = code.search(/["']leaderstats["']/);
  if (isClientSide(context) && leaderstatsAt >= 0 && /Instance\.new\s*\(/.test(masked)) {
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
  if (isClientSide(context)
    && /Instance\.new\s*\(\s*["']ScreenGui["']\s*\)/.test(masked)
    && !/\bPlayerGui\b/.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      masked.search(/Instance\.new\s*\(\s*["']ScreenGui["']\s*\)/),
      "This ScreenGui is created without a PlayerGui parent. Parent it to Players.LocalPlayer.PlayerGui or it will not show.",
    );
  }

  const remoteAt = code.search(/Instance\.new\s*\(\s*["']RemoteEvent["']\s*\)/);
  if (isClientSide(context) && remoteAt >= 0) {
    addFinding(
      warnings,
      warningKeys,
      code,
      remoteAt,
      "A LocalScript cannot create a server RemoteEvent. Create Remotes in a server Script and wait for them on the client.",
    );
  }

  const touchedGrant = /\.Touched\s*:\s*Connect\s*\(/.test(masked)
    && /\.Value\s*=\s*[^\n]*\.Value\s*\+/.test(masked);
  if (touchedGrant && !/\b(?:os\.clock|tick)\s*\(|\bcooldown\b|\bdebounce\b/i.test(masked)) {
    addFinding(
      warnings,
      warningKeys,
      code,
      masked.search(/\.Touched\s*:\s*Connect\s*\(/),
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
      if (!/^(?:amount|value|price|coins?|cash|damage|health|reward)$/i.test(parameter)) continue;
      const escaped = parameter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const used = [
        new RegExp(`\\.Value\\s*[+-]=\\s*${escaped}\\b`),
        new RegExp(`\\.Value\\s*=\\s*${escaped}\\b`),
        new RegExp(`\\.Value\\s*=\\s*[^\\n]*\\.Value\\s*[+-]\\s*${escaped}\\b`),
        new RegExp(`TakeDamage\\s*\\(\\s*${escaped}\\b`),
        new RegExp(`\\.Health\\s*=\\s*[^\\n]*[+-]\\s*${escaped}\\b`),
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
  for (const code of parts) {
    if (code.trim()) reviewScript(name, code, context, errors, warnings, errorKeys, warningKeys);
  }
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

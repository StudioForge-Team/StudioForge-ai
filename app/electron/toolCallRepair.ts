/**
 * Tool-call repair for models that do not follow the schema.
 *
 * Weaker free models call `run_luau` instead of `execute_luau`, send `path` where Studio wants
 * `file_path`, or serialize `edits` as a JSON string. Each mistake used to end as an unknown-tool
 * error or a failed Studio call. This module maps only exact, well-known aliases onto an offered
 * tool and moves a value to the argument the schema actually names. It never invents a tool
 * argument, never overwrites one the model already sent, and never changes a value's meaning.
 */

/** Wrong names that unambiguously mean one Studio tool. Matched case-insensitively. */
const NAME_ALIASES: Record<string, string> = {
  run_luau: "execute_luau",
  execute_lua: "execute_luau",
  exec_luau: "execute_luau",
  run_code: "execute_luau",
  luau: "execute_luau",
  edit_script: "multi_edit",
  edit_file: "multi_edit",
  write_script: "multi_edit",
  read_script: "script_read",
  read_file: "script_read",
  search_tree: "search_game_tree",
  game_tree: "search_game_tree",
  search_instances: "search_game_tree",
  inspect: "inspect_instance",
  inspect_object: "inspect_instance",
  get_instance: "inspect_instance",
  get_state: "get_studio_state",
  studio_state: "get_studio_state",
  get_output: "get_console_output",
  read_output: "get_console_output",
  console: "get_console_output",
  search_scripts: "script_search",
  grep_scripts: "script_grep",
  find_script: "script_search",
  search_assets: "search_asset",
  find_asset: "search_asset",
  insert: "insert_asset",
  insert_model: "insert_asset",
  screenshot: "screen_capture",
  capture: "screen_capture",
  playtest: "start_stop_play",
  start_play: "start_stop_play",
  stop_play: "start_stop_play",
};

/** Resolves one known nickname to an offered tool, or null to keep the normal unknown-tool path. */
export function repairToolName(rawName: string, allowed: Set<string>): string | null {
  const name = rawName.trim();
  if (allowed.has(name)) return name;
  const canonical = NAME_ALIASES[name.toLowerCase()];
  return canonical && allowed.has(canonical) ? canonical : null;
}

/**
 * Nicknames safe to look for in assistant text. Generic words (inspect, console, insert, luau)
 * are left out so ordinary prose followed by JSON is not mistaken for a tool call.
 */
const TEXT_SAFE_ALIASES = new Set([
  "run_luau", "execute_lua", "exec_luau", "run_code",
  "edit_script", "write_script", "read_script",
  "search_tree", "game_tree", "search_instances", "get_state", "studio_state",
  "get_output", "read_output", "search_scripts", "grep_scripts", "find_script",
  "search_assets", "find_asset", "screenshot", "playtest", "start_play", "stop_play",
]);

/** Alias names a text-recovery pass may accept for the tools that are actually offered. */
export function textToolAliases(allowed: Set<string>): string[] {
  return Object.entries(NAME_ALIASES)
    .filter(([alias, canonical]) => TEXT_SAFE_ALIASES.has(alias) && allowed.has(canonical))
    .map(([alias]) => alias);
}

/** Models wrap generated code in a markdown fence even when the schema asks for raw text. */
export function stripCodeFence(value: string): string {
  const text = value.trim();
  const fence = /^```[a-z0-9_-]*\s*\n([\s\S]*?)\n?```$/i.exec(text);
  return fence ? fence[1] : value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Moves a value to the schema's name, but only when that name is missing and the value is usable. */
function move(args: Record<string, unknown>, target: string, aliases: string[], notes: string[], accept?: (value: unknown) => boolean): void {
  if (args[target] !== undefined) return;
  for (const alias of aliases) {
    const value = args[alias];
    if (value === undefined || value === null) continue;
    if (accept && !accept(value)) continue;
    args[target] = value;
    delete args[alias];
    notes.push(`${target} was read from ${alias}`);
    return;
  }
}

const isText = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const isObject = (value: unknown) => asRecord(value) !== null;

/** A model may send a script as a list of lines instead of one string. Joining keeps the code. */
function joinedLines(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0 && value.every((line) => typeof line === "string")) {
    return (value as string[]).join("\n");
  }
  return null;
}
// Editing an old_string can be empty (a new script), so edits accept any string.
const isTextOrLines = (value: unknown) => joinedLines(value) !== null;
const isNonEmptyTextOrLines = (value: unknown) => {
  const text = joinedLines(value);
  return text !== null && text.trim().length > 0;
};

/** A JSON string, single object or list becomes the array Studio expects for `edits`. */
function normalizeEdits(value: unknown, notes: string[]): Record<string, unknown>[] | null {
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(stripCodeFence(parsed));
      notes.push("edits was parsed from a JSON string");
    } catch {
      return null;
    }
  }
  if (isObject(parsed)) {
    notes.push("a single edit was wrapped in an edits list");
    parsed = [parsed];
  }
  if (!Array.isArray(parsed)) return null;
  const edits = parsed.map((entry) => {
    const edit = asRecord(entry);
    if (!edit) return null;
    const next = { ...edit };
    move(next, "old_string", ["oldString", "old", "find", "search", "from"], notes, isTextOrLines);
    move(next, "new_string", ["newString", "new", "replace", "replacement", "to", "content", "code", "source"], notes, isTextOrLines);
    for (const field of ["old_string", "new_string"]) {
      if (!Array.isArray(next[field])) continue;
      const joined = joinedLines(next[field]);
      if (!joined) continue;
      next[field] = joined;
      notes.push(`${field} was joined from a list of lines`);
    }
    if (typeof next.new_string === "string") next.new_string = stripCodeFence(next.new_string);
    return Object.keys(next).length > 0 ? next : null;
  }).filter((edit): edit is Record<string, unknown> => edit !== null);
  return edits.length > 0 ? edits : null;
}

export type ArgRepair = { args: Record<string, unknown>; notes: string[] };

/** Repairs one call's arguments. Returns a copy, so a logged or cached original stays unchanged. */
export function repairToolArgs(name: string, rawArgs: Record<string, unknown>): ArgRepair {
  const args = { ...rawArgs };
  const notes: string[] = [];

  if (name === "multi_edit") {
    move(args, "file_path", ["path", "script_path", "target_file", "file", "script"], notes, isText);
    if (args.edits === undefined) {
      const alias = ["changes", "operations", "edits_list", "scripts"].find((key) => args[key] !== undefined);
      if (alias) {
        args.edits = args[alias];
        delete args[alias];
        notes.push(`edits was read from ${alias}`);
      }
    }
    // A model sometimes sends one edit at the top level instead of inside the list.
    if (args.edits === undefined && (args.old_string !== undefined || args.new_string !== undefined || args.oldString !== undefined || args.newString !== undefined)) {
      args.edits = [{
        old_string: args.old_string ?? args.oldString ?? "",
        new_string: args.new_string ?? args.newString ?? "",
      }];
      for (const key of ["old_string", "new_string", "oldString", "newString"]) delete args[key];
      notes.push("top-level old/new text was wrapped in an edits list");
    }
    if (args.edits !== undefined) {
      const edits = normalizeEdits(args.edits, notes);
      if (edits) args.edits = edits;
    }
    move(args, "className", ["class_name", "script_type"], notes, isText);
    // The Studio schema requires this argument on multi_edit, and only Edit is accepted.
    if (args.datamodel_type !== "Edit") {
      args.datamodel_type = "Edit";
      notes.push("datamodel_type set to Edit");
    }
    return { args, notes: [...new Set(notes)] };
  }

  if (name === "execute_luau") {
    move(args, "code", ["luau", "lua", "script", "source", "command", "body"], notes, isNonEmptyTextOrLines);
    if (Array.isArray(args.code)) {
      const joined = joinedLines(args.code);
      if (joined) {
        args.code = joined;
        notes.push("code was joined from a list of lines");
      }
    }
    if (typeof args.code === "string") args.code = stripCodeFence(args.code);
    move(args, "datamodel_type", ["datamodel", "mode", "context", "environment", "data_model"], notes, isText);
    return { args, notes };
  }

  if (name === "script_read") {
    move(args, "target_file", ["path", "file", "script_path", "script", "name"], notes, isText);
    if (typeof args.target_file === "string") args.target_file = args.target_file.trim();
    if (args.should_read_entire_file === undefined) args.should_read_entire_file = true;
    return { args, notes };
  }

  if (name === "script_search") {
    move(args, "keywords", ["query", "pattern", "search", "text", "term", "name"], notes, isText);
    return { args, notes };
  }

  if (name === "script_grep") {
    // The Studio schema names this one `query`, not `keywords` like script_search.
    move(args, "query", ["keywords", "pattern", "search", "text", "term", "name"], notes, isText);
    return { args, notes };
  }

  if (name === "inspect_instance") {
    move(args, "path", ["instance", "instance_path", "object", "target"], notes, isText);
    return { args, notes };
  }

  if (name === "search_game_tree") {
    move(args, "path", ["instance", "instance_path", "root", "parent"], notes, isText);
    move(args, "datamodel_type", ["datamodel", "mode", "context", "environment", "data_model"], notes, isText);
    return { args, notes };
  }

  if (name === "search_asset") {
    move(args, "query", ["search", "keywords", "term", "name"], notes, isText);
    return { args, notes };
  }

  if (name === "insert_asset") {
    move(args, "assetId", ["asset_id", "id", "asset"], notes, (v) => typeof v === "string" || typeof v === "number");
    if (typeof args.assetId === "number") args.assetId = String(args.assetId);
    move(args, "parentPath", ["parent", "parent_path", "destination"], notes, isText);
    return { args, notes };
  }

  if (name === "start_stop_play") {
    if (args.is_start === undefined) {
      if (typeof args.start === "boolean") {
        args.is_start = args.start;
        delete args.start;
        notes.push("is_start was read from start");
      } else if (typeof args.action === "string") {
        const action = args.action.trim().toLowerCase();
        if (action === "start" || action === "stop") {
          args.is_start = action === "start";
          delete args.action;
          notes.push("is_start was read from action");
        }
      }
    }
    return { args, notes };
  }

  if (name === "load_skill") {
    move(args, "name", ["skill", "skill_name"], notes, isText);
    if (typeof args.arguments === "string") {
      try {
        const parsed = JSON.parse(args.arguments) as unknown;
        if (isObject(parsed)) {
          args.arguments = parsed;
          notes.push("arguments was parsed from a JSON string");
        }
      } catch {
        // The skill loader reports an unusable payload itself; keep the text.
      }
    }
    return { args, notes };
  }

  if (name === "ask_user") {
    move(args, "question", ["prompt", "message", "text"], notes, isText);
    if (typeof args.options === "string") {
      const list = args.options.split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean);
      if (list.length > 0) {
        args.options = list;
        notes.push("options was read from a list in a string");
      }
    }
    return { args, notes };
  }

  return { args, notes };
}

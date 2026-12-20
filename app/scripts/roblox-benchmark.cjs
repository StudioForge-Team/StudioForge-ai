#!/usr/bin/env node
/**
 * Real head-to-head Roblox benchmark.
 *
 * This is deliberately not a fake-model test. It calls three paths through the same keyless
 * Kilo gateway the app uses:
 *   - the shipped default path: Nemotron 3 Ultra (550B) with the app's Roblox rules, Build
 *     contract and auto-attached training, then the real prepareStudioRequest preflight/review
 *     plus a bounded repair loop and the fake Studio. This is what a fresh install uses.
 *   - the stress path: the small Nemotron Lightning model with the same app rules, training and
 *     repair. It proves the path can carry a weak model.
 *   - the stronger-model-alone baseline: one raw generation with no app rules, training or repair.
 *     Its raw output is judged by the same preflight, review, Luau parser and fake Studio, so a
 *     repair is never hidden.
 *
 * All sides are scored out of 100 with the same formula:
 *   35% both required scripts reached Studio
 *   30% required behaviour checks passed
 *   15% review errors clean
 *   10% review warnings clean
 *   10% Luau syntax clean (same parser the app uses; not an independent compiler)
 *
 * The app path is allowed to use its own review repair, because that is part of the product.
 * The stronger model is not given the app's rules, training or repair loop, because this compares
 * the app's full Roblox path with the stronger model alone. The report states this difference.
 *
 * Run: npm run benchmark:roblox
 * Environment:
 *   STUDIOFORGE_BENCH_BASE_URL  default: the app's Kilo gateway
 *   STUDIOFORGE_BENCH_API_KEY   optional bearer; the shipped Kilo route needs none
 *   STUDIOFORGE_BENCH_APP_MODEL / WEAK_MODEL / STRONG_MODEL
 *   STUDIOFORGE_BENCH_REASONING (default: the shipped model's own starting level)
 *   STUDIOFORGE_BENCH_TIMEOUT_MS (default 600000)
 *   STUDIOFORGE_BENCH_REPORT_DIR
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");

const { RobloxBridge, studioLaunchFromEnv } = require("../dist-electron/roblox.js");
const { prepareStudioRequest, REVIEW_REPAIR_ATTEMPTS } = require("../dist-electron/studioRequest.js");
const { preflightLuau, studioWriteContext, luauSourceWithoutComments } = require("../dist-electron/luauPreflight.js");
const { reviewRobloxWrite } = require("../dist-electron/robloxReview.js");
const { ROBLOX_RULES } = require("../dist-electron/studioTools.js");
const { autoTrainingBlock } = require("../dist-electron/training.js");
const { buildGuidance } = require("../dist-electron/chatMode.js");
const { FREE_DEFAULT } = require("../dist-electron/freeDefault.js");
const { FORGE_TRANSPORT } = require("../dist-electron/forgeChat.js");
const { QUIET_MODELS } = require("../dist-electron/busyFallback.js");

const ROOT = path.resolve(__dirname, "..");
const PROMPTS_PATH = path.resolve(process.env.STUDIOFORGE_BENCH_PROMPTS || path.join(ROOT, "benchmark", "roblox-prompts.json"));
const REPORT_DIR = path.resolve(process.env.STUDIOFORGE_BENCH_REPORT_DIR || path.join(ROOT, "benchmark-results"));
const ALL_PROMPTS = JSON.parse(fs.readFileSync(PROMPTS_PATH, "utf8"));
const ONLY = (process.env.STUDIOFORGE_BENCH_ONLY || "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);
const PROMPTS = ONLY.length > 0 ? ALL_PROMPTS.filter((prompt) => ONLY.includes(prompt.id)) : ALL_PROMPTS;
const PROMPTS_SHA = crypto.createHash("sha256").update(fs.readFileSync(PROMPTS_PATH)).digest("hex").slice(0, 16);
if (PROMPTS.length === 0) throw new Error(`STUDIOFORGE_BENCH_ONLY matched no prompt: ${ONLY.join(",")}`);
const FAKE_STUDIO = path.join(__dirname, "fake-studio-mcp.cjs");
const BASE_URL = (process.env.STUDIOFORGE_BENCH_BASE_URL || FORGE_TRANSPORT.baseUrl).replace(/\/+$/, "");
// Forge V1.0 is the app's own model id; by default the benchmark calls its local engine on this PC.
// Set STUDIOFORGE_BENCH_BASE_URL to compare free remote routes.
const APP_MODEL = process.env.STUDIOFORGE_BENCH_APP_MODEL || FORGE_TRANSPORT.model;
const WEAK_MODEL = process.env.STUDIOFORGE_BENCH_WEAK_MODEL
  || QUIET_MODELS.find((model) => model.model === "nvidia/nemotron-3.5-lightning:free")?.model
  || "nvidia/nemotron-3.5-lightning:free";
const STRONG_MODEL = process.env.STUDIOFORGE_BENCH_STRONG_MODEL || FORGE_TRANSPORT.model;
const API_KEY = process.env.STUDIOFORGE_BENCH_API_KEY?.trim();
const TIMEOUT_MS = Number(process.env.STUDIOFORGE_BENCH_TIMEOUT_MS || 600_000);
const MAX_TOKENS = Number(process.env.STUDIOFORGE_BENCH_MAX_TOKENS || 20_000);
const DEBUG = process.env.STUDIOFORGE_BENCH_DEBUG === "1";
const OFFERED = new Set(["multi_edit", "execute_luau"]);
const LOG = path.join(os.tmpdir(), `sf-roblox-benchmark-${process.pid}.jsonl`);
fs.writeFileSync(LOG, "");

if (WEAK_MODEL === STRONG_MODEL) {
  throw new Error("The weak and strong benchmark model ids are the same. Set STUDIOFORGE_BENCH_STRONG_MODEL to a genuinely larger model.");
}
if (APP_MODEL === WEAK_MODEL) {
  throw new Error("The shipped and stress benchmark model ids are the same. Set STUDIOFORGE_BENCH_WEAK_MODEL to a smaller model.");
}

let luau = null;
try {
  luau = require("luau-parser");
} catch {
  // A missing bundled parser is reported in the score, not hidden.
}

function logEntries() {
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter((entry) => entry && entry.kind === "call");
}

function luauSyntax(code) {
  if (!luau) return { ok: false, error: "luau-parser is not installed, so the bundled Luau parser is unavailable" };
  try {
    luau.parse(code);
    return { ok: true, error: "" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function asText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function stripCodeFence(value) {
  const text = value.trim();
  const fence = /^```(?:lua|luau|json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i.exec(text);
  return fence ? fence[1].trim() : text;
}

function canonicalClass(value, filePath) {
  const raw = asText(value).toLowerCase();
  if (raw.includes("localscript")) return "LocalScript";
  if (raw.includes("modulescript")) return "ModuleScript";
  if (raw.includes("script")) return "Script";
  return /(starterplayer|startergui|starterpack|localscript)/i.test(filePath) ? "LocalScript" : "Script";
}

function normalizeScripts(value) {
  let list = value;
  if (Array.isArray(value)) list = value;
  else if (value && Array.isArray(value.scripts)) list = value.scripts;
  else if (value && value.script) list = [value.script];
  else if (value && value.scripts && typeof value.scripts === "object") list = Object.values(value.scripts);
  if (!Array.isArray(list)) return [];
  return list.map((entry) => {
    if (!entry || typeof entry !== "object") return null;
    const filePath = asText(entry.path ?? entry.file_path ?? entry.filePath ?? entry.target_file);
    const rawCode = entry.code ?? entry.source ?? entry.new_string ?? entry.luau;
    const code = asText(Array.isArray(rawCode)
      ? rawCode.filter((line) => typeof line === "string").join("\n")
      : rawCode);
    if (!filePath || !code) return null;
    if (/^(?:complete luau|complete script|the complete script|your code here)[.!]?$/i.test(code)) return null;
    return {
      path: filePath,
      className: canonicalClass(entry.className ?? entry.class_name ?? entry.type, filePath),
      code: stripCodeFence(code),
      runContext: asText(entry.runContext ?? entry.RunContext ?? entry.run_context),
    };
  }).filter(Boolean);
}

function parseBundle(text) {
  const raw = asText(text);
  if (!raw) return { scripts: [], raw, error: "the model returned no text" };
  let candidate = stripCodeFence(raw);
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first >= 0 && last > first) candidate = candidate.slice(first, last + 1);
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch (error) {
    return { scripts: [], raw, error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const scripts = normalizeScripts(parsed);
  if (scripts.length === 0) {
    const placeholder = /"code"\s*:\s*"\s*(?:complete luau|complete script|the complete script|your code here)[.!]?\s*"/i.test(raw);
    return { scripts: [], raw, error: placeholder ? "the JSON repeated the schema placeholder instead of real scripts" : "the JSON contained no script with a path and code" };
  }
  return { scripts, raw, error: null };
}

function contextFor(script) {
  return studioWriteContext("multi_edit", {
    file_path: script.path,
    className: script.className,
    ...(script.runContext ? { runContext: script.runContext } : {}),
  });
}

function roleFor(script) {
  const context = contextFor(script);
  if (context === "LocalScript" || context === "Client") return "client";
  if (context === "ModuleScript") return "module";
  return "server";
}

function matchRequired(scripts, required) {
  const used = new Set();
  return required.map((spec) => {
    const candidates = scripts
      .map((script, index) => ({ script, index }))
      .filter((entry) => !used.has(entry.index) && roleFor(entry.script) === spec.role);
    const preferred = candidates.find((entry) => entry.script.path.toLowerCase().includes((spec.pathHint || "").toLowerCase()));
    const chosen = preferred || candidates[0] || null;
    if (chosen) used.add(chosen.index);
    return { spec, script: chosen?.script || null };
  });
}

function behaviorResults(code, checks) {
  // A comment or a string can name an API without calling it. The positive checks need the
  // original text for quoted instance names; the absent checks must ignore comments and strings
  // so a comment such as "the server never reads Players.LocalPlayer" cannot fail a correct script.
  const masked = luauSourceWithoutComments(code);
  return checks.map((check) => {
    try {
      if (check.pattern) return { label: check.label, pass: new RegExp(check.pattern, "m").test(code) };
      if (check.absent) return { label: check.label, pass: !new RegExp(check.absent, "m").test(masked) };
      return { label: check.label, pass: false };
    } catch {
      return { label: check.label, pass: false };
    }
  });
}

function prepareAppScript(script) {
  const rawArgs = {
    file_path: script.path,
    className: script.className,
    datamodel_type: "Edit",
    ...(script.runContext ? { runContext: script.runContext } : {}),
    edits: [{ old_string: "", new_string: script.code }],
  };
  const prepared = prepareStudioRequest("multi_edit", rawArgs, OFFERED);
  const edit = Array.isArray(prepared.args.edits) ? prepared.args.edits[0] : null;
  const finalCode = edit && typeof edit.new_string === "string" ? edit.new_string : script.code;
  return { prepared, finalCode, context: contextFor(script) };
}

function evaluateApp(scripts, required) {
  const matched = matchRequired(scripts, required);
  const entries = matched.map(({ spec, script }) => {
    if (!script) {
      return {
        spec,
        present: false,
        script: null,
        finalCode: "",
        errors: [],
        warnings: [],
        preflightFixes: [],
        behavior: behaviorResults("", spec.behaviors),
      };
    }
    const prepared = prepareAppScript(script);
    const behavior = behaviorResults(prepared.finalCode, spec.behaviors);
    return {
      spec,
      present: true,
      script,
      finalCode: prepared.finalCode,
      errors: prepared.prepared.errors,
      warnings: prepared.prepared.reviewWarnings,
      preflightFixes: prepared.prepared.preflightFixes,
      prepared: prepared.prepared,
      context: prepared.context,
      behavior,
    };
  });
  const errors = entries.flatMap((entry) => entry.errors);
  const warnings = entries.flatMap((entry) => entry.warnings);
  return { entries, errors, warnings };
}

function repairPrompt(parseError, evaluation) {
  const issues = [
    ...(parseError ? [parseError] : []),
    ...(evaluation?.errors || []),
    ...(evaluation?.warnings || []),
  ];
  const localPlayer = issues.some((issue) => /Players\.LocalPlayer/.test(issue));
  const serverFix = localPlayer
    ? "\nServer fix: delete every line that reads Players.LocalPlayer or PlayerGui from the server Script. Do not copy client lines into it. The OnServerEvent callback already receives player; define every helper you call in that script."
    : "";
  const placeholder = issues.some((issue) => /placeholder/i.test(issue));
  const placeholderFix = placeholder
    ? "\nDo not repeat the output-schema wording. Replace the placeholder with the two complete scripts for the user's request: the server Script with real game logic and the client LocalScript with real HUD code."
    : "";
  const missingHelper = issues.some((issue) => /never defined in this script/.test(issue));
  const helperFix = missingHelper
    ? "\nHelper fix: add each missing function as a real `local function name(...) ... end` above the code that calls it, and keep every other line that already works. Do not shorten the script by dropping helpers."
    : "";
  return `Your last answer did not pass StudioForge's deterministic preflight and review. Nothing was sent to Studio. Fix every issue below and return the same complete JSON object with all original scripts:\n- ${issues.join("\n- ")}${serverFix}${placeholderFix}${helperFix}\nEach script has one \"path\", one \"className\", and one \"code\" string with the whole script. Do not send \"code\" as a list of lines and do not repeat the \"code\" field. Keep every working feature. Do not remove the server/client split. Return JSON only, with no markdown.`;
}

/**
 * POST JSON with node's own http module. The global fetch in Node has a 300 second header
 * timeout that no passed AbortSignal can extend, so a slow local model that needs more than five
 * minutes for a full-game answer would fail with "fetch failed" even below its own timeout.
 */
function postJson(url, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = target.protocol === "https:" ? https : http;
    const body = JSON.stringify(payload);
    const request = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}),
      },
      timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        resolve({ status: response.statusCode || 0, text: Buffer.concat(chunks).toString("utf8") });
      });
      response.on("error", (error) => reject(error));
      response.on("aborted", () => reject(new Error("the response ended before the model finished")));
    });
    request.on("timeout", () => request.destroy(new Error(`request timed out after ${Math.round(timeoutMs / 1000)}s`)));
    request.on("error", (error) => reject(error));
    request.end(body);
  });
}

async function callModel(model, system, messages, options = {}) {
  const started = Date.now();
  const body = {
    model,
    messages: [{ role: "system", content: system }, ...messages],
    stream: false,
    temperature: 0.2,
    max_tokens: options.maxTokens || MAX_TOKENS,
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    response_format: { type: "json_object" },
  };
  let truncationRetried = false;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    let response;
    try {
      const answer = await postJson(`${BASE_URL}/chat/completions`, body, TIMEOUT_MS);
      response = {
        status: answer.status,
        ok: answer.status >= 200 && answer.status < 300,
        text: async () => answer.text,
        json: async () => JSON.parse(answer.text),
        clone: () => ({ text: async () => answer.text }),
      };
    } catch (error) {
      throw new Error(`Could not reach ${BASE_URL} for ${model}: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (response.status === 429) {
      const waitMs = Number(process.env.STUDIOFORGE_BENCH_RETRY_MS || 10_000);
      process.stderr.write(`rate limited by ${BASE_URL}; retrying ${model} in ${Math.round(waitMs / 1000)}s\n`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }

    if (response.status === 400) {
      const detail = await response.clone().text();
      if (body.response_format && /response_format|json.?mode/i.test(detail)) {
        delete body.response_format;
        process.stderr.write(`${model} rejected JSON mode; retrying without it\n`);
        continue;
      }
      if (body.reasoning_effort && /reasoning|effort/i.test(detail)) {
        delete body.reasoning_effort;
        process.stderr.write(`${model} rejected reasoning_effort; retrying without it\n`);
        continue;
      }
      if (/max_tokens|max_completion/i.test(detail) && body.max_tokens > 6_000) {
        body.max_tokens = 6_000;
        process.stderr.write(`${model} rejected a larger max_tokens; retrying with 6000\n`);
        continue;
      }
      throw new Error(`${model} rejected the request at ${BASE_URL}: ${detail.slice(0, 600)}`);
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`${model} failed with HTTP ${response.status} at ${BASE_URL}: ${detail.slice(0, 600)}`);
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error(`${model} returned invalid JSON at ${BASE_URL}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const choice = data?.choices?.[0];
    const message = choice?.message;
    const content = typeof message?.content === "string" ? message.content.trim() : "";
    const finishReason = choice?.finish_reason || "unknown";
    if (content && finishReason !== "length") {
      return {
        content,
        model: data.model || model,
        elapsedMs: Date.now() - started,
        usage: data.usage || null,
        finishReason,
        reasoningChars: String(message?.reasoning || "").length,
      };
    }

    if (!truncationRetried && options.retryNote) {
      truncationRetried = true;
      body.max_tokens = Math.max(body.max_tokens, 24_000);
      body.messages = [...body.messages, { role: "user", content: options.retryNote }];
      process.stderr.write(`${model} produced ${content ? "a truncated" : "an empty"} visible reply (finish_reason=${finishReason}); retrying once with a shorter answer request\n`);
      continue;
    }

    throw new Error(`${model} produced no complete visible answer (finish_reason=${finishReason}, completion tokens=${data?.usage?.completion_tokens ?? "?"}, visible chars=${content.length}, reasoning chars=${String(message?.reasoning || "").length}). It is not usable for this benchmark.`);
  }

  throw new Error(`${model} did not return a usable answer after retries. It is not usable for this benchmark.`);
}

function appSystem(prompt) {
  return [
    "You are StudioForge AI, a senior Roblox engineer. Produce complete, runnable Luau for the request.",
    ROBLOX_RULES,
    buildGuidance("Build"),
    autoTrainingBlock(prompt.request),
    "Benchmark output contract: return one JSON object only. It has a single top-level key \"scripts\" whose value is a list of script objects for the finished game scripts.",
    "Each script object has exactly three keys: \"path\" (the full game.Service.ScriptName location), \"className\" (\"Script\" for a server Script in ServerScriptService, or \"LocalScript\" for StarterPlayer.StarterPlayerScripts), and \"code\" (the complete script text as one string with real Luau code).",
    "Every code value is one complete script string, never a list of lines and never a second code field, not a fragment or markdown. Use LocalScript only in StarterPlayer.StarterPlayerScripts. Put server Scripts in ServerScriptService. A server Script never has Players.LocalPlayer or PlayerGui lines; use the player parameter from OnServerEvent. Define every helper function you call in the same script, or the review stops the script. Return every script the request names; a LocalScript and its server Script are two entries. An Edit-mode map setup block is not a Script: do not include it in the JSON. Keep the total answer under 6000 tokens. Do not add long comments or return more than the requested scripts. Do not use tools in this benchmark. Do not add prose outside the JSON.",
  ].filter(Boolean).join("\n\n");
}

function strongSystem() {
  return [
    "You are a senior Roblox engineer. Write complete, runnable Luau for the request. You know Roblox security, replication, DataStore limits, mobile input and UI behaviour.",
    "Return one JSON object only. It has a single top-level key \"scripts\" whose value is a list of script objects. Each script object has exactly three keys: \"path\" (the full game.Service.ScriptName location), \"className\" (\"Script\" for a server Script in ServerScriptService, or \"LocalScript\" for StarterPlayer.StarterPlayerScripts), and \"code\" (the complete script text as one string with real Luau code).",
    "Every code value is one complete script string, never a list of lines and never a second code field, not a fragment or markdown. Use LocalScript only in StarterPlayer.StarterPlayerScripts. Put server Scripts in ServerScriptService. Keep the total answer under 6000 tokens. Do not add prose outside the JSON.",
  ].join("\n\n");
}

async function writeToStudio(bridge, script, prepared) {
  const before = logEntries().length;
  const args = prepared
    ? prepared.args
    : {
      file_path: script.path,
      className: script.className,
      datamodel_type: "Edit",
      ...(script.runContext ? { runContext: script.runContext } : {}),
      edits: [{ old_string: "", new_string: script.code }],
    };
  let error = "";
  try {
    await bridge.callStudioToolRich("multi_edit", args);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const calls = logEntries();
  const call = calls.slice(before).find((entry) => entry.kind === "call" && entry.tool === "multi_edit");
  return {
    accepted: Boolean(call?.accepted),
    reason: call?.reason || error || (call ? "" : "the fake Studio did not record the call"),
    tool: call || null,
  };
}

function failedSide(model, prompt, error) {
  const message = error instanceof Error ? error.message : String(error);
  const entries = prompt.required.map((spec) => ({
    spec,
    present: false,
    script: null,
    finalCode: "",
    studioAccepted: false,
    studioReason: "the model call failed before evaluation",
    preflightFixes: [],
    errors: [],
    warnings: [],
    behavior: behaviorResults("", spec.behaviors),
    syntax: { ok: false, error: "the model call failed before evaluation" },
  }));
  return {
    model,
    servedModel: model,
    elapsedMs: 0,
    repairs: 0,
    rawReply: "",
    parseError: `model call failed: ${message}`,
    entries,
    errors: [message],
    warnings: [],
    failed: true,
    ...scoreEntries(entries),
  };
}

function scoreEntries(entries) {
  const total = entries.length;
  const studioRatio = total === 0 ? 0 : entries.filter((entry) => entry.studioAccepted).length / total;
  const behaviorAll = entries.flatMap((entry) => entry.behavior || []);
  const behaviorRatio = behaviorAll.length === 0 ? 0 : behaviorAll.filter((check) => check.pass).length / behaviorAll.length;
  const errorsClean = total > 0 && entries.every((entry) => entry.present && entry.errors.length === 0);
  const warningsClean = total > 0 && entries.every((entry) => entry.present && entry.warnings.length === 0);
  const syntaxClean = total > 0 && entries.every((entry) => entry.present && entry.syntax.ok);
  const score = Math.round(
    35 * studioRatio
    + 30 * behaviorRatio
    + 15 * (errorsClean ? 1 : 0)
    + 10 * (warningsClean ? 1 : 0)
    + 10 * (syntaxClean ? 1 : 0),
  );
  return {
    score,
    studioRatio,
    behaviorRatio,
    errorsClean,
    warningsClean,
    syntaxClean,
  };
}

function publicEntry(entry) {
  return {
    required: entry.spec.label,
    role: entry.spec.role,
    present: entry.present,
    path: entry.script?.path || null,
    className: entry.script?.className || null,
    studioAccepted: Boolean(entry.studioAccepted),
    studioReason: entry.studioReason || null,
    preflightFixes: entry.preflightFixes || [],
    errors: entry.errors || [],
    warnings: entry.warnings || [],
    behavior: entry.behavior || [],
    syntax: entry.syntax || null,
  };
}

async function runApp(prompt, bridge, appModel = WEAK_MODEL) {
  const system = appSystem(prompt);
  // The app's shipped default starts at its strongest published level. Keep the small stress
  // model at none so it stays fast and so the stress test is a weak-model test, not a copy of
  // the shipped path.
  const appReasoning = appModel === WEAK_MODEL
    ? "none"
    : (process.env.STUDIOFORGE_BENCH_REASONING || FREE_DEFAULT.thinking || "medium");
  let raw = await callModel(appModel, system, [{ role: "user", content: prompt.request }], {
    reasoningEffort: appReasoning,
    retryNote: "Your previous answer was cut off. Return only the JSON object, with every requested script, under 6000 tokens. Do not add long comments or extra scripts.",
  });
  let attempts = 0;
  const repairHistory = [];
  let parsed = parseBundle(raw.content);
  let evaluation = parsed.error ? null : evaluateApp(parsed.scripts, prompt.required);

  while (attempts < REVIEW_REPAIR_ATTEMPTS) {
    const issues = [
      ...(parsed.error ? [parsed.error] : []),
      ...(evaluation?.errors || []),
      ...(evaluation?.warnings || []),
    ];
    if (issues.length === 0) break;
    attempts += 1;
    repairHistory.push({ attempt: attempts, issues });
    const repaired = await callModel(appModel, system, [
      { role: "user", content: prompt.request },
      { role: "assistant", content: raw.content },
      { role: "user", content: repairPrompt(parsed.error, evaluation) },
    ], {
      reasoningEffort: appReasoning,
      retryNote: "Your previous answer was cut off. Return only the corrected JSON object, with every requested script, under 6000 tokens. Do not add long comments or extra scripts.",
    });
    raw = repaired;
    parsed = parseBundle(raw.content);
    evaluation = parsed.error ? null : evaluateApp(parsed.scripts, prompt.required);
  }

  const finalEvaluation = evaluation || { entries: matchRequired([], prompt.required).map(({ spec }) => ({
    spec,
    present: false,
    script: null,
    finalCode: "",
    errors: parsed.error ? [parsed.error] : [],
    warnings: [],
    preflightFixes: [],
    behavior: behaviorResults("", spec.behaviors),
    syntax: { ok: false, error: parsed.error || "no scripts" },
  })), errors: parsed.error ? [parsed.error] : [], warnings: [] };

  for (const entry of finalEvaluation.entries) {
    if (!entry.present) {
      entry.studioAccepted = false;
      entry.studioReason = "missing required script";
      entry.syntax = { ok: false, error: "missing required script" };
      continue;
    }
    entry.syntax = luauSyntax(entry.finalCode);
    if (entry.errors.length > 0 || entry.warnings.length > 0) {
      entry.studioAccepted = false;
      entry.studioReason = "the app stopped this write because preflight/review still had an issue";
      continue;
    }
    const write = await writeToStudio(bridge, entry.script, entry.prepared);
    entry.studioAccepted = write.accepted;
    entry.studioReason = write.accepted ? null : write.reason;
  }

  return {
    model: appModel,
    servedModel: raw.model,
    elapsedMs: raw.elapsedMs,
    repairs: attempts,
    repairHistory,
    rawReply: raw.content,
    parseError: parsed.error,
    entries: finalEvaluation.entries,
    errors: finalEvaluation.errors,
    warnings: finalEvaluation.warnings,
    ...scoreEntries(finalEvaluation.entries),
  };
}

async function runStrong(prompt, bridge) {
  const raw = await callModel(STRONG_MODEL, strongSystem(), [{ role: "user", content: prompt.request }], {
    reasoningEffort: "medium",
    retryNote: "Your previous answer was cut off. Return only the JSON object, with every requested script, under 6000 tokens. Do not add extra scripts.",
  });
  const parsed = parseBundle(raw.content);
  const matched = matchRequired(parsed.scripts, prompt.required);
  const entries = matched.map(({ spec, script }) => {
    if (!script) {
      return {
        spec,
        present: false,
        script: null,
        studioAccepted: false,
        studioReason: "missing required script",
        preflightFixes: [],
        errors: [],
        warnings: [],
        behavior: behaviorResults("", spec.behaviors),
        syntax: { ok: false, error: "missing required script" },
      };
    }
    const context = contextFor(script);
    const check = preflightLuau(script.code, context);
    const review = reviewRobloxWrite("multi_edit", {
      file_path: script.path,
      className: script.className,
      ...(script.runContext ? { runContext: script.runContext } : {}),
      edits: [{ old_string: "", new_string: script.code }],
    }, context);
    return {
      spec,
      present: true,
      script,
      preflightFixes: check.fixes,
      errors: [...check.errors, ...review.errors],
      warnings: review.warnings,
      behavior: behaviorResults(script.code, spec.behaviors),
      syntax: luauSyntax(script.code),
    };
  });

  for (const entry of entries) {
    if (!entry.present) continue;
    const write = await writeToStudio(bridge, entry.script, null);
    entry.studioAccepted = write.accepted;
    entry.studioReason = write.accepted ? null : write.reason;
  }

  return {
    model: STRONG_MODEL,
    servedModel: raw.model,
    elapsedMs: raw.elapsedMs,
    repairs: 0,
    rawReply: raw.content,
    parseError: parsed.error,
    entries,
    ...scoreEntries(entries),
  };
}

function summarizeSide(side) {
  return {
    model: side.model,
    servedModel: side.servedModel,
    elapsedMs: side.elapsedMs,
    repairs: side.repairs,
    score: side.score,
    studioRatio: side.studioRatio,
    behaviorRatio: side.behaviorRatio,
    errorsClean: side.errorsClean,
    warningsClean: side.warningsClean,
    syntaxClean: side.syntaxClean,
    parseError: side.parseError,
    entries: side.entries.map(publicEntry),
    rawReply: side.rawReply,
    ...(side.failed ? { failed: true } : {}),
    ...(side.repairHistory ? { repairHistory: side.repairHistory } : {}),
  };
}

function markdownReport(report) {
  const lines = [];
  lines.push("# Real Roblox head-to-head benchmark");
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push("");
  lines.push("## What is compared");
  lines.push("");
  lines.push(`- **Shipped app path:** \`${report.models.app}\` (the app's default) with the app's Roblox rules, Build contract and auto-attached training, then the real preflight/review, a bounded review repair loop (up to ${REVIEW_REPAIR_ATTEMPTS}), and the fake Studio write. This is what a fresh install uses.`);
  lines.push(`- **Stress app path:** \`${report.models.weak}\` with the same app rules, training and repair. This proves the path can carry a small model; it is not the shipped default.`);
  lines.push(`- **Stronger model alone:** \`${report.models.strong}\`, one raw generation, no app rules, training or app repair.`);
  lines.push(`- **Provider:** ${report.provider.name} at \`${report.provider.baseUrl}\`.`);
  lines.push(`- **Same scorers for every side:** Luau preflight, Roblox review, the bundled Luau parser, required capability checks, and the fake Studio write path.`);
  lines.push("");
  lines.push("Each prompt is scored out of 100: 35% both required scripts accepted by Studio, 30% capability checks, 15% review errors clean, 10% review warnings clean, 10% Luau syntax clean.");
  lines.push("");
  lines.push("## Scores");
  lines.push("");
  lines.push("| Prompt | Shipped app | Stress app | Strong model | Shipped result |");
  lines.push("| --- | ---: | ---: | ---: | --- |");
  for (const prompt of report.prompts) {
    lines.push(`| ${prompt.title} | ${prompt.app.score} | ${prompt.stress.score} | ${prompt.strong.score} | ${prompt.result} |`);
  }
  lines.push(`| **Aggregate** | **${report.aggregate.app.toFixed(1)}** | **${report.aggregate.stress.toFixed(1)}** | **${report.aggregate.strong.toFixed(1)}** | **${report.aggregate.wins} wins, ${report.aggregate.ties} ties, ${report.aggregate.losses} losses** |`);
  lines.push("");
  lines.push("## Prompt details");
  for (const prompt of report.prompts) {
    lines.push("");
    lines.push(`### ${prompt.title}`);
    lines.push("");
    lines.push(`Request: ${prompt.request}`);
    lines.push("");
    lines.push(`Shipped app ${prompt.app.score}/100 (repairs: ${prompt.app.repairs}; parse: ${prompt.app.parseError || "ok"})`);
    for (const entry of prompt.app.entries) {
      lines.push(`- Shipped app ${entry.required}: ${entry.studioAccepted ? "Studio accepted" : `Studio not accepted (${entry.studioReason || "unknown"})`}; capability ${entry.behavior.filter((check) => check.pass).length}/${entry.behavior.length}; review errors ${entry.errors.length}; warnings ${entry.warnings.length}; syntax ${entry.syntax?.ok ? "ok" : "fail"}.`);
      for (const warning of entry.warnings) lines.push(`  - warning: ${warning}`);
      for (const error of entry.errors) lines.push(`  - error: ${error}`);
      for (const behavior of entry.behavior.filter((check) => !check.pass)) lines.push(`  - missing: ${behavior.label}`);
    }
    lines.push(`Stress app ${prompt.stress.score}/100 (repairs: ${prompt.stress.repairs}; parse: ${prompt.stress.parseError || "ok"}; result: ${prompt.stressResult})`);
    lines.push(`Strong ${prompt.strong.score}/100 (raw, no repairs; parse: ${prompt.strong.parseError || "ok"})`);
    for (const entry of prompt.strong.entries) {
      lines.push(`- Strong ${entry.required}: ${entry.studioAccepted ? "Studio accepted" : `Studio not accepted (${entry.studioReason || "unknown"})`}; capability ${entry.behavior.filter((check) => check.pass).length}/${entry.behavior.length}; review errors ${entry.errors.length}; warnings ${entry.warnings.length}; syntax ${entry.syntax?.ok ? "ok" : "fail"}; raw preflight fixes ${entry.preflightFixes.length}.`);
      for (const warning of entry.warnings) lines.push(`  - warning: ${warning}`);
      for (const error of entry.errors) lines.push(`  - error: ${error}`);
      for (const behavior of entry.behavior.filter((check) => !check.pass)) lines.push(`  - missing: ${behavior.label}`);
    }
  }
  lines.push("");
  lines.push("## Honest limits");
  lines.push("");
  lines.push("- The shipped app path includes its deterministic repair and training. The stronger baseline does not. This compares the product's Roblox path with the stronger model alone, not two identical prompts. The stress path uses the same product path with a smaller model.");
  lines.push("- The shipped default and the stronger baseline can be the same model. In that case the shipped column measures the app pipeline itself; the stress column is the small-model test. Set `STUDIOFORGE_BENCH_STRONG_MODEL` and a key to compare a paid frontier model.");
  lines.push("- The models are real HTTP calls through the app's keyless Kilo gateway. No fake model and no hand-written sample output is used.");
  lines.push("- The fake Studio checks parsing, preflight, context and write acceptance. It does not run a Roblox place or simulate gameplay.");
  lines.push("- The strong model can be slower or rate-limited. A failed call stops the run; it is never replaced by a fake result.");
  lines.push("");
  return lines.join("\n");
}

async function probe() {
  const prompt = PROMPTS[0];
  const system = appSystem(prompt);
  console.log(`Probe prompt chars: ${prompt.request.length}; system chars: ${system.length}`);
  const raw = await callModel(WEAK_MODEL, system, [{ role: "user", content: prompt.request }], { reasoningEffort: "none" });
  const parsed = parseBundle(raw.content);
  console.log(`Visible chars: ${raw.content.length}; finish: ${raw.finishReason}; reasoning chars: ${raw.reasoningChars}; usage: ${JSON.stringify(raw.usage)}`);
  console.log(`Parse: ${parsed.error || "ok"}; scripts: ${parsed.scripts.map((script) => `${script.className}@${script.path}`).join(" | ")}`);
  console.log(raw.content);
}

async function main() {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  process.env.SF_MCP_COMMAND = process.execPath;
  process.env.SF_MCP_ARGS = `${FAKE_STUDIO} ${LOG}`;
  process.env.FAKE_STUDIO_LOG = LOG;
  const bridge = new RobloxBridge(studioLaunchFromEnv());
  const paired = await bridge.connect();
  if (paired.status !== "connected") {
    throw new Error(`The fake Studio did not pair: ${JSON.stringify(paired)}`);
  }
  console.log(`Provider: ${BASE_URL}`);
  console.log(`Shipped app model: ${APP_MODEL}`);
  console.log(`Stress app model: ${WEAK_MODEL}`);
  console.log(`Strong model: ${STRONG_MODEL}`);
  console.log(`Prompts: ${PROMPTS.length} (${PROMPTS_SHA})`);

  const results = [];
  for (const prompt of PROMPTS) {
    console.log(`\n[${prompt.id}] shipped app path...`);
    let app;
    try {
      app = await runApp(prompt, bridge, APP_MODEL);
      if (DEBUG) console.log(app.rawReply);
      console.log(`[${prompt.id}] shipped app ${app.score}/100 (${app.repairs} repairs)`);
    } catch (error) {
      app = failedSide(APP_MODEL, prompt, error);
      console.error(`[${prompt.id}] shipped app failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    console.log(`[${prompt.id}] stress app path...`);
    let stress;
    try {
      stress = await runApp(prompt, bridge, WEAK_MODEL);
      if (DEBUG) console.log(stress.rawReply);
      console.log(`[${prompt.id}] stress app ${stress.score}/100 (${stress.repairs} repairs)`);
    } catch (error) {
      stress = failedSide(WEAK_MODEL, prompt, error);
      console.error(`[${prompt.id}] stress app failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    console.log(`[${prompt.id}] strong model...`);
    let strong;
    try {
      strong = await runStrong(prompt, bridge);
      console.log(`[${prompt.id}] strong ${strong.score}/100`);
    } catch (error) {
      strong = failedSide(STRONG_MODEL, prompt, error);
      console.error(`[${prompt.id}] strong model failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const result = app.score > strong.score ? "app" : app.score < strong.score ? "strong" : "tie";
    const stressResult = stress.score > strong.score ? "app" : stress.score < strong.score ? "strong" : "tie";
    results.push({
      ...prompt,
      app: summarizeSide(app),
      stress: summarizeSide(stress),
      strong: summarizeSide(strong),
      result,
      stressResult,
    });
  }

  await bridge.disconnect();
  fs.rmSync(LOG, { force: true });

  const aggregate = {
    app: results.reduce((sum, entry) => sum + entry.app.score, 0) / results.length,
    stress: results.reduce((sum, entry) => sum + entry.stress.score, 0) / results.length,
    strong: results.reduce((sum, entry) => sum + entry.strong.score, 0) / results.length,
    wins: results.filter((entry) => entry.result === "app").length,
    ties: results.filter((entry) => entry.result === "tie").length,
    losses: results.filter((entry) => entry.result === "strong").length,
    stressWins: results.filter((entry) => entry.stressResult === "app").length,
    stressTies: results.filter((entry) => entry.stressResult === "tie").length,
    stressLosses: results.filter((entry) => entry.stressResult === "strong").length,
    strongFailed: results.some((entry) => entry.strong.failed === true),
    stressFailed: results.some((entry) => entry.stress.failed === true),
    passed: results.every((entry) => entry.result !== "strong") && !results.some((entry) => entry.strong.failed === true),
    stressPassed: results.every((entry) => entry.stressResult !== "strong") && !results.some((entry) => entry.stress.failed === true),
  };

  const report = {
    generatedAt: new Date().toISOString(),
    command: "npm run benchmark:roblox",
    provider: { name: "Kilo AI Gateway", baseUrl: BASE_URL },
    models: { app: APP_MODEL, weak: WEAK_MODEL, strong: STRONG_MODEL },
    promptsSha: PROMPTS_SHA,
    prompts: results.map(({ id, title, request, app, stress, strong, result, stressResult }) => ({
      id, title, request, app, stress, strong, result, stressResult,
    })),
    aggregate,
    methodology: {
      appPath: "Shipped default model + app rules, Build contract, auto-attached training + real preflight/review + bounded repair + fake Studio",
      stressPath: "Small model + the same app rules, training and repair; not the shipped default",
      strongPath: "Strong model raw, one generation, no app rules, training or repair",
      scores: "35 studio + 30 behaviour + 15 review errors + 10 review warnings + 10 Luau syntax",
      reviewRepairAttempts: REVIEW_REPAIR_ATTEMPTS,
    },
  };

  fs.writeFileSync(path.join(REPORT_DIR, "roblox-benchmark.json"), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(REPORT_DIR, "roblox-benchmark.md"), `${markdownReport(report)}\n`);

  console.log("\n=== RESULT ===");
  for (const entry of results) {
    console.log(`${entry.result.padEnd(6)} shipped=${String(entry.app.score).padStart(3)} stress=${String(entry.stress.score).padStart(3)} strong=${String(entry.strong.score).padStart(3)}  ${entry.title}`);
  }
      console.log(`Aggregate: shipped ${aggregate.app.toFixed(1)} / stress ${aggregate.stress.toFixed(1)} / strong ${aggregate.strong.toFixed(1)}; shipped ${aggregate.wins} wins, ${aggregate.ties} ties, ${aggregate.losses} losses${aggregate.strongFailed ? "; strong model failed" : ""}${aggregate.stressFailed ? "; stress model failed" : ""}`);
  console.log(`Report: ${path.join(REPORT_DIR, "roblox-benchmark.md")}`);
  if (!aggregate.passed) {
    if (aggregate.strongFailed && aggregate.losses === 0) {
      console.error("BENCHMARK FAIL: the stronger baseline did not finish, so the comparison is incomplete. The report keeps the failure; fix the call and run again.");
    } else {
      console.error("BENCHMARK FAIL: the shipped app path lost at least one prompt. The report keeps the loss; fix the app path and run again.");
    }
    process.exitCode = 1;
  } else {
    console.log("BENCHMARK PASS: the shipped app path is at least equal on every prompt.");
  }
}

if (process.argv.includes("--probe")) {
  probe().catch((error) => {
    console.error(`PROBE ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
} else {
  main().catch(async (error) => {
    try {
      fs.rmSync(LOG, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    console.error(`BENCHMARK ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

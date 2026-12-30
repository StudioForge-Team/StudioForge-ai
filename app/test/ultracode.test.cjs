"use strict";
/**
 * Ultracode: the optional Forge V1.0 mode at the Ultra thinking level. The chat loop keeps
 * working toward a deadline the user chose, stops at a clean point around it, and asks no
 * questions. These checks cover the shared rules, the prompt directive, the settings save
 * rule, the Ultra level on Forge, and the local engine's deadline handling.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const electron = path.join(__dirname, "..", "dist-electron");
const trainerDir = path.join(__dirname, "..", "trainer");
const uc = require(path.join(electron, "ultracode.js"));
const { FORGE_CHAT_REASONING, forgeThinkingDirective, withForgeThinking } = require(path.join(electron, "forgeChat.js"));
const { FREE_DEFAULT, freeDefaults } = require(path.join(electron, "freeDefault.js"));
const { resolveThinkingLevel } = require(path.join(electron, "thinkingPolicy.js"));

function pythonPath() {
  const candidate = path.join(trainerDir, "runtime", "python.exe");
  if (process.platform === "win32" && fs.existsSync(candidate)) return candidate;
  for (const name of ["python3", "python"]) {
    const probe = spawnSync(name, ["-c", "print(1)"], { encoding: "utf8" });
    if (probe.status === 0) return name;
  }
  return "";
}

function runPython(python, script) {
  return spawnSync(python, ["-"], {
    cwd: trainerDir,
    input: script,
    encoding: "utf8",
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    maxBuffer: 16 * 1024 * 1024,
  });
}

test("Ultra is the top level on Forge V1.0 and stays off the starting level", () => {
  assert.deepEqual(FORGE_CHAT_REASONING.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.equal(FREE_DEFAULT.thinking, "max", "a fresh install still starts at Max");
  assert.equal(freeDefaults().thinking, "max");
  assert.match(forgeThinkingDirective("ultra"), /reasoning level: ultra\./);
  const kept = resolveThinkingLevel({ thinking: "ultra", modelReasoning: FORGE_CHAT_REASONING });
  assert.equal(kept.thinking, "ultra");
});

test("Ultracode is available only on Forge V1.0 at Ultra and saves its custom time", () => {
  assert.equal(uc.ultracodeAvailable({ providerId: "forge", thinking: "ultra" }), true);
  assert.equal(uc.ultracodeAvailable({ providerId: "forge", thinking: "max" }), false);
  assert.equal(uc.ultracodeAvailable({ providerId: "forge", thinking: "ULTRA" }), true);
  assert.equal(uc.ultracodeActive({ providerId: "forge", thinking: "ultra", ultracode: true }), true);
  assert.equal(uc.ultracodeActive({ providerId: "forge", thinking: "max", ultracode: true }), false);
  assert.equal(uc.ultracodeActive({ providerId: "openrouter", thinking: "ultra", ultracode: true }), false);
  assert.equal(uc.ultracodeActive({ providerId: "forge", thinking: "ultra", ultracode: false }), false);

  assert.equal(uc.normalizeUltracodeMinutes(undefined), 30);
  assert.equal(uc.normalizeUltracodeMinutes(0), 1);
  assert.equal(uc.normalizeUltracodeMinutes(-5), 1);
  assert.equal(uc.normalizeUltracodeMinutes(999), 480);
  assert.equal(uc.normalizeUltracodeMinutes("45"), 45);
  assert.equal(uc.normalizeUltracodeMinutes("abc"), 30);
  assert.equal(uc.normalizeUltracodeMinutes(12.6), 13);

  const base = { providerId: "forge", thinking: "ultra", ultracode: false, ultracodeMinutes: 30 };
  const on = uc.applyUltracodeSave(base, { ultracode: true, ultracodeMinutes: 90 });
  assert.equal(on.settings.ultracode, true);
  assert.equal(on.settings.ultracodeMinutes, 90);
  assert.equal(base.ultracode, false, "the input settings are not changed");
  const custom = uc.applyUltracodeSave(on.settings, { ultracodeMinutes: 12 });
  assert.equal(custom.settings.ultracode, true, "a new time keeps Ultracode on");
  assert.equal(custom.settings.ultracodeMinutes, 12);
  assert.equal(uc.applyUltracodeSave(custom.settings, { ultracodeMinutes: 5000 }).settings.ultracodeMinutes, 480);
  const left = uc.applyUltracodeSave(on.settings, { thinking: "high" });
  assert.equal(left.settings.ultracode, false, "leaving Ultra switches Ultracode off");
  assert.equal(left.settings.ultracodeMinutes, 90, "the custom time is kept for the next time");
  const refused = uc.applyUltracodeSave({ providerId: "forge", thinking: "max", ultracode: false, ultracodeMinutes: 30 }, { ultracode: true });
  assert.equal(refused.settings.ultracode, false, "Ultracode cannot be switched on below Ultra");
  const other = uc.applyUltracodeSave({ providerId: "openrouter", thinking: "ultra", ultracode: false, ultracodeMinutes: 30 }, { ultracode: true });
  assert.equal(other.settings.ultracode, false, "other providers never keep Ultracode");
  const read = uc.normalizeUltracodeSettings({ providerId: "forge", thinking: "high", ultracode: true, ultracodeMinutes: 0 });
  assert.equal(read.settings.ultracode, false);
  assert.equal(read.settings.ultracodeMinutes, 1);
  assert.equal(read.changed, true);
  const clean = uc.normalizeUltracodeSettings({ providerId: "forge", thinking: "ultra", ultracode: true, ultracodeMinutes: 60 });
  assert.equal(clean.changed, false);
  assert.equal(clean.settings.ultracode, true);
});

test("the deadline has an on, wrap and reached phase, and the directive states the rules", () => {
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  const total = 30 * 60_000;
  const deadline = uc.ultracodeDeadline(start, 30);
  assert.equal(deadline, start + total);
  const wrap = uc.ultracodeWrapWindow(total);
  assert.equal(wrap, 120_000, "a 30-minute turn wraps in its last two minutes");
  assert.equal(uc.ultracodeWrapWindow(2 * 60_000), 30_000, "a 2-minute turn wraps in its last 30 seconds");
  assert.equal(uc.ultracodeWrapWindow(60 * 60_000), 120_000);

  assert.equal(uc.ultracodePhase(deadline, start, wrap), "on");
  assert.equal(uc.ultracodePhase(deadline, deadline - wrap - 1, wrap), "on");
  assert.equal(uc.ultracodePhase(deadline, deadline - wrap, wrap), "wrap");
  assert.equal(uc.ultracodePhase(deadline, deadline - 1, wrap), "wrap");
  assert.equal(uc.ultracodePhase(deadline, deadline, wrap), "reached");
  assert.equal(uc.ultracodePhase(deadline, deadline + 5000, wrap), "reached");
  assert.equal(uc.ultracodeMinutesLeft(deadline, start), 30);
  assert.equal(uc.ultracodeMinutesLeft(deadline, deadline - 1), 1);

  const onText = uc.ultracodeDirective(deadline, start, wrap);
  assert.match(onText, /Forge V1\.0 ultracode: on, 1800 seconds left\./);
  assert.match(onText, /Do not ask the user questions/);
  assert.match(onText, /stop around \d\d:\d\d at a good place/i);
  const later = uc.ultracodeDirective(deadline, start + 30_000, wrap);
  assert.match(later, /Forge V1\.0 ultracode: on, 1770 seconds left\./);
  const wrapText = uc.ultracodeDirective(deadline, deadline - 60_000, wrap);
  assert.match(wrapText, /Forge V1\.0 ultracode: wrap, 60 seconds left\./);
  assert.match(wrapText, /Do not start new large work/);
  const reachedText = uc.ultracodeDirective(deadline, deadline, wrap);
  assert.match(reachedText, /Forge V1\.0 ultracode: reached\./);
  assert.match(reachedText, /Do not start new work and do not call tools/);
  assert.match(reachedText, /final summary/);
  assert.match(uc.ultracodeWrapStatus(deadline, deadline - 60_000), /1 min left/);
  assert.match(uc.ultracodeWrapStatus(deadline, deadline - 45_000), /45 s left/);
  assert.match(uc.ultracodeReachedStatus(30), /30 min deadline reached/);
  assert.match(uc.ultracodeStoppedNote(15), /15-minute deadline/);
});

test("the Ultracode directive rides after the Forge level on every round without touching saved messages", () => {
  const convo = [{ role: "system", content: "Base rules." }, { role: "user", content: "Build a shop." }];
  const wired = withForgeThinking(convo, "ultra", "\n\nForge V1.0 ultracode: on, 600 seconds left. Keep working.");
  assert.equal(wired.length, 2);
  assert.match(wired[0].content, /^Base rules\.[\s\S]*Forge V1\.0 reasoning level: ultra\.[\s\S]*Forge V1\.0 ultracode: on, 600 seconds left\./);
  assert.equal(convo[0].content, "Base rules.", "the saved conversation is unchanged");
  const extras = withForgeThinking([{ role: "user", content: "Build a shop." }], undefined, "Forge V1.0 ultracode: wrap, 30 seconds left.");
  assert.equal(extras[0].role, "system");
  assert.equal(extras[0].content, "Forge V1.0 ultracode: wrap, 30 seconds left.");
});

test("Ultra works on the model and Ultracode works in the local engine's planner and deadline", (t) => {
  const python = pythonPath();
  if (!python) {
    t.skip("no Python interpreter available to run the reasoner tests");
    return;
  }
  const script = `
import json
import forge_reasoner as fr
import forge_tools as ft

out = {}
st = fr.parse_state([
    {"role": "system", "content": "Forge V1.0 reasoning level: ultra. Use the highest care. Forge V1.0 ultracode: on, 600 seconds left. Keep working."},
    {"role": "user", "content": "make a health bar"},
])
out["level"] = st.reasoning_level
out["phase"] = st.ultracode_phase
out["seconds"] = st.ultracode_seconds_left
eff = fr.thinking_effort("ultra")
out["ultra_effort"] = [fr.thinking_depth("ultra"), eff["draft_attempts"], eff["test_attempts"], eff["target_seconds"]]

class Ask:
    intent = "coding"
    request = "make a health bar"

prepared = {"thinking_depth": "deep", "analysis": Ask()}
out["target_on"] = fr.thinking_target_seconds(st, prepared)
st.ultracode_seconds_left = 30.0
out["target_near"] = fr.thinking_target_seconds(st, prepared)
st.ultracode_phase, st.ultracode_seconds_left = "wrap", 40.0
out["target_wrap"] = fr.thinking_target_seconds(st, prepared)
st.ultracode_phase = "reached"
out["target_reached"] = fr.thinking_target_seconds(st, prepared)
st.ultracode_phase = ""
out["target_off"] = fr.thinking_target_seconds(st, prepared)

reached = fr.parse_state([
    {"role": "system", "content": "Forge V1.0 reasoning level: ultra. Forge V1.0 ultracode: reached. The Ultracode deadline (14:30) is here."},
    {"role": "user", "content": "hi"},
])
out["reached"] = [reached.ultracode_phase, reached.ultracode_seconds_left]

tools = [{"type": "function", "function": {"name": n}} for n in (
    "multi_edit", "script_read", "get_console_output", "get_studio_state", "screen_capture", "web_search",
)]

def msgs(phase, steps, system=None):
    rows = [
        {"role": "system", "content": system or ("Forge V1.0 reasoning level: ultra. Forge V1.0 ultracode: %s, 300 seconds left." % phase)},
        {"role": "user", "content": "replace print(1) with print(2) in script Main"},
    ]
    for name, tid, args, content in steps:
        rows.append({"role": "assistant", "content": "", "tool_calls": [{"id": tid, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]})
        rows.append({"role": "tool", "tool_call_id": tid, "content": content})
    return rows

edit_args = {"file_path": "game.ServerScriptService.Main", "edits": [{"old_string": "print(1)", "new_string": "print(2)"}]}
steps = [("multi_edit", "u1", edit_args, "Edited game.ServerScriptService.Main: 1 edit applied.")]
chain = []
for _ in range(8):
    found = ft.plan_tool_call(msgs("on", steps), tools)
    if not found:
        break
    chain.append(found["name"])
    steps.append((found["name"], "u%d" % (len(steps) + 1), found["arguments"], "Studio returned real data."))
out["chain"] = chain
out["read_args"] = steps[1][2]
out["capture_args"] = steps[4][2]
out["after_chain"] = ft.plan_tool_call(msgs("on", steps), tools) is None
out["at_reached"] = ft.plan_tool_call(msgs("reached", steps), tools) is None
out["wrap_first"] = (ft.plan_tool_call(msgs("wrap", [steps[0]]), tools) or {}).get("name")
out["wrap_done"] = ft.plan_tool_call(msgs("wrap", steps[:2]), tools) is None
out["failed_edit"] = ft.plan_tool_call(msgs("on", [("multi_edit", "u1", edit_args, "The tool did not finish: Studio is not connected")]), tools) is None
out["normal_followup"] = ft.plan_tool_call(msgs("", [steps[0]], system="Forge V1.0 reasoning level: high."), tools) is None
summary = ft.summarize_tool_results(msgs("on", steps), "replace print(1) with print(2) in script Main")
out["summary_ok"] = bool(summary and "applied 1 targeted edit" in summary[1] and "captured the Studio viewport" in summary[1])
print(json.dumps(out))
`;
  const run = runPython(python, script);
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const out = JSON.parse(run.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.level, "ultra");
  assert.equal(out.phase, "on");
  assert.equal(out.seconds, 600);
  assert.deepEqual(out.ultra_effort, ["deep", 6, 6, 150]);
  assert.equal(out.target_on, 150, "far from the deadline Ultra keeps its full 150 s plan");
  assert.equal(out.target_near, 20, "the plan is capped to the time left minus a small reserve");
  assert.equal(out.target_wrap, 25, "the wrap phase keeps 15 s for the answer");
  assert.equal(out.target_reached, 0, "a reached deadline skips the long plan");
  assert.equal(out.target_off, 150);
  assert.deepEqual(out.reached, ["reached", 0]);
  assert.deepEqual(out.chain, ["script_read", "get_console_output", "get_studio_state", "screen_capture"]);
  assert.deepEqual(out.read_args, { target_file: "game.ServerScriptService.Main", should_read_entire_file: true });
  assert.deepEqual(out.capture_args, { capture_id: "ForgeCapture" });
  assert.equal(out.after_chain, true, "each check runs once");
  assert.equal(out.at_reached, true, "a reached deadline plans no more tool work");
  assert.equal(out.wrap_first, "script_read", "the wrap phase keeps only one quick check");
  assert.equal(out.wrap_done, true);
  assert.equal(out.failed_edit, true, "a change that failed is not swept");
  assert.equal(out.normal_followup, true, "without Ultracode no check chain runs");
  assert.equal(out.summary_ok, true, "the grounded summary names the change and the viewport capture");
});

test("the chat loop stops clean at the deadline and the time field does not drop a click", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  // Every final-round reply ends at the deadline: no tool calls, no empty-reply error, no web search.
  const finalBlock = main.slice(main.indexOf("if (ultracodeLastRound) {"), main.indexOf("if (calls.length === 0) {"));
  assert.ok(finalBlock.includes("if (!result.text.trim() || !assistantText)"), "an empty final reply shows the stopped note");
  assert.ok(finalBlock.includes("ultracodeStoppedNote(ultracodeMinutes)"), "the stopped note is sent at the deadline");
  assert.ok(!/ultracodeLastRound && calls\.length > 0/.test(main), "the final round is handled for text-only replies too");
  // The base prompt must not offer ask_user while Ultracode is on.
  assert.ok(main.includes("skillIndexPrompt(Boolean(studioTarget), !ultracodeTurn)"), "the no-questions prompt is used in Ultracode");
  assert.ok(main.includes("Questions to the user are off in Ultracode"), "the base prompt carries the no-questions rule");
  // The time field skips its blur save when focus moves to a preset or the switch, and a save
  // asked for during another save runs after it instead of being dropped.
  const control = fs.readFileSync(path.join(__dirname, "..", "src", "UltracodeControl.tsx"), "utf8");
  assert.ok(control.includes("event.relatedTarget"), "a blur to a control in the card does not save first");
  assert.ok(control.includes("pending.current = request"), "a save during another save runs after it");
  assert.ok(!/className="ultracode-switch"[\s\S]{0,80}disabled=\{saving\}/.test(control), "the switch stays clickable during a save");
  assert.ok(!/aria-pressed=\{saved === m\}[\s\S]{0,40}disabled=\{saving\}/.test(control), "presets stay clickable during a save");
});

"""Reject a student checkpoint unless it plans first, answers logic and plain questions, and writes valid Luau.

This is a generation gate, not a loss check. A low training loss can still produce
broken code or a script for every question. A reply must include the student's short
plan (its thinking), a valid logic answer, a plain-language answer without code, and
valid Luau plus a Roblox server Script. Run it after training:

    python trainer/check_student.py --checkpoint trainer/forge-student.pt

When Node or the app's Electron and the `luau-parser` package are present, every code
block is also parsed with the real Luau parser.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import shutil
import subprocess
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from forge_student import code_answer, dataset_loss, load, read_lessons, verify_model  # noqa: E402
from forge_teacher import STAGES, valid_lesson  # noqa: E402

SEEN = "Write a Lua function that adds two numbers and returns the result"
NEW = "How do I print the numbers from 1 to 5 using a for loop in Lua?"
ROBLOX = "How do I write a server Script in ServerScriptService that creates a Part in workspace and sets its Anchored property?"
LOGIC = "A player has 2 coins and needs 5 coins to buy a sword. How many more coins do they need?"
PROSE = "What is the difference between a Script and a LocalScript in Roblox?"

PLAN_FILLER = {
    "about", "after", "also", "answer", "before", "being", "build", "check", "clearly",
    "code", "could", "does", "each", "explain", "from", "have", "here", "into", "just",
    "like", "make", "many", "more", "most", "much", "need", "needs", "only", "other",
    "plain", "same", "should", "some", "such", "task", "than", "that", "their", "them",
    "then", "there", "these", "they", "this", "those", "used", "using", "very", "well",
    "what", "when", "where", "which", "while", "will", "with", "without", "words", "would",
    "write", "writing", "your",
}

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYNTAX_HELPER = os.path.join(ROOT, "scripts", "check-luau-syntax.cjs")


def code_block(text: str) -> str:
    blocks = re.findall(r"```lua\s*(.*?)```", text, re.S | re.I)
    return "\n\n".join(block.strip() for block in blocks)


def syntax_error(code: str) -> str:
    """Parse with the real Luau parser when the helper and Node or the app's Electron are available."""
    if not os.path.exists(SYNTAX_HELPER):
        return ""
    runners: list[tuple[list[str], dict[str, str] | None]] = []
    node = shutil.which("node")
    if node:
        runners.append(([node, SYNTAX_HELPER], None))
    for exe in (
        os.path.join(os.path.dirname(ROOT), "StudioForge AI.exe"),
        os.path.join(ROOT, "node_modules", "electron", "dist", "electron.exe"),
    ):
        if os.path.isfile(exe):
            env = dict(os.environ)
            env["ELECTRON_RUN_AS_NODE"] = "1"
            runners.append(([exe, SYNTAX_HELPER], env))
    for command, env in runners:
        try:
            done = subprocess.run(
                command,
                input=json.dumps({"code": code}),
                capture_output=True,
                text=True,
                timeout=30,
                env=env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if done.returncode != 0:
            continue
        lines = done.stdout.strip().splitlines()
        if not lines:
            continue
        try:
            result = json.loads(lines[-1])
        except json.JSONDecodeError:
            continue
        if result.get("skipped"):
            continue
        if result.get("ok", True):
            return ""
        return str(result.get("error") or "syntax error")[:160]
    return ""


def plan_issue(thinking: str, prompt: str, answer: str) -> str:
    """Check that the student wrote a real, task-related first-person plan before its answer."""
    plan = thinking.strip()
    if not plan:
        return "no thinking step before the answer"
    if len(plan) < 20 or len(plan) > 320:
        return "thinking step length is out of range"
    if not re.match(r"^I(?:'ll| will)\b", plan, re.I):
        return "thinking step must start with I will"
    if "```" in plan:
        return "thinking step contains a code block"
    if re.search(r"(.)\1{5,}", plan):
        return "thinking step has repeated characters"
    words = re.findall(r"[a-z0-9']+", plan.lower())
    if len(words) < 5:
        return "thinking step is too short"
    counts: dict[str, int] = {}
    for word in words:
        if len(word) < 3 or word in PLAN_FILLER:
            continue
        counts[word] = counts.get(word, 0) + 1
        if counts[word] > 3:
            return "thinking step repeats a word too often"
    content = lambda text: {
        word for word in re.findall(r"[a-z0-9']+", str(text).lower())
        if len(word) >= 4 and word not in PLAN_FILLER
    }
    asked = content(prompt)
    said = content(answer)
    # Short casual prompts ("hey", "how are you today") have too few task words to
    # require a keyword match; a clean first-person plan is enough there.
    if len(asked) >= 3 and len(said) >= 4 and not (set(words) & (asked | said)):
        return "thinking step is not about the task"
    return ""


def check(text: str) -> list[str]:
    reasons: list[str] = []
    code = code_block(text)
    if not code:
        return ["no closed lua block"]
    if len(code) < 40:
        reasons.append("code too short")
    if re.search(r"\bgame:GetService\b|\bInstance\.new\b|\bworkspace\.", code):
        reasons.append("uses Roblox API")
    if "Players.Players" in code:
        reasons.append("wrong Players path")
    if "CanConnect" in code:
        reasons.append("invalid CanConnect")
    if re.search(r"\bFindFi\b", code):
        reasons.append("cut-off FindFirst")
    if re.search(r"(.)\1{20,}", code):
        reasons.append("repeated character garbage")
    no_strings = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', '""', code)
    if re.search(r"\b(?:your code here|todo|fixme|placeholder)\b", no_strings, re.I):
        reasons.append("placeholder in code")
    if re.search(r"\b(local|return|function|then|do)\s+\1\b", code):
        reasons.append("repeated keyword")
    for left, right, name in (("(", ")", "parentheses"), ("{", "}", "braces"), ("[", "]", "brackets")):
        if code.count(left) != code.count(right):
            reasons.append(f"unbalanced {name}")
    if code.count("function") > code.count("end"):
        reasons.append("unclosed function")
    if not re.search(r"\bend\b", code):
        reasons.append("no end")
    if re.search(r"=\s+=", code):
        reasons.append("split equals sign")
    if len(re.findall(r"\b(?:if|elseif)\b", code)) > len(re.findall(r"\bthen\b", code)):
        reasons.append("missing then")
    if len(re.findall(r"\b(?:for|while)\b", code)) > len(re.findall(r"\bdo\b", code)):
        reasons.append("missing do")
    error = syntax_error(code)
    if error:
        reasons.append(f"invalid Luau: {error}")
    return reasons


def benchmark(model, lessons_path: str, count: int, seed: int, code_only: bool = False) -> dict:
    """Score the student on a fixed sample of teacher lessons for progress checks."""
    with open(lessons_path, "r", encoding="utf-8") as handle:
        rows = [json.loads(line) for line in handle if line.strip()]
    if not rows:
        raise SystemExit("no lessons to score")
    rng = random.Random(seed)
    picks = sorted(rng.sample(range(len(rows)), min(count, len(rows))))
    context = int(getattr(getattr(model, "cfg", None), "context", 768) or 768)
    results = []
    for index in picks:
        messages = rows[index].get("messages") or []
        user = next((m["content"] for m in messages if m.get("role") == "user"), "")
        answer = next((m["content"] for m in messages if m.get("role") == "assistant"), "")
        stage_name = rows[index].get("stage")
        stage = next((item for item in STAGES if item["name"] == stage_name), None)
        # Roblox lessons keep their placement text, and a full game needs more tokens than
        # a short plain-Lua snippet. Never ask for more tokens than the trained window.
        expected = code_answer(answer) if code_only and not (stage is not None and stage["roblox"]) else answer
        window_cap = min(2600, max(120, context - 96))
        cap = window_cap if stage is not None and (stage.get("full_game") or stage.get("extended")) else min(900, window_cap)
        limit = max(120, min(cap, len(expected.encode("utf-8")) + 60))
        thinking, text = model.generate_thought(user, limit, 0.0)
        if stage is not None:
            ok, reason = valid_lesson(user, text, stage)
            reasons = [] if ok else [reason]
        else:
            reasons = check(text)
        results.append({
            "index": index,
            "stage": stage_name,
            "valid": not reasons,
            "exact": text.strip() == expected.strip(),
            "thought": bool(thinking.strip()),
            "reasons": reasons,
            "answer_bytes": len(answer.encode("utf-8")),
        })
    valid = sum(1 for row in results if row["valid"])
    exact = sum(1 for row in results if row["exact"])
    return {
        "lessons": len(results),
        "valid": valid,
        "with_plan": sum(1 for row in results if row["thought"]),
        "exact": exact,
        "score": round(valid / max(1, len(results)), 4),
        "results": results,
    }


WORDING_PROBES = (
    ("functions", "Write a Lua function that adds two numbers and returns the result."),
    ("functions", "Make a function in Lua that takes two numbers and gives back their total."),
    ("functions", "Show me how to add two numbers with a function in Lua."),
    ("loops", "How do I print the numbers from 1 to 5 using a for loop in Lua?"),
    ("loops", "Write a Lua loop that prints every number from 1 through 5."),
    ("decisions", "How do I use an if elseif else chain to print a letter grade from a score in Lua?"),
    ("functions", "Write a Lua function that checks if a number is even or odd."),
    ("text-and-math", "How do I convert a string to a number with tonumber and add 10 in Lua?"),
    ("errors-and-nil", "How do I use pcall to catch an error in Lua and print a fallback message?"),
    ("roblox-basics", "How do I write a server Script in ServerScriptService that creates a Part in workspace and sets its Anchored property?"),
    ("roblox-basics", "Write a server Script that makes a new Part in workspace and anchors it."),
    ("roblox-events", "How do I give a player 10 coins when they touch a coin Part, with a debounce so it only happens once?"),
    ("roblox-basics", "How do I make a leaderstats folder with a Coins IntValue for each player in a server Script?"),
    ("roblox-saving", "How do I save and load a player's Coins with DataStoreService using pcall when they join and leave?"),
    ("roblox-gui", "How do I make a ScreenGui with a TextButton that updates a TextLabel when clicked?"),
    ("roblox-basics", "How do I kill a player when they touch a red Part in Roblox?"),
    ("roblox-events", "How do I teleport a player to a checkpoint Part when they touch it?"),
)


EVERYDAY_PROBES = (
    ("logic-reasoning", "A player has 3 coins and needs 8 coins. How many more coins do they need?", "5"),
    ("logic-reasoning", "Maya has 4 apples and gives 1 apple to a friend. How many apples are left?", "3"),
    ("logic-reasoning", "Team A scores 3 points and Team B scores 5 points. How many more points does Team A need to tie?", "2"),
    ("logic-reasoning", "A sword costs 10 coins and you have 25 coins. How many coins are left after buying it?", "15"),
    ("plain-answers", "What is a variable in Lua?", ""),
    ("plain-answers", "What does a LocalScript do in Roblox?", ""),
    ("plain-answers", "What is the difference between a server Script and a client LocalScript?", ""),
    ("plain-answers", "Why should DataStore saves use pcall?", ""),
)


def everyday_probes(model, max_new: int = 600) -> dict:
    """Score logic and plain-language requests that must not return a script."""
    stages = {stage["name"]: stage for stage in STAGES}
    results = []
    for stage_name, prompt, expected in EVERYDAY_PROBES:
        thinking, text = model.generate_thought(prompt, max_new, 0.0)
        ok, reason = valid_lesson(prompt, text, stages[stage_name])
        if ok and "```" in text:
            ok, reason = False, "plain answer contains a code block"
        if ok and expected and not re.search(rf"\bAnswer\s*:\s*{re.escape(expected)}\b", text):
            ok, reason = False, f"expected Answer: {expected}"
        results.append({
            "stage": stage_name,
            "prompt": prompt,
            "valid": ok,
            "planned": bool(thinking.strip()),
            "reason": None if ok else reason,
            "output": text,
        })
    return {
        "count": len(results),
        "planned": sum(1 for row in results if row["planned"]),
        "valid": sum(1 for row in results if row["valid"]),
        "results": results,
    }


def wording_probes(model, max_new: int = 900) -> dict:
    """Score common requests and new wording, including basic Roblox tasks."""
    stages = {stage["name"]: stage for stage in STAGES}
    results = []
    for stage_name, prompt in WORDING_PROBES:
        thinking, text = model.generate_thought(prompt, max_new, 0.0)
        ok, reason = valid_lesson(prompt, text, stages[stage_name])
        results.append({
            "stage": stage_name,
            "prompt": prompt,
            "valid": ok,
            "planned": bool(thinking.strip()),
            "reason": None if ok else reason,
            "output": text,
        })
    return {
        "count": len(results),
        "planned": sum(1 for row in results if row["planned"]),
        "valid": sum(1 for row in results if row["valid"]),
        "results": results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", default="trainer/forge-student.pt")
    parser.add_argument("--max-new", type=int, default=900)
    parser.add_argument("--benchmark", type=int, default=0, help="score this many teacher lessons instead of the two-prompt gate")
    parser.add_argument("--wording-probes", action="store_true", help="score the 17-prompt wording check instead of the gate")
    parser.add_argument("--everyday-probes", action="store_true", help="score the 8 logic and plain-answer prompts instead of the gate")
    parser.add_argument("--loss", action="store_true", help="report average answer loss on all lessons")
    parser.add_argument("--lessons", default="trainer/lessons.jsonl")
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()
    # One token at a time is fastest with two threads; more threads add sync cost.
    torch.set_num_threads(max(1, min(2, os.cpu_count() or 1)))
    model, cfg = load(args.checkpoint)
    try:
        ai_info = verify_model(model, cfg)
    except ValueError as error:
        print(json.dumps({
            "ok": False,
            "checkpoint": os.path.abspath(args.checkpoint),
            "error": f"model verification failed: {error}",
        }, indent=2))
        return 1
    if args.wording_probes:
        result = wording_probes(model, args.max_new)
        result["checkpoint"] = os.path.abspath(args.checkpoint)
        result["model"] = ai_info
        print(json.dumps(result, indent=2))
        return 0
    if args.everyday_probes:
        result = everyday_probes(model, min(args.max_new, 600))
        result["checkpoint"] = os.path.abspath(args.checkpoint)
        result["model"] = ai_info
        print(json.dumps(result, indent=2))
        return 0
    if args.loss:
        torch.set_num_threads(max(1, min(6, os.cpu_count() or 1)))
        groups = read_lessons([args.lessons], cfg.context, model.tokenizer, cfg.code_only, cfg.plan_stage)
        print(json.dumps({
            "checkpoint": os.path.abspath(args.checkpoint),
            "model": ai_info,
            "lessons": len(groups),
            "context": cfg.context,
            "answer_loss": dataset_loss(model, groups, cfg.context),
        }, indent=2))
        return 0
    if args.benchmark > 0:
        result = benchmark(model, args.lessons, args.benchmark, args.seed, cfg.code_only)
        result["checkpoint"] = os.path.abspath(args.checkpoint)
        result["model"] = ai_info
        print(json.dumps(result, indent=2))
        return 0
    results = []
    ok = True
    for label, prompt in (("seen", SEEN), ("new", NEW)):
        # Greedy decoding shows the student's best answer, not a lucky sample.
        thinking, text = model.generate_thought(prompt, args.max_new, 0.0)
        reasons = check(text)
        plan_reason = plan_issue(thinking, prompt, text)
        if plan_reason:
            reasons.insert(0, plan_reason)
        results.append({
            "case": label,
            "prompt": prompt,
            "ok": not reasons,
            "reasons": reasons,
            "thinking": thinking,
            "output": text,
        })
        ok = ok and not reasons
    # A checkpoint must also write a valid Roblox server Script, not only plain Luau.
    roblox_stage = next(stage for stage in STAGES if stage["name"] == "roblox-basics")
    roblox_thinking, roblox_text = model.generate_thought(ROBLOX, args.max_new, 0.0)
    roblox_ok, roblox_reason = valid_lesson(ROBLOX, roblox_text, roblox_stage)
    roblox_reasons = [] if roblox_ok else [roblox_reason]
    roblox_plan = plan_issue(roblox_thinking, ROBLOX, roblox_text)
    if roblox_plan:
        roblox_reasons.insert(0, roblox_plan)
    results.append({
        "case": "roblox",
        "prompt": ROBLOX,
        "ok": not roblox_reasons,
        "reasons": roblox_reasons,
        "thinking": roblox_thinking,
        "output": roblox_text,
    })
    ok = ok and not roblox_reasons
    ok = ok and roblox_ok
    # A checkpoint must also answer logic and plain questions without writing a script.
    logic_stage = next(stage for stage in STAGES if stage["name"] == "logic-reasoning")
    prose_stage = next(stage for stage in STAGES if stage["name"] == "plain-answers")
    for label, prompt, stage in (
        ("logic", LOGIC, logic_stage),
        ("prose", PROSE, prose_stage),
    ):
        thinking, text = model.generate_thought(prompt, min(args.max_new, 600), 0.0)
        valid, reason = valid_lesson(prompt, text, stage)
        reasons = [] if valid else [reason]
        if "```" in text:
            reasons.append("plain answer contains a code block")
        if label == "logic" and not re.search(r"\bAnswer\s*:\s*3\b", text):
            reasons.append("logic answer does not end with Answer: 3")
        if label == "prose" and not (re.search(r"\bScript\b", text) and re.search(r"\bLocalScript\b", text)):
            reasons.append("plain answer must compare Script and LocalScript")
        plan_reason = plan_issue(thinking, prompt, text)
        if plan_reason:
            reasons.insert(0, plan_reason)
        results.append({
            "case": label,
            "prompt": prompt,
            "ok": not reasons,
            "reasons": reasons,
            "thinking": thinking,
            "output": text,
        })
        ok = ok and not reasons
    # The 25M model shows short plans and code/logic/prose answers, but casual speech is
    # answered by the chat layer from learned speech lessons. Check that the lessons the
    # pass trains on carry real speech replies with clean thinking plans.
    speech_stage = next(stage for stage in STAGES if stage["name"] == "speech")
    speech_reasons: list[str] = []
    speech_rows: list[dict] = []
    try:
        with open(args.lessons, "r", encoding="utf-8") as handle:
            for line in handle:
                if line.strip():
                    row = json.loads(line)
                    if row.get("stage") == "speech":
                        speech_rows.append(row)
    except (OSError, json.JSONDecodeError):
        speech_rows = []
    if not speech_rows:
        bank_path = os.path.join(ROOT, "resources", "forge-lessons.json")
        try:
            with open(bank_path, "r", encoding="utf-8") as handle:
                bank = json.load(handle)
            for item in bank.get("lessons") or []:
                if item.get("stage") == "speech":
                    speech_rows.append({
                        "messages": [
                            {"role": "user", "content": item.get("user", "")},
                            {"role": "assistant", "content": item.get("answer", "")},
                        ],
                        "stage": "speech",
                        "think": item.get("think", ""),
                    })
        except (OSError, json.JSONDecodeError):
            speech_rows = []
    speech_count = 0
    checked: set[str] = set()
    for row in speech_rows:
        messages = row.get("messages") or []
        user = next((str(m.get("content") or "") for m in messages if m.get("role") == "user"), "").strip()
        answer = next((str(m.get("content") or "") for m in messages if m.get("role") == "assistant"), "").strip()
        if not user or not answer or user.lower() in checked:
            continue
        checked.add(user.lower())
        speech_count += 1
        if "```" in answer or "`" in answer:
            speech_reasons.append(f'speech lesson "{user[:40]}" contains code')
        if len(answer) > int(speech_stage["max_chars"]):
            speech_reasons.append(f'speech lesson "{user[:40]}" is too long')
        if re.search(r"\b(?:reference entry|local lesson|search the web)\b", answer, re.I):
            speech_reasons.append(f'speech lesson "{user[:40]}" mentions missing knowledge')
        think = str(row.get("think") or "").strip()
        speech_plan = plan_issue(think, user, answer)
        if speech_plan:
            speech_reasons.append(f'speech lesson "{user[:40]}": {speech_plan}')
        if len(speech_reasons) >= 6:
            break
    if speech_count == 0:
        speech_reasons.append("training lessons have no speech lesson with a plan")
    results.append({
        "case": "speech",
        "prompt": "(training speech lessons)",
        "ok": not speech_reasons,
        "reasons": speech_reasons,
        "speechLessons": speech_count,
    })
    ok = ok and not speech_reasons
    print(json.dumps({"ok": ok, "checkpoint": os.path.abspath(args.checkpoint), "model": ai_info, "results": results}, indent=2))
    if not ok:
        print("The trainer will add more lessons and try again.", flush=True)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

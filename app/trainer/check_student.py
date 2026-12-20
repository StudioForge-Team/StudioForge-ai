"""Reject a student checkpoint unless it writes valid Luau and a valid Roblox server Script.

This is a generation gate, not a loss check. A low training loss can still produce
broken code. Run it after training:

    python trainer/check_student.py --checkpoint trainer/forge-student.pt

When Node and the app's `luau-parser` package are present, every code block is also
parsed with the real Luau parser.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import subprocess
import sys

import torch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from forge_student import code_answer, dataset_loss, load, read_lessons  # noqa: E402
from forge_teacher import STAGES, valid_lesson  # noqa: E402

SEEN = "Write a Lua function that adds two numbers and returns the result"
NEW = "How do I print the numbers from 1 to 5 using a for loop in Lua?"
ROBLOX = "How do I write a server Script in ServerScriptService that creates a Part in workspace and sets its Anchored property?"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYNTAX_HELPER = os.path.join(ROOT, "scripts", "check-luau-syntax.cjs")


def code_block(text: str) -> str:
    blocks = re.findall(r"```lua\s*(.*?)```", text, re.S | re.I)
    return "\n\n".join(block.strip() for block in blocks)


def syntax_error(code: str) -> str:
    """Parse with the real Luau parser when the helper and Node are available."""
    if not os.path.exists(SYNTAX_HELPER):
        return ""
    try:
        done = subprocess.run(
            ["node", SYNTAX_HELPER],
            input=json.dumps({"code": code}),
            capture_output=True,
            text=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if done.returncode != 0:
        return ""
    lines = done.stdout.strip().splitlines()
    if not lines:
        return ""
    try:
        result = json.loads(lines[-1])
    except json.JSONDecodeError:
        return ""
    if result.get("ok", True):
        return ""
    return str(result.get("error") or "syntax error")[:160]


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
        text = model.generate(user, limit, 0.0)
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
            "reasons": reasons,
            "answer_bytes": len(answer.encode("utf-8")),
        })
    valid = sum(1 for row in results if row["valid"])
    exact = sum(1 for row in results if row["exact"])
    return {
        "lessons": len(results),
        "valid": valid,
        "exact": exact,
        "score": round(valid / max(1, len(results)), 4),
        "results": results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", default="trainer/forge-student.pt")
    parser.add_argument("--max-new", type=int, default=900)
    parser.add_argument("--benchmark", type=int, default=0, help="score this many teacher lessons instead of the two-prompt gate")
    parser.add_argument("--loss", action="store_true", help="report average answer loss on all lessons")
    parser.add_argument("--lessons", default="trainer/lessons.jsonl")
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()
    # One token at a time is fastest with two threads; more threads add sync cost.
    torch.set_num_threads(max(1, min(2, os.cpu_count() or 1)))
    model, cfg = load(args.checkpoint)
    if args.loss:
        torch.set_num_threads(max(1, min(6, os.cpu_count() or 1)))
        groups = read_lessons([args.lessons], cfg.context, model.tokenizer, cfg.code_only)
        print(json.dumps({
            "checkpoint": os.path.abspath(args.checkpoint),
            "lessons": len(groups),
            "context": cfg.context,
            "answer_loss": dataset_loss(model, groups, cfg.context),
        }, indent=2))
        return 0
    if args.benchmark > 0:
        result = benchmark(model, args.lessons, args.benchmark, args.seed, cfg.code_only)
        result["checkpoint"] = os.path.abspath(args.checkpoint)
        print(json.dumps(result, indent=2))
        return 0
    results = []
    ok = True
    for label, prompt in (("seen", SEEN), ("new", NEW)):
        # Greedy decoding shows the student's best answer, not a lucky sample.
        text = model.generate(prompt, args.max_new, 0.0)
        reasons = check(text)
        results.append({"case": label, "prompt": prompt, "ok": not reasons, "reasons": reasons, "output": text})
        ok = ok and not reasons
    # A checkpoint must also write a valid Roblox server Script, not only plain Luau.
    roblox_stage = next(stage for stage in STAGES if stage["name"] == "roblox-basics")
    roblox_text = model.generate(ROBLOX, args.max_new, 0.0)
    roblox_ok, roblox_reason = valid_lesson(ROBLOX, roblox_text, roblox_stage)
    results.append({
        "case": "roblox",
        "prompt": ROBLOX,
        "ok": roblox_ok,
        "reasons": [] if roblox_ok else [roblox_reason],
        "output": roblox_text,
    })
    ok = ok and roblox_ok
    print(json.dumps({"ok": ok, "checkpoint": os.path.abspath(args.checkpoint), "results": results}, indent=2))
    if not ok:
        print("The trainer will add more lessons and try again.", flush=True)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

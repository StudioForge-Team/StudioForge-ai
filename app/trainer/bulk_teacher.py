"""Generate several 550B teacher lessons at once, following the code course.

Coding lessons keep the shared coding and logic standards. Logic and plain-answer stages
produce step-by-step or prose lessons with a plan and no code block. The normal teacher
is sequential. This helper asks the same 550B model for a list of questions for the next
stage, then requests and validates the lessons in parallel.
It only appends valid teacher lessons to the same JSONL file, so the student stays
teacher-only. The next stage is chosen from the lessons already in the file, so a
large batch never skips a stage, and after the last stage it cycles for review.

    python trainer/bulk_teacher.py --target 20 --workers 4
    python trainer/bulk_teacher.py --plan --workers 4
    python trainer/bulk_teacher.py --preset local --target 4 --workers 1   # on-PC Qwen teacher
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

PLAN_SYSTEM = (
    "You plan short coding answers for a Luau assistant. Return one or two plain sentences, "
    "at most 35 words, that say how to solve the task. Do not write code, bullet points, or "
    "markdown. Start with 'I will'."
)
PLAN_SYSTEM_PLAIN = (
    "You plan short answers for a tutor assistant. Return one or two plain sentences, "
    "at most 35 words, that say how to answer the question (for logic: find the facts, "
    "do the steps, check the result; for prose: explain clearly in plain words; for a word: give its meaning "
    "and an example). "
    "Do not write code, bullet points, or markdown. Start with 'I will'."
)


def clean_plan(raw: str) -> str:
    """Keep a short plain plan that fits before the code answer."""
    text = re.sub(r"```.*?```", " ", raw or "", flags=re.S)
    text = re.sub(r"\s+", " ", text).strip().strip("\"'` ")
    text = re.sub(r"^(?:plan|thinking|thought)\s*[:\-]\s*", "", text, flags=re.I)
    if len(text) > 150:
        cut = text[:150]
        end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
        if end > 50:
            text = cut[:end + 1]
        else:
            words: list[str] = []
            for word in text.split():
                if len(" ".join([*words, word])) > 150:
                    break
                words.append(word)
            text = " ".join(words).rstrip(",;:- ")
            trimmed = re.sub(
                r"(?:\s+(?:a|an|the|to|of|and|or|with|for|in|on|at|by|from|that|is|are|inside|using|into|"
                r"until|when|so|then|if|because|while|before|after|as|like|per|via|about|over|under|"
                r"saves?|adds?|checks?|grants?|updates?|award\w*|store\w*|increments?|deducts?))+\s*$",
                "",
                text,
                flags=re.I,
            ).rstrip(",;:- ")
            text = (trimmed or text) + "."
    if text and not re.match(r"^I will\b", text):
        text = "I will " + text[0].lower() + text[1:]
    if text and not text.endswith((".", "!", "?")):
        text += "."
    return text


def make_plan(topic: str, route: dict | None = None, kind: str = "code") -> str:
    """Ask the teacher for the short plan the student learns before its answer."""
    route = route or BEST_PRESET
    plain = kind in ("logic", "prose", "speech", "definition")
    for _ in range(2):
        try:
            raw = chat(
                base_url=route["base_url"],
                model=route["model"],
                system=PLAN_SYSTEM_PLAIN if plain else PLAN_SYSTEM,
                user=f"Task: {topic.strip()}\nWrite the short plan now.",
                temperature=0.3,
                max_tokens=140,
                timeout=60,
                effort="none",
            )
            plan = clean_plan(raw or "")
            if len(plan) >= 20:
                return plan
        except Exception as error:  # noqa: BLE001 - a plan must not discard the lesson
            print(f"plan request failed: {error}", flush=True)
    task = re.sub(r"\s+", " ", topic).strip().rstrip("?.!")
    if kind == "logic":
        return f"I will work through this step by step and check the answer: {task}."
    if kind == "prose":
        return f"I will explain this clearly in plain words: {task}."
    if kind == "speech":
        return f"I will answer this casual message in a friendly Forge V1.0 voice: {task}."
    if kind == "definition":
        return f"I will give the meaning of this word in plain words with an example: {task}."
    return f"I will write Luau code for this task: {task}."


from forge_teacher import (  # noqa: E402
    BEST_PRESET,
    LOCAL_PRESET,
    TOPIC_SYSTEM,
    ask,
    chat,
    clean_topic,
    next_stage,
    plan_complete,
    stage_counts_for,
    stage_need,
    stage_kind,
    topic_key,
    topic_prompt,
    valid_lesson,
)


def existing_topics(path: str) -> tuple[set[str], list[str], int, dict[str, int]]:
    seen: set[str] = set()
    recent: list[str] = []
    count = 0
    if not os.path.exists(path):
        return seen, recent, count, stage_counts_for(path)
    counts = {name: 0 for name in stage_counts_for(path)}
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            count += 1
            try:
                row = json.loads(line)
                user = next(
                    (str(m.get("content") or "") for m in row.get("messages", []) if m.get("role") == "user"),
                    "",
                )
                if user:
                    clean = clean_topic(user) or user.strip()
                    if clean:
                        seen.add(topic_key(clean))
                        recent.append(clean)
                stage_name = row.get("stage")
                if stage_name in counts:
                    counts[stage_name] += 1
            except (json.JSONDecodeError, TypeError, AttributeError):
                pass
    return seen, recent[-24:], count, counts


def ask_with_backoff(**kwargs) -> str:
    """Ask the teacher, waiting through free-gateway rate limits."""
    wait = 15
    for attempt in range(5):
        try:
            return chat(**kwargs)
        except urllib.error.HTTPError as error:
            if error.code == 429 and attempt < 4:
                print(f"teacher rate limit; waiting {wait}s", flush=True)
                time.sleep(wait)
                wait = min(60, wait * 2)
                continue
            raise
    raise RuntimeError("teacher did not answer")


def make_topics(
    count: int,
    seen: set[str],
    recent: list[str],
    stage: dict,
    review: bool,
    route: dict | None = None,
) -> list[str]:
    route = route or BEST_PRESET
    topics: list[str] = []
    want = max(1, count)
    extra = (
        f"\nWrite {max(want, 6)} different questions for this stage, one per line. "
        "Keep each question under 30 words. No numbers or bullets. The questions must all be new."
    )
    for attempt in range(3):
        try:
            raw = ask_with_backoff(
                base_url=route["base_url"],
                model=route["model"],
                system=TOPIC_SYSTEM,
                user=topic_prompt(stage, recent + topics, review) + extra,
                temperature=0.95,
                max_tokens=1500,
                timeout=90,
                effort="none",
            )
        except Exception as error:  # noqa: BLE001 - one failed topic call must not end the batch
            print(f"topic request failed: {error}", flush=True)
            continue
        for line in raw.splitlines():
            topic = clean_topic(line)
            if not topic or topic_key(topic) in seen:
                continue
            seen.add(topic_key(topic))
            topics.append(topic)
            if len(topics) >= want:
                return topics
        if attempt < 2:
            print(f"topic list short: {len(topics)}/{want}; asking again", flush=True)
    return topics


def make_lesson(topic: str, retries: int, stage: dict, route: dict | None = None) -> tuple[str, str, str, str]:
    route = route or BEST_PRESET
    attempt = 0
    rate_waits = 0
    while True:
        try:
            answer = ask(
                route["base_url"],
                route["model"],
                topic,
                timeout=300,
                effort="medium",
                stage=stage,
            )
        except urllib.error.HTTPError as error:
            if error.code == 429 and rate_waits < 4:
                rate_waits += 1
                wait = 15 * rate_waits
                print(f"lesson rate limit; waiting {wait}s", flush=True)
                time.sleep(wait)
                continue
            if attempt >= retries:
                return topic, "", str(error), ""
            attempt += 1
            continue
        except Exception as error:  # noqa: BLE001 - report the provider error
            if attempt >= retries:
                return topic, "", str(error), ""
            attempt += 1
            continue
        ok, reason = valid_lesson(topic, answer, stage)
        if ok:
            return topic, answer, "", make_plan(topic, route, stage_kind(stage))
        if attempt >= retries:
            return topic, "", reason, ""
        attempt += 1


def make_batch(
    count: int,
    seen: set[str],
    recent: list[str],
    workers: int,
    retries: int,
    out: str,
    before: int,
    stage: dict,
    review: bool,
    route: dict | None = None,
) -> tuple[int, int]:
    topics = make_topics(count, seen, recent, stage, review, route)
    if not topics:
        return 0, 0
    for topic in topics:
        recent.append(topic)
    del recent[:-24]
    print(f"stage {stage['name']}: {len(topics)} topics", flush=True)
    added = 0
    failed = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(make_lesson, topic, retries, stage, route): topic for topic in topics}
        for future in as_completed(futures):
            topic, answer, reason, think = future.result()
            if answer:
                with open(out, "a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "messages": [
                            {"role": "user", "content": topic},
                            {"role": "assistant", "content": answer},
                        ],
                        "stage": stage["name"],
                        "kind": stage_kind(stage),
                        "think": think,
                    }, ensure_ascii=False) + "\n")
                added += 1
                print(f"[{before + added}] [{stage['name']}] {topic} ({len(answer)} chars)", flush=True)
            else:
                failed += 1
                print(f"rejected: {topic} ({reason})", flush=True)
    return added, failed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default="trainer/lessons.jsonl")
    parser.add_argument("--target", type=int, default=10, help="new lessons to add; 0 keeps going until stopped")
    parser.add_argument("--plan", action="store_true", help="stop after one pass of every course stage")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--retries", type=int, default=1)
    parser.add_argument(
        "--preset",
        choices=("best", "local"),
        default="best",
        help="best uses the free keyless AI teacher; local uses the on-PC Qwen teacher on 127.0.0.1:11436 (start it first; --workers 1 is best)",
    )
    args = parser.parse_args()
    if args.target < 0:
        parser.error("--target cannot be negative")
    if args.workers <= 0:
        parser.error("--workers must be greater than zero")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    route = LOCAL_PRESET if args.preset == "local" else BEST_PRESET
    seen, recent, before, counts = existing_topics(args.out)
    target = None if args.plan else (args.target or None)
    print(json.dumps({
        "out": os.path.abspath(args.out),
        "existing": before,
        "preset": args.preset,
        "target": target if target is not None else ("plan" if args.plan else "endless"),
        "next_stage": next_stage(counts)["name"],
        "stages_done": sum(1 for stage in counts.values() if stage > 0),
    }), flush=True)

    def finished() -> bool:
        if args.plan:
            return plan_complete(counts)
        return target is not None and added >= target

    added = 0
    failed = 0
    rounds = 0
    empty_rounds = 0
    try:
        while not finished():
            rounds += 1
            stage = next_stage(counts)
            review = plan_complete(counts)
            need = stage_need(stage, counts)
            if args.plan:
                remaining = args.workers * 2 if review else need
            elif target is not None:
                remaining = max(1, target - added)
                if not review:
                    # Fill the current stage before the next one. Without this cap, the first
                    # target run uses all lessons on early stages and never reaches Roblox or
                    # full-game lessons.
                    remaining = min(remaining, need)
            else:
                remaining = args.workers * 2
            want = max(1, min(args.workers * 2, remaining))
            batch_added, batch_failed = make_batch(
                want, seen, recent, args.workers, args.retries, args.out,
                before + added, stage, review, route,
            )
            added += batch_added
            failed += batch_failed
            counts[stage["name"]] = counts.get(stage["name"], 0) + batch_added
            if batch_added == 0:
                empty_rounds += 1
                print("no lessons added; retrying", flush=True)
                time.sleep(5)
                if empty_rounds >= 4:
                    print("stopped: too many rounds with no new lessons", flush=True)
                    break
            else:
                empty_rounds = 0
    except KeyboardInterrupt:
        print("stopped by user", flush=True)

    if args.plan:
        ok = plan_complete(counts)
    elif target is not None:
        ok = added >= target
    else:
        ok = added > 0
    print(json.dumps({
        "ok": ok,
        "added": added,
        "failed": failed,
        "existing": before,
        "rounds": rounds,
        "plan_complete": plan_complete(counts),
        "stages": counts,
    }, indent=2), flush=True)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

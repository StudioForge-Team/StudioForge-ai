"""Make Roblox lessons for the Forge student with a local teacher model.

The teacher is the existing local engine at 127.0.0.1:11435. Nothing leaves the PC.
Each lesson is one short question and one answer. The output is JSONL with a
`messages` list, ready for forge_student.py.

    python trainer/forge_teacher.py --limit 60
    python trainer/forge_teacher.py --limit 0 --out lessons.jsonl

`--limit 0` uses every prompt.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

SYSTEM = (
    "You are a Roblox Luau expert. Give a short, correct answer for Roblox Studio. "
    "Use game:GetService for services. Use Instance.new(\"Part\"), never Brick or Block. "
    "Never set Script.Source at run time; put the code inside the script instead. "
    "Use player.leaderstats, not game.Players.Players. When code is requested, return "
    "one small ```lua block and one sentence about where the script goes. "
    "Never invent properties or services. Keep the answer under 140 words."
)

# The teacher is small. These phrases are known-wrong Roblox code from earlier lessons.
BAD_PATTERNS = (
    r'Instance\.new\(\s*["\'](?:Brick|Block)["\']',
    r'\.Source\s*=',
    r'game\.Players\.Players',
    r'\.SpawnParent\s*=',
    r'Enum\.Shape\.Cube',
    r'Instance\.new\(\s*["\'](?:Service|PlayerGui)["\']',
)


def valid_lesson(topic: str, answer: str) -> tuple[bool, str]:
    if len(answer) < 40:
        return False, "answer too short"
    for pattern in BAD_PATTERNS:
        if re.search(pattern, answer):
            return False, f"invalid API: {pattern}"
    wants_code = bool(re.search(r'\b(write|script|code|function|system|handler)\b', topic, re.I))
    if wants_code and '```lua' not in answer and '```luau' not in answer:
        return False, "no Luau code block"
    return True, ""

PROMPTS = [
    "Write a kill brick script. Say where the script goes.",
    "Write a coin that gives 10 coins when touched. Use a leaderstats value.",
    "Write a DataStore save and load function for player coins.",
    "Write a server script that checks a RemoteEvent before giving coins.",
    "Write a dash ability with a cooldown.",
    "Write double jump for a Roblox character.",
    "Write a simple inventory table and a function that adds an item.",
    "Write a shop RemoteEvent that buys an item only if the player has enough coins.",
    "Write an NPC that walks between waypoints with PathfindingService.",
    "Write a sword that damages a humanoid once per swing.",
    "Write a round system that waits 30 seconds between rounds.",
    "Write a team balancer for two teams.",
    "Write a teleport pad script.",
    "Write a shop UI button that fires a RemoteEvent.",
    "Write a health bar that follows the player humanoid.",
    "Write a mobile-friendly button that changes scale with the screen size.",
    "Write a tween that opens a shop frame.",
    "Write a sound that plays when a button is clicked.",
    "Write a day and night lighting cycle.",
    "Write a script that makes terrain water.",
    "Write a StreamingEnabled-safe script that waits for a part.",
    "Write a server check that rejects a client teleport request.",
    "Write a game pass check with UserOwnsGamePassAsync.",
    "Write a ProcessReceipt handler that grants a product once.",
    "Write a tool that gives a speed boost when equipped.",
    "Write a simple ragdoll on death.",
    "Write a camera shake function for a client.",
    "Write a spawn system that respawns a player after 3 seconds.",
    "Write a checkpoint system that saves the last checkpoint.",
    "Write a countdown timer with a GUI label.",
    "Write a leaderstats setup for coins and wins.",
    "Write a ban check on PlayerAdded.",
    "Write a simple admin command chat listener.",
    "Write a global chat message with TextChatService.",
    "Write a server list UI that shows players.",
    "Write a lobby teleport with TeleportService.",
    "Write a map vote system for three maps.",
    "Write a pet that follows the player.",
    "Write an egg hatching system with one random pet.",
    "Write a tycoon dropper that gives money.",
    "Write an obby checkpoint that changes the player's spawn.",
    "Write a tower defense enemy that follows a path.",
    "Write a simulator that collects an item and sells it.",
    "Write a clicker game with a click counter.",
    "Write a racing checkpoint and lap counter.",
    "Write a gun that raycasts on the server.",
    "Write a projectile that moves with a raycast each step.",
    "Write a grenade with a timed explosion.",
    "Write a zone that detects when a player enters.",
    "Write a door that opens when a player has a key.",
    "Write a chest that gives a random item once.",
    "Write a quest that tracks three kills.",
    "Write a dialogue system with two choices.",
    "Write a cutscene camera that moves between two points.",
    "Write a save slot system with three slots.",
    "Explain why a client should never set its own coins.",
    "Explain how to rate limit a RemoteEvent.",
    "Explain how to clean up event connections.",
    "Explain the difference between RemoteEvent and RemoteFunction.",
    "Explain how to make a part anchored and non-collidable in Luau.",
    "Explain how to use task.wait instead of wait.",
    "Explain how to use CollectionService tags.",
    "Explain how to make a GUI work on phone and desktop.",
]


def lesson_prompt(topic: str) -> str:
    return (
        "Teach one small Roblox Studio lesson. "
        f"Topic: {topic}\n"
        "Start with the code or the direct answer. Keep it short."
    )


def ask(base_url: str, model: str, prompt: str, timeout: int = 180) -> str:
    body = {
        "model": model,
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": lesson_prompt(prompt)},
        ],
        "temperature": 0.2,
        "max_tokens": 240,
        "stream": False,
    }
    request = urllib.request.Request(
        f"{base_url.rstrip('/')}/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))
    content = payload["choices"][0]["message"].get("content") or ""
    return content.strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:11435/v1")
    parser.add_argument("--model", default="qwen2.5-coder-1.5b-instruct")
    parser.add_argument("--out", default=os.path.join("trainer", "lessons.jsonl"))
    parser.add_argument("--limit", type=int, default=60, help="0 uses every prompt")
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument("--resume", action="store_true", help="keep lessons already in --out")
    args = parser.parse_args()

    prompts = PROMPTS if args.limit <= 0 else PROMPTS[: args.limit]
    folder = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(folder, exist_ok=True)
    seen: set[str] = set()
    existing_rows: list[str] = []
    if args.resume and os.path.exists(args.out):
        with open(args.out, "r", encoding="utf-8") as existing:
            for line in existing:
                try:
                    row = json.loads(line)
                    seen.add(row["messages"][0]["content"])
                    existing_rows.append(line.rstrip("\r\n"))
                except (KeyError, json.JSONDecodeError, TypeError):
                    pass
    temporary = f"{args.out}.tmp-{os.getpid()}"
    kept = len(existing_rows)
    with open(temporary, "w", encoding="utf-8") as handle:
        for line in existing_rows:
            handle.write(line + "\n")
        for index, topic in enumerate(prompts, 1):
            if topic in seen:
                print(f"[{index}/{len(prompts)}] already have", flush=True)
                continue
            answer = ""
            for attempt in range(args.retries + 1):
                try:
                    answer = ask(args.base_url, args.model, topic)
                    break
                except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as error:
                    if attempt >= args.retries:
                        print(f"[{index}/{len(prompts)}] skipped: {error}", flush=True)
                    else:
                        time.sleep(2)
            if not answer:
                continue
            ok, reason = valid_lesson(topic, answer)
            if not ok:
                print(f"[{index}/{len(prompts)}] rejected: {reason}", flush=True)
                continue
            handle.write(json.dumps({
                "messages": [
                    {"role": "user", "content": topic},
                    {"role": "assistant", "content": answer},
                ]
            }, ensure_ascii=False) + "\n")
            handle.flush()
            seen.add(topic)
            kept += 1
            print(f"[{index}/{len(prompts)}] {len(answer)} chars", flush=True)
    os.replace(temporary, args.out)
    print(json.dumps({"ok": kept > 0, "lessons": kept, "out": os.path.abspath(args.out)}))
    return 0 if kept else 1


if __name__ == "__main__":
    sys.exit(main())

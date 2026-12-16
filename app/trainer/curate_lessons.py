"""Clean and order the teacher lesson file for the student course.

This helper does not create lessons. It removes rows that were found to contain
wrong APIs or wrong explanations, keeps the teacher's order inside each stage,
and sorts the whole file by course stage so the student sees small pieces first.
Every remaining row is re-checked with the same validator the teacher uses.

    python trainer/curate_lessons.py --lessons trainer/lessons.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from forge_teacher import STAGES, stage_counts_for, valid_lesson  # noqa: E402

# Questions whose answers were checked and contain a wrong API or a wrong claim.
DROP_QUESTIONS = {
    "Write code that stores a number locally and prints Small, Medium, Large, or Extra Large based on comparison ranges using",  # wrong explanation
    "How do I wrap a risky table access in pcall and handle both success and failure cases with prints?",  # nil read never errors
    "How do I write a function that safely divides two numbers using pcall and prints success or error message?",  # divide by zero is not an error in Luau
    "How can I create a function that returns nil on invalid input and use if value then to check the result?",  # wrong claim about 10/0
    "How can I wrap a file read operation in pcall and display outcome messages?",  # fake file read, no io library
    "How do I use pcall to safely parse JSON and print success or error details?",  # no json module, require banned
    "How can I add a debounce to a MouseButton1Click event so the function runs only after 2 seconds?",  # part has no MouseButton1Click
    "How can I use the Changed event on a Slider to set a value with a debounce delay of half a second?",  # fake Slider class and UserId
    "How can I hook a MouseButton1Click event on a button to toggle a part's transparency, preventing repeats until 2 seconds",  # not on a number
    "How do I connect a Changed event on a Slider to set a value with a debounce delay of half a second, updating the slider'",  # fake Slider
    "How do I create a script that moves a character's HumanoidRootPart to (0,10,0) when they press the 'E' key?",  # uses a RemoteEvent never created
    "Write a LocalScript that toggles a door's CanCollide property on touch, updates a leaderstat value, and uses task.wait(2",  # LocalScript cannot change server door or leaderstats
    "How can I write a Script that makes a kill brick disappear when any player steps on it, then adds a leaderstat point?",  # leaderstats put in the part
    "How do I create a Script that spawns a coin part at a random position on a timer, increments a leaderstat, and fades it after 5 seconds?",  # fake service
    "How can I make a Script that spawns a NPC at a location, makes it follow a path using Touched events, and awards leaderstat points",  # fake service, Part:MoveTo
    "Write a Script that creates a checkpoint part, detects when a player reaches it, teleports them, and adds a leaderstat checkpoint count using task.wait(3).",  # leaderstats assumed, script makes a second part
    "How do I build a Script that creates a rotating light part, changes its Color property with a timer, and gives leaderstat points each rotation?",  # LocalPlayer in a server Script
    "Write a Script that makes a tool damage a target part, adds a leaderstat damage count, and disables the tool for 4 seconds with task.wait.",  # fake Tool:Raycast and Part:TakeDamage
    "Write a Script that spawns a series of obstacles from a folder, kills any player who touches them, and awards leaderstat points per kill.",  # invalid += on an expression
    "Write a Script that creates a checkpoint part, teleports players on touch, adds a leaderstat count, and waits 2 seconds before re-activating.",  # deprecated SetPrimaryPartCFrame
    "How can I create a Script that destroys a part when a player touches it, adds a leaderstat point, and uses task.wait(3) before respawning?",  # reads part after Destroy
    "Write a LocalScript that makes a door open on touch, increments a leaderstat, then closes after 5 seconds using task.wait.",  # client changes server door, fake RemoteEvent
    "How can I make a tool that damages a part on touch, adds a leaderstat damage count, and disables itself for 4 seconds using task.wait?",  # does no damage
    "How can I build a Script that spawns a rotating obstacle from a folder, kills any player who touches it, and gives leaderstat points per kill?",  # SetPrimaryPartCFrame on a Part
    "How do I script a coin that spawns at random positions every 4 seconds, gives leaderstat points, and fades out after 6 seconds?",  # gives points to an arbitrary player, not on pickup
    "Write a LocalScript that rotates a light part over time, changes its color, and awards leaderstat points each rotation.",  # client changes workspace part and leaderstats
    "How do I make a checkpoint Part that sets the player's RespawnLocation property to its position when touched?",  # RespawnLocation needs a Part, not a Vector3
    "Write a server Script that enables a tool only for the player whose leaderstats Rank exceeds 5 and disables it after 30 seconds.",  # Tool has Enabled, not Disabled
    "How can I create a door that opens when a button is clicked and closes after 3 seconds using task.wait?",  # GetPropertyChangedSignal with an event name
    "How do I make a timer Part that counts down from 60 seconds and displays the remaining time in a TextLabel for all players?",  # clones a label into PlayerGui every second
    "How can I create a coin Part that adds 10 to a player's leaderstats Money value on touch and then destroys itself after 2 seconds?",  # script makes another coin and runs delay on every touch
    "How do I make a sprint tool that, when equipped, increases a player's WalkSpeed to 50 for 10 seconds and then restores it, using task.wait?",  # tool never uses Equipped
    "Write a server Script that creates a timer Part counting down from 60 seconds, updating a TextLabel with remaining time for all players.",  # GUI made on the server in StarterGui at run time
    "Write a server Script that spawns a weapon Tool at a fixed location every 20 seconds, parenting it to the player's backpack when touched.",  # Heartbeat:Wait(20) waits one frame, not 20 seconds
    "How can I make a LocalScript that sends a RemoteEvent to a server Script to open a shop GUI when a player clicks a Part?",  # RemoteEvent is never created
    "Write a LocalScript that changes a Part's Color to green when a GUI button is pressed, then reverts after 5 seconds using task.wait.",  # LocalScript changes a server part and leaderstats
    "Write a Script that disables a Tool's cooldown GUI button for 10 seconds after the player equips it, updating the button's Text.",  # reads StarterGui from a server script, not PlayerGui
    "Write a Script that gives a player a coin Part on touch, increments leaderstats Coins, and destroys the coin after 3 seconds.",  # question says touch, code uses a click detector
    "How do I implement a tool with a cooldown GUI icon that updates after use, allowing the player to re",  # undefined RemoteEvent and wrong Changed arguments
    "Write a server Script and a LocalScript that use a RemoteEvent to open a shop GUI, deduct leaderstats Money, and play a sound when a Part is clicked.",  # treats a number as an IntValue
    "How can I create a timer GUI with a TextLabel that counts down from 60 seconds and updates a leaderboard leaderstats Wins for all players?",  # LocalScript changes leaderstats, event never created
    "Write a server Script that spawns a checkpoint Part at random locations when players join, and a LocalScript that saves their last checkpoint in a value for respawn.",  # LocalScript adds leaderstats, never respawns there
    "Write a server Script and a client LocalScript that use RemoteEvent to validate a shop purchase, deduct leaderstats Money, and play a sound when a Part is clicked.",  # waits for a second RemoteEvent that is never created
    "How do I write a server Script with a RemoteEvent that lets a LocalScript buy a jump boost Tool using leaderstats Coins?",  # the tool has no jump boost effect
    "Write a server Script using a RemoteEvent where a LocalScript button buys a healing Potion Tool with leaderstats Gems.",  # the potion tool has no healing effect
    "How can I create a server Script with a RemoteEvent where a LocalScript button spends leaderstats Gems to spawn a temporary trampoline Part?",  # the trampoline part has no bounce effect
    "How do I create a server Script with a RemoteEvent where a LocalScript button spends leaderstats Coins to rent a temporary hang-glider Tool for 30 seconds?",  # the glider tool has no glide effect
    "Write a LocalScript that changes a character's JumpPower to 150 when they touch a part named 'Boost'.",  # LocalScript in the server-only characters stage
    "Write a LocalScript that sets a player's JumpPower to 0 and displays 'You cannot jump' in a TextLabel when touched.",  # TextLabel parented directly to PlayerGui, no ScreenGui
    "How do I create a script that increases a player's WalkSpeed to 50 and resets it after 10 seconds?",  # reads plr.Character on PlayerAdded, can be nil
    "Write a LocalScript that gives each player a leaderstats IntValue named Coins starting at 0 and adds 5 Coins when their Humanoid dies.",  # LocalScript creates leaderstats on the client
    "Create a Script that triggers a RemoteEvent when a part is clicked, and a LocalScript that displays a message box.",  # only prints, no message box
    "Write a Script that broadcasts a RemoteEvent to all clients when a timer ends, and a LocalScript that shows a UI alert.",  # TextLabel parented directly to PlayerGui, no ScreenGui
    "Create a Script that fires a RemoteEvent after a 5",  # TextLabel parented directly to PlayerGui, no ScreenGui
    "How do I have a Script send a RemoteEvent when a part is touched, and a LocalScript display a message box?",  # FireServer is client-only and it only prints
    "How can I create a Script that fires a RemoteEvent when a button is clicked, and a LocalScript that changes a label text?",  # server Script uses StarterGui button and MouseButton1Click
    "Write a LocalScript that receives a RemoteEvent from a Script to play a sound, and the Script triggers it on player join.",  # Sound parented to Players when there is no ScreenGui
    "Write a LocalScript that changes a TextLabel's text to the current time every second.",  # TextLabel parented directly to PlayerGui, no ScreenGui
    "Write code showing a global variable changed inside a do block but unchanged outside.",  # a real global change is visible outside; the code shows a local shadow
    "Write code that defines a function producing a closure which remembers how many times it has been called and prints the count on each invocation.",  # repeats the makeCounter closure lesson
}


def keep_row(row: dict) -> tuple[bool, str]:
    try:
        user = next(str(m.get("content") or "") for m in row["messages"] if m.get("role") == "user")
        answer = next(str(m.get("content") or "") for m in row["messages"] if m.get("role") == "assistant")
    except (KeyError, StopIteration, TypeError):
        return False, "bad row"
    stage_name = row.get("stage")
    stage = next((s for s in STAGES if s["name"] == stage_name), None)
    if stage is None:
        return False, f"unknown stage {stage_name}"
    if any(user.startswith(bad) for bad in DROP_QUESTIONS):
        return False, "known wrong lesson"
    ok, reason = valid_lesson(user, answer, stage)
    if not ok:
        return False, reason
    return True, ""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lessons", default="trainer/lessons.jsonl")
    parser.add_argument("--check", action="store_true", help="only report, do not rewrite the file")
    args = parser.parse_args()

    rows = []
    with open(args.lessons, "r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue

    kept = []
    dropped = []
    seen_topics = set()
    for index, row in enumerate(rows):
        ok, reason = keep_row(row)
        if ok:
            user = row["messages"][0]["content"].strip().lower()
            if user in seen_topics:
                ok, reason = False, "duplicate topic"
        if ok:
            seen_topics.add(row["messages"][0]["content"].strip().lower())
            kept.append(row)
        else:
            dropped.append({"index": index, "stage": row.get("stage"), "reason": reason, "topic": row.get("messages", [{}])[0].get("content", "")[:90]})

    order = {stage["name"]: i for i, stage in enumerate(STAGES)}
    kept.sort(key=lambda row: order.get(row.get("stage"), len(order)))

    result = {
        "rows": len(rows),
        "kept": len(kept),
        "dropped": len(dropped),
        "stages": {name: count for name, count in stage_counts_for(args.lessons).items()},
        "dropped_rows": dropped,
    }
    if not args.check:
        with open(args.lessons, "w", encoding="utf-8", newline="\n") as handle:
            for row in kept:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        result["stages"] = {name: sum(1 for row in kept if row.get("stage") == name) for name in order}
    result["planned"] = {stage["name"]: stage["lessons"] for stage in STAGES}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

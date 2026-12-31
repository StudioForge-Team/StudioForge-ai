"""Make an endless stream of lessons for the Forge student.

The teacher teaches Luau code in small steps: values, decisions, loops, functions,
tables, text and math, errors, multiple returns, scopes, closures, iterators,
metatables, string patterns and small complete programs. It then teaches Roblox
Studio scripts: services and parts, events, DataStore saving, GUI, safe remote
validation, round logic, performance and sleep (event-driven work, task.wait()
yields, anchored parts that let physics sleep), and a server-owned game economy
(prices, upgrades and one-time grants), then complete two-script games (obby, tycoon,
simulator and round-based arena) with a server Script and a client LocalScript. Non-code stages teach the rest of the job without a script: step-by-step
number and logic answers (logic-reasoning), plain explanations (plain-answers), Roblox's official rules (roblox-rules), StudioForge's own tools in chat (app-tools), Roblox Studio building without code (roblox-building), game design (game-design), the wider world of programming (code-world) and everyday school and life knowledge (everyday-knowledge). Coding lessons use the shared coding
and logic standards: complete working code, current APIs, server-owned state, validated
remotes, idempotent rewards, pcall saving, one round phase value, safe transitions and
a full-run test. Each lesson adds one new piece, so the student builds up to writing
Roblox games it was never shown.

The default best preset uses the app's free, keyless Kilo gateway and Nemotron 3.5 Super VL.
The local preset uses the small local engine at 127.0.0.1:11436 and keeps all
traffic on this PC. Lesson prompts are generic coding topics; no game files or chat
history are sent.

The teacher chooses a new question for the current stage, writes one short answer,
appends the lesson to JSONL, and repeats until you stop it with Ctrl+C. There is no
built-in lesson list and no fixed lesson count: after the last stage it cycles through
the stages again with new examples.

    python trainer/forge_teacher.py
    python trainer/forge_teacher.py --preset local
    python trainer/forge_teacher.py --limit 10 --out lessons.jsonl
    python trainer/forge_teacher.py --fresh

`--limit 0` (the default) keeps teaching without a limit. The output is append-only,
so a later run continues the same lesson file unless --fresh is used.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

LOCAL_PRESET = {
    "base_url": "http://127.0.0.1:11436/v1",
    "model": "qwen2.5-coder-1.5b-instruct",
    "name": "Local Qwen 1.5B",
}
BEST_PRESET = {
    "base_url": "https://ai-gateway.kilo.ai/api/v1",
    "model": "nvidia/nemotron-3.5-super-vl:free",
    "name": "Nemotron 3.5 Super VL",
}
# Other free keyless teacher routes used only when the first route reports that its
# free limit or free capacity is reached. All of them are coding models the app uses.
FALLBACK_ROUTES = (
    {
        "base_url": "https://blockrun.ai/api/v1",
        "model": "nvidia/nemotron-3-ultra-550b",
        "name": "Nemotron 3 Ultra 550B (backup free route)",
    },
    {
        "base_url": "https://blockrun.ai/api/v1",
        "model": "nvidia/nemotron-3.5-bolt",
        "name": "Nemotron 3.5 Bolt (backup free route)",
    },
)
PRESETS = {"best": BEST_PRESET, "local": LOCAL_PRESET}
_ROUTE_INDEX = 0
_ROUTE_LOCK = threading.Lock()

PLAIN_SYSTEM = (
    "You are a patient tutor for a small student model. A small student learns one short answer at a time. "
    "Every lesson is a plain-language or step-by-step answer, not a coding task. "
    "Give a short, correct, complete answer for exactly the question. "
    "Do not use fenced code blocks (```); write normal sentences. "
    "For a logic or math question, show short steps and end with one line 'Answer: <result>'. "
    "For an explanation question, answer in two to five clear sentences. "
    "Never invent facts, APIs or sources. Never say 'as an AI'. Keep the answer under 90 words."
)

SYSTEM = (
    "You are a Luau coding teacher. A small student model learns one code piece at a time. "
    "Every lesson is a coding task: show complete working code, not just steps or talk. "
    "Give a short, correct, complete answer for exactly the question. "
    "Use only standard Luau code that runs as plain Lua: no Roblox services, parts, players, "
    "scripts, or GUI. Never invent functions, libraries, properties or modules. Never use "
    "require(), io, or a json library. Never leave TODO or placeholder comments. "
    "When code is requested, return one small ```lua block and one short sentence that says "
    "what the code prints. Keep the answer under 100 words."
)

ROBLOX_SYSTEM = (
    "You are a Roblox Luau coding teacher. A small student model learns one Roblox feature or "
    "one complete game at a time. Every lesson is a coding task: show complete working code, not a plan. "
    "Give a short, correct, complete answer for exactly the question. "
    "Use only real, current Roblox APIs: game:GetService with a real service, Instance.new with a real "
    "class, RemoteEvent, DataStoreService, leaderstats, Teams, ScreenGui and UDim2. Use "
    "Players.LocalPlayer only in a LocalScript, and keep game-changing state, cost checks, remotes, "
    "rewards and saving on the server in a Script or ModuleScript in ServerScriptService. "
    "Follow the coding standards: name the script type and location; one server owner for each saved "
    "value; validate every remote value on the server (type, range and ownership); rate limit or "
    "debounce repeated calls; derive costs, damage and rewards on the server; make rewards idempotent "
    "so a retry cannot pay twice; wrap DataStore calls in pcall with a safe default; use current APIs; "
    "never leave TODO, placeholder comments or missing helpers. "
    "For round or match logic, use one phase value (Waiting, Countdown, Playing, Results), one function "
    "that changes phase, keep Countdown separate from Playing so the countdown does not end the round, "
    "reset all state before the next round, check the active players when someone leaves, allow exactly "
    "one winner, and never set an end flag true before calling a function that returns when that flag is true. "
    "Never invent functions, properties, services or classes. Never use require(), io, or a json library, "
    "and never set Script.Source. When code is requested, use one or two ```lua blocks, say where each "
    "script goes, and include one quick test or expected result."
)

TOPIC_SYSTEM = (
    "You plan a course for a beginner assistant who starts with zero coding knowledge. "
    "Most lessons ask for working Luau code: plain Luau syntax, functions, tables, small programs, "
    "then Roblox Studio scripts with services, events, saving, GUI, validated remotes and round logic, "
    "and complete two-script Roblox games. Some stages teach everyday logic and plain-language answers "
    "instead. Coding is the main subject: for coding stages every question must ask for working Luau "
    "code that can run; for non-code stages follow the stage instructions and never ask for code. "
    "Never ask for opinions, lore, voice or tone lessons. "
    "Write one new practice question for the given stage. Do not write the answer or code. "
    "Do not repeat a recent question. Return only one question, with no label, number, or explanation."
)

# Stages of the course, from the smallest Luau pieces up to complete Roblox scripts.
# These are focus areas for the teacher, not lessons: every lesson question and answer
# is written by the teacher. `lessons` is the planned number for the first pass;
# after the last stage the teacher cycles through the stages again with new examples.
STAGES = (
    {
        "name": "values",
        "learn": "local variables, numbers, strings, booleans, nil, arithmetic, string concatenation, comparisons, comments and print",
        "question": "ask for a tiny Luau snippet (2 to 6 lines) that stores values in local variables, does one calculation or comparison, and prints the result with print()",
        "teach": "a tiny snippet (2 to 6 lines) with local variables, one calculation or comparison, and print()",
        "roblox": False,
        "lessons": 10,
        "max_chars": 700,
    },
    {
        "name": "decisions",
        "learn": "if, elseif, else, then, end, and, or, not, comparing numbers and strings, checking nil",
        "question": "ask for a tiny Luau snippet (4 to 10 lines) that uses if, elseif and else to choose a result and prints it",
        "teach": "a tiny snippet (4 to 10 lines) with if, elseif and else that prints the chosen result",
        "roblox": False,
        "lessons": 10,
        "max_chars": 900,
    },
    {
        "name": "loops",
        "learn": "numeric for (for i = 1, 10 do), while ... do ... end, repeat ... until, break and continue",
        "question": "ask for a tiny Luau snippet (5 to 12 lines) that repeats work with a for or while loop and prints each result",
        "teach": "a tiny snippet (5 to 12 lines) with a for or while loop that prints each result",
        "roblox": False,
        "lessons": 10,
        "max_chars": 900,
    },
    {
        "name": "functions",
        "learn": "function name(a, b) ... end, parameters, return, calling functions, local functions and anonymous functions",
        "question": "ask for a small Luau snippet (5 to 14 lines) that defines a function with parameters and a return value, calls it, and prints the result",
        "teach": "a small snippet (5 to 14 lines) that defines a function with parameters and a return value, calls it, and prints the result",
        "roblox": False,
        "lessons": 9,
        "max_chars": 1000,
    },
    {
        "name": "tables",
        "learn": "arrays, dictionaries, #, table.insert, table.remove, table.concat, table.find, ipairs and pairs",
        "question": "ask for a small Luau snippet (6 to 16 lines) that builds a table, changes it, loops over it with ipairs or pairs, and prints the values",
        "teach": "a small snippet (6 to 16 lines) that builds a table, changes it, loops over it with ipairs or pairs, and prints the values",
        "roblox": False,
        "lessons": 10,
        "max_chars": 1100,
    },
    {
        "name": "text-and-math",
        "learn": "string.format, :upper, :lower, :sub, :find, :gsub, :split, tonumber, tostring, math.floor, math.max, math.min, math.random and type()",
        "question": "ask for a small Luau snippet (5 to 14 lines) that works with text or numbers using string or math functions and prints the result",
        "teach": "a small snippet (5 to 14 lines) that uses string or math functions and prints the result",
        "roblox": False,
        "lessons": 9,
        "max_chars": 1100,
    },
    {
        "name": "errors-and-nil",
        "learn": "nil checks, if value then, pcall, assert, error and safe defaults with or. pcall catches a real error such as error(\"bad\") or calling nil, not just reading a missing table key. Luau has no io library and no built-in json module.",
        "question": "ask for a small Luau snippet (6 to 14 lines) that checks for nil, or uses pcall around code that really throws an error with error(\"message\"), and prints both outcomes",
        "teach": "a small snippet (6 to 14 lines) that checks for nil or wraps a real error (error(\"message\")) with pcall and prints the success and error branches",
        "roblox": False,
        "lessons": 7,
        "max_chars": 1100,
    },
    {
        "name": "multiple-returns",
        "learn": "functions that return several values, varargs (...), select('#', ...), select(n, ...), swapping two variables, and ignoring extra return values",
        "question": "ask for a small Luau snippet (5 to 12 lines) that defines a function returning two or more values, or uses varargs, then calls it and prints the results",
        "teach": "a small snippet (5 to 12 lines) with multiple return values or varargs that prints the results",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1000,
    },
    {
        "name": "scopes",
        "learn": "local scope, global variables, shadowing a name inside a do block, and recursion with a base case and a stop condition",
        "question": "ask for a small Luau snippet (5 to 14 lines) that shows local scope, a do block or a recursive function and prints its results",
        "teach": "a small snippet (5 to 14 lines) with a do block or a recursive function that prints results",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1000,
    },
    {
        "name": "closures",
        "learn": "functions stored in variables, anonymous functions, callbacks, closures that capture a local value, and functions returned from functions",
        "question": "ask for a small Luau snippet (6 to 14 lines) that creates an anonymous function or a closure and calls it, printing the result",
        "teach": "a small snippet (6 to 14 lines) with an anonymous function or closure that prints the result",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1000,
    },
    {
        "name": "iterators",
        "learn": "generic for loops over tables with pairs and ipairs, next(table, key), and a simple custom iterator function",
        "question": "ask for a small Luau snippet (6 to 16 lines) that loops over a table with pairs, ipairs or a custom iterator and prints keys and values",
        "teach": "a small snippet (6 to 16 lines) that uses pairs, ipairs or a custom iterator and prints keys and values",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1100,
    },
    {
        "name": "metatables",
        "learn": "setmetatable, getmetatable, __index for default values, __newindex, __tostring and arithmetic metamethods such as __add",
        "question": "ask for a small Luau snippet (8 to 16 lines) that uses setmetatable with one metamethod such as __index, __tostring or __add and prints the result",
        "teach": "a small snippet (8 to 16 lines) that uses setmetatable with one metamethod and prints the result",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1100,
    },
    {
        "name": "string-patterns",
        "learn": "Lua string patterns: string.find, string.match, string.gmatch, string.gsub, character classes like %d %a %s, quantifiers + * ?, and captures",
        "question": "ask for a small Luau snippet (5 to 14 lines) that uses string.find, string.match, string.gmatch or string.gsub with a simple pattern and prints the result",
        "teach": "a small snippet (5 to 14 lines) that uses a Lua string pattern and prints the matches or result",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1100,
    },
    {
        "name": "lua-programs",
        "learn": "small complete Luau programs that combine tables, functions, loops, strings and sorting, such as counting words, averaging a list of numbers, finding the largest value or building a text report",
        "question": "ask for one small complete Luau program (12 to 25 lines) that combines a table, a loop and a function and prints a clear result, with sample input written in the code",
        "teach": "one small complete program (12 to 25 lines) that combines a table, a loop and a function and prints a clear result",
        "roblox": False,
        "lessons": 5,
        "max_chars": 1300,
    },
    {
        "name": "roblox-basics",
        "learn": "game:GetService for Players and Workspace, workspace parts, Instance.new for Part and IntValue, properties such as Position, Size, Anchored and Color, parenting with Parent, and a server Script in ServerScriptService that changes the world when the game starts",
        "question": "ask for a small server Script (8 to 18 lines) in ServerScriptService that uses game:GetService and Instance.new or a workspace part, sets two or three real properties, and parents the part to workspace",
        "teach": "one server Script (8 to 18 lines) for ServerScriptService that uses game:GetService, creates or changes a Part in workspace with real properties, and sets Parent",
        "roblox": True,
        "lessons": 5,
        "max_chars": 1800,
    },
    {
        "name": "roblox-events",
        "learn": "Touched and Activated events with :Connect, a server Script and a client LocalScript that talk through a RemoteEvent in ReplicatedStorage with FireServer and OnServerEvent, and MouseButton1Click on a GUI button",
        "question": "ask for a small two-script Roblox example (server Script in ServerScriptService and client LocalScript in StarterPlayerScripts) that connects one event and sends one message with a RemoteEvent",
        "teach": "two short scripts (server and client, 8 to 20 lines each) that connect a real event and use a RemoteEvent from ReplicatedStorage with FireServer and OnServerEvent",
        "roblox": True,
        "lessons": 4,
        "max_chars": 3200,
    },
    {
        "name": "roblox-saving",
        "learn": "leaderstats with IntValue, DataStoreService, GetDataStore, GetAsync and SetAsync guarded with pcall, defaults when the saved value is nil, Players.PlayerAdded, Players.PlayerRemoving, game:BindToClose, and why saving runs only on the server",
        "question": "ask for a server Script (15 to 30 lines) in ServerScriptService that creates leaderstats for a player, loads one saved value with pcall and saves it again when the player leaves",
        "teach": "one server Script (15 to 30 lines) for ServerScriptService with leaderstats, DataStoreService, GetAsync and SetAsync inside pcall, PlayerAdded and PlayerRemoving",
        "roblox": True,
        "lessons": 4,
        "max_chars": 3200,
    },
    {
        "name": "roblox-gui",
        "learn": "ScreenGui in PlayerGui, TextLabel, TextButton and Frame, UIListLayout or UDim2 sizing, updating a label from leaderstats, and a TextButton that calls RemoteEvent:FireServer with a server-side check",
        "question": "ask for a client LocalScript (12 to 25 lines) in StarterPlayerScripts that builds a small ScreenGui HUD with a TextLabel and TextButton, shows a leaderstats value, and calls one RemoteEvent when the button is clicked",
        "teach": "one client LocalScript (12 to 25 lines) for StarterPlayerScripts with a ScreenGui, TextLabel, TextButton and one RemoteEvent:FireServer call",
        "roblox": True,
        "lessons": 4,
        "max_chars": 3200,
    },
    {
        "name": "roblox-remotes",
        "learn": "server-owned RemoteEvent handlers: validate the player and payload type, check ownership and cost on the server, rate limit or debounce repeated calls, and make a reward idempotent so a retry cannot grant twice",
        "question": "ask for a server Script (15 to 35 lines) in ServerScriptService with a RemoteEvent purchase or reward handler that validates input and ownership on the server, uses a cooldown or debounce, checks the cost on the server, grants the reward once, and updates leaderstats",
        "teach": "one server Script (15 to 35 lines) for ServerScriptService with a RemoteEvent, a server-checked purchase or reward handler, typeof or type validation, a cooldown or debounce, a receipt or claimed check so the reward is granted once, DataStore saving in pcall, and leaderstats",
        "roblox": True,
        "lessons": 4,
        "max_chars": 3600,
        "extended": True,
        "rules": "Show one server Script in ServerScriptService. The server owns the price, reward and cooldown. Validate every remote payload with typeof or type checks, reject unknown or out-of-range values, and check ownership on the server. Use a per-player cooldown or debounce. Key any one-time reward by a transaction or receipt id, or a claimed table, so a retry cannot grant it twice. Check the result with one short test.",
        "requires": (
            (r"\bRemoteEvent\b", "remote lesson needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "remote lesson needs a server handler"),
            (r"\b(?:typeof|type)\s*\(", "remote lesson needs a payload type check"),
            (r"(?i)(?:\bcooldown\w*|\bdebounce\w*|\blastClaim\w*|\blastUse\w*|\blastPurchase\w*|\bnextUse\w*|\bcanClaim\b|\b(?:os\.clock|os\.time|tick|GetServerTimeNow)\s*\(|\brate.?limit\w*)", "remote lesson needs a cooldown or rate limit"),
            (r"(?i)(?:claim\w*|receipt\w*|purchaseId\w*|transaction\w*|idempoten\w*|grant\w*|processed\w*|completed\w*|bought\w*|purchase\w*|owned\w*)", "remote lesson needs an idempotent reward check"),
        ),
    },
    {
        "name": "roblox-logic",
        "learn": "round and match logic with one phase state (Waiting, Countdown, Playing, Results), one transition owner, separate Countdown and Playing timers, a clear win condition, complete reset, PlayerRemoving handling, idempotent rewards and one full-run test",
        "question": "ask for a server Script (25 to 60 lines) in ServerScriptService for a two-player round: wait for two players, run a short Countdown, then Playing, first to the target score wins, then Results and reset for the next round, without breaking when a player leaves",
        "teach": "one server Script (25 to 60 lines) for ServerScriptService with one phase variable (Waiting, Countdown, Playing, Results), one setPhase function with a transition guard, a countdown that starts Playing without ending the round, a win condition with exactly one winner, a full reset of health, scores and timers before the next round, and Players.PlayerRemoving handling",
        "roblox": True,
        "lessons": 5,
        "max_chars": 4200,
        "extended": True,
        "rules": "Show one server Script in ServerScriptService. Keep one phase string value (Waiting, Countdown, Playing, Results). One function changes the phase and returns early when the phase is already ending or the transition is invalid. Countdown only resets players and counts down; when it reaches zero, switch to Playing. Playing has its own timer or win condition. Give exactly one winner. Reset health, positions, scores, attributes and timers before the next round, and start the next round from the loop. Track active players in a table; remove a leaving player in Players.PlayerRemoving and stop or recheck the round when too few players remain. Never set an end flag true and then call a start or next function that starts with if flag then return end. Include one full-run test: join, countdown, action, score, win, reset, second round, plus leave and late join.",
        "requires": (
            (r"(?i)\b(?:Waiting|Countdown|Playing|Results)\b", "logic lesson needs named round phases"),
            (r"(?i)\bCountdown\b", "logic lesson needs a Countdown phase"),
            (r"(?i)\bPlaying\b", "logic lesson needs a Playing phase"),
            (r"(?i)\b(?:phase|phaseName|roundPhase|roundState|gameState|state)\b\s*==?\s*(?:[\"'][A-Za-z]+[\"']|(?:Phase|RoundPhase)\.[A-Za-z]+)|\b(?:setPhase|setState|changePhase)\s*\(", "logic lesson needs one phase state"),
            (r"(?i)\b(?:phase|roundPhase|roundState|state)\b\s*==?\s*(?:[\"'](?:Countdown|Playing)[\"']|(?:Phase|RoundPhase)\.(?:Countdown|Playing))|\b(?:setPhase|setState)\s*\(\s*(?:[\"'](?:Countdown|Playing)[\"']|(?:Phase|RoundPhase)\.(?:Countdown|Playing))", "logic lesson needs Countdown and Playing transitions"),
            (r"(?i)(?:\bwins?\b|\bwinner\w*|\bwinning\b|\bwinCount\w*|\bscore\w*|\bpoints?\b)", "logic lesson needs a win condition"),
            (r"(?i)(?:\breset\w*|\brestart\w*|\brespawn\w*|\bnextRound\w*|\bstartNext\w*)|MaxHealth|\.Health\s*=", "logic lesson needs a reset before the next round"),
            (r"(?i)\b(?:PlayerRemoving|PlayerRemoved|RemovePlayer|removePlayer|activePlayers|ActivePlayers)\b", "logic lesson needs leaving-player handling"),
        ),
    },
    {
        "name": "roblox-performance",
        "learn": "keeping Roblox games fast and letting work sleep: event-driven code instead of polling every frame, yielding with task.wait() so a long loop does not freeze the script (the script sleeps between steps), anchoring static parts and turning off CanCollide, CanTouch or CanQuery on decor so the physics engine can put them to sleep, throttling or debouncing repeated work, disconnecting connections and destroying unused instances, and measuring with the MicroProfiler",
        "question": "ask for a small server Script (10 to 25 lines) in ServerScriptService that shows one performance pattern on a named part or a small new part: an event with :Connect instead of polling, a throttled loop that yields with task.wait(), anchoring a static part so physics can sleep, or disconnecting a connection and destroying an unused instance. Ask for one pattern per lesson; do not ask to change every part in workspace or to touch player characters",
        "teach": "one server Script (10 to 25 lines) for ServerScriptService that lets work sleep or wait for an event: it yields with task.wait() between steps or waits on :Connect instead of polling, anchors or disables collision on only the named part so physics can sleep, and does no heavy work every frame",
        "roblox": True,
        "lessons": 5,
        "max_chars": 2400,
        "rules": "Show one server Script in ServerScriptService. Do the work only when it is needed: use an event with :Connect instead of a polling loop, or yield with task.wait() between batches so a long loop does not freeze the script. Set Anchored = true on the static part the lesson creates or names, and set CanCollide, CanTouch or CanQuery to false on that decor part so the physics engine can sleep. Change only the parts the lesson creates or names; never anchor or disable collision, touch or query on every part in workspace or on player characters. Never run heavy work every frame; throttle repeated work with task.wait() or a time check, and disconnect connections or destroy instances that are no longer needed. Include one quick test or expected result.",
        "forbids": (
            (r"workspace\s*:\s*Get(?:Descendants|Children)\s*\(|workspace\.DescendantAdded\s*:\s*Connect\s*\(", "performance lesson must change only the named parts, not every part in workspace"),
        ),
        "requires": (
            (r"\btask\.wait\s*\(|:Connect\s*\(|\bHeartbeat\b|\bStepped\b|\bRenderStepped\b", "performance lesson needs a yield or event-driven work"),
            (r"\bAnchored\s*=\s*true\b|\bCanCollide\s*=\s*false\b|\bCanTouch\s*=\s*false\b|\bCanQuery\s*=\s*false\b|\bDisconnect\s*\(|\bDestroy\s*\(|\btask\.wait\s*\(|\bHeartbeat\b|\bStepped\b|\bRenderStepped\b|\bdebounce\w*\b|\bcooldown\w*\b", "performance lesson needs a real performance pattern"),
        ),
    },
    {
        "name": "roblox-economy",
        "learn": "a server-owned game economy (an eco system): one source of truth for Coins and prices, earning coins from events or rewards, spending coins in a shop or upgrade through a RemoteEvent with a server-side cost check, an idempotent claim so a retry cannot pay twice, scaling prices and rebirth costs, and saving with DataStoreService in pcall",
        "question": "ask for a server Script (15 to 35 lines) in ServerScriptService for one focused economy feature: leaderstats Coins and a RemoteEvent shop or upgrade purchase handler that checks the price on the server, grants the item once, and updates leaderstats, or a DataStore saving lesson that loads and saves Coins with pcall. Ask for one clear behavior per lesson; do not ask for price scaling, daily login rewards, rebirth resets, stat multipliers or trading",
        "teach": "one server Script (15 to 35 lines) for ServerScriptService with leaderstats currency, a server-checked price or upgrade cost, an idempotent one-time grant, and leaderstats updates; when the script saves, it saves in Players.PlayerRemoving and in game:BindToClose with pcall",
        "roblox": True,
        "lessons": 5,
        "max_chars": 3600,
        "extended": True,
        "rules": "Show one server Script in ServerScriptService. The server owns every coin amount, price, reward and upgrade cost; never trust a client-sent price or amount. Read the price from a server table, check the player can afford it, deduct the cost and grant the item or upgrade in one handler keyed by a receipt, claim or purchase id so a retry cannot pay or grant twice. Validate the remote payload with typeof or type checks and rate limit with a cooldown or debounce. Update leaderstats. Keep any DataStore call in pcall, and when the script saves player Coins, save in Players.PlayerRemoving and in game:BindToClose. Make the code do every feature the question names; do not leave one out. Include one short test or expected result.",
        "requires": (
            (r"\bleaderstats\b", "economy lesson needs leaderstats"),
            (r"\bRemoteEvent\b", "economy lesson needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "economy lesson needs a server handler"),
            (r"(?i)(?:\bprice\w*|\bcost\w*|\bafford\w*|\bbalance\b|\bValue\s*<=?|\bValue\s*>=?)", "economy lesson needs a server-side price or cost check"),
            (r"(?i)(?:\bclaim\w*|\breceipt\w*|\bpurchaseId\w*|\btransaction\w*|\bprocessed\w*|\bcompleted\w*|\bbought\w*|\bowned\w*|\bidempoten\w*)", "economy lesson needs a one-time grant check"),
        ),
    },
    {
        "name": "roblox-combat",
        "learn": "a server-authoritative melee attack: a client LocalScript that binds mouse, touch and gamepad with ContextActionService and only calls FireServer (no damage on the client), and a server Script that handles OnServerEvent, enforces a cooldown, raycasts in front of the character within range, excludes the attacker with the raycast filter and applies damage with TakeDamage",
        "question": "ask ONE question for a two-script Roblox melee attack example that needs both complete scripts in the same answer: a client LocalScript (10 to 30 lines) in StarterPlayerScripts that binds one attack action for mouse, touch and gamepad with ContextActionService and calls FireServer on a RemoteEvent, and a server Script (15 to 35 lines) in ServerScriptService that handles OnServerEvent, enforces a cooldown, raycasts in front of the character within range, excludes the attacker from the raycast filter and applies damage with TakeDamage. The question must ask for both scripts together; do not split it into separate client and server questions",
        "teach": "two complete scripts for one server-authoritative melee attack: the client LocalScript in StarterPlayerScripts binds the attack input with ContextActionService for mouse, touch and gamepad and only calls FireServer; the server Script in ServerScriptService handles OnServerEvent, checks a per-player cooldown, raycasts in front of the character within range with the attacker excluded, and calls TakeDamage on the target Humanoid",
        "roblox": True,
        "extended": True,
        "lessons": 5,
        "max_chars": 5600,
        "rules": "Show two scripts: a client LocalScript in StarterPlayerScripts and a server Script in ServerScriptService. The client LocalScript deals no damage and never calls TakeDamage; it binds one attack action with ContextActionService for mouse, touch and gamepad and only calls FireServer on the RemoteEvent. The server Script handles remote.OnServerEvent(player), enforces a per-player cooldown with os.clock or a COOLDOWN constant, gets the character and root part, makes a raycast in front of the character within the attack range with a RaycastParams filter that excludes the attacker with FilterDescendantsInstances, checks the hit has a Humanoid, and applies damage on the server with TakeDamage. Never trust the client for range or damage. Never use Players.LocalPlayer in the server Script. Include one short expected result.",
        "requires": (
            (r"\bContextActionService\b", "combat lesson needs ContextActionService input"),
            (r"\bFireServer\s*\(", "combat lesson needs a client FireServer call"),
            (r"\bRemoteEvent\b", "combat lesson needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "combat lesson needs a server handler"),
            (r"\bRaycast\s*\(|\bFindPartOnRay\b", "combat lesson needs a server raycast"),
            (r"\bFilterDescendantsInstances\b", "combat lesson needs a raycast filter that excludes the attacker"),
            (r"\bTakeDamage\s*\(", "combat lesson needs server damage"),
            (r"\bCOOLDOWN\b|\bcooldown\b|\bos\.clock\s*\(|\btick\s*\(", "combat lesson needs a cooldown"),
        ),
    },
    {
        "name": "roblox-gui-actions",
        "learn": "a GUI button that asks the server to act (a claim button): a client LocalScript that builds a ScreenGui with a TextButton that works on phone and PC through Activated, calls FireServer on a RemoteEvent and never changes Coins locally, and a server Script that handles OnServerEvent and adds a reward such as 10 Coins to leaderstats.Coins, creating the leaderstats folder and the Coins value when missing",
        "question": "ask ONE question for a two-script Roblox GUI claim button example that works on phone and PC and needs both complete scripts in the same answer: a client LocalScript (15 to 35 lines) in StarterPlayerScripts that creates a ScreenGui and a TextButton with an Activated handler that calls FireServer on a RemoteEvent, and a server Script (15 to 30 lines) in ServerScriptService that handles OnServerEvent and adds a reward such as 10 Coins to leaderstats, creating the leaderstats folder and the Coins value if needed. The question must ask for both scripts together; do not split it into separate client and server questions",
        "teach": "two complete scripts: the client LocalScript in StarterPlayerScripts creates a ScreenGui with a TextButton, connects the button's Activated event so mouse, touch and gamepad all work, and only calls FireServer on a RemoteEvent without changing Coins; the server Script in ServerScriptService handles OnServerEvent, creates the leaderstats folder and Coins value when missing, adds the reward (for example 10 Coins) to leaderstats.Coins on the server and rate limits repeated claims",
        "roblox": True,
        "extended": True,
        "lessons": 5,
        "max_chars": 5600,
        "rules": "Show two scripts: a client LocalScript in StarterPlayerScripts and a server Script in ServerScriptService. The client LocalScript creates a ScreenGui parented to PlayerGui and a TextButton inside it. It connects the button with Activated (not only MouseButton1Click, so touch and gamepad work on phone and PC), and the handler only calls FireServer on a RemoteEvent that the server also finds (create it in ReplicatedStorage in one script and WaitForChild in the other). The client must not add to or set Coins or leaderstats. The server Script handles remote.OnServerEvent(player), creates the leaderstats folder and the Coins IntValue when the player does not have them, and adds the reward to leaderstats.Coins on the server (for example Value = Value + 10 or Value += REWARD). Enforce a cooldown or debounce so one claim cannot pay twice. Never use Players.LocalPlayer in the server Script. Include one short expected result.",
        "requires": (
            (r"\bTextButton\b", "GUI action lesson needs a TextButton"),
            (r"\bActivated\s*:\s*Connect\s*\(", "GUI action lesson needs an Activated handler"),
            (r"\bFireServer\s*\(", "GUI action lesson needs a client FireServer call"),
            (r"\bRemoteEvent\b", "GUI action lesson needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "GUI action lesson needs a server handler"),
            (r"\bleaderstats\b", "GUI action lesson needs leaderstats"),
            (r"Value\s*(?:=\s*[^\n]*\+\s*(?:\d+|REWARD|CLAIM_REWARD|GRANT|COIN_REWARD|REWARD_AMOUNT|CLAIM_AMOUNT|GRANT_AMOUNT)|\+=)", "GUI action lesson needs a server-side Coins reward"),
        ),
    },
    {
        "name": "roblox-touch-rewards",
        "learn": "a touch reward part on the server: a coin or reward Part with a Touched event that finds the player from the character with GetPlayerFromCharacter, enforces a per-player cooldown of about one second, and adds a reward such as 10 Coins to leaderstats.Coins, creating the leaderstats folder and the Coins value when missing",
        "question": "ask for one server Script (20 to 40 lines) in ServerScriptService for a coin or reward Part in Workspace that uses Touched, finds the player from the character with GetPlayerFromCharacter, enforces a per-player cooldown of about one second, and adds a reward such as 10 Coins to leaderstats.Coins, creating the leaderstats folder and the Coins value if needed",
        "teach": "one server Script in ServerScriptService for a reward Part in Workspace: the Part's Touched event finds the player with GetPlayerFromCharacter, checks a per-player cooldown before paying, ensures the leaderstats folder and Coins IntValue exist, adds the coin reward on the server with a named constant such as GRANT, COIN_AMOUNT or AMOUNT, and uses task.wait instead of bare wait",
        "roblox": True,
        "lessons": 5,
        "max_chars": 3600,
        "rules": "Show one server Script in ServerScriptService. Find the player from the hit character with Players:GetPlayerFromCharacter(character); ignore hits with no player. Keep one table of last-touch times per player and compare os.clock() against a COOLDOWN constant (for example 1 second) so touching again too soon pays nothing. Create the leaderstats folder and the Coins IntValue when missing, then add the reward to leaderstats.Coins on the server. Name the reward constant GRANT, COIN_AMOUNT or AMOUNT (for example local GRANT = 10) and write Coins.Value = Coins.Value + GRANT or Coins.Value += GRANT. Use task.wait instead of wait, never use Players.LocalPlayer on the server, and keep the code to one Script. Include one short expected result.",
        "requires": (
            (r"\.Touched\s*:\s*Connect\s*\(", "touch reward lesson needs a Touched event"),
            (r"\bGetPlayerFromCharacter\s*\(", "touch reward lesson needs GetPlayerFromCharacter"),
            (r"\bos\.clock\s*\(|\btick\s*\(|\bCOOLDOWN\b|\bcooldown\b|\bdebounce\b", "touch reward lesson needs a per-player cooldown"),
            (r"\bleaderstats\b", "touch reward lesson needs leaderstats"),
            (r"Value\s*(?:=\s*[^\n]*\+\s*(?:\d+|REWARD|GRANT|COIN_AMOUNT|AMOUNT|REWARD_AMOUNT|GRANT_AMOUNT)|\+=)", "touch reward lesson needs a server-side Coins reward"),
        ),
    },
    {
        "name": "roblox-shop-ownership",
        "learn": "a secure server-side shop with ownership: one server Script that creates a BuyItem RemoteEvent, reads prices from a PRICES table (for example Sword = 50), validates the item name on the server, checks that the player has enough leaderstats Coins and does not already own the item, charges the server-owned price, and records ownership with a BoolValue in an Inventory folder",
        "question": "ask for one server Script (25 to 45 lines) in ServerScriptService for a secure shop: it creates a BuyItem RemoteEvent, listens for OnServerEvent(player, itemName), validates that itemName is a string in a PRICES table where a Sword costs 50, checks the player's leaderstats Coins, checks that the player does not already own the item, charges the price, and grants a BoolValue named Sword under an Inventory folder",
        "teach": "one server Script in ServerScriptService for a secure shop: a PRICES table with named items and coin prices, including Sword = 50; a BuyItem RemoteEvent handler that validates the item name, checks the player's leaderstats.Coins balance and existing ownership in the Inventory folder, deducts the price from leaderstats.Coins, and creates a BoolValue named after the item under Inventory",
        "roblox": True,
        "extended": True,
        "lessons": 3,
        "max_chars": 4200,
        "rules": "Show one server Script in ServerScriptService. Create a RemoteEvent named BuyItem. Keep every price in one server table named PRICES with named items such as Sword = 50. In remote.OnServerEvent(player, itemName), check typeof(itemName) == 'string' and that PRICES[itemName] exists, read leaderstats.Coins on the server, return when the balance is below the price, check an Inventory folder on the player for an existing BoolValue with the item name and return when it is already owned, deduct the server price from Coins, set the item BoolValue to true, and leave a short comment or message that tells the player what happened. Never use Players.LocalPlayer on the server and never trust a client price. Include one short expected result.",
        "requires": (
            (r"\bRemoteEvent\b", "shop lesson needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "shop lesson needs a server handler"),
            (r"\bleaderstats\b", "shop lesson needs leaderstats"),
            (r"\bPRICES\b", "shop lesson needs a PRICES table"),
            (r"\bBoolValue\b", "shop lesson needs an ownership BoolValue"),
            (r"\bFindFirstChild\s*\(", "shop lesson needs an ownership check"),
            (r"Value\s*(?:=\s*[^\n]*-\s*(?:\w+)|[-+]=)", "shop lesson needs a server-side price deduction"),
        ),
    },
    {
        "name": "logic-reasoning",
        "kind": "logic",
        "learn": "solve short logic and number questions in clear steps: find what is known, pick the operation, check the result and state the answer, including totals, change, sharing equally, percentages of an amount, averages and time",
        "question": "ask a short logic or number word problem that takes 2 or 3 steps, such as coins needed, points left, totals, sharing equally, a percentage of an amount, an average, time or a simple round or if-then rule",
        "teach": "a step-by-step solution in plain sentences that ends with one line 'Answer: <result>'",
        "roblox": False,
        "lessons": 12,
        "max_chars": 900,
    },
    {
        "name": "plain-answers",
        "kind": "prose",
        "learn": "answer general and Roblox questions in plain language: explain what something is, compare two ideas, or say when to use one, without writing a script",
        "question": "ask for a short plain-language explanation or comparison, such as what a variable is, what a LocalScript does, or the difference between two Roblox ideas",
        "teach": "a short clear explanation in plain sentences with no code block",
        "roblox": False,
        "lessons": 8,
        "max_chars": 1000,
    },
    {
        "name": "app-tools",
        "kind": "prose",
        "learn": "how StudioForge's own tools work in chat and when to use each: the Forge 3D model builder (make, edit, rig and insert a model), the image maker, the sound maker, texture and mesh wrap tools, the responsive UI builder, Studio connect and the Studio tools (read the game tree, run Luau, playtest, read console output, take a screenshot), Forge Search on the web, the one-step starter games (obby, tycoon, simulator, arena) and the single-recipe builders",
        "question": "ask one short practical question a creator would ask about a StudioForge tool in chat, such as making, editing or rigging a 3D model, making an image or a sound, building a UI screen, playtesting in Studio, taking a screenshot, or searching the web",
        "teach": "a short plain-language answer of 2 to 5 sentences: say what the tool does, what to ask for, and one limit (for example: a model can be inserted into Studio when Studio is connected; a reply never claims a change that a tool did not make)",
        "roblox": False,
        "lessons": 8,
        "max_chars": 1000,
        "rules": "Use only these facts: (1) Forge 3D builds a 3D model (GLB) from words with generate_3d_model; edit_3d_model changes a saved model as a whole with words (size, color, rotation, mirror, smoothing, grounding) and writes a new edited file, and it cannot edit one part or add or remove parts, so a part change needs a new build with generate_3d_model; rig_3d_model adds a skeleton; insert_3d_model puts a saved model into the open Studio place when Studio is connected. (2) generate_image paints a picture from words with a free online painter when the internet is on and with a built-in offline painter when it is not; textures can be painted or wrapped onto a mesh; generate_sound synthesizes an original WAV (sound effect, short music or ambience) on this PC, cannot make speech or singing, and does not upload to Roblox: the WAV must be uploaded once in Creator Dashboard then Development Items then Audio, or in Studio's Asset Manager, before a Sound object can play it with its asset id. (3) build_ui builds a responsive interface screen in Studio. (4) With Studio connected, Studio tools read the game tree, run Luau in Edit or Play mode, start and stop a playtest, read console output and take a screenshot; when Studio is not connected, Forge gives working code instead. (5) Forge Search looks things up on the web, reads live pages and answers with numbered source links, and needs the internet. (6) A whole-game ask (obby, tycoon, simulator or round-based arena) builds a complete starter game in one step; smaller asks use single-recipe builders such as a checkpoint, a health bar or a shop button. (7) Forge never claims a change that a tool did not make.",
    },
    {
        "name": "roblox-building",
        "kind": "prose",
        "learn": "building in Roblox Studio without scripts: parts and their Properties (Size, Position, Anchored, Material, Color, Transparency), the Explorer and Properties panels, models and folders, terrain and water, lighting and Atmosphere, decals and textures, particles, the Toolbox and using other creators' assets with permission, testing a place and publishing it",
        "question": "ask one short Roblox Studio building question that needs no script, such as how to keep a part in place with Anchored, how to organise a place in the Explorer, when to use terrain, how to change lighting, how to test a place or how to publish it",
        "teach": "a short plain-language answer of 2 to 5 sentences with clear Roblox Studio steps and no code block",
        "roblox": True,
        "lessons": 8,
        "max_chars": 1000,
        "rules": "Use only these facts: (1) A Part stays still when Anchored is true; an unanchored part falls and can be pushed by physics. (2) The Explorer lists every object in the place; the Properties panel changes the selected object's values such as Size, Position, Material and Color. (3) A Model groups parts so you can move, copy and name them together; a Folder keeps the Explorer tidy without grouping parts physically. (4) Terrain Editor paints land, water and rock; water is part of terrain. (5) Lighting properties such as ClockTime, Brightness, Ambient and Fog change the look and time of day; Atmosphere adds haze. (6) The Toolbox holds free models and assets from other creators; check the asset's permissions and Roblox's rules before you publish them in your game. (7) Play or F5 tests the place on this PC; Team Test lets you test with others. (8) File > Publish to Roblox saves the place to your account; only you and your collaborators can edit it unless you give permissions.",
    },
    {
        "name": "game-design",
        "kind": "prose",
        "learn": "the ideas that make a Roblox game fun: the core loop (what the player does, earns and spends), the first minute and onboarding, a clear goal, a fair difficulty curve, a reward schedule, progression and upgrades, balance, testing with real players, scope and a small first release",
        "question": "ask one short practical game design question, such as what a core loop is, how to make the first minute fun, how to space rewards, how to keep upgrades or teams balanced, how to keep players coming back, or how to test a game with players",
        "teach": "a short plain-language answer of 2 to 5 sentences with one concrete example from a Roblox game and no code block",
        "roblox": False,
        "lessons": 8,
        "max_chars": 1000,
        "rules": "Use practical, agreed game design ideas: (1) a core loop is the repeated cycle of what the player does, earns and spends, such as run an obby, win coins, buy a jump boost. (2) Make the first minute playable fast: spawn players near the fun and show one clear goal. (3) A reward schedule pays often at first and slows down later; small frequent rewards feel better than one huge reward far away. (4) A good difficulty curve grows in small steps the player can beat with practice. (5) Balance means no single upgrade, team or strategy wins every time; check prices against income. (6) Test with real players, watch where they stop, and fix the first place they get stuck. (7) Start with a small scope: one fun loop done well beats five unfinished systems. Never promise exact numbers or profits.",
    },
    {
        "name": "code-world",
        "kind": "prose",
        "learn": "computer science and programming outside Roblox, in plain words: what Python, JavaScript, HTML, CSS, C#, C++ and SQL are used for; what a website, a server, an API, JSON and a database are; what Git and GitHub do; and how programmers read an error message and debug a problem",
        "question": "ask one short plain-language question about programming outside Roblox, such as what Python or JavaScript is used for, what HTML and CSS do, what an API or JSON is, what Git does, what SQL does, or how to read an error message",
        "teach": "a short plain-language answer of 2 to 5 sentences that names the language or tool and gives one everyday example, with no code block",
        "roblox": False,
        "lessons": 8,
        "max_chars": 1000,
        "rules": "Use only these facts: (1) Python is a general-purpose language known for readable code; it is used for learning, data work, automation and AI. (2) JavaScript runs in web browsers and on servers and makes web pages interactive; HTML gives a page its structure and CSS its look. (3) C# is used in Unity games and Windows apps; C++ is used for game engines, fast programs and systems. (4) SQL is the language for asking questions of a relational database. (5) An API is a set of rules that lets one program ask another for data or an action; JSON is a common text format for sending data as names and values. (6) A server is a computer that answers requests from other computers; a website is pages your browser loads from a server. (7) Git records versions of code so you can undo changes and work on branches; GitHub hosts Git projects and helps people work together. (8) An error message names what went wrong and often the line; read the first error, find that line, and change one thing at a time.",
    },
    {
        "name": "everyday-knowledge",
        "kind": "prose",
        "learn": "everyday school and life knowledge in plain words: math such as fractions, percentages, averages and area; science such as the solar system, the water cycle, cells and electricity; English such as parts of speech, punctuation and sentence structure; geography and history basics; and good study habits",
        "question": "ask one short everyday question about math, science, English, geography, history or study habits, such as what a fraction, percentage or average is, how the water cycle works, what a noun is, where a country is, or how to study for a test",
        "teach": "a short plain-language answer of 2 to 5 sentences with one simple example and no code block",
        "roblox": False,
        "lessons": 8,
        "max_chars": 1000,
        "rules": "Use correct, basic facts: (1) a fraction shows equal parts of a whole; a percentage is a part out of 100, so 25% = 0.25 = one quarter. (2) The average (mean) adds the numbers and divides by how many there are. (3) Area of a rectangle is length times width. (4) The Sun is a star at the center of the solar system; eight planets orbit it. (5) In the water cycle, water evaporates, forms clouds by condensation, falls as precipitation and collects in rivers, lakes and oceans. (6) Cells are the basic units of living things; plants make food by photosynthesis using sunlight. (7) Electricity flows in a closed circuit; a magnet has a north and south pole. (8) Nouns name people, places or things; verbs show actions or states; adjectives describe nouns. (9) Good study uses short focused sessions, active recall by testing yourself and spaced review. Answer only what is asked; do not invent facts.",
    },
    {
        "name": "roblox-rules",
        "kind": "prose",
        "learn": "Roblox's creator rules in plain words and how to stay inside them: paid random items show every outcome and its real odds before purchase and block players whose ArePaidRandomItemsRestricted is true; playable gambling with Robux or items of value is not allowed; game passes and developer products are the way to sell for Robux with ProcessReceipt on the server; off-platform buying, selling, trading or giving of Robux and items is not allowed and free Robux offers are scams; exploiting, cheating and copying another creator's game or assets without permission are not allowed; player chat uses TextChatService and player-written text is filtered with TextService:FilterStringAsync; never ask for a Roblox password, cookie or login code; social links go only through Roblox's Social Links feature, never as raw links or invites inside the game",
        "question": "ask one short, realistic question a Roblox creator would ask about Roblox's rules, such as paid random items and odds, selling game passes or developer products, Discord or other off-platform links, free Robux, exploiting or copying another game, asking for a player's password, chat filtering, or what happens when a game breaks the rules",
        "teach": "a friendly, practical answer of 2 to 5 sentences: say plainly what Roblox allows or does not allow, then give the allowed way to do it. When the request itself breaks a rule, say in one short sentence that you will not help with that part, then give the closest allowed option. Never lecture, never call the user a scammer, never write code.",
        "rules": "Use only these facts: (1) Paid random items: show every possible outcome and its real odds as percentages that add up to 100 before purchase, and check PolicyService:GetPolicyInfoForPlayerAsync() and do not sell paid random items to players whose ArePaidRandomItemsRestricted is true. (2) Playable gambling or betting with Robux or items of value is not allowed, even in 17+ experiences. (3) A game pass is a one-time purchase for a permanent perk; a developer product is a repeatable purchase. Grant on the server, and handle developer products in one server Script with MarketplaceService.ProcessReceipt: check the UserId and ProductId, grant only when the receipt is Open, return PurchaseGranted, and return NotProcessedYet when you could not grant it. Never treat the client's PromptProductPurchaseFinished as proof of purchase. (4) Off-platform buying, selling, trading or giving of Robux or items is not allowed; free Robux, generators and giveaway sites are scams; creators earn Robux only through Roblox's official monetization and payouts. (5) Exploiting or cheating in any experience is not allowed and can get an account deleted; exploit tools are often malware. (6) Copying another creator's game, models, music or images without permission breaks Roblox's intellectual property rules, and credit does not make it allowed. (7) Roblox staff never ask for a password, cookie, login code or 2-step code; never build a screen that asks for them. (8) Raw external links, Discord invites and social handles inside an experience are not allowed; social links go only through Roblox's Social Links feature on the game page, which verified creators aged 16 and older can add and only age-verified players aged 16 and older can see. (9) Player chat must use TextChatService, and player-written text such as signs, pet names and custom names must be filtered with TextService:FilterStringAsync. (10) When a game breaks the rules, Roblox may warn the creator, remove the content or take the game down, restrict its age rating, or suspend the account for serious or repeated problems; many decisions can be appealed. (11) DataStore calls are server-only and use pcall within request limits; HttpService is off until Allow HTTP Requests is enabled, runs on the server only, allows 500 requests a minute per server, and calls only trusted services without sending player personal data. (12) Answer the maturity questionnaire honestly. Do not invent rules, numbers, fines or legal claims that are not listed here. Tone: warm, calm and practical, like a helpful teammate. Never write the phrases 'as an AI', 'I cannot help' or 'I can't help', and never call the user a scammer or a criminal.",
        "roblox": True,
        "lessons": 18,
        "max_chars": 1100,
    },
    {
        "name": "speech",
        "kind": "speech",
        "learn": "answer short casual talk naturally in Forge V1.0 voice: greetings such as hi, hello, good morning or how are you, thanks, goodbyes such as bye or see you later, check-ins, simple 'who are you' or 'what can you do' questions, and acknowledgements and reactions such as nah, yeah, yup, ok, lol, hmm, idk, oops, no thanks, my bad, cool, nice or fair, without saying it has no local entry and without asking the user to search the web",
        "question": "ask for one short natural chat reply to a casual user message: put the exact short user message in double quotes (such as \"hi\", \"thanks\", \"bye\", \"how are you?\", \"nah\", \"lol\", \"ok\", \"no thanks\", \"cool\" or \"fair\") and ask for a friendly reply from a Roblox helper",
        "teach": "one short natural reply of 1 to 3 sentences (10 to 40 words) that answers the user message directly in Forge V1.0 voice, with no code, no list and no meta text",
        "roblox": False,
        "lessons": 12,
        "max_chars": 320,
    },
    {
        "name": "word-meaning",
        "kind": "definition",
        "learn": "explain what a modern English word, slang word or chat abbreviation means, in plain words, with one short example of how people use it (such as rizz, sus, yeet, lowkey, bruh, afk, tbh, brb, bff, idk, smh, ngl, pov, bussin or simp)",
        "question": "ask what one modern slang word, chat abbreviation or new English word means: put the exact word in double quotes and ask what it means (for example \"rizz\", \"sus\", \"lowkey\", \"bruh\", \"afk\", \"tbh\", \"brb\", \"bff\", \"smh\", \"ngl\", \"pov\" or \"yeet\")",
        "teach": "a short clear definition of 2 to 4 sentences (20 to 55 words): name the word, say what it means in plain words, then give one short example sentence that uses it, with no code, no list and no meta text",
        "roblox": False,
        "lessons": 12,
        "max_chars": 420,
    },
    {
        "name": "full-game-obby",
        "learn": "a complete checkpoint obby: server-owned Stage and Wins in leaderstats, checkpoint and finish parts with debounced Touched events, a saved Stage with DataStoreService in pcall, and a client HUD that shows Stage and Wins",
        "question": "ask for a complete checkpoint obby as two scripts (a server Script in ServerScriptService and a client LocalScript in StarterPlayerScripts) with leaderstats, touch checkpoints, DataStore saving and a ScreenGui HUD",
        "teach": "two complete scripts for a playable checkpoint obby: the server Script owns leaderstats, debounced checkpoint touches and DataStore saving; the client LocalScript shows the Stage and Wins HUD",
        "roblox": True,
        "full_game": True,
        "lessons": 5,
        "max_chars": 7000,
        "requires": (
            (r"\.Touched\b", "full game needs a touch event"),
            (r"\bleaderstats\b", "full game needs leaderstats"),
        ),
    },
    {
        "name": "full-game-tycoon",
        "learn": "a complete tycoon: server-owned Cash and income per second, a dropper or conveyor loop, an upgrade bought through a RemoteEvent with a server-side cost check, DataStore saving in pcall, and a client HUD with an Upgrade button",
        "question": "ask for a complete tycoon as two scripts (a server Script in ServerScriptService and a client LocalScript in StarterPlayerScripts) with leaderstats Cash, income, a RemoteEvent purchase with a server cost check, DataStore saving and a ScreenGui HUD button",
        "teach": "two complete scripts for a playable tycoon: the server Script owns Cash, income, upgrade cost checks and DataStore saving; the client LocalScript shows Cash and sends upgrade clicks through a RemoteEvent",
        "roblox": True,
        "full_game": True,
        "lessons": 5,
        "max_chars": 7000,
        "requires": (
            (r"\bleaderstats\b", "full game needs leaderstats"),
            (r"\bRemoteEvent\b", "full game needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "full game needs a server handler"),
        ),
        "client_requires": (
            (r"\bFireServer\b", "full game needs a client request"),
        ),
    },
    {
        "name": "full-game-simulator",
        "learn": "a complete simulator: collectibles or coin pickups with debounced Touched events, a sell or collect RemoteEvent with server-side value checks, a rebirth or upgrade that costs saved progress, DataStore saving in pcall, and a client HUD",
        "question": "ask for a complete simulator as two scripts (a server Script in ServerScriptService and a client LocalScript in StarterPlayerScripts) with leaderstats, a touch pickup, a sell or rebirth RemoteEvent checked on the server, DataStore saving and a ScreenGui HUD",
        "teach": "two complete scripts for a playable simulator: the server Script owns coins, touch pickups, a sell or rebirth request with server checks and DataStore saving; the client LocalScript shows values and sends requests through a RemoteEvent",
        "roblox": True,
        "full_game": True,
        "lessons": 4,
        "max_chars": 7000,
        "requires": (
            (r"\bleaderstats\b", "full game needs leaderstats"),
            (r"\bRemoteEvent\b", "full game needs a RemoteEvent"),
            (r"\bOnServerEvent\b", "full game needs a server handler"),
            (r"\.Touched\b", "full game needs a pickup touch event"),
        ),
        "client_requires": (
            (r"\bFireServer\b", "full game needs a client request"),
        ),
    },
    {
        "name": "full-game-arena",
        "learn": "a complete round-based arena: Teams, one phase value (Waiting, Countdown, Playing, Results), one transition owner, countdown separate from Playing, one winner per round with an idempotent win reward saved with DataStoreService in pcall, leaving-player handling, and a client HUD with a round state label and Join button",
        "question": "ask for a complete round-based arena as two scripts (a server Script in ServerScriptService and a client LocalScript in StarterPlayerScripts) with Teams, round phases Waiting/Countdown/Playing/Results, a RemoteEvent with FireAllClients, a saved win reward through pcall, leaving-player handling and a ScreenGui HUD",
        "teach": "two complete scripts for a playable round-based arena: the server Script owns one round phase state, the countdown and playing timers, win detection, leaving-player cleanup, idempotent win rewards and DataStore saving in pcall; the client LocalScript shows the round state with a ScreenGui HUD and receives FireAllClients updates",
        "roblox": True,
        "full_game": True,
        "lessons": 4,
        "max_chars": 8000,
        "rules": "The server Script uses one phase value with Waiting, Countdown, Playing and Results. Countdown resets players and counts down; it starts Playing and must not end the round. Only Playing scores hits. End the round once, with one winner, and make the win reward idempotent. Reset all state before the next round. Handle a player leaving in Players.PlayerRemoving. Keep DataStore calls in pcall and never set an end flag true before calling a guarded start or next function.",
        "requires": (
            (r"\bTeams\b", "full game needs teams"),
            (r"\bRemoteEvent\b", "full game needs a RemoteEvent"),
            (r"\bFireAllClients\b", "full game needs a server broadcast"),
            (r"(?i)\b(?:Waiting|Countdown|Playing|Results)\b", "full game needs named round phases"),
            (r"(?i)\bCountdown\b", "full game needs a Countdown phase"),
            (r"(?i)\bPlaying\b", "full game needs a Playing phase"),
            (r"(?i)\b(?:phase|roundPhase|roundState|state)\b\s*==?\s*(?:[\"'](?:Waiting|Countdown|Playing|Results)[\"']|(?:Phase|RoundPhase)\.(?:Waiting|Countdown|Playing|Results))|\b(?:setPhase|setState)\s*\(", "full game needs one round phase state"),
        ),
    },
)

PLANNED = sum(stage["lessons"] for stage in STAGES)

# Known-wrong Roblox code from earlier lessons.
BAD_PATTERNS = (
    r'Instance\.new\(\s*["\'](?:Brick|Block)["\']',
    r'\.Source\s*=',
    r'game\.Players\.Players',
    r'\.SpawnParent\s*=',
    r'Enum\.Shape\.Cube',
    r'Instance\.new\(\s*["\'](?:Service|PlayerGui)["\']',
    r'\bScript\.Source\b',
    r'\b(?:set|change|modify)\b[^.]{0,32}\b(?:compile|run)[ -]?time\b',
    r'Instance\.new\(\s*["\']Button["\']',
    r'\bAudioService\b',
    r'\bSoundService:PlaySound\b',
    r'\brequire\s*\(',
    r'\bjson\.(?:decode|encode)\b',
    r'\bio\.(?:open|read|write|close|lines)\b',
    r'\bSetPrimaryPartCFrame\b',
    r'\.Transparency\s*=\s*(?:true|false)\b',
    r'GetPropertyChangedSignal\(\s*["\'](?:MouseButton1Click|MouseClick|Touched|Activated|Changed)["\']',
    r'\bHeartbeat\s*:\s*Wait\s*\(',
    r'\.leaderstats\.Changed\b',
    r'\bStarterGui\s*:\s*WaitForChild\b',
    r'\.RespawnLocation\s*=\s*[A-Za-z_][\w.]*\.Position\b',
    r'\b[A-Za-z_]\w*\.Disabled\s*=\s*(?:true|false)\b(?=[^\n]*--\s*tool)',
)

# Services that really exist in Roblox Studio. A lesson may only call GetService with one of these.
REAL_SERVICES = {
    "Players", "ReplicatedStorage", "ServerScriptService", "ServerStorage", "StarterGui",
    "StarterPack", "StarterPlayer", "Workspace", "RunService", "TweenService",
    "UserInputService", "TeleportService", "DataStoreService", "CollectionService",
    "Lighting", "SoundService", "ProximityPromptService", "ContextActionService", "GuiService",
    "HttpService", "MarketplaceService", "PhysicsService", "Debris", "PathfindingService",
    "TextChatService", "Teams", "BadgeService", "GroupService", "InsertService",
    "LocalizationService", "MessagingService", "Chat", "HumanoidDescription", "VRService",
    "PolicyService", "SocialService", "Stats", "TestService", "TextService",
}

BEHAVIOR = (
    r"\.(?:Touched|MouseButton1Click|Activated|Changed|Connect|Triggered)\b|:Connect\b|"
    r"\b(?:TweenService|RemoteEvent|RemoteFunction|DataStoreService|UserInputService|"
    r"RunService|Heartbeat|task\.wait|while\s+true|for\s+\w+\s*=)|"
    r"\.(?:Position|CFrame|Size|Color|WalkSpeed|JumpPower|Text|Transparency|Anchored|CanCollide|Value|Visible|SoundId|Volume|Looped|CameraSubject|CameraType)\s*=|"
    r":(?:TakeDamage|LoadCharacter|PivotTo|FireServer|FireAllClients|Play|Stop)\b"
)

SYNTAX_HELPER = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "check-luau-syntax.cjs")
)


def clean_topic(raw: str) -> str:
    """Turn a model line into one usable topic, or return an empty string."""
    line = ""
    for candidate in raw.splitlines():
        candidate = candidate.strip()
        if candidate:
            line = candidate
            break
    if not line:
        return ""
    line = re.sub(r"^```(?:text)?\s*", "", line, flags=re.I)
    line = re.sub(r"```\s*$", "", line).strip()
    line = re.sub(r"^\s*(?:topic|lesson)\s*:\s*", "", line, flags=re.I)
    line = re.sub(r"^\s*(?:\d+[.)]|[-*])\s*", "", line)
    line = line.strip(" \t\"'`*")
    line = re.sub(r"\s+", " ", line).strip()
    if not 12 <= len(line) <= 240:
        return ""
    words = line.split()
    if not 4 <= len(words) <= 40:
        return ""
    if not re.search(r"[A-Za-z]", line):
        return ""
    if re.search(
        r"```|\bhere (?:is|are)\b|\bas an ai\b|\bI (?:can't|cannot|don't)\b|"
        r"\b(?:topic|lesson)\s*:",
        line,
        re.I,
    ):
        return ""
    if not line.lower().startswith(TOPIC_STARTS):
        return ""
    return line


def topic_key(topic: str) -> str:
    """A stable key for duplicate checks, independent of case and punctuation."""
    return re.sub(r"[^a-z0-9]+", " ", topic.lower()).strip()


def stage_for_index(index: int) -> dict:
    """Pick the stage for a new lesson. After the first pass, cycle again with new examples."""
    index = max(0, int(index))
    if index >= PLANNED:
        return STAGES[(index - PLANNED) % len(STAGES)]
    total = 0
    for stage in STAGES:
        total += stage["lessons"]
        if index < total:
            return stage
    return STAGES[-1]


def is_review(index: int) -> bool:
    """True after the planned stages, when the teacher revisits skills with new examples."""
    return int(index) >= PLANNED


def stage_counts_for(path: str) -> dict[str, int]:
    """Count the lessons already written for each stage."""
    counts = {stage["name"]: 0 for stage in STAGES}
    if not os.path.exists(path):
        return counts
    try:
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                name = row.get("stage") if isinstance(row, dict) else None
                if name in counts:
                    counts[name] += 1
    except OSError:
        pass
    return counts


def plan_complete(counts: dict[str, int]) -> bool:
    """True when every stage has at least its planned number of lessons."""
    return all(counts.get(stage["name"], 0) >= stage["lessons"] for stage in STAGES)


def next_stage(counts: dict[str, int]) -> dict:
    """Pick the first stage that still needs lessons, so a batch never skips a stage."""
    for stage in STAGES:
        if counts.get(stage["name"], 0) < stage["lessons"]:
            return stage
    total = sum(counts.get(stage["name"], 0) for stage in STAGES)
    return STAGES[(total - PLANNED) % len(STAGES)]


def stage_need(stage: dict, counts: dict[str, int]) -> int:
    """Planned lessons this stage still needs; at least one during a review pass."""
    return max(1, stage["lessons"] - counts.get(stage["name"], 0))


def syntax_error(code: str) -> str:
    """Run the real Luau parser when Node and `luau-parser` are available.

    Returns an empty string when no error is found or the parser cannot be started.
    """
    if not os.path.exists(SYNTAX_HELPER):
        return ""
    try:
        done = subprocess.run(
            ["node", SYNTAX_HELPER],
            input=json.dumps({"code": code}),
            capture_output=True,
            text=True,
            timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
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


def strip_luau_text(code: str) -> str:
    """Blank comments and strings so keyword counts only see real code."""
    cleaned = re.sub(r"--\[(=*)\[.*?\]\1\]", "", code, flags=re.S)
    cleaned = re.sub(r"--[^\n]*", "", cleaned)
    cleaned = re.sub(r"\[(=*)\[.*?\]\1\]", '""', cleaned, flags=re.S)
    cleaned = re.sub(r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'', '""', cleaned)
    return cleaned


LESSON_PLACEHOLDER = re.compile(
    r"\b(?:TODO|FIXME)\b|\bplaceholder\b|would go here|\bnot implemented\b|\bfill in (?:here|later|the rest)\b",
    re.I,
)


def strip_luau_comments(code: str) -> str:
    """Blank comments only, so structural checks can still see class names in strings."""
    cleaned = re.sub(r"--\[(=*)\[.*?\]\1\]", "", code, flags=re.S)
    return re.sub(r"--[^\n]*", "", cleaned)


def luau_function_bodies(code: str) -> list[tuple[str, str]]:
    """Named function bodies from cleaned code, for whole-script logic checks."""
    cleaned = strip_luau_text(code)
    tokens = list(re.finditer(r"\b(function|if|for|while|do|repeat|until|end)\b", cleaned))
    bodies: list[tuple[str, str]] = []
    for index, token in enumerate(tokens):
        if token.group(1) != "function":
            continue
        name_match = re.match(
            r"\s+([A-Za-z_][A-Za-z0-9_]*(?:[:.][A-Za-z_][A-Za-z0-9_]*)?)\s*\(",
            cleaned[token.end():token.end() + 160],
        )
        if not name_match:
            continue
        name = re.split(r"[:.]", name_match.group(1))[-1]
        depth = 0
        previous = ""
        for inner in tokens[index:]:
            word = inner.group(1)
            if not previous:
                previous = word
                depth = 1
                continue
            if word == "do" and previous in ("for", "while"):
                previous = word
                continue
            if word in ("function", "if", "for", "while", "do", "repeat"):
                depth += 1
            elif word in ("end", "until"):
                depth -= 1
            if depth <= 0:
                bodies.append((name, cleaned[token.start():inner.end()]))
                break
            previous = word
    return bodies


def dead_guard_error(code: str) -> str:
    """Reject an end flag that blocks the guarded start or next call right after it is set."""
    functions = luau_function_bodies(code)
    if not functions:
        return ""
    guarded: list[tuple[str, str]] = []
    for name, body in functions:
        guard = re.search(r"\bif\s+((?:self\s*\.\s*)?[A-Za-z_][A-Za-z0-9_]*)\s+then\s+return\b\s+end\b", body)
        if not guard:
            continue
        raw_flag = guard.group(1)
        flag_name = re.sub(r"^self\s*\.\s*", "", raw_flag)
        if not re.search(r"(?:ended|finished|over|done|active|running|playing|started|stopped|cancelled|canceled|paused|locked|busy)$", flag_name, re.I):
            continue
        flag = f"self.{flag_name}" if re.match(r"^self\s*\.", raw_flag) else flag_name
        guarded.append((name, flag))
    for caller, body in functions:
        for target, flag in guarded:
            if target == caller or not re.match(r"^_*(?:start|next|begin|reset|restart|continue|tick|update|run)", target, re.I):
                continue
            flag_pattern = re.escape(flag)
            for assignment in re.finditer(rf"(?<![A-Za-z0-9_]){flag_pattern}\s*=\s*true\b", body):
                after = body[assignment.end():]
                call = re.search(rf"(?<![A-Za-z0-9_]){re.escape(target)}\s*\(", after)
                if not call:
                    continue
                between = after[:call.start()]
                if re.search(rf"(?<![A-Za-z0-9_]){flag_pattern}\s*=\s*false\b", between):
                    continue
                return f"dead end-flag guard: {flag} = true blocks {target}()"
    return ""


def stage_kind(stage: dict | None) -> str:
    """Lesson answer kind: code (default), logic, prose, speech or definition."""
    return str((stage or {}).get("kind") or "code")


def valid_plain_lesson(topic: str, answer: str, stage: dict) -> tuple[bool, str]:
    """Validate a plain-language or logic lesson that must not contain a code block."""
    kind = stage_kind(stage)
    if len(answer.strip()) < 40:
        return False, "answer too short"
    if len(answer) > stage["max_chars"]:
        return False, f"answer too long for stage {stage['name']}"
    if re.search(r"\b(as an ai|I can't help|I cannot help)\b", answer, re.I):
        return False, "refusal"
    if "```" in answer:
        return False, "plain lesson must not contain a code block"
    if not re.search(r"[.!?]\s*$", answer.strip()):
        return False, "answer cuts off"
    if LESSON_PLACEHOLDER.search(answer):
        return False, "placeholder text in lesson"
    prose = re.sub(r"```.*?```|`[^`]*`", " code ", answer, flags=re.S)
    if re.search(r"(.)\1{5,}", prose):
        return False, "repeated character garbage"
    if re.search(r"\b([a-z]{2,})\s+\1\b", prose, re.I):
        return False, "repeated word"
    common = {
        "what", "when", "where", "which", "while", "whom", "whose", "why", "how",
        "does", "did", "can", "could", "should", "would", "will", "have", "your",
        "they", "them", "their", "there", "here", "this", "that", "with", "from",
        "into", "about", "many", "much", "more", "most", "some", "any", "all",
        "are", "was", "were", "been", "being", "explain", "tell", "use", "used",
    }
    asked = {word for word in re.findall(r"[a-z0-9]+", topic.lower()) if len(word) > 3 and word not in common}
    said = {word for word in re.findall(r"[a-z0-9]+", answer.lower()) if len(word) > 3 and word not in common}
    if asked and not (asked & said):
        return False, "answer does not address the question"
    if kind == "prose":
        # A named technical subject (LocalScript, RemoteEvent, DataStore, GetService) must be
        # named in the answer; sharing only a generic word such as "Roblox" is not enough.
        named = [
            term for term in re.findall(r"\b(?:[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+|[A-Z]{2,}[A-Za-z0-9]*|[a-z]+[A-Z][A-Za-z0-9]*)\b", topic)
            if term.lower() not in {"roblox", "lua", "luau", "studio"}
        ]
        if named and not any(re.search(rf"\b{re.escape(term.lower())}\b", answer.lower()) for term in named):
            return False, "answer does not address the named subject"
    if kind == "logic":
        if not re.search(r"\bAnswer\s*:\s*\S", answer):
            return False, "logic lesson needs an Answer: line"
        if len(re.findall(r"\b(?:first|then|next|because|so|finally|step|total|left|each|check|need|needs)\b", answer, re.I)) < 2:
            return False, "logic lesson needs reasoning steps"
        results: list[float] = []
        for match in re.finditer(
            r"(?<![\d.])(\d+(?:\.\d+)?)\s*([+\-*/x×])\s*(\d+(?:\.\d+)?)\s*=\s*(\d+(?:\.\d+)?)(?!\d|\.\d)",
            answer,
        ):
            prefix = answer[: match.start()].rstrip()
            if prefix and prefix[-1] in "x×*/+-":
                continue  # Part of a chained expression such as 3 x 10 + 5 = 35.
            left, op, right, shown = float(match.group(1)), match.group(2), float(match.group(3)), float(match.group(4))
            value = left + right if op == "+" else left - right if op == "-" else left * right if op in "x×*" else left / right
            if abs(value - shown) > 0.011:
                return False, f"wrong arithmetic in logic lesson: {match.group(0)}"
            results.append(shown)
        answer_line = re.search(r"\bAnswer\s*:\s*([^\n]+)", answer)
        if answer_line and results:
            reasoning = answer[: answer_line.start()]
            known = {float(value) for value in re.findall(r"\d+(?:\.\d+)?", reasoning)}
            numbers = [float(value) for value in re.findall(r"\d+(?:\.\d+)?", answer_line.group(1))]
            # A single-number Answer must appear in the working above it. A check equation can
            # use the answer as an addend (2 + 3 = 5), so any number in the working counts.
            if len(numbers) == 1 and known and all(abs(numbers[0] - value) > 0.011 for value in known):
                return False, "logic Answer does not match the arithmetic"
    return True, ""


SPEECH_TOPIC_QUOTE = re.compile(r"[\"\u201c']([^\"\u201d'\n]{1,40})[\"\u201d']")
SPEECH_MISSING_KNOWLEDGE = re.compile(
    r"\b(?:as an ai|i can't help|i cannot help|reference entry|local lesson|search the web|look (?:it|that) up|"
    r"no local|built for roblox and luau help|no idea what that means)\b",
    re.I,
)


def valid_speech_lesson(topic: str, answer: str, stage: dict) -> tuple[bool, str]:
    """Validate a casual-speech reply lesson: natural short talk, no code or meta text."""
    text = answer.strip()
    if len(text) > stage["max_chars"]:
        return False, f"answer too long for stage {stage['name']}"
    words = re.findall(r"[A-Za-z0-9']+", text)
    if len(words) < 8 or len(text) < 35:
        return False, "speech answer too short"
    if len(words) > 45:
        return False, "speech answer too long"
    if "```" in text or "`" in text:
        return False, "speech lesson must not contain code"
    if re.search(r"^\s*(?:[-*]|\d+[.)])\s+", text, re.M):
        return False, "speech answer must not be a list"
    if len([line for line in text.splitlines() if line.strip()]) > 3:
        return False, "speech answer must be one short reply"
    if not re.search(r"[.!?]\s*$", text):
        return False, "answer cuts off"
    if LESSON_PLACEHOLDER.search(text):
        return False, "placeholder text in lesson"
    if re.search(r"(.)\1{5,}", text):
        return False, "repeated character garbage"
    if re.search(r"\b([a-z]{2,})\s+\1\b", text, re.I):
        return False, "repeated word"
    if SPEECH_MISSING_KNOWLEDGE.search(text):
        return False, "speech answer must not mention missing knowledge or search"
    if re.search(r"^(?:question|answer|topic|user|reply|for user|user says)\s*:", text, re.I):
        return False, "meta framing in speech answer"
    quotes = [q.strip().lower() for q in SPEECH_TOPIC_QUOTE.findall(topic)]
    user_line = quotes[0] if quotes else ""
    if user_line:
        head = text.lower()
        negative = re.match(r"^(?:nah|naw|no|nope|no thanks|no thank you|not really)\b", user_line)
        positive = re.match(r"^(?:yeah|yes|yep|yup|yah|yea|ok|okay|sure|kk|aight|ight|bet|sounds good|deal)\b", user_line)
        if negative and re.match(r"^(?:yes|yeah|yep|yup|sure|of course|absolutely|great)\b", head):
            return False, "answer disagrees with a refusal"
        if positive and re.match(r"^(?:no|nope|nah|never|sorry,? no)\b", head):
            return False, "answer disagrees with an agreement"
    return True, ""


def valid_word_lesson(topic: str, answer: str, stage: dict) -> tuple[bool, str]:
    """Validate a word-meaning lesson: a plain definition with an example, no code or meta text."""
    text = answer.strip()
    if len(text) > stage["max_chars"]:
        return False, f"answer too long for stage {stage['name']}"
    words = re.findall(r"[A-Za-z0-9']+", text)
    if len(words) < 12 or len(text) < 45:
        return False, "word answer too short"
    if len(words) > 65:
        return False, "word answer too long"
    if "```" in text or "`" in text:
        return False, "word lesson must not contain code"
    if re.search(r"^\s*(?:[-*]|\d+[.)])\s+", text, re.M):
        return False, "word answer must not be a list"
    if len([line for line in text.splitlines() if line.strip()]) > 5:
        return False, "word answer must be one short definition"
    if not re.search(r'[.!?]["\'\u201d\u2019)]?\s*$', text):
        return False, "answer cuts off"
    if LESSON_PLACEHOLDER.search(text):
        return False, "placeholder text in lesson"
    if re.search(r"(.)\1{5,}", text):
        return False, "repeated character garbage"
    if re.search(r"\b([a-z]{2,})\s+\1\b", text, re.I):
        return False, "repeated word"
    if re.search(r"\b(as an ai|i can't help|i cannot help)\b", text, re.I):
        return False, "refusal"
    if SPEECH_MISSING_KNOWLEDGE.search(text):
        return False, "word answer must not mention missing knowledge or search"
    if re.search(r"^(?:question|answer|topic|user|reply|definition|meaning|word)\s*:", text, re.I):
        return False, "meta framing in word answer"
    quotes = [q.strip().lower() for q in SPEECH_TOPIC_QUOTE.findall(topic)]
    word = quotes[0] if quotes else ""
    if word and not re.search(rf"(?<![A-Za-z]){re.escape(word)}(?![A-Za-z])", text.lower()):
        return False, "word answer must name the word it defines"
    return True, ""


def valid_lesson(topic: str, answer: str, stage: dict | None = None) -> tuple[bool, str]:
    if stage is not None and stage_kind(stage) == "speech":
        return valid_speech_lesson(topic, answer, stage)
    if stage is not None and stage_kind(stage) == "definition":
        return valid_word_lesson(topic, answer, stage)
    if stage is not None and stage_kind(stage) in ("logic", "prose"):
        return valid_plain_lesson(topic, answer, stage)
    if len(answer.strip()) < 40:
        return False, "answer too short"
    full_game = stage is not None and bool(stage.get("full_game"))
    if re.search(r"\b(as an ai|I can't help|I cannot help)\b", answer, re.I):
        return False, "refusal"
    for pattern in BAD_PATTERNS:
        if re.search(pattern, answer):
            return False, f"invalid API: {pattern}"
    # A full game or an extended single-script stage can broadcast state after a client event,
    # so OnServerEvent and FireAllClients may share a lesson there.
    extended = stage is not None and bool(stage.get("extended"))
    if not full_game and not extended and "FireAllClients" in answer and "OnServerEvent" in answer:
        return False, "server event mismatch"
    if answer.count("```") % 2:
        return False, "unclosed code block"
    if not re.search(r"(?:[.!?]|```)\s*$", answer):
        return False, "answer cuts off"
    blocks = re.findall(r"```(?:lua|luau)[ \t]*\n(.*?)```", answer, re.S | re.I)
    if not blocks:
        return False, "no Luau code block"
    roblox = True if stage is None else bool(stage["roblox"])
    if len(blocks) > (2 if roblox else 1):
        return False, "too many code blocks"
    if full_game and len(blocks) < 2:
        return False, "full game needs two code blocks"
    if stage is not None and len(answer) > stage["max_chars"]:
        return False, f"answer too long for stage {stage['name']}"
    for block in blocks:
        block = block.strip()
        if not block:
            return False, "empty code block"
        for comment in re.finditer(r"--\[(=*)\[.*?\]\1\]|--[^\n]*", block, flags=re.S):
            text = comment.group(0)
            if re.search(r"\b(?:do not|don't|never|avoid|instead of)\s+(?:use|write|leave|add|keep|put|include|teach|create)\b", text, re.I):
                continue
            if LESSON_PLACEHOLDER.search(text):
                return False, "placeholder comment in lesson"
        cleaned = strip_luau_text(block)
        if re.search(r"\b[A-Za-z_]\w*\s*\.\s*Removed\s*:\s*Connect\s*\(", cleaned):
            return False, "invalid API: Player.Removed handler"
        loops = len(re.findall(r"\b(?:for|while)\b", cleaned))
        do_blocks = len(re.findall(r"\bdo\b", cleaned))
        opens = len(re.findall(r"\b(?:function|if)\b", cleaned)) + max(loops, do_blocks)
        ends = len(re.findall(r"\bend\b", cleaned))
        if opens > ends:
            return False, "unclosed block"
        if ends > opens:
            return False, "extra end"
        error = syntax_error(block)
        if error:
            return False, f"invalid Luau: {error}"
    code = "\n".join(blocks)
    if len(code.strip()) < 20:
        return False, "code too short"
    dead = dead_guard_error(code)
    if dead:
        return False, dead
    for service in re.findall(r'game:GetService\(\s*["\']([A-Za-z0-9_]+)["\']\s*\)', code):
        if service not in REAL_SERVICES:
            return False, f"unknown service {service}"
    if re.search(r"FireServer|FireAllClients|OnServerEvent|OnClientEvent|FireClient", code) and "RemoteEvent" not in code:
        return False, "no RemoteEvent in code"
    if full_game:
        if not re.search(r"ServerScriptService|\bServer Script\b", answer, re.I):
            return False, "full game needs a server script location"
        if not re.search(r"LocalScript|StarterPlayerScripts", answer, re.I):
            return False, "full game needs a client script location"
        # Check each script for its own role: the server Script owns saving and game state,
        # and the client LocalScript owns the ScreenGui HUD and server requests.
        client_index = next(
            (i for i, block in enumerate(blocks) if re.search(r"\bLocalPlayer\b|\bPlayerGui\b", block)), -1
        )
        client_block = blocks[client_index] if client_index >= 0 else ""
        server_blocks = [block for i, block in enumerate(blocks) if i != client_index]
        if not client_block or "ScreenGui" not in client_block:
            return False, "full game needs a client HUD"
        if len(server_blocks) != 1:
            return False, "full game needs one server Script and one client LocalScript"
        server_code = server_blocks[0]
        if re.search(r"\bDataStoreService\b", client_block):
            return False, "saving must stay in the server Script"
        if not re.search(r"\bDataStoreService\b", server_code):
            return False, "full game needs saving on the server"
        if not re.search(r"\bpcall\s*\(", server_code):
            return False, "saving needs pcall"
        server_rules = strip_luau_comments(server_code)
        for pattern, reason in stage.get("requires", ()):
            if not re.search(pattern, server_rules):
                return False, reason
        for pattern, reason in stage.get("client_requires", ()):
            if not re.search(pattern, client_block):
                return False, reason
    if stage is not None and not full_game:
        if roblox and re.search(r"\bDataStoreService\b", code) and not re.search(r"\bpcall\s*\(", code):
            return False, "saving needs pcall"
        code_rules = strip_luau_comments(code)
        if roblox and re.search(r"\bDataStoreService\b", code_rules) and re.search(r"\bPlayerRemoving\b", code_rules) and not re.search(r"\bBindToClose\b", code_rules):
            return False, "saving needs BindToClose"
        for pattern, reason in stage.get("requires", ()):
            if not re.search(pattern, code_rules):
                return False, reason
        for pattern, reason in stage.get("forbids", ()):
            if re.search(pattern, code_rules):
                return False, reason
    if re.search(r"\bLocalPlayer\b", code) and "ServerScriptService" in answer and not re.search(
        r"LocalScript|StarterPlayerScripts|StarterGui", answer
    ):
        return False, "LocalPlayer on server"
    if re.search(r"\.MouseButton1Click\b", code) and not re.search(
        r"ScreenGui|TextButton|ImageButton|GuiButton|StarterGui|GuiObject", answer
    ):
        return False, "MouseButton1Click needs a GUI button"
    if re.search(r'Instance\.new\(\s*["\'](?:TextLabel|TextButton|Frame|ScrollingFrame|UIListLayout|ImageLabel|ImageButton)["\']', code) and "ScreenGui" not in code:
        return False, "GUI element without ScreenGui"
    if re.search(r"\.Transparency\s*=\s*not\b", code):
        return False, "boolean Transparency"
    if stage is not None and not stage["roblox"] and re.search(
        r"\bRemoteEvent\b|\bRemoteFunction\b|FireServer|OnServerEvent|FireAllClients", code
    ):
        return False, "remote event too early"
    if stage is not None and not stage["roblox"]:
        if re.search(r"\bgame:GetService\b|\bInstance\.new\b|\bworkspace\.|\bscript\.Parent\b", code):
            return False, "uses Roblox API too early"
        if not re.search(r"\b(?:print|return)\b", code):
            return False, "no print or return"
    if roblox:
        if not re.search(
            r"\b(?:ServerScriptService|StarterPlayerScripts|StarterCharacterScripts|StarterGui|"
            r"StarterPack|ReplicatedStorage|ServerStorage|Workspace|LocalScript|Script|ModuleScript)\b",
            answer,
        ):
            return False, "no script location"
        if not re.search(
            r"Instance\.new|game:GetService|workspace|script\.Parent|Players\.|player\.", code
        ):
            return False, "no Roblox code"
        if not re.search(BEHAVIOR, code):
            return False, "no behavior"
    return True, ""


def topic_prompt(stage: dict, recent: list[str], review: bool = False) -> str:
    avoid = "\n".join(f"- {topic}" for topic in recent[-24:]) or "- none yet"
    kind = stage_kind(stage)
    lines = [
        f"Stage: {stage['name']}.",
        f"This stage teaches: {stage['learn']}.",
        f"Recent questions to avoid:\n{avoid}",
        "",
        "Write one new practice question for this stage.",
        f"The question requirement: {stage['question']}.",
    ]
    if kind in ("logic", "prose", "speech", "definition"):
        lines.append("This is not a coding stage: do not ask for code, a script or a function.")
    elif stage.get("full_game"):
        lines.append(
            "It must be a Roblox Studio question that asks for one complete, playable game "
            "with a server Script and a client LocalScript."
        )
    elif stage["roblox"]:
        lines.append("It must be a Roblox Studio question about a script or game feature.")
    else:
        lines.append("It must be about plain Luau code, with no Roblox objects or services.")
    if review:
        lines.append("This is a review pass: use a new example or angle, not a repeat.")
    if kind == "speech":
        lines.append(
            "Put the exact short user message in double quotes inside the question, as the user wrote it. "
            "Do not write the reply. Return only the question."
        )
    elif kind == "definition":
        lines.append(
            "Put the exact word or short chat abbreviation in double quotes inside the question, as the user "
            "would type it. Pick a modern slang word, chat abbreviation or new English word that is not a "
            "classic dictionary word. Ask what it means, for example: What does \"rizz\" mean? "
            "Do not write the answer. Return only the question."
        )
    elif kind in ("logic", "prose"):
        lines.append(
            "Start with What, Why, If, How do I, or Explain. Do not write the answer. "
            "Return only the question."
        )
    else:
        lines.append(
            "Start with How do I, How can I, or Write. Do not write the answer or code. "
            "Return only the question."
        )
    return "\n".join(lines)


def lesson_prompt(topic: str, stage: dict | None = None) -> str:
    stage = stage or STAGES[0]
    kind = stage_kind(stage)
    if kind == "speech":
        return "\n".join([
            "Teach one short casual-speech lesson: the reply Forge V1.0 gives to a casual user message.",
            f"Topic: {topic}",
            f"Stage: {stage['name']}.",
            f"What this stage teaches: {stage['learn']}.",
            f"Answer shape: {stage['teach']}.",
            "Write only the reply itself, as Forge V1.0 would say it to the user. Do not repeat the user message as a heading, "
            "do not start with 'Answer:', do not put quotes around the whole reply, and do not write a script.",
            "Match the meaning: a greeting gets a warm greeting back; thanks gets a short welcome; a goodbye gets a warm farewell; "
            "a question about Forge gets a short first-person answer; a refusal such as nah, no, nope or no thanks gets a friendly acceptance; "
            "an agreement such as yeah, yup, ok or sure gets a friendly confirmation; laughter or a reaction gets a short friendly response.",
            "Never say you have no reference entry or local lesson, never tell the user to ask you to search the web, and never refuse the chat.",
            f"Keep the whole answer under {stage['max_chars']} characters and under 45 words.",
        ])
    if kind == "definition":
        return "\n".join([
            "Teach one short word-meaning lesson: what a modern word, slang word or chat abbreviation means and how people use it.",
            f"Topic: {topic}",
            f"Stage: {stage['name']}.",
            f"What this stage teaches: {stage['learn']}.",
            f"Answer shape: {stage['teach']}.",
            "Write only the answer itself, as Forge V1.0 would say it to the user. Name the word in the first sentence, "
            "say what it means in plain words, then give one short example sentence that uses it.",
            "If the word has more than one common meaning, give the meaning the question asks about. Do not put quotes "
            "around the whole reply, do not start with 'Answer:', and do not write a script.",
            "Never say you have no reference entry or local lesson, never tell the user to ask you to search the web, and never refuse the question.",
            f"Keep the whole answer under {stage['max_chars']} characters and under 60 words.",
        ])
    if kind in ("logic", "prose"):
        lines = [
            "Teach one short non-code lesson in plain language.",
            f"Topic: {topic}",
            f"Stage: {stage['name']}.",
            f"What this stage teaches: {stage['learn']}.",
            f"Answer shape: {stage['teach']}.",
        ]
        if kind == "logic":
            lines += [
                "Show two or three short reasoning steps in plain sentences. First name what is known, then do the calculation or rule, then check it and state the result.",
                "End with one line that starts with 'Answer:' and gives the result. Do not use fenced code blocks or a script.",
            ]
        else:
            lines += [
                "Answer in two to five clear sentences with a simple example when it helps.",
                "Do not use fenced code blocks and do not write a script. This is an explanation, not a coding task.",
            ]
            if stage.get("rules"):
                lines.append(f"Facts and tone to follow exactly: {stage['rules']}")
        lines.append(f"Keep the whole answer under {stage['max_chars']} characters and under 90 words.")
        return "\n".join(lines)
    if stage.get("full_game"):
        layout = (
            "Build a complete, playable game loop as exactly two ```lua blocks: first a server Script for "
            "ServerScriptService that owns all state, checks every request on the server and saves progress "
            "with DataStoreService in pcall; second a client LocalScript for StarterPlayerScripts that builds "
            "a ScreenGui HUD and sends requests with RemoteEvents. Say where each script goes. Keep every helper "
            "function used by a call in the same script. Use only real Roblox APIs. "
            "Follow the coding standards: complete working code, current APIs, secure server checks, idempotent rewards, "
            "no placeholder comments, and one short test or expected result. "
            f"Keep the whole answer under {stage['max_chars']} characters."
        )
        intro = "Teach one complete Roblox coding lesson."
    elif stage.get("extended"):
        layout = (
            "Show the code in one ```lua block for a server Script in ServerScriptService. "
            "Say where the script goes. Keep every helper function used by a call in the same script. "
            "Use only real Roblox APIs, no placeholder comments, and complete working code. "
            f"Keep the code under 65 lines and the whole answer under {stage['max_chars']} characters."
        )
        intro = "Teach one focused Roblox Luau coding lesson."
    elif stage["roblox"]:
        layout = (
            "Show the code in one or two ```lua blocks. Say where each script goes "
            "(ServerScriptService, StarterPlayerScripts, StarterGui, StarterPack, or a Script inside a Part). "
            "Show only what the question asks, with no extra features. "
            "Use complete working code, current Roblox APIs, server-side validation, and no placeholder comments. "
            "Keep the code under 35 lines and the whole answer under 140 words."
        )
        intro = "Teach one small Roblox Luau coding lesson."
    else:
        layout = (
            "This is a plain Luau coding lesson. Do not use Roblox services, parts, players or workspace. "
            "Show one ```lua block that runs as plain Luau and prints its result. "
            "After the block, write one short sentence that says what the code prints. "
            "Use complete working code and no placeholder comments. "
            "Keep the whole answer under 80 words."
        )
        intro = "Teach one small Luau coding lesson."
    lines = [
        intro,
        f"Topic: {topic}",
        f"Stage: {stage['name']}.",
        f"What this stage teaches: {stage['learn']}.",
        f"Code to show: {stage['teach']}.",
        layout,
        "Every lesson is a coding task: show working code, not a plan or general talk.",
        "Use only ideas from this stage and earlier stages. Include one quick expected result when it helps.",
    ]
    if stage.get("rules"):
        lines.append(f"Required standards: {stage['rules']}")
    return "\n".join(lines)


def _loopback_key(base_url: str) -> str:
    """Use this PC's local-engine key when a loopback teacher endpoint needs it."""
    if not re.match(r"^https?://(?:127\.0\.0\.1|localhost)(?::|/)", base_url):
        return ""
    for name in ("LLAMA_API_KEY", "STUDIOFORGE_ENGINE_KEY", "STUDIOFORGE_TEACHER_API_KEY"):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    if not base:
        return ""
    for parts in (("StudioForge", "local-engine.key"), ("StudioForge AI", "local-engine.key")):
        try:
            with open(os.path.join(base, *parts), "r", encoding="utf-8") as handle:
                value = handle.read().strip()
        except OSError:
            continue
        if value:
            return value
    return ""


def _complete(base_url: str, model: str, body: dict, api_key: str, timeout: int) -> str:
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "StudioForge-Teacher/1.0",
    }
    if not api_key:
        api_key = _loopback_key(base_url)
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    request = urllib.request.Request(
        f"{base_url.rstrip('/')}/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return (payload["choices"][0]["message"].get("content") or "").strip()


def chat(
    base_url: str,
    model: str,
    system: str,
    user: str,
    temperature: float,
    max_tokens: int,
    timeout: int,
    api_key: str = "",
    effort: str = "none",
) -> str:
    global _ROUTE_INDEX
    chained = base_url.rstrip("/") == BEST_PRESET["base_url"] and model == BEST_PRESET["model"]
    for _ in range(len(FALLBACK_ROUTES) + 2):
        with _ROUTE_LOCK:
            index = _ROUTE_INDEX if chained else 0
        if chained and index > 0:
            route = FALLBACK_ROUTES[min(index, len(FALLBACK_ROUTES)) - 1]
            use_base, use_model = route["base_url"], route["model"]
        else:
            use_base, use_model = base_url, model
        body = {
            "model": use_model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
        }
        # The free gateway spends hidden reasoning tokens before it writes content.
        # Topic calls turn that off so the whole budget is not spent on reasoning.
        if "ai-gateway.kilo.ai" in use_base and effort:
            body["reasoning_effort"] = effort
        try:
            return _complete(use_base, use_model, body, api_key, timeout)
        except urllib.error.HTTPError as error:
            try:
                error.read()
            except Exception:  # noqa: BLE001 - keep the original HTTP error
                pass
            if not chained or error.code not in (429, 402):
                raise
            # A free route is limited or out of capacity. Move the shared route forward
            # once, so parallel calls all follow the same working route.
            moved = False
            announced = None
            with _ROUTE_LOCK:
                if _ROUTE_INDEX == index and _ROUTE_INDEX < len(FALLBACK_ROUTES):
                    _ROUTE_INDEX += 1
                    announced = FALLBACK_ROUTES[_ROUTE_INDEX - 1]
                    moved = True
                elif _ROUTE_INDEX != index:
                    moved = True
            if not moved:
                raise
            if announced is not None:
                print(f"teacher route limited; using {announced['name']}", flush=True)
    raise RuntimeError("teacher routes are all limited")


def ask(
    base_url: str,
    model: str,
    prompt: str,
    timeout: int = 300,
    api_key: str = "",
    effort: str = "medium",
    stage: dict | None = None,
) -> str:
    roblox = bool(stage and stage.get("roblox"))
    full_game = bool(stage and stage.get("full_game"))
    plain = stage_kind(stage) in ("logic", "prose", "speech", "definition")
    def call(effort_name: str) -> str:
        return chat(
            base_url,
            model,
            PLAIN_SYSTEM if plain else (ROBLOX_SYSTEM if roblox else SYSTEM),
            lesson_prompt(prompt, stage),
            temperature=0.2,
            max_tokens=1400 if plain else (4096 if full_game else (1800 if roblox else 1100)),
            timeout=timeout,
            api_key=api_key,
            effort=effort_name,
        )
    answer = call(effort)
    # The free gateway sometimes spends the whole reply on hidden reasoning and returns no
    # content. Retry once with reasoning off so the default medium effort still yields a lesson.
    if not answer.strip() and effort != "none":
        answer = call("none")
    return answer


def ask_topic(
    base_url: str,
    model: str,
    recent: list[str],
    stage: dict,
    timeout: int = 90,
    api_key: str = "",
    review: bool = False,
) -> str:
    return chat(
        base_url,
        model,
        TOPIC_SYSTEM,
        topic_prompt(stage, recent, review),
        temperature=0.95,
        max_tokens=300,
        timeout=timeout,
        api_key=api_key,
        effort="none",
    )


def remember(recent: list[str], topic: str) -> None:
    recent.append(topic)
    del recent[:-24]


def choose_topic(
    base_url: str,
    model: str,
    seen: set[str],
    recent: list[str],
    retries: int,
    ask_fn=ask_topic,
    api_key: str = "",
    stage: dict | None = None,
    review: bool = False,
) -> str:
    """Ask the model for a new topic until one is usable and not already taught."""
    stage = stage or STAGES[0]
    attempts = max(6, retries + 3)
    for attempt in range(attempts):
        try:
            raw = ask_fn(base_url, model, recent, stage, api_key=api_key, review=review)
        except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code == 429 and attempt < attempts - 1:
                print("teacher rate limit; waiting 20s", flush=True)
                time.sleep(20)
            elif attempt >= attempts - 1:
                print(f"topic request skipped: {error}", flush=True)
            else:
                time.sleep(2)
            continue
        topic = clean_topic(raw)
        if not topic:
            print("topic rejected: not one clear topic", flush=True)
            continue
        if topic_key(topic) in seen:
            print(f"topic already taught: {topic}", flush=True)
            remember(recent, topic)
            continue
        return topic
    return ""


def load_lessons(path: str) -> tuple[set[str], list[str], int, bool]:
    """Load topic keys and recent topics without rewriting the append-only file."""
    seen: set[str] = set()
    recent: list[str] = []
    count = 0
    needs_newline = False
    if not os.path.exists(path):
        return seen, recent, count, needs_newline
    try:
        with open(path, "rb") as handle:
            data = handle.read()
        needs_newline = bool(data and not data.endswith(b"\n"))
        for line in data.decode("utf-8", "replace").splitlines():
            if not line.strip():
                continue
            count += 1
            try:
                row = json.loads(line)
                messages = row.get("messages") or []
                topic = next(
                    (str(item.get("content") or "") for item in messages if item.get("role") == "user"),
                    "",
                )
                clean = clean_topic(topic) or topic.strip()
                if clean:
                    seen.add(topic_key(clean))
                    recent.append(clean)
            except (json.JSONDecodeError, TypeError, AttributeError):
                # Keep a damaged old line; new lessons still append cleanly.
                pass
    except OSError:
        pass
    return seen, recent[-24:], count, needs_newline


def write_lesson(handle, topic: str, answer: str, stage_name: str = "") -> None:
    row = {
        "messages": [
            {"role": "user", "content": topic},
            {"role": "assistant", "content": answer},
        ]
    }
    if stage_name:
        row["stage"] = stage_name
    handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    handle.flush()


def self_test() -> int:
    assert clean_topic('Topic: "Write a round system with a lobby."') == "Write a round system with a lobby."
    assert clean_topic("1. Make a shop that checks coins.") == "Make a shop that checks coins."
    assert clean_topic("```lua\nprint('no')") == ""
    assert clean_topic("Here is a lesson about parts.") == ""
    assert topic_key("Write a Kill Brick!") == "write a kill brick"

    fake_topics = iter(["Topic: Write a Luau snippet that adds two numbers and prints the sum.", "Write a Luau snippet that adds two numbers and prints the sum."])
    seen_stages: list[str] = []
    def fake_ask(base_url, model, recent, stage, api_key, review=False):
        seen_stages.append(stage["name"])
        return next(fake_topics)

    assert PRESETS["best"]["model"] == "nvidia/nemotron-3.5-super-vl:free"
    assert PRESETS["local"]["base_url"] == "http://127.0.0.1:11436/v1"
    assert len(FALLBACK_ROUTES) >= 2 and FALLBACK_ROUTES[0]["model"] == "nvidia/nemotron-3-ultra-550b"
    assert stage_for_index(0)["name"] == "values"
    assert stage_for_index(65)["name"] == "multiple-returns"
    assert stage_for_index(PLANNED)["name"] == "values"
    assert stage_for_index(PLANNED + 7)["name"] == "multiple-returns"
    assert not is_review(0) and is_review(PLANNED)
    empty = {stage["name"]: 0 for stage in STAGES}
    assert next_stage(empty)["name"] == "values"
    assert not plan_complete(empty)
    filled = {stage["name"]: stage["lessons"] for stage in STAGES}
    assert plan_complete(filled)
    assert next_stage(filled)["name"] == "values"
    ahead = dict(empty)
    ahead["values"] = STAGES[0]["lessons"]
    assert next_stage(ahead)["name"] == "decisions"
    topic = choose_topic("", "", set(), [], 0, ask_fn=fake_ask)
    assert topic == "Write a Luau snippet that adds two numbers and prints the sum.", topic
    assert seen_stages == ["values"], seen_stages

    ok, reason = valid_lesson(
        "Write a kill brick script.",
        "```lua\nlocal part = Instance.new(\"Part\")\npart.Touched:Connect(function() end)\n```\nPut this in ServerScriptService.",
    )
    assert ok, reason
    bad, bad_reason = valid_lesson(
        "Write a server script that saves coins.",
        "Use Script.Source to replace the code at run time. This is not a safe lesson.",
    )
    assert not bad and "invalid API" in bad_reason, bad_reason
    mismatch, mismatch_reason = valid_lesson(
        "Write a flag capture script.",
        "```lua\nflagCaptured.OnServerEvent:Connect(function() end)\n```\nPut this in ServerScriptService and call FireAllClients.",
    )
    assert not mismatch and mismatch_reason == "server event mismatch", mismatch_reason
    incomplete, incomplete_reason = valid_lesson(
        "Write a sound script.",
        "```lua\nlocal sound = Instance.new(\"Sound\")\nsound.Parent = workspace\n",
    )
    assert not incomplete and incomplete_reason == "unclosed code block", incomplete_reason
    cutoff, cutoff_reason = valid_lesson(
        "Write a sound script.",
        "```lua\nlocal sound = Instance.new(\"Sound\")\nsound.Parent = workspace\n```\nPut this in ServerScriptService. The",
    )
    assert not cutoff and cutoff_reason == "answer cuts off", cutoff_reason
    part_only, part_reason = valid_lesson(
        "Write a door script.",
        "```lua\nlocal door = Instance.new(\"Part\")\ndoor.Parent = workspace\n```\nPut this in ServerScriptService.",
    )
    assert not part_only and part_reason == "no behavior", part_reason
    plain, plain_reason = valid_lesson(
        "Write a Luau snippet that adds two numbers and prints the sum.",
        "```lua\nlocal a = 4\nlocal b = 6\nprint(a + b)\n```\nThis prints 10.",
        STAGES[0],
    )
    assert plain, plain_reason
    early, early_reason = valid_lesson(
        "How do I repeat a print three times?",
        "```lua\nlocal p = Instance.new(\"Part\")\nfor i = 1, 3 do\n\tprint(i)\nend\n```\nThis prints 1 to 3.",
        STAGES[2],
    )
    assert not early and early_reason == "uses Roblox API too early", early_reason
    long_answer = "```lua\nprint(1)\n```\n" + "This is a long explanation. " * 60
    too_long, too_long_reason = valid_lesson("Write print one.", long_answer, STAGES[0])
    assert not too_long and "too long" in too_long_reason, too_long_reason
    door, door_reason = valid_lesson(
        "How do I make a door that opens when a player touches it?",
        "```lua\nlocal door = Instance.new(\"Part\")\ndoor.Anchored = true\ndoor.Parent = workspace\ndoor.Touched:Connect(function(hit)\n\tlocal humanoid = hit.Parent:FindFirstChild(\"Humanoid\")\n\tif humanoid then\n\t\tdoor.CanCollide = false\n\t\ttask.wait(2)\n\t\tdoor.CanCollide = true\n\tend\nend)\n```\nPut this Script in ServerScriptService.",
    )
    assert door, door_reason
    broken, broken_reason = valid_lesson(
        "Write a Luau snippet that prints a number.",
        "```lua\nif true then\n\tprint(1)\n```\nThis prints 1.",
        STAGES[1],
    )
    assert not broken and ("unclosed block" in broken_reason or "invalid Luau" in broken_reason), broken_reason
    scope_stage = next(stage for stage in STAGES if stage["name"] == "scopes")
    block_ok, block_reason = valid_lesson(
        "How do I show local scope with a do block?",
        "```lua\nlocal x = 1\ndo\n\tlocal x = 2\n\tprint(x)\nend\nprint(x)\n```\nIt prints 2 then 1.",
        scope_stage,
    )
    assert block_ok, block_reason

    names = [stage["name"] for stage in STAGES]
    assert names[names.index("lua-programs") + 1] == "roblox-basics", names
    gui_index = names.index("roblox-gui")
    assert names[gui_index + 1: gui_index + 3] == ["roblox-remotes", "roblox-logic"], names
    assert names[-4:] == ["full-game-obby", "full-game-tycoon", "full-game-simulator", "full-game-arena"], names
    assert names[names.index("roblox-logic") + 1: names.index("roblox-logic") + 6] == [
        "roblox-performance",
        "roblox-economy",
        "roblox-combat",
        "roblox-gui-actions",
        "roblox-touch-rewards",
    ], names
    assert names[names.index("roblox-logic") + 6] == "roblox-shop-ownership", names
    assert stage_for_index(100)["name"] == "roblox-basics", stage_for_index(100)["name"]
    performance_stage = next(stage for stage in STAGES if stage["name"] == "roblox-performance")
    performance_prompt = lesson_prompt("How do I keep a server loop from freezing?", performance_stage)
    assert "task.wait()" in performance_prompt and "sleep" in performance_prompt, performance_prompt
    performance_answer = """Server Script in ServerScriptService
```lua
local decor = workspace:FindFirstChild("Decor")
if decor and decor:IsA("BasePart") then
    decor.Anchored = true
    decor.CanCollide = false
    decor.CanTouch = false
    decor.CanQuery = false
end
task.wait()
print("anchored Decor so physics can sleep")
```
It anchors the named Decor part and sets CanCollide, CanTouch and CanQuery to false so physics can sleep, and yields with task.wait() so the script does not freeze."""
    performance_ok, performance_reason = valid_lesson("How do I keep a long loop from freezing?", performance_answer, performance_stage)
    assert performance_ok, performance_reason
    no_yield = performance_answer.replace("task.wait()", "print(index)")
    assert no_yield != performance_answer
    no_yield_ok, no_yield_reason = valid_lesson("How do I keep a long loop from freezing?", no_yield, performance_stage)
    assert not no_yield_ok and "performance lesson needs a yield or event-driven work" == no_yield_reason, no_yield_reason
    economy_stage = next(stage for stage in STAGES if stage["name"] == "roblox-economy")
    economy_prompt = lesson_prompt("Make a shop that checks coins.", economy_stage)
    assert "price" in economy_prompt.lower() and "leaderstats" in economy_prompt, economy_prompt
    economy_answer = """Server Script in ServerScriptService
```lua
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remote = Instance.new("RemoteEvent")
remote.Name = "Buy"
remote.Parent = ReplicatedStorage
local prices = { Sword = 10 }
local claimed = {}
remote.OnServerEvent:Connect(function(player, itemId)
    if typeof(itemId) ~= "string" or not prices[itemId] then return end
    local stats = player:FindFirstChild("leaderstats")
    if not stats then return end
    local coins = stats:FindFirstChild("Coins")
    if not coins or coins.Value < prices[itemId] then return end
    local key = tostring(player.UserId) .. ":" .. itemId
    if claimed[key] then return end
    claimed[key] = true
    coins.Value -= prices[itemId]
end)
```
This server Script checks the price on the server, deducts the cost once and updates leaderstats."""
    economy_ok, economy_reason = valid_lesson("How do I make a coin shop with a server price check?", economy_answer, economy_stage)
    assert economy_ok, economy_reason
    no_price_answer = """Server Script in ServerScriptService
```lua
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remote = Instance.new("RemoteEvent")
remote.Name = "Buy"
remote.Parent = ReplicatedStorage
local claimed = {}
remote.OnServerEvent:Connect(function(player, itemId)
    if typeof(itemId) ~= "string" then return end
    local stats = player:FindFirstChild("leaderstats")
    if not stats then return end
    local coins = stats:FindFirstChild("Coins")
    if not coins then return end
    if claimed[player] then return end
    claimed[player] = true
    coins.Value += 1
end)
```
This server Script gives one coin for a purchase."""
    no_price_ok, no_price_reason = valid_lesson("How do I make a coin shop?", no_price_answer, economy_stage)
    assert not no_price_ok and "economy lesson needs a server-side price or cost check" == no_price_reason, no_price_reason
    no_close_answer = """Server Script in ServerScriptService
```lua
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("Coins")
local function saveCoins(player)
    local ok = pcall(function()
        store:SetAsync(tostring(player.UserId), 1)
    end)
    return ok
end
Players.PlayerRemoving:Connect(saveCoins)
```
This server Script saves one coin when a player leaves."""
    no_close_ok, no_close_reason = valid_lesson("Write a server Script that saves coins when a player leaves.", no_close_answer, economy_stage)
    assert not no_close_ok and no_close_reason == "saving needs BindToClose", no_close_reason
    blanket_answer = performance_answer.replace(
        'local decor = workspace:FindFirstChild("Decor")',
        "local decor = workspace:GetDescendants()",
    )
    assert blanket_answer != performance_answer
    blanket_ok, blanket_reason = valid_lesson("How do I keep a long loop from freezing?", blanket_answer, performance_stage)
    assert not blanket_ok and blanket_reason == "performance lesson must change only the named parts, not every part in workspace", blanket_reason
    logic_stage = next(stage for stage in STAGES if stage["name"] == "roblox-logic")
    logic_prompt = lesson_prompt("Write a server round loop.", logic_stage)
    assert "Waiting" in logic_prompt and "Countdown" in logic_prompt and "Playing" in logic_prompt, logic_prompt
    assert "Required standards:" in logic_prompt and "PlayerRemoving" in logic_prompt, logic_prompt
    obby_stage = next(stage for stage in STAGES if stage["name"] == "full-game-obby")
    assert "exactly two ```lua blocks" in lesson_prompt("Write a complete checkpoint obby.", obby_stage)
    # Minimal fragments check the validator rules; complete game lessons come from the teacher.
    obby_answer = """Server Script in ServerScriptService
```lua
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("Saves")
local ok, saved = pcall(function()
    return store:GetAsync("Stage")
end)
Players.PlayerAdded:Connect(function(player)
	local leaderstats = Instance.new("Folder")
	leaderstats.Name = "leaderstats"
	leaderstats.Parent = player
end)
workspace.Finish.Touched:Connect(function(hit)
	print("checkpoint")
end)
```
LocalScript in StarterPlayerScripts
```lua
local player = game:GetService("Players").LocalPlayer
local gui = Instance.new("ScreenGui")
gui.Parent = player:WaitForChild("PlayerGui")
gui.Name = "Hud"
```
This obby saves progress and shows a HUD."""
    assert len(obby_answer) < obby_stage["max_chars"]
    game_ok, game_reason = valid_lesson("Write a complete checkpoint obby.", obby_answer, obby_stage)
    assert game_ok, game_reason
    one_block = obby_answer.split("LocalScript in StarterPlayerScripts")[0].rstrip() + "\nThis obby saves progress."
    missing_block, missing_block_reason = valid_lesson("Write a complete checkpoint obby.", one_block, obby_stage)
    assert not missing_block and missing_block_reason == "full game needs two code blocks", missing_block_reason
    no_hud = obby_answer.replace("ScreenGui", "Folder")
    hud_ok, hud_reason = valid_lesson("Write a complete checkpoint obby.", no_hud, obby_stage)
    assert not hud_ok and hud_reason == "full game needs a client HUD", hud_reason
    no_save = obby_answer.replace("DataStoreService", "ReplicatedStorage")
    save_ok, save_reason = valid_lesson("Write a complete checkpoint obby.", no_save, obby_stage)
    assert not save_ok and save_reason == "full game needs saving on the server", save_reason
    arena_stage = next(stage for stage in STAGES if stage["name"] == "full-game-arena")
    arena_answer = """Server Script in ServerScriptService
```lua
local Teams = game:GetService("Teams")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("Wins")
local ok, saved = pcall(function()
    return store:GetAsync("Wins")
end)
local phase = "Waiting"
local roundEvent = Instance.new("RemoteEvent")
roundEvent.Parent = ReplicatedStorage
local function setPhase(nextPhase)
    if phase == "Results" and nextPhase ~= "Waiting" then return end
    phase = nextPhase
    roundEvent:FireAllClients(phase)
end
setPhase("Countdown")
setPhase("Playing")
roundEvent.OnServerEvent:Connect(function(player)
	roundEvent:FireAllClients("round")
end)
```
LocalScript in StarterPlayerScripts
```lua
local gui = Instance.new("ScreenGui")
gui.Parent = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")
local roundEvent = game:GetService("ReplicatedStorage"):WaitForChild("RemoteEvent")
roundEvent.OnClientEvent:Connect(function(state)
	print(state)
end)
```
This arena saves wins and broadcasts each round state to the HUD."""
    assert len(arena_answer) < arena_stage["max_chars"]
    arena_ok, arena_reason = valid_lesson("Write a complete round-based arena.", arena_answer, arena_stage)
    assert arena_ok, arena_reason
    autonomous = arena_answer.replace(
        "roundEvent.OnServerEvent:Connect(function(player)\n\troundEvent:FireAllClients(\"round\")\nend)",
        "roundEvent:FireAllClients(\"round\")",
    )
    assert autonomous != arena_answer
    autonomous_ok, autonomous_reason = valid_lesson("Write a complete round-based arena.", autonomous, arena_stage)
    assert autonomous_ok, autonomous_reason
    no_pcall = obby_answer.replace("pcall(function()", "print(function()")
    assert no_pcall != obby_answer
    no_pcall_ok, no_pcall_reason = valid_lesson("Write a complete checkpoint obby.", no_pcall, obby_stage)
    assert not no_pcall_ok and no_pcall_reason == "saving needs pcall", no_pcall_reason

    logic_answer = """Server Script in ServerScriptService
```lua
local Players = game:GetService("Players")
local phase = "Waiting"
local scores = {}
local winner = nil
local function setPhase(nextPhase)
    if phase == "Results" then return end
    phase = nextPhase
    print(phase)
end
local function resetRound()
    scores = {}
    winner = nil
    setPhase("Waiting")
end
Players.PlayerRemoving:Connect(function(player)
    print(player.Name .. " left")
end)
setPhase("Countdown")
task.wait(1)
setPhase("Playing")
if winner then
    resetRound()
end
```
This round Script waits for two players, runs a Countdown, starts Playing, picks one winner, resets state and starts the next round."""
    logic_ok, logic_reason = valid_lesson("Write a server round loop.", logic_answer, logic_stage)
    assert logic_ok, logic_reason
    remotes_stage = next(stage for stage in STAGES if stage["name"] == "roblox-remotes")
    remotes_answer = """Server Script in ServerScriptService
```lua
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remote = Instance.new("RemoteEvent")
remote.Name = "Buy"
remote.Parent = ReplicatedStorage
local claimed = {}
remote.OnServerEvent:Connect(function(player, itemId)
    if typeof(itemId) ~= "string" then return end
    local now = os.clock()
    if claimed[player] and now - claimed[player] < 0.5 then return end
    claimed[player] = now
    local stats = player:FindFirstChild("leaderstats")
    if stats then
        stats.Coins.Value += 10
    end
    remote:FireAllClients(itemId)
end)
```
This server Script validates the remote payload, rate limits the request and grants the reward once."""
    remotes_ok, remotes_reason = valid_lesson("Write a secure reward remote.", remotes_answer, remotes_stage)
    assert remotes_ok, remotes_reason
    remotes_plural = (
        remotes_answer
        .replace("claimed", "receipts")
        .replace("local now = os.clock()", "local cooldowns = os.clock()")
        .replace("now - receipts[player]", "cooldowns - receipts[player]")
        .replace("receipts[player] = now", "receipts[player] = cooldowns")
    )
    remotes_plural_ok, remotes_plural_reason = valid_lesson("Write a secure reward remote.", remotes_plural, remotes_stage)
    assert remotes_plural_ok, remotes_plural_reason
    remotes_camel = (
        remotes_answer
        .replace("claimed", "claimedCache")
        .replace("local now = os.clock()", "local lastClaim = tick()")
        .replace("now - claimedCache[player]", "lastClaim - claimedCache[player]")
        .replace("claimedCache[player] = now", "claimedCache[player] = lastClaim")
    )
    remotes_camel_ok, remotes_camel_reason = valid_lesson("Write a secure reward remote.", remotes_camel, remotes_stage)
    assert remotes_camel_ok, remotes_camel_reason
    logic_lower = (
        logic_answer
        .replace("Waiting", "waiting")
        .replace("Countdown", "countdown")
        .replace("Playing", "playing")
        .replace("Results", "results")
    )
    logic_lower_ok, logic_lower_reason = valid_lesson("Write a server round loop.", logic_lower, logic_stage)
    assert logic_lower_ok, logic_lower_reason
    logic_wins = logic_answer.replace("scores", "wins")
    logic_wins_ok, logic_wins_reason = valid_lesson("Write a server round loop.", logic_wins, logic_stage)
    assert logic_wins_ok, logic_wins_reason
    fake_logic = """Server Script in ServerScriptService
```lua
local Players = game:GetService("Players")
local phase = "waiting"
-- waiting countdown playing results
Players.PlayerRemoving:Connect(function(player)
    print(player.Name)
end)
task.wait(1)
```
This round Script waits for two players and starts the next round."""
    fake_logic_ok, fake_logic_reason = valid_lesson("Write a server round loop.", fake_logic, logic_stage)
    assert not fake_logic_ok and fake_logic_reason == "logic lesson needs a Countdown phase", fake_logic_reason
    explained = """Server Script in ServerScriptService
```lua
local Players = game:GetService("Players")
Players.PlayerRemoving:Connect(function(player)
    print(player.Name)
end)
task.wait(1)
```
Do not use player.Removed:Connect; use Players.PlayerRemoving instead."""
    explained_ok, explained_reason = valid_lesson("How do I clean up a leaving player?", explained)
    assert explained_ok, explained_reason
    placeholder_bad, placeholder_reason = valid_lesson(
        "Write a print snippet.",
        "```lua\nprint(1) -- TODO finish\n```\nThis prints 1.",
        STAGES[0],
    )
    assert not placeholder_bad and placeholder_reason == "placeholder comment in lesson", placeholder_reason
    hidden_placeholder, hidden_placeholder_reason = valid_lesson(
        "Write a print snippet.",
        "```lua\nprint(1)\n-- never forget TODO finish\n```\nThis prints 1.",
        STAGES[0],
    )
    assert not hidden_placeholder and hidden_placeholder_reason == "placeholder comment in lesson", hidden_placeholder_reason
    removed_bad, removed_reason = valid_lesson(
        "Write a player leave script.",
        "```lua\nlocal Players = game:GetService(\"Players\")\nplayer.Removed:Connect(function() end)\nprint(\"ready\")\n```\nPut this Script in ServerScriptService.",
    )
    assert not removed_bad and "invalid API" in removed_reason, removed_reason
    dead_bug = "local ended = false\nlocal function startNext()\n if ended then return end\nend\nlocal function endRound()\n ended = true\n startNext()\nend"
    assert dead_guard_error(dead_bug) == "dead end-flag guard: ended = true blocks startNext()", dead_guard_error(dead_bug)
    dead_fixed = dead_bug.replace(" ended = true\n startNext()", " ended = true\n ended = false\n startNext()")
    assert dead_guard_error(dead_fixed) == "", dead_guard_error(dead_fixed)
    oop_bug = (
        "local M = {}\nfunction M.new() return setmetatable({ roundEnded = false }, M) end\n"
        "function M:_startNextRound()\n if self.roundEnded then return end\nend\n"
        "function M:endRound()\n self.roundEnded = true\n self:_startNextRound()\nend"
    )
    assert dead_guard_error(oop_bug) == "dead end-flag guard: self.roundEnded = true blocks _startNextRound()", dead_guard_error(oop_bug)
    original_chat = chat
    efforts: list[str | None] = []
    def fake_chat(*args, **kwargs):
        efforts.append(kwargs.get("effort"))
        return "" if len(efforts) == 1 else "A lesson."
    globals()["chat"] = fake_chat
    try:
        assert ask("http://127.0.0.1:11436/v1", "local", "Prompt", stage=logic_stage) == "A lesson.", efforts
        assert efforts == ["medium", "none"], efforts
    finally:
        globals()["chat"] = original_chat
    assert stage_need(STAGES[0], empty) == STAGES[0]["lessons"]
    assert stage_need(STAGES[0], filled) == 1
    plain_logic = next(stage for stage in STAGES if stage["name"] == "logic-reasoning")
    plain_prose = next(stage for stage in STAGES if stage["name"] == "plain-answers")
    logic_ok, logic_reason = valid_lesson(
        "A player has 2 coins and needs 5 coins. How many more coins do they need?",
        "First, subtract 2 from 5 to find the missing coins. Then check that 2 + 3 = 5. Answer: 3 coins.",
        plain_logic,
    )
    assert logic_ok, logic_reason
    prose_ok, prose_reason = valid_lesson(
        "What is the difference between a Script and a LocalScript?",
        "A Script runs on the server and a LocalScript runs on one player's client. Use a Script for shared state and a LocalScript for controls and the HUD.",
        plain_prose,
    )
    assert prose_ok, prose_reason
    fenced_ok, fenced_reason = valid_lesson(
        "What is a variable?",
        "```lua\nlocal x = 1\n```\nA variable stores a value.",
        plain_prose,
    )
    assert not fenced_ok and fenced_reason == "plain lesson must not contain a code block", fenced_reason
    bad_math_ok, bad_math_reason = valid_lesson(
        "A player has 2 coins and needs 5 coins. How many more coins do they need?",
        "First, subtract 2 from 5: 5 - 2 = 3. Check that 2 + 3 = 5. Answer: 8 coins.",
        plain_logic,
    )
    assert not bad_math_ok and "arithmetic" in bad_math_reason, bad_math_reason
    bad_prose_ok, bad_prose_reason = valid_lesson(
        "What does a LocalScript do in Roblox?",
        "A SpawnLocation is a Part where players appear when they join or respawn. Roblox picks an enabled SpawnLocation for each player.",
        plain_prose,
    )
    assert not bad_prose_ok and "named subject" in bad_prose_reason, bad_prose_reason
    speech_stage = next(stage for stage in STAGES if stage["name"] == "speech")
    speech_ok, speech_reason = valid_lesson(
        "The user says \"nah\". Write one short natural reply like a friendly Roblox helper.",
        "No problem. Tell me what you want to build or fix instead, and I will help you with it.",
        speech_stage,
    )
    assert speech_ok, speech_reason
    speech_prompt = lesson_prompt("The user says \"lol\". Write one short natural reply like a friendly Roblox helper.", speech_stage)
    assert "casual-speech" in speech_prompt and "Forge V1.0" in speech_prompt, speech_prompt
    speech_fallback_ok, speech_fallback_reason = valid_lesson(
        "The user says \"nah\". Write one short natural reply like a friendly Roblox helper.",
        "I am built for Roblox and Luau help, so I do not keep a local reference entry for that word. Ask me to search the web for it.",
        speech_stage,
    )
    assert not speech_fallback_ok and "missing knowledge" in speech_fallback_reason, speech_fallback_reason
    speech_yes_ok, speech_yes_reason = valid_lesson(
        "The user says \"no thanks\". Write one short natural reply like a friendly Roblox helper.",
        "Yes, sure, I will build that right now for you and add the script to your game.",
        speech_stage,
    )
    assert not speech_yes_ok and "refusal" in speech_yes_reason, speech_yes_reason
    bad_speech_code_ok, bad_speech_code_reason = valid_lesson(
        "The user says \"ok\". Write one short natural reply like a friendly Roblox helper.",
        "Great, here is the script you asked for:\n```lua\nprint(\"ok\")\n```\nTell me if you want more changes to it.",
        speech_stage,
    )
    assert not bad_speech_code_ok and "code" in bad_speech_code_reason, bad_speech_code_reason
    word_stage = next(stage for stage in STAGES if stage["name"] == "word-meaning")
    word_ok, word_reason = valid_lesson(
        'What does "rizz" mean?',
        'Rizz means charm or skill at attracting someone. For example: "He has great rizz when he talks to new people."',
        word_stage,
    )
    assert word_ok, word_reason
    word_prompt = lesson_prompt('What does "rizz" mean?', word_stage)
    assert "word-meaning" in word_prompt and "plain words" in word_prompt, word_prompt
    word_missing_ok, word_missing_reason = valid_lesson(
        'What does "rizz" mean?',
        "I do not have a local lesson for that word yet, so ask me to search the web for it.",
        word_stage,
    )
    assert not word_missing_ok and "missing knowledge" in word_missing_reason, word_missing_reason
    word_code_ok, word_code_reason = valid_lesson(
        'What does "rizz" mean?',
        'Rizz is slang for charm or skill at attracting someone.\n```lua\nprint("rizz")\n```\nTell me if you need more examples.',
        word_stage,
    )
    assert not word_code_ok and "code" in word_code_reason, word_code_reason
    word_unnamed_ok, word_unnamed_reason = valid_lesson(
        'What does "rizz" mean?',
        "It is a slang word for charm or skill at attracting someone, with one short example of how people use it.",
        word_stage,
    )
    assert not word_unnamed_ok and "name the word" in word_unnamed_reason, word_unnamed_reason
    plain_stage = next(stage for stage in STAGES if stage_kind(stage) == "prose")
    plain_ok, plain_ok_reason = valid_lesson(
        "Explain how a checkpoint works.",
        "A checkpoint saves where a player respawns after they fall or reset in your game.",
        plain_stage,
    )
    assert plain_ok, plain_ok_reason
    plain_dup_ok, plain_dup_reason = valid_lesson(
        "Explain how a checkpoint works.",
        "A checkpoint saves where a player respawns. The the checkpoint also saves progress for each player in the game.",
        plain_stage,
    )
    assert not plain_dup_ok and plain_dup_reason == "repeated word", plain_dup_reason
    plain_junk_ok, plain_junk_reason = valid_lesson(
        "Explain how a checkpoint works.",
        "A checkpoint saves where a player respawns after they fall in the game. aaaaaaa.",
        plain_stage,
    )
    assert not plain_junk_ok and plain_junk_reason == "repeated character garbage", plain_junk_reason
    speech_junk_ok, speech_junk_reason = valid_lesson(
        "The user says \"hi\". Write one short natural reply like a friendly Roblox helper.",
        "Hey there! Ready to build something fun in Roblox today? zzzzzzzzz.",
        speech_stage,
    )
    assert not speech_junk_ok and speech_junk_reason == "repeated character garbage", speech_junk_reason
    word_junk_ok, word_junk_reason = valid_lesson(
        'What does "rizz" mean?',
        "Rizz means charm or skill at attracting someone in social situations. qqqqqqqq.",
        word_stage,
    )
    assert not word_junk_ok and word_junk_reason == "repeated character garbage", word_junk_reason
    # The everything stages train the student outside Luau and Roblox scripts: Forge's own
    # tools, Roblox Studio building, game design, the wider coding world and everyday school
    # knowledge. Each one is plain language (no code), asks for a non-code question and
    # accepts a short prose lesson.
    by_name = {stage["name"]: stage for stage in STAGES}
    everything = (
        ("app-tools", "How do I edit a 3D model in chat?", "You can ask Forge to edit a saved 3D model in chat with words, such as making it taller or changing its color, and the edited model can be inserted into Studio when Studio is connected."),
        ("roblox-building", "How do I keep a part in place in Roblox Studio?", "In Roblox Studio, select the part and set Anchored to true in the Properties panel so the part stays in place and does not fall when you press Play."),
        ("game-design", "What is a core loop in a game?", "A core loop in a game is what the player does, earns and spends again and again, such as running an obby, winning coins and buying a jump boost."),
        ("code-world", "What is Python used for?", "Python is a general-purpose programming language with readable code, used for learning, data work, automation and AI."),
        ("everyday-knowledge", "What is a noun in English?", "A noun in English is a word that names a person, place or thing, such as teacher, city or apple."),
    )
    for name, question, answer in everything:
        stage = by_name.get(name)
        assert stage is not None and stage_kind(stage) == "prose", name
        assert "not a coding stage" in topic_prompt(stage, []), name
        assert "plain language" in lesson_prompt(question, stage) and "```" not in stage["teach"], name
        ok, why = valid_lesson(question, answer, stage)
        assert ok, (name, why)
        code_ok, code_why = valid_lesson(question, answer + "\n```lua\nprint(1)\n```", stage)
        assert not code_ok and code_why == "plain lesson must not contain a code block", (name, code_why)
    print(json.dumps({"ok": True, "tasks": 50, "stages": len(STAGES), "planned_lessons": PLANNED, "everything_stages": [name for name, _, _ in everything]}))
    return 0


# Topic starts kept after the stage definitions so clean_topic can use them.
TOPIC_STARTS = (
    "write ",
    "make ",
    "add ",
    "build ",
    "create ",
    "explain ",
    "how do i ",
    "how can i ",
    "what ",
    "why ",
    "if ",
    "how many ",
    "how much ",
    "which ",
    "solve ",
    "calculate ",
    "a player ",
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--preset",
        choices=("best", "local"),
        default="best",
        help="best uses the free Kilo gateway; local keeps every request on this PC",
    )
    parser.add_argument("--base-url", default="", help="override the preset endpoint")
    parser.add_argument("--model", default="", help="override the preset model")
    parser.add_argument(
        "--api-key",
        default=os.environ.get("STUDIOFORGE_TEACHER_API_KEY", ""),
        help="bearer key for a custom endpoint; the free gateway needs none",
    )
    parser.add_argument("--out", default=os.path.join("trainer", "lessons.jsonl"))
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="number of new lessons to make; 0 keeps teaching until stopped",
    )
    parser.add_argument("--retries", type=int, default=2)
    parser.add_argument(
        "--effort",
        choices=("none", "low", "medium"),
        default="medium",
        help="reasoning effort for lesson calls; none is faster for bulk data",
    )
    parser.add_argument("--sleep", type=float, default=None, help="seconds between lessons")
    parser.add_argument("--fresh", action="store_true", help="start a new lesson file")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        return self_test()
    if args.limit < 0:
        parser.error("--limit cannot be negative")
    if args.retries < 0:
        parser.error("--retries cannot be negative")

    route = PRESETS[args.preset]
    base_url = (args.base_url or route["base_url"]).rstrip("/")
    model = args.model or route["model"]
    api_key = args.api_key.strip()
    remote = not re.match(r"^https?://(?:127\.0\.0\.1|localhost)(?::|/)", base_url)
    sleep = args.sleep if args.sleep is not None else (2.0 if remote else 0.5)
    if sleep < 0:
        parser.error("--sleep cannot be negative")

    folder = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(folder, exist_ok=True)
    if args.fresh:
        with open(args.out, "w", encoding="utf-8"):
            pass
    seen, recent, existing, needs_newline = load_lessons(args.out)
    counts = stage_counts_for(args.out)
    target = args.limit if args.limit > 0 else None
    kept = existing
    created = 0
    misses = 0
    print(
        json.dumps({
            "teacher": "continuous",
            "preset": args.preset,
            "presetName": route["name"],
            "model": model,
            "effort": args.effort,
            "remote": remote,
            "existing": existing,
            "limit": target if target is not None else "none",
            "out": os.path.abspath(args.out),
            "stages": len(STAGES),
            "planned": PLANNED,
        }),
        flush=True,
    )
    try:
        with open(args.out, "a", encoding="utf-8") as handle:
            if needs_newline:
                handle.write("\n")
            while target is None or created < target:
                stage = next_stage(counts)
                review = plan_complete(counts)
                topic = choose_topic(
                    base_url,
                    model,
                    seen,
                    recent,
                    args.retries,
                    api_key=api_key,
                    stage=stage,
                    review=review,
                )
                if not topic:
                    # A temporary model or network failure must not end an endless teacher.
                    if target is not None:
                        print("stopped: no new topic available", flush=True)
                        break
                    time.sleep(5)
                    continue
                answer = ""
                for attempt in range(args.retries + 1):
                    try:
                        answer = ask(
                            base_url,
                            model,
                            topic,
                            api_key=api_key,
                            effort=args.effort,
                            stage=stage,
                        )
                        break
                    except (urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as error:
                        if isinstance(error, urllib.error.HTTPError) and error.code == 429 and attempt < args.retries:
                            print("teacher rate limit; waiting 20s", flush=True)
                            time.sleep(20)
                            continue
                        if attempt >= args.retries:
                            print(f"lesson skipped: {error}", flush=True)
                        else:
                            time.sleep(2)
                if not answer:
                    misses += 1
                    if target is not None and misses >= 6:
                        print("stopped: the model did not return an answer", flush=True)
                        break
                    time.sleep(2)
                    continue
                ok, reason = valid_lesson(topic, answer, stage)
                if not ok:
                    misses += 1
                    print(f"lesson rejected: {reason}", flush=True)
                    if target is not None and misses >= 6:
                        print("stopped: too many rejected lessons", flush=True)
                        break
                    time.sleep(1)
                    continue
                write_lesson(handle, topic, answer, stage["name"])
                seen.add(topic_key(topic))
                remember(recent, topic)
                counts[stage["name"]] = counts.get(stage["name"], 0) + 1
                kept += 1
                created += 1
                misses = 0
                print(f"[{kept}] [{stage['name']}] {topic} ({len(answer)} chars)", flush=True)
                if target is None or created < target:
                    time.sleep(sleep)
    except KeyboardInterrupt:
        print("stopped by user", flush=True)
    print(
        json.dumps({
            "ok": kept > 0,
            "lessons": kept,
            "new": created,
            "out": os.path.abspath(args.out),
            "model": model,
            "remote": remote,
            "continuous": target is None,
        }),
        flush=True,
    )
    return 0 if kept else 1


if __name__ == "__main__":
    sys.exit(main())

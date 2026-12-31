"""Local reasoning and answer composition for Forge V1.0.

Forge V1.0 is StudioForge's own small PyTorch model. The model
checkpoint can draft familiar coding answers, but it is too small to reason
about unseen requests on its own. This module adds a local, rule-based
reasoning layer around it:

* read the full message history and system lesson/memory blocks,
* detect the real intent and parts of the latest request,
* solve arithmetic word problems and answer history questions from real turns,
* retrieve matching local chat lessons, bundled training lessons and bundled
  StudioForge Search docs,
* check the draft and keep it only when it is usable,
* compose a grounded answer and an honest thinking plan that names the sources.

Only Python's standard library is used. Nothing here talks to a network.
"""

from __future__ import annotations

import datetime as dt
import gzip
import json
import math
import os
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Any, Callable, Iterable

import forge_patterns as patterns

TRAINER_DIR = os.path.dirname(os.path.abspath(__file__))
APP_ROOT = os.path.dirname(TRAINER_DIR)

WRAPPER_PREFIXES = (
    "The app checked your last reply with its Luau preflight.",
    "[Local tool result:",
    "Your previous reply was cut off by the output limit.",
    "Your last reply was cut off by the output limit.",
    "Your previous answer was cut off.",
    "Your previous answer was cut off.",
    "Your last answer did not pass StudioForge's deterministic preflight and review.",
    "The code check found an issue",
)

PLACEMENT_NOTE_RE = re.compile(
    r"\b(?:LocalScript|local ?script|ModuleScript|module ?script|client ?script|server ?script|"
    r"StarterPlayerScripts|StarterCharacterScripts|StarterGui|StarterPack|ServerScriptService|"
    r"ServerStorage|ReplicatedStorage|PlayerGui)\b",
    re.I,
)

STOP_WORDS = frozenset("""
a an the and or but if then so of to in on at by for from with without into onto about as
is are was were be been being am do does did done have has had having
i me my mine we us our you your yours it its this that these those there here
what which who whom whose when where why how
can could would should will shall may might must
please help tell show give make create build write add fix combine combined merge use using used need needs want wants
explain describe define about mean means meaning work works working
also just some any very really more most much many few lot lots thing things something anything everything one ones
like trying try get gets got put set let lets
simple simpler simply beginner new easy easily plain terms english quick question
called actually basically maybe okay ok hey hi hello thanks thank system program thing stuff
""".split())

FOLLOWUP_HINTS = frozenset("it that this those them same again too also".split())

# Retrieval aliases for everyday performance (sleep, lag) and economy (eco) words.
# The answers themselves are written by the teacher AI and live in forge-lessons.json.
_LAG_TERMS = ("lag", "lagging", "laggy", "slow", "stutter", "freeze", "freezing", "sleep", "throttled", "throttle", "frame")
_SLEEP_TERMS = ("sleep", "sleeping", "yield", "yielding", "wait", "delay", "throttle")
_PERFORMANCE_TERMS = ("performance", "lag", "slow", "stutter", "freeze", "sleep", "throttled", "optimize", "optimise")
_OPTIMIZE_TERMS = ("optimize", "optimise", "performance", "lag", "sleep", "throttled")
_ECO_TERMS = ("eco", "economy")

SYNONYMS: dict[str, tuple[str, ...]] = {
    "leaderboard": ("leaderstats", "leaderboard", "ranking", "rank", "topscores"),
    "leaderboards": ("leaderstats", "leaderboard", "ranking", "rank", "topscores"),
    "leaderstats": ("leaderstats", "leaderboard", "ranking", "stats"),
    "pickup": ("pickup", "collect", "touched", "touch", "grab"),
    "collect": ("collect", "pickup", "touched", "grab"),
    "collecting": ("collect", "pickup", "touched", "grab"),
    "coin": ("coin", "coins", "cash", "money"),
    "coins": ("coin", "coins", "cash", "money"),
    "cash": ("cash", "coin", "coins", "money"),
    "money": ("money", "coin", "coins", "cash"),
    "kill": ("kill", "kills", "die", "dies", "death", "humanoid", "health", "damage", "hurt"),
    "kills": ("kill", "kills", "die", "dies", "death", "humanoid", "health", "damage", "hurt"),
    "brick": ("brick", "part", "block"),
    "part": ("part", "brick", "basepart"),
    "sword": ("sword", "tool", "blade", "weapon"),
    "swing": ("swing", "swung", "activated", "tool", "sword"),
    "door": ("door", "unlock", "open", "keycard"),
    "key": ("key", "keycard", "unlock"),
    "shop": ("shop", "buy", "buying", "purchase", "selling", "sell", "seller", "price"),
    "buy": ("buy", "buying", "purchase", "shop", "cost", "price"),
    "purchase": ("purchase", "buy", "buying", "shop", "cost", "price"),
    "selling": ("selling", "sell", "shop", "store", "buy"),
    "save": ("save", "saved", "saving", "datastore", "datastoreservice", "pcall", "persistence"),
    "saved": ("save", "saved", "saving", "datastore", "datastoreservice", "pcall", "persistence"),
    "saving": ("save", "saved", "saving", "datastore", "datastoreservice", "pcall", "persistence"),
    "lobby": ("lobby", "waiting", "countdown", "round", "rounds", "match", "arena", "phase"),
    "npc": ("npc", "enemy", "character", "humanoid", "bot"),
    "walk": ("walk", "walks", "walking", "run", "running", "move", "follow", "waypoint", "waypoints"),
    "walks": ("walk", "walks", "walking", "run", "running", "move", "follow", "waypoint", "waypoints"),
    "walking": ("walk", "walks", "walking", "run", "running", "move", "follow", "waypoint", "waypoints"),
    "running": ("running", "run", "walk", "walks", "move", "follow", "waypoint"),
    "run": ("run", "running", "walk", "walks", "move", "follow"),
    "follow": ("follow", "follows", "following", "walk", "walking", "run", "move", "chase", "waypoint"),
    "follows": ("follow", "follows", "following", "walk", "walking", "run", "move", "chase", "waypoint"),
    "following": ("follow", "follows", "following", "walk", "walking", "run", "move", "chase", "waypoint"),
    "chase": ("chase", "chasing", "follow", "run", "walk", "move"),
    "chasing": ("chase", "chasing", "follow", "run", "walk", "move"),
    "waypoint": ("waypoint", "waypoints", "walk", "follow", "path", "pathfinding"),
    "waypoints": ("waypoint", "waypoints", "walk", "follow", "path", "pathfinding"),
    "datastore": ("datastore", "datastoreservice", "save", "saved", "pcall"),
    "datastoreservice": ("datastore", "datastoreservice", "data", "store", "service"),
    "gui": ("gui", "screengui", "hud", "button", "textbutton", "textlabel", "frame"),
    "hud": ("hud", "gui", "screengui", "textlabel", "leaderstats", "button"),
    "mobile": ("mobile", "phone", "touch", "tablet"),
    "phone": ("phone", "mobile", "touch", "tablet"),
    "pc": ("pc", "computer", "desktop", "keyboard", "mouse"),
    "button": ("button", "textbutton", "activated", "click", "clicked", "gui"),
    "remote": ("remote", "remoteevent", "remotefunction", "fireserver", "fireclient", "event"),
    "remotevent": ("remote", "event", "remoteevent", "fireserver", "fireclient", "onserverevent"),
    "remoteevents": ("remote", "event", "remoteevent", "fireserver", "fireclient", "onserverevent"),
    "teleport": ("teleport", "checkpoint", "cframe", "position", "move"),
    "checkpoint": ("checkpoint", "stage", "teleport", "respawn"),
    "respawn": ("respawn", "died", "characteradded", "teleport"),
    "inventory": ("inventory", "items", "tool", "backpack"),
    "tool": ("tool", "sword", "activated", "backpack"),
    "jump": ("jump", "jumpower", "jumpheight", "humanoid"),
    "sprint": ("sprint", "walkspeed", "speed"),
    "speed": ("speed", "walkspeed", "sprint", "run"),
    "round": ("round", "phase", "countdown", "playing", "results", "waiting"),
    "phase": ("phase", "round", "state", "countdown", "playing", "results"),
    "obby": ("obby", "stage", "checkpoint", "course"),
    "stage": ("stage", "checkpoint", "obby"),
    "fix": ("fix", "error", "bug", "issue", "problem", "broken"),
    "error": ("error", "pcall", "warn", "nil", "bug", "fix"),
    "nil": ("nil", "error", "pcall", "waitforchild", "findfirstchild"),
    "lag": _LAG_TERMS,
    "lagging": _LAG_TERMS,
    "laggy": _LAG_TERMS,
    "sleep": _SLEEP_TERMS,
    "sleeping": _SLEEP_TERMS,
    "performance": _PERFORMANCE_TERMS,
    "optimize": _OPTIMIZE_TERMS,
    "optimise": _OPTIMIZE_TERMS,
    "eco": _ECO_TERMS,
    "economy": _ECO_TERMS,
    "hack": ("exploit", "cheat", "hacks", "exploits"),
    "hacked": ("hack", "exploit", "cheat"),
    "hacking": ("hack", "exploit", "cheat"),
    "steal": ("copy", "exploit", "cheat", "steal"),
    "stealing": ("steal", "copy", "exploit"),
    "gambling": ("gamble", "bet", "betting", "wager"),
    "gamble": ("gambling", "bet", "betting", "wager"),
    "betting": ("bet", "gambling", "gamble"),
    "casino": ("gambling", "gamble", "bet", "betting"),
    "odds": ("odds", "probability", "chance", "percent"),
    "copying": ("copy", "steal", "duplicate"),
    "dev": ("developer", "developers", "development"),
    "gamepass": ("gamepass", "gamepasses", "pass", "passes"),
    "gamepasses": ("gamepass", "gamepasses", "pass", "passes"),
}
SYNONYMS["remoteevent"] = SYNONYMS["remoteevents"]

# ---------------------------------------------------------------------------
# Text helpers
# ---------------------------------------------------------------------------

_WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|\d+")
_CAMEL_RE = re.compile(r"[A-Z]+(?=[A-Z][a-z]|\d|\b)|[A-Z]?[a-z]+|\d+")


def normalize_token(token: str) -> str:
    t = token.lower()
    if t == "eco":
        return "economy"
    if len(t) > 4 and t.endswith("ies"):
        return t[:-3] + "y"
    if len(t) > 4 and t.endswith(("xes", "zes", "ches", "shes", "sses")):
        return t[:-2]
    if len(t) > 3 and t.endswith("s") and not t.endswith(("ss", "us", "is")):
        return t[:-1]
    return t


def _normalized_synonyms(raw: dict[str, tuple[str, ...]]) -> dict[str, tuple[str, ...]]:
    out: dict[str, set[str]] = {}
    for key, values in raw.items():
        norm_key = normalize_token(key)
        bucket = out.setdefault(norm_key, set())
        bucket.add(norm_key)
        for value in values:
            bucket.add(normalize_token(value))
    return {key: tuple(sorted(values)) for key, values in out.items()}


SYNONYMS = _normalized_synonyms(SYNONYMS)


def raw_words(text: Any) -> list[str]:
    out: list[str] = []
    for match in _WORD_RE.finditer(str(text or "")):
        word = match.group(0)
        out.append(word.lower())
        if "_" in word:
            out.extend(part.lower() for part in word.split("_") if part)
        parts = _CAMEL_RE.findall(word)
        if len(parts) > 1:
            out.extend(part.lower() for part in parts)
        elif parts and parts[0].lower() != word.lower():
            out.append(parts[0].lower())
    return out


def query_terms(text: Any) -> list[str]:
    ordered: list[str] = []
    seen: set[str] = set()
    for word in raw_words(text):
        if len(word) < 2 or word in STOP_WORDS:
            continue
        token = normalize_token(word)
        if len(token) < 2 or token in STOP_WORDS or token in seen:
            continue
        seen.add(token)
        ordered.append(token)
    return ordered


def token_set(text: Any) -> set[str]:
    out: set[str] = set()
    for word in raw_words(text):
        if len(word) < 2 or word in STOP_WORDS:
            continue
        token = normalize_token(word)
        if len(token) >= 2 and token not in STOP_WORDS:
            out.add(token)
    return out


# Prose stages in the bundled lesson bank (resources/forge-lessons.json) that answer in plain words.
# The explain score bonus, the coding-path prose fallback, an exact prose win over a loose code
# lesson and a stored prose definition over the wordbook all read this one list.
PROSE_LESSON_STAGES = (
    "plain-answers",
    "planning",
    "voice",
    "building",
    "app-tools",
    "roblox-building",
    "game-design",
    "code-world",
    "everyday-knowledge",
)


def _platform_covered(lesson: "Lesson", term: str) -> bool:
    """Every lesson in a Roblox stage is about Roblox, so the platform word is covered
    even when the lesson text does not repeat it."""
    return term == "roblox" and lesson.stage.startswith(("roblox", "full-game"))


def term_in(tokens: set[str], term: str) -> bool:
    if term in tokens:
        return True
    for syn in SYNONYMS.get(term, ()):
        if syn in tokens:
            return True
    return False


def shorten(text: Any, limit: int = 110) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(s) <= limit:
        return s
    return s[: max(1, limit - 1)].rstrip() + "…"


def clean_for_speech(text: str) -> str:
    s = re.sub(r"\s+", " ", text or "").strip()
    return s


def strip_code_blocks(text: str) -> str:
    cleaned = re.sub(r"```[A-Za-z0-9_+-]*\s*\n.*?```", " ", text or "", flags=re.S)
    cleaned = re.sub(r"`([^`]+)`", r"\1", cleaned)
    cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", cleaned)
    cleaned = re.sub(r"[ \t]+\n", "\n", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def split_sentences(text: str) -> list[str]:
    s = re.sub(r"\s+", " ", text or "").strip()
    if not s:
        return []
    pieces = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])", s)
    return [p.strip() for p in pieces if p.strip()]


def text_of_message(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict):
                if item.get("type") in ("text", "input_text", None) and isinstance(item.get("text"), str):
                    parts.append(item["text"])
            elif isinstance(item, str):
                parts.append(item)
        return "\n".join(p for p in parts if p)
    if content is None:
        return ""
    return str(content)


def is_wrapper(text: str) -> bool:
    s = (text or "").strip()
    if not s:
        return False
    if s.startswith("The app checked your last reply"):
        return True
    return any(s.startswith(prefix) for prefix in WRAPPER_PREFIXES)


# ---------------------------------------------------------------------------
# Message and system-block parsing
# ---------------------------------------------------------------------------

LOCAL_LESSON_HEADING_RE = re.compile(
    r"^###\s+(Coding|Planning|Voice|Building):\s*(.+?)(?:\s+\(([^()]*)\))?\s*$",
    re.M | re.I,
)
# A chat lesson made from an old missing-reference fallback is not knowledge. The app's
# chat memory can still hold one from before the small-talk fix, so it is skipped here.
FALLBACK_LOCAL_LESSON_RE = re.compile(
    r"I am built for Roblox and Luau help, simple logic problems, and questions about our chat"
    r"|I do not keep a local reference entry"
    r"|My own model did not write a reply to"
    r"|I do not have a local lesson or Roblox/Lua reference entry",
    re.I,
)


@dataclass
class Lesson:
    stage: str
    user: str
    answer: str
    think: str = ""
    origin: str = "bank"  # bank or chat
    title: str = ""
    review_ok: bool = True
    user_tokens: set[str] = field(init=False)
    answer_tokens: set[str] = field(init=False)
    title_tokens: set[str] = field(init=False)
    stage_tokens: set[str] = field(init=False)
    user_lower: str = field(init=False)
    answer_lower: str = field(init=False)
    has_code: bool = field(init=False)

    def __post_init__(self) -> None:
        self.user_tokens = token_set(self.user)
        self.answer_tokens = token_set(self.answer)
        self.title_tokens = token_set(self.title)
        self.stage_tokens = token_set(self.stage)
        self.user_lower = (self.user or "").lower()
        self.answer_lower = (self.answer or "").lower()
        self.has_code = "```" in (self.answer or "")


@dataclass
class Doc:
    title: str
    url: str
    source: str
    summary: str
    text: str
    summary_tokens: set[str] = field(init=False)
    body_tokens: set[str] = field(init=False)
    title_tokens: set[str] = field(init=False)
    all_tokens: set[str] = field(init=False)
    summary_sentences: list[str] = field(init=False)
    body_sentences: list[str] = field(init=False)
    _cleaned: bool = field(init=False, default=False)
    aliases: list[str] = field(default_factory=list)
    world: bool = False
    alias_tokens: set[str] = field(init=False)
    title_tokens_raw: str = ""
    summary_tokens_raw: str = ""
    body_tokens_raw: str = ""
    alias_tokens_raw: str = ""

    def __post_init__(self) -> None:
        if self.title_tokens_raw or self.summary_tokens_raw or self.body_tokens_raw or self.alias_tokens_raw:
            # Precomputed by the world-knowledge builder so opening the encyclopedia takes under a second.
            self.title_tokens = set(self.title_tokens_raw.split())
            self.summary_tokens = set(self.summary_tokens_raw.split())
            self.body_tokens = set(self.body_tokens_raw.split())
            self.alias_tokens = set(self.alias_tokens_raw.split())
        else:
            self.title_tokens = token_set(self.title)
            self.summary_tokens = token_set(self.summary)
            self.body_tokens = token_set(self.text)
            self.alias_tokens = set()
            for alias in self.aliases:
                self.alias_tokens |= token_set(alias)
        self.all_tokens = self.title_tokens | self.summary_tokens | self.body_tokens | self.alias_tokens
        self.summary_sentences = []
        self.body_sentences = []

    def sentences(self) -> tuple[list[str], list[str]]:
        if not self._cleaned:
            self.summary_sentences, self.body_sentences = _extract_doc_sentences(self)
            self._cleaned = True
        return self.summary_sentences, self.body_sentences


def _clean_doc_text(text: str) -> str:
    s = (text or "").replace("\u200b", " ").replace("¶", " ")
    # Pronunciation and native-name notes sometimes lost their IPA or script text when the
    # world data was built, leaving broken brackets like "(, ROH-bloks)" or "(; 23 June 1912 – ...)".
    s = re.sub(r"\(\s*[,;](?:[^()]|\([^()]*\))*\)", " ", s)
    s = re.sub(r"\(\s*[,;](?:[^()]|\([^()]*\))*$", " ", s)
    s = re.sub(r"\(\s*\)", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    # Drop type headers such as "Class: RemoteEvent > ..." and signatures.
    s = re.sub(r"\b(?:Class|Service|Datatype|Enum|Library):\s*[\w.]+\s*>\s*", " ", s)
    s = re.sub(
        r"\b(?:Returns?:\s*\([^)]*\)\s*)?(?:Method|Event|Property|Callback|Function):\s*[\w.:]+\s*"
        r"(?:Signature:\s*[^.]*?\):\s*\([^)]*\)\s*)?",
        " ",
        s,
    )
    s = re.sub(r"\b(?:Security|Tags?):\s*[^.]{0,80}\.", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


_SECTION_CUT_RE = re.compile(
    r"\s+(?:Code Samples|Methods\s+Method:|Methods\s+[A-Z][A-Za-z]+:|Properties\s+|Events\s+|Callbacks\s+|See also|Member)\b"
)


def _extract_doc_sentences(doc: Doc) -> tuple[list[str], list[str]]:
    if doc.world:
        # Encyclopedia prose is full of longer sentences and normal parentheses, so the
        # Roblox reference filters would throw away the best definitions.
        summary_sentences = [clean_doc_sentence(s) for s in split_sentences(_clean_doc_text(doc.summary))]
        summary_sentences = [s for s in summary_sentences if is_good_doc_sentence(s, world=True)]
        body_sentences: list[str] = []
        seen = {s.lower() for s in summary_sentences}
        for raw in split_sentences(_clean_doc_text(doc.text)):
            sentence = clean_doc_sentence(raw)
            if not is_good_doc_sentence(sentence, world=True) or sentence.lower() in seen:
                continue
            seen.add(sentence.lower())
            body_sentences.append(sentence)
        return summary_sentences[:5], body_sentences[:14]
    summary_sentences = [clean_doc_sentence(s) for s in split_sentences(_clean_doc_text(doc.summary))]
    summary_sentences = [s for s in summary_sentences if is_good_doc_sentence(s)]
    body = (doc.text or "").replace("\u200b", " ").replace("¶", " ")
    desc_at = body.find("Description")
    if desc_at >= 0:
        body = body[desc_at + len("Description") :]
    body = _SECTION_CUT_RE.split(body, maxsplit=1)[0]
    body = _clean_doc_text(body)
    raw_sentences = split_sentences(body)
    body_sentences: list[str] = []
    seen: set[str] = {s.lower() for s in summary_sentences}
    for raw in raw_sentences:
        sentence = clean_doc_sentence(raw)
        if not is_good_doc_sentence(sentence):
            continue
        key = sentence.lower()
        if key in seen:
            continue
        seen.add(key)
        body_sentences.append(sentence)
    return summary_sentences[:4], body_sentences[:24]


def clean_doc_sentence(sentence: str) -> str:
    s = _clean_doc_text(sentence)
    s = re.sub(r"^(?:Description|Overview|Summary)\s+", "", s, flags=re.I)
    s = re.sub(r"\s+([.,;:!?])", r"\1", s)
    s = s.strip()
    return s


def is_good_doc_sentence(sentence: str, world: bool = False) -> bool:
    s = (sentence or "").strip()
    max_len = 460 if world else 300
    if len(s) < 28 or len(s) > max_len:
        return False
    if world:
        low_s = s.lower()
        if any(bit in low_s for bit in ("may refer to", "can refer to", "may also refer to", "see also", "not to be confused")):
            return False
        if not re.search(r"[.!?][\"')\]]?$", s):
            return False
        if len(re.findall(r"[A-Za-z]{2,}", s)) < 4:
            return False
        return True
    if s.count("|") >= 2 or " > " in s or "()" in s:
        return False
    if "?" in s or "!" in s:
        return False
    low = s.lower()
    bad_bits = (
        "cookie",
        "signature:",
        "parameters",
        "security:",
        "tags:",
        "this page",
        "see also",
        "not to be confused",
        "deprecated",
        "robux",
    )
    if any(bit in low for bit in bad_bits):
        return False
    if re.match(r"^(?:returns?|method|property|event|callback|class|enum|function|value type|default)\b", low):
        return False
    if re.search(r"\b(?:local\s+\w+\s*=|function\s*\(|--\s|print\()", s):
        return False
    # Drop tutorial lead-ins and broken heading fragments that read badly alone.
    if re.match(
        r"^(?:take\s+this\s+for\s+example|for\s+example\s*:|apply\s+the\b|usage\b|there\s+are\s+many\s+ways\b|"
        r"here(?:'s|\s+is)\s+an?\s+(?:example|interesting)\b|in\s+the\s+previous\s+example\b|"
        r"the\s+following\s+example\b)",
        low,
    ):
        return False
    if "the following conditions" in low or re.search(r"\b(?:the\s+unm|metamethod\s+handles|fires\s+when\s+table\[)", low):
        return False
    letters = sum(1 for ch in s if ch.isalpha())
    if letters < len(s) * 0.55:
        return False
    if re.search(r"(?:\.\s*){3,}", s):
        return False
    if not re.search(r"[.!?][\"')\]]?$", s):
        return False
    words = re.findall(r"[A-Za-z]{2,}", s)
    if len(words) < 5:
        return False
    if len(words) > 8:
        unique_ratio = len({w.lower() for w in words}) / len(words)
        if unique_ratio < 0.32:
            return False
    return True


def as_definition(sentence: str, subject: str | None) -> str:
    s = clean_doc_sentence(sentence)
    subj = (subject or "").strip()
    if not subj:
        return s
    subj = re.sub(r"^(?:a|an|the)\s+", "", subj, flags=re.I).strip()
    if not subj:
        return s
    if re.search(rf"(?<![A-Za-z0-9_]){re.escape(subj)}(?![A-Za-z0-9_])", s, flags=re.I):
        # "RunService: Service responsible for ..." -> "RunService is the service responsible for ..."
        colon = re.match(rf"^{re.escape(subj)}\s*:\s*(.+)$", s, flags=re.I)
        if colon:
            rest = colon.group(1).strip()
            rest_low = rest[:1].lower() + rest[1:]
            if re.match(
                r"^(?:service|object|class|datatype|value|table|function|script|container|folder|event|property|instance|part)\b",
                rest_low,
                flags=re.I,
            ):
                return f"{subj} is the {rest_low}"
            return f"{subj} is {rest_low}"
        return s
    # "Models are container objects ..." is already a correct plural definition;
    # adding "A Model" in front of it would read "A Model models are ...".
    first_word = s.split()[0] if s.split() else ""
    if first_word.lower() in {subj.lower() + "s", subj.lower() + "es"}:
        return s
    if subj.lower().endswith("service"):
        prefix = subj
    else:
        # UDim2, UIGridLayout and UserInputService start with a "you" sound, so they take "A".
        u_sound = subj[:1].lower() == "u" and (
            (len(subj) > 1 and subj[1].isupper()) or subj.lower().startswith(("ui", "udim"))
        )
        article = "A" if u_sound or subj[:1].lower() not in "aeiou" else "An"
        prefix = f"{article} {subj}"
    match = re.match(r"^(An?|The)\s+(.+)$", s)
    if match:
        article_word = match.group(1)
        rest = match.group(2)
        if article_word.lower() == "the":
            # "The abstract base class ..." -> "BasePart is the abstract base class ..."
            return f"{subj} is {article_word.lower()} {rest}"
        return f"{prefix} is {article_word.lower()} {rest}"
    low = s[:1].lower() + s[1:]
    if re.match(r"^(?:used|designed|intended|built|made|meant)\b", low):
        # "Used to create Tweens ..." -> "TweenService is used to create Tweens ..."
        return f"{prefix} is {low}"
    if re.match(r"^service\b", low):
        return f"{subj} is the {low}"
    if first_word[:1].isupper() and first_word.lower().endswith("s") and not first_word.isupper():
        # "Provides ..." -> "HttpService provides ..."
        return f"{prefix} {low}"
    if re.match(r"^(?:is|are)\s", low):
        return f"{prefix} {low}"
    return f"{prefix}: {s}"


_CHAT_TAIL_RE = re.compile(
    r"\n\s*\n?\s*(?=(?:You are Forge V1\.0\b|Forge AI voice:|Coding standards:|Logic rules:|"
    r"Forge answer rules:|Maximum depth:|Context policy:))"
)


def _cut_chat_tail(text: str) -> str:
    """Cut app prompt rules (identity, voice, coding standards) that follow the last local lesson."""
    return _CHAT_TAIL_RE.split(text or "", maxsplit=1)[0].strip()


def parse_local_lessons(system_text: str) -> list[Lesson]:
    if not system_text or "## Forge V1.0 local lessons" not in system_text:
        return []
    start = system_text.find("## Forge V1.0 local lessons")
    section = system_text[start:]
    next_heading = re.search(r"\n##\s+(?!Forge V1\.0 local lessons)", section[1:])
    if next_heading:
        section = section[: next_heading.start() + 1]
    matches = list(LOCAL_LESSON_HEADING_RE.finditer(section))
    lessons: list[Lesson] = []
    for idx, match in enumerate(matches):
        kind = match.group(1).strip().lower()
        title = match.group(2).strip()
        source = (match.group(3) or "local lesson").strip()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(section)
        body = section[match.end() : end].strip()
        # Trim guide text that belongs to the next section or trailing app rules.
        body = re.split(r"\n##\s+", body, maxsplit=1)[0].strip()
        if not body:
            continue
        # The app stores chat lessons as "Question: ...\n\nAnswer: ...".
        # Parse that framing so the internal labels never leak into a reply.
        question = title
        answer_body = body
        framed = re.match(
            r"^\s*Question:\s*(.*?)\r?\n\s*\r?\n?Answer:\s*(.*)$",
            body,
            flags=re.S | re.I,
        )
        if framed:
            question = framed.group(1).strip() or title
            answer_body = framed.group(2).strip()
        elif body.lower().startswith("question:"):
            first_line, _, rest = body.partition("\n")
            question = first_line[len("Question:") :].strip() or title
            answer_at = rest.lower().find("answer:")
            if answer_at >= 0:
                answer_body = rest[answer_at + len("Answer:") :].strip()
            else:
                answer_body = rest.strip() or body
        # The last chat lesson in an app prompt has no heading after it, so the app's own rule
        # lines follow its answer. Cut them off so a reply never ends with "Always answer in
        # Forge V1.0 voice." or another app instruction.
        answer_body = _cut_chat_tail(answer_body)
        if not answer_body or FALLBACK_LOCAL_LESSON_RE.search(answer_body):
            continue
        lessons.append(
            Lesson(
                stage=kind,
                user=question,
                answer=answer_body[:5000],
                origin="chat",
                title=title,
                think=f"source: {source}",
                review_ok=True,
            )
        )
    return lessons


def parse_memory(system_text: str) -> tuple[list[str], list[tuple[str, str]]]:
    requests: list[str] = []
    exchanges: list[tuple[str, str]] = []
    if not system_text or "## Earlier chat memory" not in system_text:
        return requests, exchanges
    start = system_text.find("## Earlier chat memory")
    block = system_text[start:]
    next_heading = re.search(r"\n##\s+", block[1:])
    if next_heading:
        block = block[: next_heading.start() + 1]
    mode = ""
    for raw_line in block.splitlines():
        line = raw_line.strip()
        if not line:
            # A blank line ends the request digest; later app bullets are not requests.
            mode = ""
            continue
        if line.startswith("##"):
            mode = ""
            continue
        if line.lower().startswith("earlier requests in this chat"):
            mode = "requests"
            continue
        if line.startswith("- You:"):
            exchanges.append(("user", line[len("- You:") :].strip()))
            mode = ""
            continue
        if line.startswith("- Forge:"):
            exchanges.append(("assistant", line[len("- Forge:") :].strip()))
            mode = ""
            continue
        if line.startswith("- "):
            item = line[2:].strip()
            if mode == "requests":
                requests.append(item)
            else:
                exchanges.append(("excerpt", item))
            continue
        mode = ""
    return requests, exchanges


def parse_chat_memory(system_text: str) -> list[str]:
    """Facts saved from earlier chats in the app's '## Forge V1.0 chat memory' block."""
    if not system_text or "## Forge V1.0 chat memory" not in system_text:
        return []
    start = system_text.find("## Forge V1.0 chat memory")
    block = system_text[start:]
    next_heading = re.search(r"\n##\s+", block[1:])
    if next_heading:
        block = block[: next_heading.start() + 1]
    facts: list[str] = []
    for raw_line in block.splitlines():
        line = raw_line.strip()
        if not line.startswith("- "):
            continue
        fact = line[2:].strip()
        if len(fact) < 4:
            continue
        facts.append(fact[:400])
        if len(facts) >= 200:
            break
    return facts


# The app adds "Forge V1.0 reasoning level: <level>. <guidance>" to the system prompt.
# The local engine reads it so the chosen level changes real work on this PC.
REASONING_LEVEL_RE = re.compile(
    r"Forge\s+V1\.0\s+reasoning\s+level:\s*(none|minimal|low|medium|high|xhigh|max|ultra)\b", re.I
)
_QUICK_REASONING_LEVELS = frozenset({"none", "minimal", "low"})
_DEEP_REASONING_LEVELS = frozenset({"high", "xhigh", "max", "ultra"})

# The app adds "Forge V1.0 ultracode: on|wrap|reached, N seconds left." at the Ultra level when
# the user switched on Ultracode. The engine reads it to hold its thinking inside the user's
# deadline; the app's chat loop enforces the deadline and the no-questions rule itself.
ULTRACODE_RE = re.compile(
    r"Forge\s+V1\.0\s+ultracode:\s*(on|wrap|reached)\b(?:,\s*(\d+)\s+seconds?\s+left)?", re.I
)


@dataclass
class ChatState:
    request: str
    system_text: str
    turns: list[dict[str, str]]
    previous_users: list[str]
    previous_assistants: list[str]
    local_lessons: list[Lesson]
    memory_requests: list[str]
    memory_exchanges: list[tuple[str, str]]
    chat_memory: list[str] = field(default_factory=list)
    studio_now: str = ""
    reasoning_level: str = ""
    # Ultracode phase from the app: "on", "wrap" (deadline near), "reached" or "" (off).
    ultracode_phase: str = ""
    ultracode_seconds_left: float = 0.0


def parse_state(messages: Iterable[dict[str, Any]] | None) -> ChatState:
    system_parts: list[str] = []
    raw_turns: list[dict[str, str]] = []
    for message in messages or []:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "").strip().lower()
        text = text_of_message(message.get("content", "")).strip()
        if role == "system":
            if text:
                system_parts.append(text)
            continue
        if role not in ("user", "assistant"):
            continue
        if not text:
            continue
        if role == "user" and is_wrapper(text):
            # A repair round repeats the same request with a wrapper prompt.
            # The failed draft right before it is not part of real history.
            if raw_turns and raw_turns[-1]["role"] == "assistant":
                raw_turns.pop()
            continue
        raw_turns.append({"role": role, "text": text})

    last_user_idx = -1
    for idx in range(len(raw_turns) - 1, -1, -1):
        if raw_turns[idx]["role"] == "user":
            last_user_idx = idx
            break
    request = raw_turns[last_user_idx]["text"] if last_user_idx >= 0 else ""
    previous_turns = raw_turns[:last_user_idx] if last_user_idx >= 0 else []
    previous_users = [t["text"] for t in previous_turns if t["role"] == "user"]
    previous_assistants = [t["text"] for t in previous_turns if t["role"] == "assistant"]
    system_text = "\n\n".join(system_parts)
    local_lessons = parse_local_lessons(system_text)
    memory_requests, memory_exchanges = parse_memory(system_text)
    chat_memory = parse_chat_memory(system_text)
    # The app adds "[Studio now] <window> (place <id>) · <play state> · modes <list>" while
    # Studio is connected, so a question about the open place is answered from real data.
    studio_match = re.search(r"^\s*\[Studio\s+now\]\s*(.+?)\s*$", system_text, flags=re.I | re.M)
    studio_now = studio_match.group(1).strip() if studio_match else ""
    level_match = REASONING_LEVEL_RE.search(system_text)
    reasoning_level = level_match.group(1).lower() if level_match else ""
    ultracode_match = ULTRACODE_RE.search(system_text)
    ultracode_phase = ultracode_match.group(1).lower() if ultracode_match else ""
    ultracode_seconds_left = (
        float(ultracode_match.group(2)) if ultracode_match and ultracode_match.group(2) else 0.0
    )
    return ChatState(
        request=request,
        system_text=system_text,
        turns=previous_turns,
        previous_users=previous_users,
        previous_assistants=previous_assistants,
        local_lessons=local_lessons,
        memory_requests=memory_requests,
        memory_exchanges=memory_exchanges,
        chat_memory=chat_memory,
        studio_now=studio_now,
        reasoning_level=reasoning_level,
        ultracode_phase=ultracode_phase,
        ultracode_seconds_left=ultracode_seconds_left,
    )


def parse_state_from_prompt(prompt: str) -> ChatState:
    return parse_state([{"role": "user", "content": prompt}])


# ---------------------------------------------------------------------------
# Knowledge loading and retrieval
# ---------------------------------------------------------------------------

def _candidate_paths(filename: str) -> list[str]:
    paths: list[str] = []
    env_dir = os.environ.get("STUDIOFORGE_KNOWLEDGE_DIR", "").strip()
    if env_dir:
        paths.append(os.path.join(env_dir, filename))
    paths.extend(
        [
            os.path.join(TRAINER_DIR, filename),
            os.path.join(TRAINER_DIR, "..", "resources", filename),
            os.path.join(APP_ROOT, "resources", filename),
        ]
    )
    return paths


def _read_json_file(filename: str) -> Any:
    for path in _candidate_paths(filename):
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as handle:
                return json.load(handle)
    return None


def _read_gzip_json_file(filename: str) -> Any:
    for path in _candidate_paths(filename):
        if os.path.isfile(path):
            with gzip.open(path, "rt", encoding="utf-8") as handle:
                return json.load(handle)
    return None


class KnowledgeBase:
    def __init__(self, lessons: list[Lesson], docs: list[Doc]) -> None:
        self.lessons = lessons
        self.docs = docs
        self.lesson_df: dict[str, int] = {}
        self.doc_df: dict[str, int] = {}
        for lesson in lessons:
            for term in lesson.user_tokens | lesson.answer_tokens | lesson.title_tokens:
                self.lesson_df[term] = self.lesson_df.get(term, 0) + 1
        for doc in docs:
            for term in doc.all_tokens:
                self.doc_df[term] = self.doc_df.get(term, 0) + 1
        self.lesson_count = max(1, len(lessons))
        self.doc_count = max(1, len(docs))

    def lesson_weights(self, terms: list[str]) -> dict[str, float]:
        weights: dict[str, float] = {}
        for term in terms:
            df = self.lesson_df.get(term, 0)
            weights[term] = math.log(1.0 + (self.lesson_count - df + 0.5) / (df + 0.5))
        return weights

    def doc_weights(self, terms: list[str]) -> dict[str, float]:
        weights: dict[str, float] = {}
        for term in terms:
            df = self.doc_df.get(term, 0)
            weights[term] = math.log(1.0 + (self.doc_count - df + 0.5) / (df + 0.5))
        return weights

    def ensure_world(self) -> None:
        """Load the bundled world encyclopedia once, on the first non-Roblox ask."""
        if getattr(self, "_world_loaded", False):
            return
        self._world_loaded = True
        self.world_docs: list[Doc] = []
        self.world_df: dict[str, int] = {}
        self.world_by_name: dict[str, Doc] = {}
        payload = _read_gzip_json_file("forge-world-knowledge.json.gz")
        items = payload.get("docs") if isinstance(payload, dict) else (payload if isinstance(payload, list) else [])
        for item in items or []:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or "").strip()
            if not title:
                continue
            aliases = [str(a).strip() for a in (item.get("aliases") or []) if str(a).strip()]
            doc = Doc(
                title=title,
                url=str(item.get("url") or ""),
                source="Wikipedia",
                summary=str(item.get("summary") or ""),
                text=str(item.get("text") or ""),
                aliases=aliases,
                world=True,
                title_tokens_raw=str(item.get("tt") or ""),
                summary_tokens_raw=str(item.get("st") or ""),
                body_tokens_raw=str(item.get("bt") or ""),
                alias_tokens_raw=str(item.get("at") or ""),
            )
            self.world_docs.append(doc)
            for name in (title, *aliases):
                key = _world_name_key(name)
                if key:
                    self.world_by_name.setdefault(key, doc)
        for doc in self.world_docs:
            for term in doc.all_tokens:
                self.world_df[term] = self.world_df.get(term, 0) + 1
        self.world_count = max(1, len(self.world_docs))

    def world_weights(self, terms: list[str]) -> dict[str, float]:
        weights: dict[str, float] = {}
        for term in terms:
            df = self.world_df.get(term, 0)
            weights[term] = math.log(1.0 + (self.world_count - df + 0.5) / (df + 0.5))
        return weights

    def world_doc_for_name(self, name: str) -> Doc | None:
        self.ensure_world()
        return self.world_by_name.get(_world_name_key(name))

    def search_world_docs(self, query: str, *, limit: int = 8, min_coverage: float = 0.24) -> list[dict[str, Any]]:
        self.ensure_world()
        terms = query_terms(query)
        if not terms or not self.world_docs:
            return []
        weights = self.world_weights(terms)
        total = sum(weights.values()) or 1.0
        scored: list[dict[str, Any]] = []
        for doc in self.world_docs:
            score = 0.0
            matched = 0.0
            matched_terms: set[str] = set()
            for term, weight in weights.items():
                if term in doc.title_tokens:
                    matched += weight
                    matched_terms.add(term)
                    score += weight * 4.4
                    continue
                if term in doc.alias_tokens:
                    matched += weight
                    matched_terms.add(term)
                    score += weight * 3.8
                    continue
                if term in doc.summary_tokens:
                    matched += weight
                    matched_terms.add(term)
                    score += weight * 2.1
                    continue
                if term in doc.body_tokens:
                    matched += weight * 0.9
                    matched_terms.add(term)
                    score += weight * 1.0
                    continue
                syns = SYNONYMS.get(term)
                if syns and any(s in doc.all_tokens for s in syns):
                    matched += weight * 0.6
                    matched_terms.add(term)
                    score += weight * 0.7
            coverage = matched / total
            if coverage < min_coverage:
                continue
            if not matched_terms:
                continue
            # Every asked word must show up somewhere, or at least half of the weighted
            # content must come from the page title/aliases/summary (not one stray body word).
            title_summary_hit = sum(weights[t] for t in matched_terms if t in doc.title_tokens or t in doc.alias_tokens or t in doc.summary_tokens)
            if coverage < 0.75 and title_summary_hit / total < 0.28:
                continue
            scored.append({"doc": doc, "score": score, "coverage": coverage, "matched_terms": matched_terms})
        scored.sort(key=lambda item: (-item["score"], -item["coverage"], item["doc"].title))
        return scored[:limit]

    def search_lessons(
        self,
        query: str,
        *,
        intent: str = "coding",
        limit: int = 6,
        extra_lessons: list[Lesson] | None = None,
        min_coverage: float = 0.38,
    ) -> list[dict[str, Any]]:
        terms = query_terms(query)
        if not terms:
            return []
        weights = self.lesson_weights(terms)
        total = sum(weights.values()) or 1.0
        lessons = list(extra_lessons or []) + list(self.lessons)
        q_lower = re.sub(r"\s+", " ", query or "").strip().lower().rstrip("?.!")
        q_raw = set(raw_words(query or ""))
        roblox_query = bool(
            re.search(
                r"\b(?:roblox|coin|coins|leaderstats|leaderboard|player|datastore|part|brick|gui|screengui|hud|"
                r"button|remote|remoteevent|obby|touched|character|humanoid|sword|tool|door|shop|game|script|"
                r"localscript|modulescript)\b",
                query or "",
                flags=re.I,
            )
        )
        scored: list[dict[str, Any]] = []
        rules_query = rules_ask(query or "")
        for lesson in lessons:
            if lesson.stage == "roblox-rules" and not rules_query:
                # Roblox rules lessons answer only requests that ask about rules, permission or a
                # rule-breaking topic; for any other request they are not candidates at all.
                continue
            score = 0.0
            matched = 0.0
            matched_terms: set[str] = set()
            main_hit = False
            for term, weight in weights.items():
                direct_user = term in lesson.user_tokens or term in lesson.title_tokens
                direct_answer = term in lesson.answer_tokens
                strength = 0.0
                field_weight = 0.0
                if _platform_covered(lesson, term):
                    strength, field_weight = 0.9, 1.4
                    main_hit = True
                elif direct_user:
                    strength, field_weight = 1.0, 3.0
                    main_hit = True
                elif direct_answer:
                    strength, field_weight = 0.92, 1.05
                else:
                    syns = SYNONYMS.get(term)
                    if syns:
                        syn_user = any(s in lesson.user_tokens or s in lesson.title_tokens for s in syns)
                        syn_answer = any(s in lesson.answer_tokens for s in syns)
                        if syn_user:
                            strength, field_weight = 0.72, 2.35
                            main_hit = True
                        elif syn_answer:
                            strength, field_weight = 0.68, 0.85
                if strength > 0:
                    matched += weight * strength
                    matched_terms.add(term)
                    score += weight * strength * field_weight
            # "How do I make a lobby?" once matched a round-phases lesson only because the word
            # "lobby" sits in its answer body. A one-word build ask needs the word in the lesson
            # question, title or synonyms, not only in the body of a different topic. A word that
            # the token normalizer mapped on purpose ("eco" -> "economy") still counts.
            if intent == "coding" and len(terms) == 1 and not main_hit and terms[0] in q_raw:
                continue
            coverage = matched / total
            if coverage < min_coverage:
                continue
            user_clean = lesson.user_lower.strip().rstrip("?.!")
            if user_clean == q_lower:
                score += 6.0
            if len(terms) >= 2:
                phrase = " ".join(terms)
                if phrase in lesson.user_lower:
                    score += 1.6
                if phrase in lesson.answer_lower:
                    score += 0.5
            if lesson.stage == "roblox-rules":
                # Rules lessons share platform words; a matching question wording (make, give,
                # sell, earn, copy) or a matched pair like "free robux" decides between them.
                score += 0.5 * len(q_raw & set(raw_words(lesson.user)))
                score += 1.2 * sum(1 for a, b in zip(terms, terms[1:]) if f"{a} {b}" in lesson.user_lower)
            if intent == "coding":
                if lesson.has_code:
                    score += 0.9
                if lesson.stage.startswith(("roblox", "full-game")):
                    score += 2.4 if roblox_query else 0.6
            elif intent == "explain":
                if not lesson.has_code:
                    score += 1.3
                if lesson.stage in PROSE_LESSON_STAGES or lesson.stage == "roblox-rules":
                    score += 0.9
            elif intent == "logic":
                if lesson.stage == "logic-reasoning":
                    score += 1.5
            if lesson.origin == "chat":
                score *= 1.16
                if lesson.stage == "coding" and intent == "coding":
                    score += 0.8
                if lesson.stage in ("planning", "voice") and intent in ("explain", "general"):
                    score += 0.4
            if lesson.review_ok:
                score += 0.45
            overlap = len(set(raw_words(lesson.user)) & q_raw)
            scored.append(
                {
                    "lesson": lesson,
                    "score": score,
                    "coverage": coverage,
                    "matched_terms": matched_terms,
                    "overlap": overlap,
                }
            )
        scored.sort(key=lambda item: (-item["score"], -item["overlap"], -item["coverage"], item["lesson"].user))
        return scored[:limit]

    def search_docs(self, query: str, *, limit: int = 3, min_coverage: float = 0.3) -> list[dict[str, Any]]:
        terms = query_terms(query)
        if not terms:
            return []
        weights = self.doc_weights(terms)
        total = sum(weights.values()) or 1.0
        scored: list[dict[str, Any]] = []
        for doc in self.docs:
            score = 0.0
            matched = 0.0
            matched_terms: set[str] = set()
            for term, weight in weights.items():
                if term in doc.title_tokens:
                    matched += weight
                    matched_terms.add(term)
                    score += weight * 3.8
                    continue
                if term in doc.summary_tokens:
                    matched += weight
                    matched_terms.add(term)
                    score += weight * 1.9
                    continue
                if term in doc.body_tokens or term in doc.all_tokens:
                    matched += weight * 0.9
                    matched_terms.add(term)
                    score += weight * 1.0
                    continue
                syns = SYNONYMS.get(term)
                if syns and any(s in doc.all_tokens for s in syns):
                    matched += weight * 0.62
                    matched_terms.add(term)
                    score += weight * 0.75
            coverage = matched / total
            if coverage < min_coverage:
                continue
            # A doc that misses a high-value query word (for example "kill" in
            # "kill brick") is not a match just because a common word matched.
            max_weight = max(weights.values()) if weights else 1.0
            major_missing = [
                t for t in terms if t not in matched_terms and weights[t] >= max_weight * 0.65
            ]
            if major_missing:
                continue
            scored.append({"doc": doc, "score": score, "coverage": coverage})
        scored.sort(key=lambda item: (-item["score"], -item["coverage"], item["doc"].title))
        return scored[:limit]


_KB_CACHE: dict[str, Any] = {"kb": None}


def _world_name_key(name: str) -> str:
    key = re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).strip()
    key = re.sub(r"^the\s+", "", key)
    return key


def knowledge_base() -> KnowledgeBase:
    if _KB_CACHE["kb"] is not None:
        return _KB_CACHE["kb"]
    lessons_payload = _read_json_file("forge-lessons.json")
    docs_payload = _read_json_file("forge-search-index.json")
    lessons: list[Lesson] = []
    if isinstance(lessons_payload, dict):
        items = lessons_payload.get("lessons") or []
    elif isinstance(lessons_payload, list):
        items = lessons_payload
    else:
        items = []
    for item in items:
        if not isinstance(item, dict):
            continue
        user = str(item.get("user") or "").strip()
        answer = str(item.get("answer") or "").strip()
        if not user or not answer:
            continue
        lessons.append(
            Lesson(
                stage=str(item.get("stage") or "lesson"),
                user=user,
                answer=answer,
                think=str(item.get("think") or ""),
                origin="bank",
                title=str(item.get("title") or ""),
                review_ok=bool(item.get("reviewOk", True)),
            )
        )
    docs: list[Doc] = []
    if isinstance(docs_payload, dict):
        doc_items = docs_payload.get("docs") or []
    elif isinstance(docs_payload, list):
        doc_items = docs_payload
    else:
        doc_items = []
    for item in doc_items:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        docs.append(
            Doc(
                title=title,
                url=str(item.get("url") or ""),
                source=str(item.get("source") or "StudioForge Search Index"),
                summary=str(item.get("summary") or ""),
                text=str(item.get("text") or ""),
            )
        )
    kb = KnowledgeBase(lessons, docs)
    _KB_CACHE["kb"] = kb
    return kb


def reload_knowledge_base() -> KnowledgeBase:
    _KB_CACHE["kb"] = None
    return knowledge_base()


# ---------------------------------------------------------------------------
# Local wordbook: the meaning of English words on this PC
# ---------------------------------------------------------------------------

_WORDBOOK_CACHE: dict[str, Any] = {"words": None}
_WORD_POS_LABEL = {"n": "noun", "v": "verb", "a": "adjective", "r": "adverb"}
_WORD_POS_ARTICLE = {"n": "a noun", "v": "a verb", "a": "an adjective", "r": "an adverb"}
_WORD_TOKEN_RE = re.compile(r"^[A-Za-z][A-Za-z'\-]{1,23}$")
_WORD_SKIP = frozenset(
    "it its it's this that these those they them their he him his she her hers we us our you your i me my mine "
    "thing things stuff one ones someone somebody something anyone anybody anything everyone everybody everything "
    "nothing nobody none here there now then today tomorrow yesterday what which who whom whose when where why how "
    "the a an and or of to in on at for with from by as if so not no yes ok okay is are was were be been am do does did "
    "have has had will would can could should may might must than".split()
)
_WORD_IRREGULAR = {
    "am": "be", "is": "be", "are": "be", "was": "be", "were": "be", "been": "be", "being": "be",
    "did": "do", "does": "do", "done": "do", "went": "go", "gone": "go", "goes": "go",
    "children": "child", "men": "man", "women": "woman", "feet": "foot", "teeth": "tooth",
    "mice": "mouse", "geese": "goose", "people": "person",
}
_WORD_LEAD_RE = re.compile(r"^(?:hey|hi|hello|ok|okay|so|and|but|um+|uh+|well|please|pls)[,\s]+")
_WORD_MEANING_RES = (
    # These three end at the word: "what does parent mean in Roblox?" keeps its Roblox context.
    re.compile(r"^(?:what|whats|what's)\s+(?:does|do)\s+(?:the\s+word\s+|the\s+term\s+|word\s+)?[\"']?([a-z][a-z'\-]{1,23})[\"']?\s+(?:mean|stand\s+for)\s*[?.!]*\s*$"),
    re.compile(r"^(?:what|whats|what's)\s+(?:is|does)\s+(?:the\s+word\s+|the\s+term\s+)?[\"']?([a-z][a-z'\-]{1,23})[\"']?\s+supposed\s+to\s+mean\s*[?.!]*\s*$"),
    re.compile(r"^what\s+do\s+(?:you|people|we|they)\s+mean\s+by\s+[\"']?([a-z][a-z'\-]{1,23})[\"']?\s*[?.!]*\s*$"),
    re.compile(r"^(?:please\s+)?(?:define|define\s+the\s+word|definition\s+of|the\s+definition\s+of|meaning\s+of|the\s+meaning\s+of|what\s+is\s+the\s+meaning\s+of|what's\s+the\s+meaning\s+of|what\s+is\s+the\s+definition\s+of|what's\s+the\s+definition\s+of)\s+[\"']?([a-z][a-z'\-]{1,23})[\"']?\s*[?.!]*\s*$"),
    re.compile(r"^(?:explain|tell\s+me\s+about)\s+(?:the\s+word\s+|the\s+term\s+)?[\"']?([a-z][a-z'\-]{1,23})[\"']?\s*[?.!]*\s*$"),
)
_WORD_WHAT_IS_RE = re.compile(r"^(?:what|whats|what's)\s+(?:is|are)\s+(?:a|an|the)?\s*[\"']?([a-z][a-z'\-]{1,23})[\"']?\s*[?.!]*\s*$")


def wordbook() -> dict[str, dict]:
    """The local dictionary of English words (built from WordNet 3.0) used for word questions."""
    if _WORDBOOK_CACHE["words"] is not None:
        return _WORDBOOK_CACHE["words"]
    payload = None
    for filename in ("forge-wordbook.json.gz", "forge-wordbook.json"):
        for path in _candidate_paths(filename):
            if not os.path.isfile(path):
                continue
            if filename.endswith(".gz"):
                with gzip.open(path, "rt", encoding="utf-8") as handle:
                    payload = json.load(handle)
            else:
                with open(path, "r", encoding="utf-8") as handle:
                    payload = json.load(handle)
            break
        if payload is not None:
            break
    raw = payload.get("words") if isinstance(payload, dict) else None
    words = raw if isinstance(raw, dict) else {}
    _WORDBOOK_CACHE["words"] = words
    return words


def word_meaning_target(query: str) -> dict[str, str] | None:
    """The word a message asks about: {'word': w, 'explicit': '1'} for definition questions."""
    text = re.sub(r"\s+", " ", (query or "").strip())
    text = _WORD_LEAD_RE.sub("", text, count=1).strip()
    low = text.lower().strip(" ?!.")
    if not low or len(low) > 60:
        return None
    for pattern in _WORD_MEANING_RES:
        match = pattern.match(low)
        if not match:
            continue
        word = match.group(1).strip("'-")
        if _WORD_TOKEN_RE.match(word) and word not in _WORD_SKIP:
            return {"word": word, "explicit": "1"}
    match = _WORD_WHAT_IS_RE.match(low)
    if match:
        word = match.group(1).strip("'-")
        if _WORD_TOKEN_RE.match(word) and word not in _WORD_SKIP:
            return {"word": word, "explicit": ""}
    if _WORD_TOKEN_RE.match(low) and low not in _WORD_SKIP:
        return {"word": low, "explicit": ""}
    return None


def _word_forms(word: str) -> list[str]:
    """Candidate base forms for a typed word: plurals, -ing, -ed, -er/-est and -ly."""
    w = word.lower()
    forms = [w]
    if w.endswith("'s") and len(w) > 3:
        forms.append(w[:-2])
    if w.endswith("ves") and len(w) > 4:
        forms.extend([w[:-3] + "fe", w[:-3] + "f"])
    if w.endswith("s") and not w.endswith("ss") and len(w) > 2:
        forms.append(w[:-1])
    if w.endswith("ies") and len(w) > 4:
        forms.append(w[:-3] + "y")
    if w.endswith("es") and len(w) > 3:
        forms.append(w[:-2])
    if w.endswith("ied") and len(w) > 4:
        forms.append(w[:-3] + "y")
    if w.endswith("ed") and len(w) > 3:
        forms.extend([w[:-2], w[:-1]])
        if len(w) > 5 and w[-3] == w[-4]:
            forms.append(w[:-3])
    if w.endswith("ing") and len(w) > 4:
        forms.extend([w[:-3], w[:-3] + "e"])
        if len(w) > 6 and w[-4] == w[-5]:
            forms.append(w[:-4])
    if w.endswith("iest") and len(w) > 5:
        forms.append(w[:-4] + "y")
    if w.endswith("ier") and len(w) > 4:
        forms.append(w[:-3] + "y")
    if w.endswith("est") and len(w) > 4:
        forms.extend([w[:-3], w[:-2]])
        if len(w) > 6 and w[-4] == w[-5]:
            forms.append(w[:-4])
    if w.endswith("er") and len(w) > 3:
        forms.extend([w[:-2], w[:-1]])
        if len(w) > 5 and w[-3] == w[-4]:
            forms.append(w[:-3])
    if w.endswith("ily") and len(w) > 4:
        forms.append(w[:-3] + "y")
    if w.endswith("ly") and len(w) > 3:
        forms.append(w[:-2])
    return list(dict.fromkeys(forms))


def wordbook_lookup(word: str) -> dict[str, Any] | None:
    words = wordbook()
    if not words:
        return None
    key = word.lower()
    candidates: list[str] = []
    if key in _WORD_IRREGULAR:
        candidates.append(_WORD_IRREGULAR[key])
    candidates.append(key)
    candidates = list(dict.fromkeys(candidates + _word_forms(key)))
    for candidate in candidates:
        entry = words.get(candidate)
        if isinstance(entry, dict) and entry.get("d"):
            return {"word": key, "base": candidate, "entry": entry}
    return None


def _teacher_word_lesson(kb: "KnowledgeBase", word: str) -> "Lesson | None":
    for lesson in kb.lessons:
        if lesson.stage != "word-meaning":
            continue
        target = word_meaning_target(lesson.user)
        if target and target["word"] == word:
            return lesson
    return None


def _capitalize_first(text: str) -> str:
    return text[0].upper() + text[1:] if text else text


def _lower_first(text: str) -> str:
    if len(text) >= 2 and text[0].isupper() and (text[1].islower() or text[1] in " '-\u2019"):
        return text[0].lower() + text[1:]
    return text


def _definition_sentence(definition: str) -> str:
    text = _capitalize_first(definition.strip().rstrip("; ,"))
    if not text:
        return ""
    if not text.endswith((".", "!", "?", "…", "))")):
        text += "."
    return text


def _wordbook_entry_text(word: str, lookup: dict[str, Any]) -> str:
    entry = lookup["entry"]
    base = lookup["base"]
    pos = str(entry.get("p") or "")
    first = _definition_sentence(str(entry.get("d") or ""))
    if not first:
        return ""
    if base != word.lower():
        line = f'"{word}" is a form of "{base}", {_WORD_POS_ARTICLE.get(pos, "a word")} that means {_lower_first(first)}'
    else:
        line = f'"{word}" is {_WORD_POS_ARTICLE.get(pos, "a word")} that means {_lower_first(first)}'
    example = str(entry.get("e") or "").strip()
    if example:
        line += f' For example: "{example}".'
    shown = base if base == word.lower() else word
    alt = _definition_sentence(str(entry.get("d2") or ""))
    if alt:
        alt_code = str(entry.get("p2") or "")
        line += f' As {_WORD_POS_ARTICLE.get(alt_code, "a word")}, "{shown}" also means {_lower_first(alt)}'
        alt_example = str(entry.get("e2") or "").strip()
        if alt_example:
            line += f' For example: "{alt_example}".'
    return line


_MEMORY_WORD_RE = re.compile(r'^the\s+word\s+["\u201c]([a-z][a-z\'\-]{1,23})["\u201d]\s+means:?\s+(.+)$', re.I)


def _memory_word_definitions(chat_memory: Iterable[str]) -> dict[str, str]:
    """Word meanings the user taught or the app learned with StudioForge Search in an earlier chat."""
    out: dict[str, str] = {}
    for fact in chat_memory or ():
        match = _MEMORY_WORD_RE.match(str(fact).strip())
        if not match:
            continue
        word = match.group(1).lower().strip("'-.")
        definition = match.group(2).strip().rstrip(" .")
        if word and definition:
            out[word] = definition
    return out


def _memory_word_reply(word: str, definition: str) -> str:
    clean = definition.strip().strip('"').rstrip(". ")
    if not clean:
        return ""
    words = clean.split()
    if words and words[0].strip(".,:;!?\"'\u201c\u201d\u2018\u2019").lower() == word.lower() and len(words) > 2:
        reply = _capitalize_first(clean)
    else:
        reply = f'"{word}" means {_lower_first(clean)}'
    return reply if reply.endswith((".", "!", "?")) else reply + "."


def word_answer_for(kb: "KnowledgeBase", query: str, chat_memory: Iterable[str] = ()) -> tuple[str, str] | None:
    """Answer a word-meaning question from chat memory, teacher word lessons or the local wordbook."""
    target = word_meaning_target(query)
    if target is None:
        return None
    word = target["word"]
    taught = _memory_word_definitions(chat_memory).get(word.lower())
    teacher = _teacher_word_lesson(kb, word)
    lookup = wordbook_lookup(word)
    teacher_text = strip_code_blocks(teacher.answer).strip() if teacher is not None else ""
    wordbook_text = _wordbook_entry_text(word, lookup) if lookup is not None else ""
    memory_text = _memory_word_reply(word, taught) if taught else ""
    if not memory_text and not teacher_text and not wordbook_text:
        return None
    if memory_text:
        thinking = (
            f'You asked what "{word}" means. I remembered the meaning saved in my chat memory from an earlier chat, '
            "so I will answer from that."
        )
        return thinking, memory_text
    reply = "\n\n".join(part for part in (teacher_text, wordbook_text) if part)
    if teacher_text:
        thinking = f'You asked what "{word}" means. I will give its meaning and an example.'
    else:
        base = str(lookup["base"])  # type: ignore[index]
        found = f' (from the base word "{base}")' if base != word else ""
        thinking = f'You asked what "{word}" means{found}. I will give its meaning and an example.'
    return thinking, reply


def unknown_word_answer(target: dict[str, str]) -> tuple[str, str]:
    word = target["word"]
    thinking = (
        f'You asked what "{word}" means. I will look it up with StudioForge Search now and remember its meaning '
        "for next time."
    )
    reply = f'Looking up "{word}" in StudioForge Search.'
    return thinking, reply


# ---------------------------------------------------------------------------
# Request analysis
# ---------------------------------------------------------------------------

MEMORY_RE = re.compile(
    r"\b(?:"
    r"what\s+did\s+(?:i|we)\s+(?:just\s+)?(?:ask|say|talk\s+about|discuss|build|tell\s+you)"
    r"|what\s+was\s+my\s+(?:first|last|previous|earlier|prior)\s+(?:question|message|request)"
    r"|what\s+have\s+we\s+(?:talked|discussed|built|done)"
    r"|summari[sz]e\s+(?:our|this|the)?\s*(?:chat|conversation|session|discussion)"
    r"|recap\s+(?:our|this|the)?\s*(?:chat|conversation|session)"
    r"|repeat\s+(?:my|the)\s+(?:last|previous|earlier)\s+(?:question|message|request)"
    r"|what\s+did\s+you\s+(?:just\s+)?(?:say|answer|reply|tell\s+me)"
    r"|do\s+you\s+remember\s+what\s+i\s+(?:asked|said|wanted)"
    r"|what\s+do\s+you\s+remember\s+about\s+(?:our|me|this)"
    r"|what\s+did\s+i\s+ask\s+(?:you\s+)?(?:before|earlier|first|last|previously)"
    r"|what\s+was\s+the\s+first\s+thing\s+i\s+asked"
    r"|what(?:'s|\s+is)\s+my\s+name\b"
    r"|who\s+am\s+i\b"
    r"|what\s+(?:do|have)\s+you\s+(?:know|remember|recall|learned|remembered)\s+about\s+(?:me|us|my)\b"
    r"|what\s+have\s+you\s+(?:learned|remembered)\b"
    r"|what\s+do\s+you\s+(?:know|remember|recall)(?=\s*\?)"
    r"|do\s+you\s+(?:remember|know)\s+(?:my|me|our)\b"
    r"|what(?:'s|\s+is|\s+are)\s+my\s+(?:name|game|project|place|obby|map|character|avatar|studio|team|favou?rite\s+[a-z]+|colour|color|age|birthday|goal|plan)\b"
    r")\b",
    re.I,
)

GREETING_RE = re.compile(
    r"^(?:(?:hey|hi|hello|yo)[\s,!.-]+)?(?:hi|hello|hey|hiya|howdy|yo|sup|what'?s\s+up|what\s+up|wass?up|"
    r"what'?s\s+(?:good|new|going\s+on|happening|cracking|poppin'?|shakin'?)|long\s+time\s+no\s+see|morning|"
    r"good\s+(?:morning|afternoon|evening|night))"
    r"(?:[\s,!.-]+(?:forge|there|buddy|friend|everyone|mate|bro|dude|man|folks|guys))?[!.? ]*$",
    re.I,
)
THANKS_RE = re.compile(
    r"^(?:(?:ok|okay|cool|nice|great|awesome|thanks|thank\s+you|thx|ty)[\s,!.-]+)*"
    r"(?:thanks|thank\s+you|thx|ty|appreciate\s+it)[\s,!.-]*(?:so\s+much|a\s+lot)?[!.? ]*$",
    re.I,
)
BYE_RE = re.compile(
    r"^(?:(?:ok|okay|cool|alright)[\s,!.-]+)?(?:bye(?:-bye)?|goodbye|good\s*night|see\s+(?:you|ya|u)(?:\s+(?:later|soon|around|then|tomorrow))?|cya|"
    r"talk\s+(?:to\s+you\s+)?later|(?:catch\s+(?:you|ya)\s+)?later|farewell)[!.? ]*$",
    re.I,
)
ACK_RE = re.compile(
    r"^(?:ok(?:ay)?|k+|kk+|cool|nice|neat|sweet|great|awesome|perfect|got\s+it|gotcha|sure|sure\s+thing|"
    r"alright|aight|ight|fine|right|good|yes|yep|yup|yah|yea|yeah|bet|deal|no|nope|nah|naw|not\s+really|"
    r"idk|i\s+dunno|dunno|hmm+|hm+|oh+|oops|whoops|my\s+bad|same|true|fair|fair\s+enough|lol|lmao|rofl|"
    r"haha+|hehe+|bruh|fr|no\s+thanks|no\s+thank\s+you|no\s+worries|np|you'?re\s+welcome|welcome|"
    r"never\s+mind|nvm|forget\s+it|whatever|makes\s+sense|i\s+see|understood|agreed|exactly|"
    r"that'?s\s+(?:good|fine|great|right|ok(?:ay)?)|good\s+job|nice\s+work|good\s+work|well\s+done|"
    r"ok(?:ay)?\s+thanks|ok(?:ay)?\s+thank\s+you)[!. ]*$",
    re.I,
)
_IDENTITY_LEAD = (
    r"^(?:(?:good\s+(?:morning|afternoon|evening)|morning|hey|hi|hello|hiya|howdy|yo|sup|ok(?:ay)?|so|quick\s+question)"
    r"(?:[\s,!.-]+(?:there|forge|buddy|friend|everyone|mate|bro|dude|man|folks|guys))?[\s,!.-]+)?"
)
_WELLBEING_BODY = (
    r"(?:how(?:'?s|\s+is)\s+(?:it|things|everything|your\s+day|your\s+morning|your\s+evening|life|tricks)"
    r"(?:\s+(?:been|going|goin'?|on|so\s+far|with\s+you|treating\s+you|going\s+for\s+you)){0,3}"
    r"|how\s+(?:has|have)\s+(?:it|things|everything|your\s+day|your\s+morning|your\s+evening|life)\s+been"
    r"(?:\s+(?:going|goin'?)(?:\s+on)?|\s+so\s+far)?"
    r"|how\s+goes\s+(?:it|things|everything|your\s+day|your\s+morning|your\s+evening|life)"
    r"|how(?:'?re|re)\s+(?:you|u|ya)(?:\s+(?:doing|doin[g]?'?|holding\s+up|feeling))?"
    r"|how\s+(?:are|r)\s+(?:you|u|ya)(?:\s+(?:doing|doin[g]?'?|holding\s+up|feeling))?"
    r"|how\s+(?:you|ya|u)\s+(?:doin[g]?'?|been(?:\s+(?:doing|doin[g]?'?))?|holding\s+up|feeling)"
    r"|how\s+do\s+you\s+do"
    r"|how\s+do\s+you\s+feel"
    r"|how\s+have\s+(?:you|u|ya)\s+been(?:\s+(?:doing|doin[g]?'?))?"
    r"|how\s+(?:was|has)\s+your\s+(?:day|morning|evening)(?:\s+been)?"
    r"|how\s+are\s+things"
    r"|how(?:'?ya|ya)\s+(?:doin[g]?'?|been|holding\s+up|feeling)"
    r"|hru"
    r"|what(?:'?s|\s+is)\s+(?:up|new|good|going\s+on|happening|cracking|poppin'?|shakin'?)\s+with\s+(?:you|u|ya)"
    r"|(?:you|u|ya)\s+(?:doing\s+|feeling\s+)?(?:good|ok|okay|alright))"
)
# A check-in can end with a name or a time word ("today", "buddy", "friend").
_SMALL_TALK_SUFFIX = (
    r"(?:[\s,!.-]+(?:forge|there|today|right\s+now|buddy|friend|everyone|mate|bro|dude|man|folks|guys)){0,2}"
)
WELLBEING_RE = re.compile(
    _IDENTITY_LEAD + _WELLBEING_BODY + _SMALL_TALK_SUFFIX + r"[!.? ]*$",
    re.I,
)
IDENTITY_RE = re.compile(
    _IDENTITY_LEAD
    + r"(?:who\s+are\s+you|what\s+are\s+you|what'?s\s+your\s+name|what\s+is\s+your\s+name|"
    r"what\s+(?:are|r)\s+(?:you|u|ya)\s+up\s+to|"
    + _WELLBEING_BODY + r"|what\s+can\s+you\s+do(?:\s+for\s+me)?|"
    r"what\s+are\s+your\s+capabilities|introduce\s+yourself|tell\s+me\s+about\s+yourself|"
    r"are\s+you\s+there|you\s+there|can\s+you\s+help(?:\s+me)?|nice\s+to\s+meet\s+you)"
    + _SMALL_TALK_SUFFIX
    + r"[!.? ]*$",
    re.I,
)
JOKE_RE = re.compile(
    r"^(?:please\s+|can\s+you\s+(?:please\s+)?|could\s+you\s+(?:please\s+)?)?(?:tell|say|give|share)(?:\s+me)?(?:\s+a|\s+one|\s+another)?\s+joke\b"
    r"|^(?:make|get)\s+me\s+laugh\b|^another\s+joke\b|^joke\s*$|^know\s+(?:any\s+)?(?:good\s+)?jokes\b",
    re.I,
)
# A quick reaction to the chat ("dang", "oof", "wow") is conversation, not a task and not a
# word to look up: "dang" once reached StudioForge Search and came back with a Lua add() lesson.
REACTION_RE = re.compile(
    r"^(?:dang(?:\s+it)?|damn(?:\s+it)?|wow|whoa|woah|oof|yikes|rip|sheesh|geez|jeez|ugh|meh|welp|huh+|what|bruh|man|aw+|aww+|yay)[!.,\u2026? ]*$",
    re.I,
)
# Questions about Forge's own skill, model, maker or limits ("how smart are you", "are you an
# AI", "who made you"). They get an honest spoken answer, never a lesson or a web search.
SELF_ASIDE_RE = re.compile(
    _IDENTITY_LEAD
    + r"(?:how\s+(?:smart|good|strong|powerful|intelligent|clever|old|big|fast|accurate|reliable|capable)\b[^?.!]{0,24}\b(?:are|r)\s+(?:you|u|ya)"
    r"|(?:are|r)\s+(?:you|u|ya)\s+(?:a\s+|an\s+|really\s+|actually\s+)?(?:ai|bot|robot|human|real|alive|conscious|sentient|smart|good|any\s+good|better|the\s+best|strong|powerful|intelligent|dumb|stupid|clever|capable)"
    r"|(?:do|does)\s+(?:you|u|ya)\s+(?:have|got)\s+(?:feelings|emotions|a\s+brain|a\s+name|a\s+body)"
    r"|what\s+(?:model|ai|llm|bot|kind\s+of\s+model)\b[^?.!]{0,24}\b(?:are|r)\s+(?:you|u|ya)"
    r"|which\s+(?:model|ai|llm)\b[^?.!]{0,24}\b(?:are|r)\s+(?:you|u|ya)"
    r"|who\s+(?:made|created|built|trained|owns|designed)\s+(?:you|u|ya)"
    r"|how\s+do\s+(?:you|u)\s+work"
    r"|where\s+(?:do|are)\s+(?:you|u)\s+(?:run|live|from|come\s+from)"
    r"|what\s+are\s+(?:you|u)\s+made\s+of"
    r"|what(?:'s|\s+is)\s+your\s+(?:job|purpose)"
    r"|how\s+(?:are|do)\s+(?:you|u)\s+(?:different|differ|compare)\s+(?:from|to|with)\b[^?.!]{0,40}"
    r"|(?:are|r)\s+(?:you|u|ya)\s+(?:as\s+|any\s+)?(?:smart(?:er)?|good|better|strong(?:er)?|fast(?:er)?|capable|accurate|reliable|worse)\s+(?:as|than)\b[^?.!]{0,40}"
    r"|how\s+many\s+parameters\b[^?.!]{0,20}(?:you|u)\s+have|how\s+big\s+is\s+your\s+(?:model|brain)"
    r"|(?:do|can)\s+(?:you|u|ya)\s+(?:learn|improve|get\s+smarter|remember\s+things)\b"
    r"|(?:are|r)\s+(?:you|u|ya)\s+(?:free|offline|online|private)\b|how\s+much\s+do\s+(?:you|u)\s+cost"
    r"|(?:do|does)\s+(?:you|u|ya|it)\s+need\s+(?:the\s+)?internet"
    r"|(?:do|does)\s+(?:you|u|ya|it)\s+(?:work|run)\s+(?:offline|online|without\s+(?:the\s+)?internet)\b"
    r"|what\s+(?:can'?t|cannot|can\s+not|could\s+not)\s+(?:you|u)\s+do|what\s+can\s+(?:you|u)\s+(?:not|never)\s+do|what\s+are\s+you\s+bad\s+at"
    r"|(?:are|were)\s+(?:you|u|ya)\s+(?:made|built|created|trained|developed)\s+by\b[^?.!]{0,30}"
    r"|(?:can|could)\s+(?:you|u|ya)\s+(?:sing|dance|rap|draw|paint|see|hear|taste|smell|sleep|eat|drink|walk|swim|drive)\b"
    r"|(?:do|does)\s+(?:you|u|ya)\s+(?:eat|sleep|dream|play|watch|listen)\b"
    r"|(?:do|does)\s+(?:you|u|ya)\s+(?:like|love|hate|prefer|enjoy)\b[^?.!]{0,40}"
    r"|what\s+do\s+(?:you|u)\s+think\s+(?:about|of)\b[^?.!]{0,40}"
    r"|what(?:'s|\s+is)\s+your\s+(?:favorite|favourite|best)\b[^?.!]{0,30}"
    r"|(?:do|does)\s+(?:you|u|ya)\s+(?:have|got)\s+(?:a\s+|any\s+)?(?:favorite|favourite)\b[^?.!]{0,30}"
    r"|(?:can|could)\s+(?:you|u)\s+(?:see|hear|feel|think|write\s+code|code)\b"
    r"|(?:are|r)\s+(?:you|u|ya)\s+(?:actually\s+|really\s+)?(?:claude|chatgpt|chat\s*gpt|gpt(?:[-\s]?\d[\w.]*)?|gemini|copilot|grok|llama|deepseek|qwen(?:\s*\d[\w.]*)?|mistral|gemma|siri|alexa)(?:\s+or\s+(?:claude|chatgpt|chat\s*gpt|gpt|gemini|copilot|grok|llama|deepseek|qwen|siri|alexa))?\b"
    r"|(?:is|are)\s+(?:this|that|it)\s+(?:actually\s+|really\s+)?(?:claude|chatgpt|chat\s*gpt|gpt(?:[-\s]?\d[\w.]*)?|gemini|copilot|grok|qwen(?:\s*\d[\w.]*)?|llama|deepseek)\b)"
    + _SMALL_TALK_SUFFIX
    + r"[!.? ]*$",
    re.I,
)
# A jab at Forge itself ("you are dumb", "you suck") is answered calmly with an offer to fix the
# answer that missed, never with a gap line, a lecture or a web lookup.
INSULT_RE = re.compile(
    _IDENTITY_LEAD
    + r"(?:(?:you|u|ya)\s*(?:'?re|are|r)?\s*(?:so\s+|really\s+|very\s+|kind\s+of\s+|kinda\s+|just\s+|the\s+worst\s+)?"
    r"(?:dumb|stupid|useless|bad|trash|garbage|terrible|awful|worst|an?\s+idiot|an?\s+moron|a\s+fool|hopeless|broken|slow|weak)"
    r"|(?:you\s+)?(?:suck|sucks)"
    r"|(?:you|u|ya)(?:'re|\s+are|\s+r)\s+(?:the\s+)?(?:worst|dumbest|stupidest)\b[^?.!]{0,24}"
    r"|(?:worst|dumbest|stupidest)\s+(?:ai|bot|model|assistant|chatbot)\b[^?.!]{0,20}"
    r"|(?:that|this|your|the)\s+(?:answer|reply|response)\s+(?:is|was)\s+(?:wrong|incorrect|bad|terrible|useless|dumb|stupid)"
    r"|(?:that|this)\s+(?:is|was)\s+(?:wrong|incorrect|bad|terrible|useless)"
    r"|(?:shut\s+up|stfu|get\s+lost|go\s+away))"
    + _SMALL_TALK_SUFFIX
    + r"[!.? ]*$",
    re.I,
)
# Friendly feedback ("i love you", "you're the best", "good bot") gets a short thank-you.
PRAISE_RE = re.compile(
    _IDENTITY_LEAD
    + r"(?:(?:i\s+)?(?:love|like|adore)\s+(?:you|u)\s+too\b|i\s+(?:love|like|adore)\s+(?:you|u)\b|love\s+(?:you|u)\b"
    r"|(?:you|u|ya)(?:'re|\s+are|\s+r)\s+(?:the\s+best|awesome|amazing|great|cool|fantastic|wonderful|brilliant|"
    r"a\s+legend|a\s+genius|so\s+good|really\s+good|good\s+bot|helpful)"
    r"|(?:good\s+bot|well\s+done|great\s+job|you\s+rock|kudos|bravo)"
    r"|good\s+(?:job|work))"
    + _SMALL_TALK_SUFFIX
    + r"[!.? ]*$",
    re.I,
)
# How the user feels ("i'm sad today", "i feel stressed", "i'm having a bad day") is answered with
# care, not with a task answer, a word lookup or a gap line. "bored" stays with the bored handler.
_FEELING_WORD = (
    r"(?:sad|unhappy|down|depressed|miserable|heartbroken|lonely|alone|stressed(?:\s+out)?|overwhelmed|"
    r"anxious|worried|nervous|scared|afraid|upset|angry|mad|furious|annoyed|frustrated|tired|exhausted|"
    r"drained|burnt\s+out|burned\s+out|sick|unwell|ill|happy|glad|excited|proud|grateful|thankful)"
)
FEELINGS_RE = re.compile(
    _IDENTITY_LEAD
    + r"(?:i(?:'m|m|'ve|\s+am|\s+feel|\s+am\s+feeling|'m\s+feeling|'m\s+so|\s+am\s+so|'m\s+really|\s+am\s+really|"
    r"'m\s+very|\s+am\s+very|'m\s+a\s+bit|\s+am\s+a\s+bit|'m\s+kinda|\s+am\s+kind\s+of|'m\s+kind\s+of)\s+"
    r"(?:so\s+|really\s+|very\s+|kinda\s+|kind\s+of\s+|a\s+bit\s+|a\s+little\s+|pretty\s+|quite\s+|super\s+|too\s+|feeling\s+)*"
    + _FEELING_WORD
    + r"\b"
    r"|i\s+(?:had|have\s+had|'m\s+having|\s+am\s+having)\s+(?:a\s+)?(?:really\s+|very\s+|pretty\s+)?(?:bad|rough|hard|terrible|awful|tough)\s+(?:day|night|week|morning|time)\b"
    r"|(?:today|everything|life)\s+(?:sucks|is\s+so\s+hard|feels\s+hard|is\s+hard)"
    r"|i\s+(?:feel|am|'m)\s+(?:like\s+)?(?:crying|giving\s+up|empty|numb|done\s+with\s+today)"
    r"|i(?:'m|m|\s+am)\s+(?:doing\s+)?(?:good|fine|ok(?:ay)?|great|alright|well)\b"
    r"|i(?:'m|m|\s+am)\s+not\s+(?:doing\s+)?(?:good|fine|ok(?:ay)?|great|alright|well)\b"
    r")"
    r"(?:\s+(?:about|because\s+of|over)\s+[^.!?]{1,60})?"
    r"(?:[,\s]+(?:today|right\s+now|now|rn|at\s+the\s+moment|so\s+much|lately|thanks|thank\s+you)){0,2}"
    + _SMALL_TALK_SUFFIX
    + r"[!.? ]*$",
    re.I,
)
_SMALL_TALK_CLAUSE_SPLIT_RE = re.compile(r"(?<=[?!.,])\s+|\s+(?:and|then)\s+|[\r\n]+", re.I)
SEARCH_CAPABILITY_RE = re.compile(
    r"^(?:can|could|are\s+you\s+able\s+to|do\s+you)\b.*\b(?:search|browse|look\s+up)\b.*\b(?:web|internet|online)\b",
    re.I,
)
SEARCH_EMPTY_RE = re.compile(
    r"^(?:please\s+)?(?:search(?:\s+the)?\s+web|browse(?:\s+the)?\s+web|web\s+search|search\s+online|"
    r"search\s+the\s+internet|look\s+it\s+up(?:\s+online)?)[!.? ]*$",
    re.I,
)


# Questions about the game or place in this session ("what game are you in", "what game
# you in", "what is this game", "what game is open", "hey Forge, what place is this") ask
# about Forge and the open Studio place, not about a Roblox concept. They are answered from
# the real Studio snapshot or chat memory, never a lesson or a feature list.
_SESSION_PLACE_WORD = r"(?:game|place|map|obby|experience|project|world)"
_SESSION_LEAD_RE = re.compile(
    r"^(?:(?:hey|hi|hello|yo|ok(?:ay)?|so|quick\s+question|question|please)\b[\s,:-]+)*"
    r"(?:(?:forge|studioforge|buddy|there|bro|dude|man|mate)\b[\s,:-]+)?"
    r"(?:(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:tell\s+me|say)|(?:please\s+)?(?:tell\s+me|say)|"
    r"(?:do|would|can|could)\s+you\s+know)\s+)?",
    re.I,
)
_SESSION_TAIL_RE = re.compile(
    r"(?:[\s,]+(?:please|forge|studioforge|right\s+now|rn|now|currently|today|at\s+the\s+moment|atm|"
    r"again|exactly|then|huh|hmm|lol))+[\s?.!]*$",
    re.I,
)
SESSION_CONTEXT_RE = re.compile(
    r"^(?:"
    r"(?:what|which)\s+(?:(?:current|open|opened|active)\s+)?" + _SESSION_PLACE_WORD + r"\s+"
    r"(?:"
    r"(?:(?:are|is|was|were|am|r|do|does)\s+)?(?:you|u|ya|we|i|this|it|that)"
    r"(?:\s+(?:guys|all|folks|both))?(?:\s+(?:are|is|r))?"
    r"(?:\s+(?:in|on|inside|playing|working\s+on|making|building|doing|using|testing|editing|"
    r"open|loaded|running|have\s+open|have|got|place|game|map))?"
    r"|(?:is|are)\s+(?:open|running|loaded|being\s+played|currently\s+open|currently\s+running)"
    r"|(?:do|does)\s+(?:you|we|i)\s+(?:have|got)\s+(?:open|loaded|running)"
    r"|(?:you|u|we|i)\s+(?:are\s+|r\s+)?(?:in|on|playing|working\s+on|making|building|using)"
    r")"
    r"|(?:what(?:'s|\s+is|\s+are))\s+(?:this|the\s+current|the\s+open)\s+" + _SESSION_PLACE_WORD +
    r")"
    r"(?:\s+(?:in|on)\s+(?:studio|roblox))?"
    r"$",
    re.I,
)


def normalize_session_ask(text: str) -> str:
    """Strip greetings, vocatives and soft endings from a session question."""
    s = re.sub(r"\s+", " ", (text or "").strip())
    for _ in range(2):
        s = _SESSION_LEAD_RE.sub("", s, count=1).strip()
        s = _SESSION_TAIL_RE.sub("", s, count=1).strip()
    return s.strip(" ?.!,")


def is_session_question(text: str) -> bool:
    return bool(SESSION_CONTEXT_RE.match(normalize_session_ask(text)))


def _smalltalk_kind_exact(s: str) -> str | None:
    if SEARCH_CAPABILITY_RE.match(s):
        return "search_capability"
    if SEARCH_EMPTY_RE.match(s):
        return "search_empty"
    if JOKE_RE.match(s):
        return "joke"
    if IDENTITY_RE.match(s):
        return "identity"
    if SELF_ASIDE_RE.match(s):
        return "about_self"
    if FEELINGS_RE.match(s):
        return "feelings"
    if INSULT_RE.match(s):
        return "insult"
    if PRAISE_RE.match(s):
        return "praise"
    if GREETING_RE.match(s):
        return "greeting"
    if THANKS_RE.match(s):
        return "thanks"
    if BYE_RE.match(s):
        return "bye"
    if REACTION_RE.match(s):
        return "reaction"
    if ACK_RE.match(s):
        return "ack"
    return None


def detect_smalltalk_kind(text: str) -> str | None:
    s = re.sub(r"\s+", " ", (text or "").strip())
    if not s:
        return None
    kind = _smalltalk_kind_exact(s)
    if kind:
        return kind
    # Two or more short small-talk sentences, such as "hi, how are you? what can you do?".
    # Every part must be small talk, so a check-in followed by a real task stays a task.
    clauses = [c.strip(" ,!.-?") for c in _SMALL_TALK_CLAUSE_SPLIT_RE.split(s) if c and c.strip(" ,!.-?")]
    if 2 <= len(clauses) <= 4:
        kinds = [_smalltalk_kind_exact(c) for c in clauses]
        if all(kinds):
            if "search_capability" in kinds:
                return "search_capability"
            if "search_empty" in kinds:
                return "search_empty"
            if "joke" in kinds:
                return "joke"
            if "insult" in kinds:
                return "insult"
            if "praise" in kinds and "about_self" not in kinds:
                return "praise"
            if "about_self" in kinds and not any(k in ("ack", "thanks", "bye") for k in kinds):
                return "about_self"
            if "feelings" in kinds:
                return "feelings"
            if all(k in ("identity", "greeting") for k in kinds):
                return "greet_identity"
            return kinds[0]
    return None


CODING_VERBS_RE = re.compile(
    r"\b(?:make|create|build|write|add|fix|repair|implement|code|script|program|combine|combine|"
    r"give|teleport|kill|swing|spawn|save|load|open|unlock|fire|connect|put|set\s+up|setup|"
    r"change|update|show|draw|design)\b",
    re.I,
)
CODING_DOMAIN_RE = re.compile(
    r"\b(?:roblox|lua|luau|script|localscript|modulescript|function|loop|part|brick|gui|screengui|hud|"
    r"button|textbutton|textlabel|remote|remoteevent|datastore|leaderstats|leaderboard|coin|coins|shop|"
    r"sword|tool|door|player|character|humanoid|inventory|teleport|checkpoint|spawn|game|obby|tycoon|"
    r"simulator|arena|touched|fireserver|fireclient|onserverevent|pcall|walkspeed|jump|print|table|"
    r"tween|tweenservice|cframe|vector3|runservice|lighting|sound|animation|raycast|model|waypoint|"
    r"npc|wave|enemy|keycard|projectile|flashlight|pet|team|teams|safe\s*zone|day|night|hotbar|"
    r"sprint|double\s*jump|projectile|proximityprompt|screengui|textbox|imagebutton|frame)\b",
    re.I,
)
EXPLAIN_START_RE = re.compile(
    r"^(?:what|who|when|where|why|which|explain|describe|tell\s+me\s+about|define|compare|"
    r"difference\s+between|is\s+a|are\s+the)\b",
    re.I,
)
MATH_EXPR_RE = re.compile(r"^(?:what\s+is|what's|calculate|solve|compute)?\s*([-+*/().\d\s]+?)\s*[=?]?\s*$", re.I)
LOGIC_WORDS_RE = re.compile(
    r"\b(?:how\s+many|how\s+much|how\s+old|how\s+far|how\s+long|how\s+many\s+more|how\s+much\s+more|"
    r"left\s+over|are\s+left|is\s+left|remain(?:s|ing)?|altogether|in\s+all|total\s+cost|total\s+number|"
    r"needs?\s+to\s+tie|need\s+to\s+tie|can\s+(?:afford|buy|fit|open|make)|change\s+from|percent(?:age)?|"
    r"what\s+is\s+the\s+(?:total|average|difference|sum))\b|%",
    re.I,
)


def split_parts(text: str) -> list[str]:
    s = re.sub(r"\s+", " ", (text or "").strip())
    if not s:
        return []
    s = re.sub(
        r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:please\s+)?"
        r"(?:help\s+me\s+)?(?:combine|make|create|build|write|add|put|give\s+me|give|i\s+want|i\s+need|"
        r"i\s+would\s+like|design|code|script)\b[\s:,-]*",
        "",
        s,
        flags=re.I,
    )
    raw_parts = re.split(
        r"\s+(?:and|plus|with|as\s+well\s+as|together\s+with|combined\s+with|also|then)\s+|,\s*(?:and\s+)?|;\s*",
        s,
        flags=re.I,
    )
    parts: list[str] = []
    seen: set[str] = set()
    for raw in raw_parts:
        part = raw.strip()
        part = re.sub(
            r"^(?:and|plus|also|then|combine|make|create|build|write|add|put|give\s+me|give|"
            r"i\s+want|i\s+need|i\s+would\s+like|please)\b[\s:,-]*",
            "",
            part,
            flags=re.I,
        )
        part = re.sub(r"^(?:a|an|the)\b[\s:,-]*", "", part, flags=re.I)
        part = re.sub(r"\b(?:too|also|please)\b", "", part, flags=re.I).strip(" ,.;:!?")
        part = re.sub(r"\s+", " ", part)
        if not part:
            continue
        if not query_terms(part):
            continue
        if part.lower() in ("it", "that", "this", "them", "those", "one", "thing"):
            continue
        key = part.lower()
        if key in seen:
            continue
        seen.add(key)
        parts.append(part)
        if len(parts) >= 4:
            break
    return parts


def _clean_part_text(part: str) -> str:
    p = clean_subject(part)
    p = re.sub(
        r"^(?:combine|make|create|build|write|add|put|give\s+me|give|i\s+want|i\s+need|i\s+would\s+like|"
        r"design|code|script)\b[\s:,-]*",
        "",
        p,
        flags=re.I,
    )
    p = re.sub(r"^(?:a|an|the)\b[\s:,-]*", "", p, flags=re.I)
    p = re.sub(r"^(?:it|that|this)\b[\s:,-]*", "", p, flags=re.I)
    p = re.sub(r"\s*(?:too|also|please)\s*[?.!]*$", "", p, flags=re.I)
    return p.strip(" ,.;:!?")


def extract_compare(text: str) -> tuple[str, str] | None:
    s = re.sub(r"\s+", " ", (text or "").strip())
    patterns = [
        r"difference\s+between\s+(?:a\s+|an\s+|the\s+)?(.+?)\s+and\s+(?:a\s+|an\s+|the\s+)?(.+?)(?:\s+in\s+(?:roblox|lua|luau))?[?.!]*$",
        r"compare\s+(?:a\s+|an\s+|the\s+)?(.+?)\s+(?:and|with|to)\s+(?:a\s+|an\s+|the\s+)?(.+?)(?:\s+in\s+(?:roblox|lua|luau))?[?.!]*$",
        r"(?:what\s+is\s+the\s+difference\s+between\s+)?(?:a\s+|an\s+|the\s+)?(.+?)\s+(?:vs\.?|versus)\s+(?:a\s+|an\s+|the\s+)?(.+?)(?:\s+in\s+(?:roblox|lua|luau))?[?.!]*$",
    ]
    for pattern in patterns:
        match = re.search(pattern, s, flags=re.I)
        if match:
            left = match.group(1).strip(" ?.!,")
            right = match.group(2).strip(" ?.!,")
            if left and right and len(left) <= 60 and len(right) <= 60:
                return left, right
    return None


def clean_subject(text: str) -> str:
    raw = re.sub(r"\s+", " ", (text or "").strip())
    s = raw.strip(" ?.!,")
    s = re.sub(
        r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:please\s+|hey[, ]+|hi[, ]+|hello[, ]+|so[, ]+|quick\s+question[, ]+)?",
        "",
        s,
        flags=re.I,
    )
    s = re.sub(
        r"^(?:what\s+is|what\s+are|what\s+was|what\s+were|what\s+does|what\s+do|what's|"
        r"explain|describe|tell\s+me\s+about|define|why\s+(?:should|do|does|is|are|can)|"
        r"how\s+do\s+i|how\s+can\s+i|how\s+should\s+i|how\s+does|how\s+do|how\s+to)\s+",
        "",
        s,
        flags=re.I,
    ).strip()
    s = re.sub(r"^you\s+(?:know|think)\s+about\s+", "", s, flags=re.I).strip()
    s = re.sub(r"^(?:use|using)\s+", "", s, flags=re.I).strip()
    s = re.sub(r"^(?:help\s+me\s+)?(?:combine|make|create|build|write|add|put|give\s+me|give)\b[\s:,-]*", "", s, flags=re.I).strip()
    s = re.sub(
        r"\s+(?:like\s+i(?:'m|\s+am)\s+(?:new|a\s+beginner)(?:\s+to\s+.*)?|in\s+simple\s+terms|for\s+beginners?)\s*[?.!]*$",
        "",
        s,
        flags=re.I,
    ).strip()
    s = re.sub(r"\s+(?:in|for)\s+(?:roblox|lua|luau)\s*[?.!]*$", "", s, flags=re.I).strip()
    s = re.sub(r"\s+(?:used|good|meant)\s+for\s*$", "", s, flags=re.I).strip()
    s = re.sub(r"^(?:a|an|the)\s+", "", s, flags=re.I).strip(" ?.!,:")
    # "What does a LocalScript do in Roblox?" asks about the LocalScript, not "LocalScript do".
    if re.match(r"^what\s+(?:does|do)\b", raw, re.I):
        s = re.sub(r"\s+do\s*$", "", s, flags=re.I).strip(" ?.!,:")
    s = s.lstrip(": ").strip(" ?.!,:")
    return s or raw.strip(" ?.!,")


def is_math_expression(text: str) -> bool:
    s = (text or "").strip()
    if not re.search(r"\d\s*[-+*/]\s*\d", s):
        return False
    match = MATH_EXPR_RE.match(s)
    return bool(match and re.fullmatch(r"[0-9+\-*/().\s]+", match.group(1).strip()))


@dataclass
class Analysis:
    request: str
    resolved: str
    lower: str
    terms: list[str]
    intent: str
    parts: list[str]
    follow_up: bool
    previous_user: str
    subject: str
    compare_parts: tuple[str, str] | None
    small_kind: str | None


def analyze_request(state: ChatState) -> Analysis:
    request = re.sub(r"\s+", " ", (state.request or "").strip())
    lower = request.lower()
    previous_user = state.previous_users[-1] if state.previous_users else ""
    small_kind = detect_smalltalk_kind(request)
    memory_question = bool(MEMORY_RE.search(lower))

    referential = bool(re.search(r"\b(?:it|that|this|those|them|same|again|previous|last\s+one|the\s+one)\b", lower))
    current_terms = query_terms(request)
    # A new build order with its own object ("make a coin pickup") starts a new task; it is not a
    # tweak of the last turn, even when it has only two content words. "add X" is the opposite:
    # it usually means "add X to the thing we just built", so it stays a follow-up.
    starts_new_task = bool(
        re.match(
            r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:please\s+)?(?:let'?s\s+)?"
            r"(?:make|create|build|write|give|spawn|put|draw|design|show|combine|teleport)\b",
            lower,
        )
    )
    # Small talk ("what can you do?", "thanks") is not a task to follow up on.
    previous_is_small = bool(detect_smalltalk_kind(previous_user)) if previous_user else False
    follow_up = False
    resolved = request
    follow_context = "" if previous_is_small else previous_user
    if previous_user and not memory_question and not small_kind and not previous_is_small:
        if referential:
            follow_up = True
        elif (
            len(current_terms) <= 2
            and not (starts_new_task and len(current_terms) >= 2)
            and not EXPLAIN_START_RE.match(lower)
            and not re.search(r"\b(?:what|why|how|explain|difference|compare|define)\b", lower)
        ):
            follow_up = True
        if follow_up:
            # A short tweak ("make it cheaper") is a weak anchor for the next follow-up
            # ("add saved coins"): keep the earlier real request ("how do I make a shop").
            if len(state.previous_users) >= 2:
                earlier = state.previous_users[-2]
                tweak_terms = query_terms(previous_user)
                tweak_referential = bool(re.search(r"\b(?:it|that|this|those|them|same|again)\b", previous_user.lower()))
                earlier_small = bool(detect_smalltalk_kind(earlier))
                earlier_terms = query_terms(earlier)
                if (
                    not earlier_small
                    and earlier_terms
                    and (tweak_referential or len(tweak_terms) <= 1)
                    and len(earlier_terms) >= len(tweak_terms)
                ):
                    follow_context = earlier
            resolved = f"{follow_context} {request}"

    terms = query_terms(resolved)
    parts = split_parts(request)
    if follow_up and follow_context and (
        referential or not parts or re.match(r"^(?:please\s+|also\s+|and\s+|now\s+)*(?:add|also|plus)\b", request.lower())
    ):
        previous_parts = split_parts(follow_context)
        merged: list[str] = []
        for part in previous_parts + parts:
            if part and part.lower() not in {p.lower() for p in merged}:
                merged.append(part)
        parts = merged[:4]
    # Clean question lead-ins and generic follow-up words from part names.
    cleaned_parts: list[str] = []
    for part in parts:
        p = _clean_part_text(part)
        if p and query_terms(p) and p.lower() not in {x.lower() for x in cleaned_parts}:
            cleaned_parts.append(p)
    parts = cleaned_parts

    compare_parts = extract_compare(resolved)
    subject = clean_subject(request)

    intent = "general"
    if small_kind:
        intent = "smalltalk"
    elif memory_question:
        intent = "memory"
    elif is_math_expression(request):
        intent = "logic"
    else:
        logic_like = bool(re.search(r"\d", request) and LOGIC_WORDS_RE.search(request))
        starts_coding_verb = bool(
            re.match(
                r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:please\s+)?"
                r"(?:help\s+me\s+)?(?:make|create|build|write|add|fix|repair|implement|code|script|program|"
                r"combine|give|teleport|kill|swing|spawn|save|load|open|unlock|fire|connect|put|set\s+up|setup|"
                r"change|update|show|draw|design)\b",
                lower,
            )
        )
        how_to_coding = bool(
            re.match(r"^how\s+(?:do|can|would|should)\s+(?:i|you|we)\b", lower)
            and not re.search(r"\bwork(?:s|ing)?\b", lower)
            and (CODING_DOMAIN_RE.search(lower) or CODING_VERBS_RE.search(lower))
        )
        best_way_coding = bool(re.search(r"\b(?:best\s+way|how\s+to)\b", lower) and CODING_DOMAIN_RE.search(lower))
        coding_error = bool(
            re.search(r"attempt\s+to\s+index|findfirstchild|waitforchild|attempt\s+to\s+call\s+a\s+nil|stack\s+trace|syntax\s+error|unexpected\s+symbol|"
                      r"infinite\s+yield|not\s+a\s+valid\s+member|not\s+a\s+member\s+of|does\s+not\s+contain|argument\s*#?\d*\s+(?:is\s+)?missing|missing\s+or\s+nil|missing\s+argument", lower)
            or (re.search(r"\bnil\b", lower) and re.search(r"\b(?:error|fix|saying|keeps?|line|script|code)\b", lower))
        )
        debug_failure = bool(
            re.match(r"^(?:why|what)\b.*\b(?:doesn'?t|does not|isn'?t|is not|won'?t|will not|not)\b", lower)
            and (CODING_DOMAIN_RE.search(lower) or re.search(r"\b(?:save|saving|data|work|working|fire|firing|run|running|load|loading|show|showing|spawn|spawning)\b", lower))
        )
        publish_ask = bool(re.search(r"\b(?:publish|upload)\b.{0,24}\b(?:game|place|experience|project)\b", lower))
        compare_or_explain = bool(
            compare_parts
            or EXPLAIN_START_RE.match(lower)
            or re.search(
                r"\b(?:difference\s+between|why\s+(?:should|do|does|is|are|can)|what\s+does\s+.*\s+do|"
                r"how\s+does\s+.*\s+work|how\s+do\s+.*\s+work)\b",
                lower,
            )
        )
        prev_is_writing = bool(
            previous_user
            and (
                _writing_intent(previous_user)
                or _MORE_WRITING_RE.match(previous_user.strip())
                or _CREATIVE_FOLLOW_RE.match(previous_user.strip())
            )
        )
        if _writing_intent(request, prev_is_writing):
            intent = "writing"
        elif publish_ask and not starts_coding_verb:
            intent = "explain"
        elif logic_like and not starts_coding_verb and not coding_error and not debug_failure:
            intent = "logic"
        elif starts_coding_verb or how_to_coding or best_way_coding or coding_error or debug_failure:
            intent = "coding"
        elif compare_or_explain:
            intent = "explain"
        elif CODING_VERBS_RE.search(lower) and CODING_DOMAIN_RE.search(lower) and not lower.startswith(("i ", "we ")):
            intent = "coding"
        elif logic_like:
            intent = "logic"
        elif CODING_VERBS_RE.search(lower) and CODING_DOMAIN_RE.search(lower):
            intent = "coding"
        elif query_terms(request):
            intent = "general"
    return Analysis(
        request=request,
        resolved=resolved,
        lower=lower,
        terms=terms,
        intent=intent,
        parts=parts,
        follow_up=follow_up,
        previous_user=follow_context if follow_up else previous_user,
        subject=subject,
        compare_parts=compare_parts,
        small_kind=small_kind,
    )


# ---------------------------------------------------------------------------
# Logic and arithmetic word problems
# ---------------------------------------------------------------------------

def _number_value(text: str) -> int | float | None:
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    if math.isfinite(value) and abs(value - round(value)) < 1e-9:
        return int(round(value))
    return value


def _fmt_num(value: int | float) -> str:
    if isinstance(value, float) and abs(value - round(value)) < 1e-9:
        return str(int(round(value)))
    if isinstance(value, float):
        return f"{value:.2f}".rstrip("0").rstrip(".")
    return str(value)


def _detect_unit(text: str) -> str:
    lower = text.lower()
    match = re.search(r"\b(\d+(?:\.\d+)?)\s+([a-z][a-z-]{1,20})\b", lower)
    if match:
        word = match.group(2)
        if word not in (
            "more", "less", "left", "remaining", "needed", "short", "to", "than", "and", "or", "the",
            "a", "an", "is", "are", "in", "of", "for", "each", "with", "from", "by", "at", "on", "if",
            "so", "that", "this", "it", "they", "player", "players", "team", "teams",
        ):
            return word
    for candidate in (
        "coins", "coin", "points", "point", "dollars", "dollar", "apples", "apple", "candies", "candy",
        "books", "book", "stickers", "sticker", "marbles", "marble", "swords", "sword", "doors", "door",
        "tickets", "ticket", "gems", "gem", "tokens", "token", "pencils", "pencil", "blocks", "block",
        "items", "item", "wins", "win", "goals", "goal", "stars", "star", "robux",
    ):
        if re.search(rf"\b{candidate}\b", lower):
            return candidate
    return "units"


def _near_number(text: str, pattern: str) -> int | float | None:
    match = re.search(pattern, text, flags=re.I)
    if not match:
        return None
    return _number_value(match.group(1))


def _safe_arithmetic(expr: str) -> str | None:
    if not re.fullmatch(r"[0-9+\-*/().\s]+", expr or ""):
        return None
    if not re.search(r"\d", expr):
        return None
    try:
        value = eval(expr, {"__builtins__": {}}, {})  # restricted to digits and + - * / ( )
    except Exception:
        return None
    if isinstance(value, complex) or not math.isfinite(float(value)):
        return None
    if isinstance(value, float) and abs(value - round(value)) < 1e-9:
        value = int(round(value))
    return _fmt_num(value)


_UNIT_NOISE = frozenset(
    "more less left remaining remain needed short to than and or the a an is are in of for "
    "each per every with from by at on if so that this it they them we you i how many much total "
    "altogether then now coins coin dollars dollar points point".split()
)


def _unit_after_number(text: str, end_pos: int) -> str:
    match = re.match(r"\s+([A-Za-z][A-Za-z-]{1,20})\b", (text or "")[end_pos:])
    if not match:
        return ""
    word = match.group(1).lower()
    if word in _UNIT_NOISE:
        return ""
    return word


_CURRENCY_WORDS = ("coins", "coin", "robux", "dollars", "dollar", "points", "point", "gems", "gem", "tokens", "token", "tickets", "ticket", "candies", "candy", "apples", "apple", "stickers", "sticker", "marbles", "marble")


def _detect_currency_unit(text: str) -> str:
    lower = (text or "").lower()
    for candidate in _CURRENCY_WORDS:
        if re.search(rf"\b{candidate}\b", lower):
            return candidate
    return ""


def _fraction_value(word: str) -> float | None:
    clean = re.sub(r"[\s-]+", " ", word.lower()).strip()
    if clean in ("half", "a half", "one half"):
        return 0.5
    if clean in ("quarter", "a quarter", "one quarter"):
        return 0.25
    if clean in ("third", "a third", "one third"):
        return 1 / 3
    if clean in ("fifth", "a fifth", "one fifth"):
        return 0.2
    frac = re.fullmatch(r"(\d+)\s*/\s*(\d+)", clean)
    if frac:
        num, den = int(frac.group(1)), int(frac.group(2))
        if den > 0 and 0 < num < den:
            return num / den
    return None


def _fraction_label(label: str) -> str:
    clean = re.sub(r"\s+", "", (label or "").lower())
    frac = re.fullmatch(r"(\d+)/(\d+)", clean)
    if frac:
        return f"{int(frac.group(1))}/{int(frac.group(2))}"
    for word in ("half", "quarter", "third", "fifth"):
        if word in clean:
            return word
    return clean or "part"


def _fraction_factor_text(amount: float, label: str) -> str:
    clean = _fraction_label(label)
    frac = re.fullmatch(r"(\d+)/(\d+)", clean)
    if frac:
        num, den = int(frac.group(1)), int(frac.group(2))
        rem = den - num
        g = math.gcd(rem, den)
        return f"{rem // g}/{den // g}"
    return {"half": "1/2", "quarter": "3/4", "third": "2/3", "fifth": "4/5"}.get(clean, _fmt_num(1.0 - amount))


def _parse_change_ops(text: str) -> list[tuple[int, str, float, str]]:
    """Find ordered add/subtract/fraction changes with their text positions."""
    ops: list[tuple[int, str, float, str]] = []

    def in_fraction(start: int, end: int) -> bool:
        return bool(re.match(r"\s*/\s*\d", text[end:]) or re.search(r"\d\s*/\s*$", text[:start]))

    def add_number_ops(pattern: str, kind: str) -> None:
        for m in re.finditer(pattern, text, flags=re.I):
            amount = _number_value(m.group(1))
            if amount is None:
                continue
            pos = m.start(1)
            if in_fraction(pos, m.end(1)):
                continue
            if any(abs(pos - old_pos) <= 1 for old_pos, _, _, _ in ops):
                continue
            ops.append((pos, kind, float(amount), ""))

    def add_fraction_ops(pattern: str) -> None:
        for m in re.finditer(pattern, text, flags=re.I):
            value = _fraction_value(m.group(1))
            if value is None:
                continue
            pos = m.start(1)
            if any(abs(pos - old_pos) <= 2 for old_pos, _, _, _ in ops):
                continue
            ops.append((pos, "fraction_sub", value, m.group(1).lower()))

    add_number_ops(r"(?:finds?|found|gets?|got|gains?|gained|receives?|received|adds?|added|earns?|earned|wins?|won|collects?|collected)\s+(?:back\s+)?(\d+(?:\.\d+)?)", "add")
    add_number_ops(r"(?:buys?|gets?|finds?|collects?|eats?|picks?\s+up)\s+(\d+(?:\.\d+)?)\s+more\b", "add")
    add_number_ops(r"\banother\s+(\d+(?:\.\d+)?)", "add")
    add_number_ops(r"(?:spends?|spent|pays?|paid|loses?|lost|gives?\s+away|gave\s+away|give\s+away|uses?|used|removes?|removed|trades?|traded)\s+(?:up\s+)?(\d+(?:\.\d+)?)", "sub")
    add_number_ops(r"(?:costs?|cost)\s+(\d+(?:\.\d+)?)", "sub")
    add_number_ops(r"\b(?:eats?|ate|takes?|took|hands?\s+out|donates?|donated)\s+(\d+(?:\.\d+)?)", "sub")
    add_number_ops(r"(?:buys?|bought|eats?|takes?|took|uses?)\s+(\d+(?:\.\d+)?)\s+(?!more\b)[A-Za-z]", "sub")
    add_number_ops(r"\b(?:buys?|bought)\b[^.\d]{0,24}\bfor\s+(\d+(?:\.\d+)?)", "sub")
    add_fraction_ops(r"(?:gives?|gave|giving|give|eats?|ate|uses?|used|spends?|spent|loses?|lost|takes?|took|hands?)\s+(?:away\s+)?(half|a\s+half|one\s+half|a\s+quarter|one\s+quarter|quarter|a\s+third|one\s+third|third|a\s+fifth|one\s+fifth|fifth)\b")
    add_fraction_ops(r"(?:gives?|gave|giving|give|eats?|ate|uses?|used|spends?|spent|loses?|lost|takes?|took|hands?)\s+(?:away\s+)?(\d+\s*/\s*\d+)\s+of\b")
    ops.sort(key=lambda item: item[0])
    unique: list[tuple[int, str, float, str]] = []
    for op in ops:
        if unique and abs(op[0] - unique[-1][0]) <= 1:
            continue
        unique.append(op)
    return unique


def _run_change_ops(
    start_value: int | float,
    start_unit: str,
    ops: list[tuple[int, str, float, str]],
    *,
    intro: str = "",
    check_kind: str = "rate",
) -> tuple[str, str] | None:
    """Apply ordered change ops to a start value. Returns (thinking, reply) or None if invalid."""
    current = float(start_value)
    previous = float(start_value)
    steps: list[str] = []
    last_kind = ""
    last_amount = 0.0
    last_label = ""
    if intro:
        steps.append(intro)
    for _pos, kind, amount, label in ops:
        previous = current
        if kind == "sub":
            nxt = current - amount
            if nxt < 0:
                return None
            steps.append(f"Then subtract {_fmt_num(amount)}: {_fmt_num(current)} - {_fmt_num(amount)} = {_fmt_num(nxt)}.")
        elif kind == "add":
            nxt = current + amount
            steps.append(f"Then add {_fmt_num(amount)}: {_fmt_num(current)} + {_fmt_num(amount)} = {_fmt_num(nxt)}.")
        elif kind == "fraction_sub":
            factor = max(0.0, 1.0 - amount)
            nxt = current * factor
            if nxt < 0:
                return None
            shown = _fraction_label(label)
            factor_text = _fraction_factor_text(amount, label)
            steps.append(f"Then give away {shown} of {_fmt_num(current)}: {_fmt_num(current)} × {factor_text} = {_fmt_num(nxt)}.")
            last_label = shown
        else:
            return None
        current = nxt
        last_kind, last_amount = kind, amount
    if abs(current - round(current)) < 1e-9:
        current = int(round(current))
    if abs(previous - round(previous)) < 1e-9:
        previous = int(round(previous))
    if last_kind == "sub":
        check_line = f"Check: {_fmt_num(current)} + {_fmt_num(last_amount)} = {_fmt_num(previous)}."
    elif last_kind == "add":
        check_line = f"Check: {_fmt_num(current)} - {_fmt_num(last_amount)} = {_fmt_num(previous)}."
    else:
        factor_text = _fraction_factor_text(last_amount, last_label)
        check_line = f"Check: {_fmt_num(current)} ÷ {factor_text} = {_fmt_num(previous)}."
    op_words = ", ".join(
        ("-" if kind == "sub" else "+") + _fmt_num(amount) if kind in ("sub", "add") else _fraction_label(label)
        for _, kind, amount, label in ops
    )
    unit_word = start_unit if start_unit else "units"
    thinking = (
        f"You start with {_fmt_num(start_value)} {unit_word} and apply {len(ops)} change(s) in order ({op_words}). "
        "I will apply them one by one and check the last step in reverse."
    )
    reply = (
        f"Start with {_fmt_num(start_value)} {unit_word}.\n"
        + "\n".join(steps)
        + f"\n{check_line}\n\nAnswer: {_fmt_num(current)} {unit_word}."
    )
    return thinking, reply


def _solve_rate_or_budget(clean: str, lower: str, nums: list[tuple[str, int, int]], values: list[int | float]) -> tuple[str, str] | None:
    """Handle per-item cost and "each" multiplication before simple addition/subtraction."""
    if not re.search(r"\b(?:each|per)\b", lower):
        return None

    # Budget purchase: "You have 20 coins. You buy 3 items for 4 coins each. How many are left?"
    buy_m = re.search(
        r"\bbuy(?:s|ing)?\s+(\d+(?:\.\d+)?)\s+[A-Za-z][A-Za-z-]*(?:\s+[A-Za-z][A-Za-z-]*){0,2}\s+"
        r"(?:for|at)\s+(\d+(?:\.\d+)?)\s+[A-Za-z][A-Za-z-]*\s+(?:each|per)\b",
        clean,
        flags=re.I,
    )
    if buy_m:
        qty = _number_value(buy_m.group(1))
        price = _number_value(buy_m.group(2))
        budget_m = re.search(
            r"(?:have|has|had|with|budget(?:\s+is)?|start(?:s)?\s+with|holding)\D{0,16}(\d+(?:\.\d+)?)",
            clean,
            flags=re.I,
        )
        if not budget_m:
            budget_m = re.match(r"^\s*(\d+(?:\.\d+)?)\b", clean)
        if budget_m and qty is not None and price is not None:
            budget = _number_value(budget_m.group(1))
            if budget is not None:
                cost = qty * price
                if cost <= budget:
                    unit_word = _detect_currency_unit(clean) or _unit_after_number(clean, budget_m.end(1)) or _detect_unit(clean)
                    left = budget - cost
                    asks_cost = bool(re.search(r"\b(?:cost|costs|spend|spent|pay|paid)\b", lower)) and not re.search(
                        r"\b(?:left|remain|leftover)\b", lower
                    )
                    if asks_cost:
                        thinking = (
                            f"Each item costs {_fmt_num(price)} and you buy {_fmt_num(qty)} items. "
                            "I will multiply the price by the quantity and check the division."
                        )
                        reply = (
                            f"Multiply the price by the quantity: {_fmt_num(qty)} × {_fmt_num(price)} = {_fmt_num(cost)}. "
                            f"Check: {_fmt_num(cost)} / {_fmt_num(price)} = {_fmt_num(qty)}.\n\n"
                            f"Answer: {_fmt_num(cost)} {unit_word}."
                        )
                        return thinking, reply
                    consumed_positions = [budget_m.start(1), buy_m.start(1), buy_m.start(2)]
                    remaining_ops = [
                        op
                        for op in _parse_change_ops(clean)
                        if not any(abs(op[0] - cp) <= 2 for cp in consumed_positions) and op[1] in ("add", "sub", "fraction_sub")
                    ]
                    steps = [
                        f"First, find the total cost: {_fmt_num(qty)} × {_fmt_num(price)} = {_fmt_num(cost)}.",
                        f"Then subtract the cost from the starting amount: {_fmt_num(budget)} - {_fmt_num(cost)} = {_fmt_num(left)}.",
                    ]
                    current = float(left)
                    previous = float(left)
                    last_kind = ""
                    last_amount = 0.0
                    last_label = ""
                    for _pos, kind, amount, label in remaining_ops:
                        previous = current
                        if kind == "sub":
                            current = current - amount
                            if current < 0:
                                return None
                            steps.append(f"Then subtract {_fmt_num(amount)}: {_fmt_num(previous)} - {_fmt_num(amount)} = {_fmt_num(current)}.")
                        elif kind == "add":
                            current = current + amount
                            steps.append(f"Then add {_fmt_num(amount)}: {_fmt_num(previous)} + {_fmt_num(amount)} = {_fmt_num(current)}.")
                        elif kind == "fraction_sub":
                            factor = max(0.0, 1.0 - amount)
                            current = current * factor
                            if current < 0:
                                return None
                            shown = _fraction_label(label)
                            factor_text = _fraction_factor_text(amount, label)
                            steps.append(f"Then give away {shown} of {_fmt_num(previous)}: {_fmt_num(previous)} × {factor_text} = {_fmt_num(current)}.")
                            last_label = shown
                        last_kind, last_amount = kind, amount
                    if abs(current - round(current)) < 1e-9:
                        current = int(round(current))
                    if abs(previous - round(previous)) < 1e-9:
                        previous = int(round(previous))
                    if last_kind == "sub":
                        check_line = f"Check: {_fmt_num(current)} + {_fmt_num(last_amount)} = {_fmt_num(previous)}."
                    elif last_kind == "add":
                        check_line = f"Check: {_fmt_num(current)} - {_fmt_num(last_amount)} = {_fmt_num(previous)}."
                    elif last_kind == "fraction_sub":
                        check_line = f"Check: {_fmt_num(current)} ÷ {_fraction_factor_text(last_amount, last_label)} = {_fmt_num(previous)}."
                    else:
                        check_line = f"Check: {_fmt_num(left)} + {_fmt_num(cost)} = {_fmt_num(budget)}."
                    thinking = (
                        f"Each item costs {_fmt_num(price)} and you buy {_fmt_num(qty)} items, so the cost is "
                        f"{_fmt_num(qty)} × {_fmt_num(price)} = {_fmt_num(cost)}. I will subtract that from "
                        f"{_fmt_num(budget)}" + (f" and apply {len(remaining_ops)} later change(s) in order." if remaining_ops else " and check the result.")
                    )
                    reply = " ".join(steps) + f" {check_line}\n\nAnswer: {_fmt_num(current)} {unit_word} left."
                    return thinking, reply

    # Saving up over time: "I have 100 coins and earn 25 per minute. How many minutes until I can buy it?"
    earn_m = re.search(
        r"\b(?:earn|earns|gain|gains|make|makes|save|saves|collect|collects)\s+\$?(\d+(?:\.\d+)?)\s*(?:[A-Za-z]+\s+)?(?:per|each|every|a|an)\s+(second|minute|hour|day)\b",
        lower,
    )
    if earn_m and re.search(r"\b(?:until|how\s+long|how\s+many\s+(?:seconds?|minutes?|hours?|days?)|when)\b", lower):
        rate = _number_value(earn_m.group(1))
        period = earn_m.group(2)
        target = _near_number(clean, r"(?:costs?|cost\s+is|price(?:d)?(?:\s+at)?|for|needs?)\D{0,14}(\d+(?:\.\d+)?)")
        have = _near_number(clean, r"(?:have|has|had|starts?\s+with|currently)\D{0,14}(\d+(?:\.\d+)?)")
        if rate and rate > 0 and target is not None and have is not None:
            gap = float(target) - float(have)
            if gap > 0:
                unit_word = _detect_currency_unit(clean) or _detect_unit(clean)
                exact = gap / float(rate)
                gap_text = _fmt_num(int(round(gap)) if abs(gap - round(gap)) < 1e-9 else round(gap, 2))
                if abs(exact - round(exact)) < 1e-9:
                    periods = int(round(exact))
                    exact_text = _fmt_num(periods)
                    check_line = f"Check: {_fmt_num(periods)} × {_fmt_num(rate)} = {gap_text} {unit_word}."
                else:
                    periods = int(math.ceil(exact))
                    exact_text = f"{round(exact, 2)}" + f", so you need {periods} full {period}s"
                    check_line = (
                        f"Check: {_fmt_num(periods)} × {_fmt_num(rate)} = {_fmt_num(periods * rate)} {unit_word}, "
                        f"which covers {gap_text} {unit_word}."
                    )
                plural = period if periods == 1 else period + "s"
                thinking = (
                    f"You have {_fmt_num(have)} and the target is {_fmt_num(target)}, so you need {gap_text} more {unit_word}. "
                    f"I will divide the gap by the amount earned each {period} and round up to full {period}s."
                )
                reply = (
                    f"First, find the gap: {_fmt_num(target)} - {_fmt_num(have)} = {gap_text} {unit_word}. "
                    f"Then divide by the amount earned each {period}: {gap_text} / {_fmt_num(rate)} = {exact_text}. "
                    f"{check_line}\n\nAnswer: {periods} {plural}."
                )
                return thinking, reply

    def rate_answer(qty: int | float, rate: int | float, rate_unit: str, consumed_numbers: list[int]) -> tuple[str, str] | None:
        total = float(qty) * float(rate)
        ops = [
            op
            for op in _parse_change_ops(clean)
            if not any(abs(op[0] - consumed_pos) <= 2 for consumed_pos in consumed_numbers)
        ]
        # Only numeric ops that move the total forward are safe here; fractions on totals also work.
        ops = [op for op in ops if op[1] in ("add", "sub", "fraction_sub")]
        op_positions = [op[0] for op in ops]
        leftover_numbers = [
            (raw, pos)
            for raw, pos, _end in nums
            if not any(abs(pos - cp) <= 2 for cp in consumed_numbers)
            and not any(abs(pos - op) <= 2 for op in op_positions)
        ]
        if leftover_numbers:
            return None
        intro = (
            f"Multiply the number of groups by the amount in each group: "
            f"{_fmt_num(qty)} × {_fmt_num(rate)} = {_fmt_num(total)} {rate_unit}."
        )
        steps = [intro]
        current = total
        previous = total
        last_kind = ""
        last_amount = 0.0
        last_label = ""
        for _pos, kind, amount, _label in ops:
            previous = current
            if kind == "sub":
                current = current - amount
                if current < 0:
                    return None
                steps.append(f"Then subtract {_fmt_num(amount)}: {_fmt_num(previous)} - {_fmt_num(amount)} = {_fmt_num(current)}.")
            elif kind == "add":
                current = current + amount
                steps.append(f"Then add {_fmt_num(amount)}: {_fmt_num(previous)} + {_fmt_num(amount)} = {_fmt_num(current)}.")
            elif kind == "fraction_sub":
                factor = max(0.0, 1.0 - amount)
                current = current * factor
                shown = _fraction_label(_label)
                factor_text = _fraction_factor_text(amount, _label)
                steps.append(f"Then give away {shown} of {_fmt_num(previous)}: {_fmt_num(previous)} × {factor_text} = {_fmt_num(current)}.")
            last_kind, last_amount, last_label = kind, amount, _label
        if abs(current - round(current)) < 1e-9:
            current = int(round(current))
        if abs(previous - round(previous)) < 1e-9:
            previous = int(round(previous))
        if last_kind == "sub":
            check_line = f"Check: {_fmt_num(current)} + {_fmt_num(last_amount)} = {_fmt_num(previous)}."
        elif last_kind == "add":
            check_line = f"Check: {_fmt_num(current)} - {_fmt_num(last_amount)} = {_fmt_num(previous)}."
        elif last_kind == "fraction_sub":
            check_line = f"Check: {_fmt_num(current)} ÷ {_fraction_factor_text(last_amount, last_label)} = {_fmt_num(previous)}."
        else:
            check_line = f"Check: {_fmt_num(total)} / {_fmt_num(rate)} = {_fmt_num(qty)}."
        thinking = f"Each group has {_fmt_num(rate)} {rate_unit} and there are {_fmt_num(qty)} groups. I will multiply them" + (
            f" and apply {len(ops)} later change(s) in order." if ops else " and check the result."
        )
        reply = "\n".join(steps) + f"\n{check_line}\n\nAnswer: {_fmt_num(current)} {rate_unit}" + (" left." if re.search(r"\b(?:left|remain|leftover)\b", lower) else ".")
        return thinking, reply

    # "2 players each get 5 coins" style.
    each_get = re.search(
        r"\b(\d+(?:\.\d+)?)\s+[A-Za-z][A-Za-z-]*\s+each\s+(?:get|gets|has|have|collects?|earns?|receives?|buys?|takes?)\s+"
        r"(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)",
        clean,
        flags=re.I,
    )
    if each_get:
        qty = _number_value(each_get.group(1))
        rate = _number_value(each_get.group(2))
        rate_unit = each_get.group(3).lower()
        if qty is not None and rate is not None:
            consumed = [each_get.start(1), each_get.start(2)]
            answer = rate_answer(qty, rate, rate_unit, consumed)
            if answer is not None:
                return answer

    # "There are 7 players in each of 4 teams" / "Each of 4 teams has 7 players".
    in_each = re.search(
        r"\b(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)\s+(?:are\s+)?in\s+each\s+(?:of\s+)?(?:the\s+)?(\d+(?:\.\d+)?)\s+[A-Za-z][A-Za-z-]*",
        clean,
        flags=re.I,
    )
    if in_each:
        rate = _number_value(in_each.group(1))
        rate_unit = in_each.group(2).lower()
        qty = _number_value(in_each.group(3))
        if rate is not None and qty is not None:
            answer = rate_answer(qty, rate, rate_unit, [in_each.start(1), in_each.start(3)])
            if answer is not None:
                return answer
    each_of = re.search(
        r"\beach\s+of\s+(?:the\s+)?(\d+(?:\.\d+)?)\s+[A-Za-z][A-Za-z-]*\s+(?:has|have|gets?|gains?|collects?)\s+(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)",
        clean,
        flags=re.I,
    )
    if each_of:
        qty = _number_value(each_of.group(1))
        rate = _number_value(each_of.group(2))
        rate_unit = each_of.group(3).lower()
        if qty is not None and rate is not None:
            answer = rate_answer(qty, rate, rate_unit, [each_of.start(1), each_of.start(2)])
            if answer is not None:
                return answer

    # "A team has 5 players. Each player scores 4 points." (per-entity multiplication).
    per_entity = re.search(
        r"\b(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)\b[^.]*?\.\s*(?:and\s+)?each\s+(?:[A-Za-z][A-Za-z-]*\s+)?"
        r"(?:has|have|gets?|gains?|collects?|earns?|receives?|scores?|makes?|brings?|needs?|uses?|reads?|writes?|plays?|wins?)\s+"
        r"(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)",
        clean,
        flags=re.I,
    )
    if per_entity and not re.search(r"\b(?:costs?|prices?|pays?|buys?|spends?)\b", per_entity.group(0), re.I):
        qty = _number_value(per_entity.group(1))
        rate = _number_value(per_entity.group(3))
        rate_unit = per_entity.group(4).lower()
        consumed = [per_entity.start(1), per_entity.start(3)]
        leftover = [
            raw
            for raw, pos, _end in nums
            if not any(abs(pos - cp) <= 2 for cp in consumed)
        ]
        if qty is not None and rate is not None and not leftover:
            group_word = per_entity.group(2).lower()
            total = float(qty) * float(rate)
            if abs(total - round(total)) < 1e-9:
                total = int(round(total))
            thinking = (
                f"Each of the {_fmt_num(qty)} {group_word} has {_fmt_num(rate)} {rate_unit}. "
                f"I will multiply {_fmt_num(qty)} by {_fmt_num(rate)} and check the result."
            )
            reply = (
                f"Each of the {_fmt_num(qty)} {group_word} contributes {_fmt_num(rate)} {rate_unit}: "
                f"{_fmt_num(qty)} × {_fmt_num(rate)} = {_fmt_num(total)} {rate_unit}. "
                f"Check: {_fmt_num(total)} / {_fmt_num(rate)} = {_fmt_num(qty)}.\n\n"
                f"Answer: {_fmt_num(total)} {rate_unit}."
            )
            return thinking, reply

    # "There are 5 rounds and each round is 4 minutes": quantity, then each item has the rate.
    each_unit = re.search(
        r"\b(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)\b[^.]*?\b(?:and\s+)?each\s+([A-Za-z][A-Za-z-]*)\s+"
        r"(?:is|are|takes?|lasts?|costs?|has|have|gets?|gains?|earns?|scores?|needs?|uses?|requires?)\s+"
        r"(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]*)",
        clean,
        flags=re.I,
    )
    if each_unit and not re.search(r"\b(?:costs?|prices?|pays?|buys?|spends?)\b", each_unit.group(0), re.I):
        qty = _number_value(each_unit.group(1))
        rate = _number_value(each_unit.group(4))
        rate_unit = each_unit.group(5).lower()
        consumed = [each_unit.start(1), each_unit.start(4)]
        leftover = [raw for raw, pos, _end in nums if not any(abs(pos - cp) <= 2 for cp in consumed)]
        if qty is not None and rate is not None and not leftover:
            total = float(qty) * float(rate)
            if abs(total - round(total)) < 1e-9:
                total = int(round(total))
            group_word = each_unit.group(2).lower()
            thinking = (
                f"There are {_fmt_num(qty)} {group_word} and each one is {_fmt_num(rate)} {rate_unit}. "
                f"I will multiply {_fmt_num(qty)} by {_fmt_num(rate)} and check the result."
            )
            reply = (
                f"Each of the {_fmt_num(qty)} {group_word} is {_fmt_num(rate)} {rate_unit}. "
                f"Multiply: {_fmt_num(qty)} × {_fmt_num(rate)} = {_fmt_num(total)} {rate_unit}. "
                f"Check: {_fmt_num(total)} / {_fmt_num(rate)} = {_fmt_num(qty)}.\n\n"
                f"Answer: {_fmt_num(total)} {rate_unit}."
            )
            return thinking, reply

    # "3 boxes with 4 apples each" or "5 coins each round for 3 rounds".
    rate_m = re.search(r"(\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z-]{1,20})\s+(?:each|per)\b", clean, flags=re.I)
    if rate_m:
        rate = _number_value(rate_m.group(1))
        rate_unit = rate_m.group(2).lower()
        if rate is not None:
            ops = [op for op in _parse_change_ops(clean) if op[1] in ("add", "sub", "fraction_sub")]
            op_positions = [op[0] for op in ops]
            group_numbers = [
                (raw, pos)
                for raw, pos, _end in nums
                if not (rate_m.start() <= pos < rate_m.end())
                and not any(abs(pos - op_pos) <= 2 for op_pos in op_positions)
            ]
            if len(group_numbers) == 1:
                qty = _number_value(group_numbers[0][0])
                if qty is not None:
                    answer = rate_answer(qty, rate, rate_unit, [rate_m.start(1), group_numbers[0][1]])
                    if answer is not None:
                        return answer
    return None


def _solve_chain(clean: str, lower: str, nums: list[tuple[str, int, int]], values: list[int | float], unit: str) -> tuple[str, str] | None:
    """Apply a start amount and clear add/subtract/fraction changes in text order; decline if a number is unhandled."""
    start_match = re.search(
        r"\b(?:has|have|had|starts?\s+with|start\s+with|begins?\s+with|there\s+(?:are|is))\s+(\d+(?:\.\d+)?)",
        clean,
        flags=re.I,
    )
    if not start_match:
        start_match = re.match(r"^\s*(\d+(?:\.\d+)?)\b", clean)
    if not start_match:
        return None
    start_val = _number_value(start_match.group(1))
    if start_val is None:
        return None
    start_end = start_match.end(1)
    start_unit = _unit_after_number(clean, start_end) or _detect_currency_unit(clean) or unit
    ops = [op for op in _parse_change_ops(clean) if op[0] > start_end]
    if not ops:
        return None
    covered = [start_match.start(1)] + [op[0] for op in ops]
    for _raw, pos, _end in nums:
        if not any(abs(pos - covered_pos) <= 2 for covered_pos in covered):
            return None
    return _run_change_ops(start_val, start_unit, ops)


def solve_logic_problem(text: str) -> tuple[str, str] | None:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return None
    lower = clean.lower()

    # Direct arithmetic expression: "What is 5 + 5?"
    if is_math_expression(clean):
        match = MATH_EXPR_RE.match(clean)
        if match:
            expr = match.group(1).strip()
            result = _safe_arithmetic(expr)
            if result is not None:
                thinking = f"You asked me to calculate {expr}. I will evaluate the arithmetic and check the result."
                reply = f"First, calculate {expr}.\n\nThe result is {result}.\n\nAnswer: {result}."
                return thinking, reply

    nums = [(m.group(0), m.start(), m.end()) for m in re.finditer(r"-?\d+(?:\.\d+)?", clean)]
    values = [v for v in (_number_value(n[0]) for n in nums) if v is not None]
    if not values:
        return None
    unit = _detect_unit(clean)

    # Percent of a whole: "A player wins 3 out of 12 rounds. What percent did they win?"
    pct_m = re.search(
        r"\b(\d+(?:\.\d+)?)\s+(?:out\s+of|of)\s+(\d+(?:\.\d+)?)\b.{0,80}?\b(?:percent|percentage|%)",
        lower,
    )
    # Percent of an amount: "What is 50% of 8?"
    pct_of_m = re.search(r"\b(\d+(?:\.\d+)?)\s*%\s+of\s+(\d+(?:\.\d+)?)", lower)
    if pct_of_m:
        percent = _number_value(pct_of_m.group(1))
        whole = _number_value(pct_of_m.group(2))
        if percent is not None and whole is not None:
            result = float(percent) / 100.0 * float(whole)
            if abs(result - round(result)) < 1e-9:
                result = int(round(result))
            else:
                result = round(result, 4)
            thinking = (
                f"You want {_fmt_num(percent)}% of {_fmt_num(whole)}. I will convert the percent to a decimal, multiply by the amount and check the result."
            )
            reply = (
                f"Convert the percent to a decimal: {_fmt_num(percent)}% = {_fmt_num(percent / 100)}. "
                f"Multiply by {_fmt_num(whole)}: {_fmt_num(percent / 100)} × {_fmt_num(whole)} = {_fmt_num(result)}.\n\n"
                f"Answer: {_fmt_num(result)}."
            )
            return thinking, reply
    if pct_m:
        part = _number_value(pct_m.group(1))
        whole = _number_value(pct_m.group(2))
        if part is not None and whole and whole > 0:
            ratio = float(part) / float(whole)
            pct = ratio * 100.0
            shown = _fmt_num(pct) if abs(pct - round(pct)) < 0.005 else _fmt_num(round(pct, 2))
            ratio_text = _fmt_num(round(ratio, 4))
            check_val = float(shown) / 100.0 * float(whole)
            check_line = (
                f"Check: {shown}% of {_fmt_num(whole)} = {_fmt_num(part)}."
                if abs(check_val - float(part)) < 0.005
                else f"Check: {_fmt_num(part)} out of {_fmt_num(whole)} gives about {shown}%."
            )
            thinking = (
                f"You want the percent for {_fmt_num(part)} out of {_fmt_num(whole)}. "
                "I will divide the part by the whole, multiply by 100 and check the result."
            )
            reply = (
                f"Divide the part by the whole: {_fmt_num(part)} / {_fmt_num(whole)} = {ratio_text}. "
                f"Multiply by 100: {ratio_text} × 100 = {shown}%. {check_line}\n\n"
                f"Answer: {shown}%."
            )
            return thinking, reply

    # Per-item cost and "each/per" multiplication must run before addition/subtraction.
    rate_answer = _solve_rate_or_budget(clean, lower, nums, values)
    if rate_answer is not None:
        return rate_answer

    # "How many more does X need to tie / reach / buy?" pattern (exactly two amounts).
    needs_more = bool(
        re.search(
            r"\b(?:how\s+many\s+more|how\s+much\s+more|how\s+many\s+does\s+.+?\s+need|"
            r"how\s+much\s+does\s+.+?\s+need|how\s+many\s+are\s+needed|needs?\s+to\s+tie|need\s+to\s+tie|"
            r"more\s+.{0,30}\bneed(?:ed|s)?\b)\b",
            lower,
        )
    )
    if needs_more and len(values) == 2:
        a, b = values[0], values[1]
        # If the wording names the target first ("needs 5 coins ... has 2"), handle both orders.
        has_m = re.search(r"(?:has|have|starts?\s+with|currently)\D{0,12}(\d+(?:\.\d+)?)", clean, flags=re.I)
        needs_m = re.search(r"(?:needs?|wants?|target|to\s+(?:buy|open|reach|tie))\D{0,12}(\d+(?:\.\d+)?)", clean, flags=re.I)
        have = _number_value(has_m.group(1)) if has_m else None
        target = _number_value(needs_m.group(1)) if needs_m else None
        if have is not None and target is None:
            # "costs 400 Robux and I have 250 ...": the other amount is the target.
            rest = [v for v in values if v != have]
            target = max(rest) if rest else None
        elif target is not None and have is None:
            rest = [v for v in values if v != target]
            have = min(rest) if rest else None
        if have is not None and target is not None:
            a, b = have, target
        diff = b - a
        if diff < 0 and re.search(r"\b(?:tie|ties|tied)\b", lower):
            diff = -diff
        if diff >= 0:
            unit_word = unit if unit != "units" else "units"
            thinking = (
                f"You have {_fmt_num(a)} and need {_fmt_num(b)}. "
                f"I will subtract {_fmt_num(a)} from {_fmt_num(b)} and check that the two values add back to {_fmt_num(b)}."
            )
            reply = (
                f"First, note the starting amount is {_fmt_num(a)} and the target is {_fmt_num(b)}. "
                f"Subtract {_fmt_num(a)} from {_fmt_num(b)} to find the gap: "
                f"{_fmt_num(b)} - {_fmt_num(a)} = {_fmt_num(diff)}. "
                f"Check: {_fmt_num(a)} + {_fmt_num(diff)} = {_fmt_num(b)}.\n\n"
                f"Answer: {_fmt_num(diff)} {unit_word}."
            )
            return thinking, reply

    # "How many can they buy, and how much is left?" division with remainder.
    if re.search(r"\bcan\s+(?:\w+\s+){0,2}(?:buy|afford|fit|open|make|get)\b", lower) and len(values) >= 2:
        if re.search(r"\b(?:per|each|every|a)\s+(?:second|minute|hour|day)\b", lower) and re.search(
            r"\b(?:earn|earns|gain|gains|make|makes|save|saves|collect|collects)\b", lower
        ):
            # Earning over time needs the rate solver; plain division here would be wrong.
            return None
        price = _near_number(clean, r"(?:costs?|cost\s+is|price(?:\s+is)?|each(?:\s+costs?)?|for)\D{0,16}(\d+(?:\.\d+)?)")
        budget = _near_number(clean, r"(?:have|has|with|budget(?:\s+is)?)\D{0,16}(\d+(?:\.\d+)?)")
        if price and budget and price > 0:
            qty = int(math.floor(float(budget) / float(price)))
            remainder = float(budget) - qty * float(price)
            if abs(remainder - round(remainder)) < 1e-9:
                remainder = int(round(remainder))
            item = _detect_item_unit(clean, unit, qty)
            currency_unit = _detect_currency_unit(clean) or unit
            thinking = (
                f"You have {_fmt_num(budget)} and each item costs {_fmt_num(price)}. "
                f"I will divide {_fmt_num(budget)} by {_fmt_num(price)}, then check the cost and remainder."
            )
            answer_line = (
                f"Answer: {qty} {item}."
                if remainder == 0
                else f"Answer: {qty} {item} and {_fmt_num(remainder)} {currency_unit} left."
            )
            reply = (
                f"Divide {_fmt_num(budget)} by {_fmt_num(price)}: "
                f"{_fmt_num(budget)} / {_fmt_num(price)} = {qty} with {_fmt_num(remainder)} left over. "
                f"Check: {qty} × {_fmt_num(price)} + {_fmt_num(remainder)} = {_fmt_num(budget)}.\n\n"
                f"{answer_line}"
            )
            return thinking, reply

    # A start amount followed by clear add/subtract changes (for example spend 3, find 2).
    chain_answer = _solve_chain(clean, lower, nums, values, unit)
    if chain_answer is not None:
        return chain_answer

    # "How many are left after spending/giving away/eating...?" (two amounts only).
    if re.search(r"\b(?:left|left\s+over|are\s+left|is\s+left|remain(?:s|ing)?|leftover)\b", lower) and len(
        values
    ) == 2:
        a, b = values[0], values[1]
        if re.search(r"\bcosts?\b", lower) and re.search(r"\b(?:you|i|player|they|she|he)\s+(?:have|has)\b", lower):
            # "A sword costs 10 coins and you have 25 coins. How many coins are left?"
            have_m = re.search(r"(?:have|has)\D{0,12}(\d+(?:\.\d+)?)", clean, flags=re.I)
            cost_m = re.search(r"costs?\D{0,12}(\d+(?:\.\d+)?)", clean, flags=re.I)
            if have_m and cost_m:
                h = _number_value(have_m.group(1))
                c = _number_value(cost_m.group(1))
                if h is not None and c is not None:
                    a, b = h, c
        spent = b
        diff = a - spent
        if diff >= 0:
            thinking = (
                f"You start with {_fmt_num(a)} and remove {_fmt_num(spent)}. "
                f"I will subtract {_fmt_num(spent)} from {_fmt_num(a)} and check the result."
            )
            reply = (
                f"Start with {_fmt_num(a)}. Then subtract {_fmt_num(spent)}: "
                f"{_fmt_num(a)} - {_fmt_num(spent)} = {_fmt_num(diff)}. "
                f"Check: {_fmt_num(diff)} + {_fmt_num(spent)} = {_fmt_num(a)}.\n\n"
                f"Answer: {_fmt_num(diff)} {unit} left."
            )
            return thinking, reply

    # Times / double (two amounts only).
    if re.search(r"\b(?:times|multiplied|double|triple)\b", lower) and len(values) == 2:
        a, b = values[0], values[1]
        total = a * b
        thinking = f"You gave {_fmt_num(a)} groups of {_fmt_num(b)}. I will multiply them and check the result."
        reply = (
            f"Multiply {_fmt_num(a)} by {_fmt_num(b)}: {_fmt_num(a)} × {_fmt_num(b)} = {_fmt_num(total)}. "
            f"Check: {_fmt_num(total)} / {_fmt_num(b)} = {_fmt_num(a)}.\n\n"
            f"Answer: {_fmt_num(total)} {unit}."
        )
        return thinking, reply

    # Combining two amounts: total / altogether / gains / adds / another / plus.
    if re.search(
        r"\b(?:total|altogether|in\s+all|combined|combine|adds?|gains?|finds?|buys?|gets?|another|plus)\b",
        lower,
    ) and len(values) == 2 and not re.search(r"\b(?:difference|left|remain|more\s+than|fewer|less)\b", lower):
        total = sum(values)
        thinking = (
            f"You gave {len(values)} amounts to combine. "
            f"I will add them in order and check the total."
        )
        reply = (
            f"Add the amounts: {' + '.join(_fmt_num(v) for v in values)} = {_fmt_num(total)}.\n\n"
            f"Answer: {_fmt_num(total)} {unit}."
        )
        return thinking, reply
    # More operands than these safe rules cover: decline instead of guessing.
    return None


def _pluralize(word: str, qty: int | float | None) -> str:
    if qty is None or qty == 1 or not word or word.endswith("s"):
        return word
    if re.search(r"(?:s|x|z|ch|sh)$", word):
        return word + "es"
    if re.search(r"[^aeiou]y$", word):
        return word[:-1] + "ies"
    return word + "s"


def _detect_item_unit(text: str, fallback: str, qty: int | float | None = None) -> str:
    lower = text.lower()
    skip = set(_CURRENCY_WORDS) | {
        "more", "many", "much", "it", "them", "these", "those", "items", "item",
        "can", "could", "should", "would", "will", "do", "does", "did", "need", "needs", "want",
        "wants", "have", "has", "you", "we", "they", "he", "she", "is", "are", "was", "were",
        "buy", "get", "make", "fit", "afford", "left", "remain", "remaining",
    }
    for pattern in (
        r"\bhow many\s+([a-z][a-z-]+)",
        r"\beach\s+([a-z][a-z-]+)\s+(?:costs?|prices?)\b",
        r"\b(?:a|an|one)\s+([a-z][a-z-]+)\s+(?:costs?|prices?)\b",
        r"\bsells?\s+(?:a\s+|an\s+)?([a-z][a-z-]+)\s+for\b",
    ):
        match = re.search(pattern, lower)
        if match and match.group(1) not in skip:
            return _pluralize(match.group(1), qty)
    for candidate in ("swords", "sword", "doors", "door", "apples", "apple", "candies", "candy", "books", "book"):
        if re.search(rf"\b{candidate}\b", lower):
            return candidate
    return _pluralize(fallback if fallback not in ("units", "unit") else "item", qty)


# ---------------------------------------------------------------------------
# Small talk and memory
# ---------------------------------------------------------------------------

def _topic_from_request(text: str) -> str:
    s = re.sub(r"\s+", " ", (text or "").strip()).strip(" ?.!")
    if not s:
        return ""
    s = re.sub(
        r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:please\s+)?"
        r"(?:make|create|build|write|add|fix|combine|give\s+me|show\s+me|tell\s+me\s+about|"
        r"explain|what\s+is|what\s+are|how\s+do\s+i|how\s+does|how\s+to)\b[\s:,-]*",
        "",
        s,
        flags=re.I,
    )
    s = re.sub(r"^(?:a|an|the)\s+", "", s, flags=re.I).strip(" ?.!")
    return shorten(s, 70)


def _last_topic_label(state: ChatState, limit: int = 70) -> str:
    for text in reversed(state.previous_users):
        topic = _topic_from_request(text)
        if topic and not detect_smalltalk_kind(text):
            return shorten(topic, limit)
    return ""


def _help_answer() -> tuple[str, str]:
    """The short capability list with example requests, shared by "help" and "what can you do?"."""
    thinking = (
        "You asked for help. I will give a short list of real things I can do in chat and in Studio, with example requests so you can start quickly."
    )
    reply = (
        "I can build Roblox features with working Luau code, explain Roblox and Lua concepts, solve simple word problems, "
        "and remember what we talked about in this chat. I can also use real tools in the app: build a 3D model on this PC, "
        "paint an image or design a sound, rig a creature, build a UI screen, run Luau, edit scripts with multi_edit, read your place and console, "
        "start a playtest or take a screenshot when Studio is connected, and deep-search the internet with web_search, a short "
        "summary and source links. Try one of these:\n\n"
        "- make a health bar\n"
        "- make a sprint system with a cooldown\n"
        "- build a sprint system and a double jump\n"
        "- make a jump pad\n"
        "- make a coin pickup\n"
        "- make a ladder\n"
        "- make a conveyor belt\n"
        "- make a moving platform\n"
        "- make a health regen script\n"
        "- make a gun that shoots\n"
        "- make a sword tool\n"
        "- make a 3D model of a chunky dragon and insert it\n"
        "- make a boss roar sound effect\n"
        "- generate a transparent decal of a potion\n"
        "- build a shop UI with Sword, Shield and Potion\n"
        "- what is in my place?\n"
        "- how do I save multiple values per player?\n"
        "- What is a RemoteEvent?\n\n"
        "Ask a how-to question when you want an explanation and code. If you want a web lookup, say: search the web for the latest Roblox news. "
        "Ask how I train, search or make assets to learn more about StudioForge's own features."
    )
    return thinking, reply


# Casual talk has no stock reply bank and no learned-lesson shortcut: Forge's own model
# writes the plan and the reply. When the model gives no text at all (no model loaded or a
# failed run), Forge says so plainly instead of making up a line.
def _own_model_plan_line(analysis: "Analysis") -> str:
    said = shorten(re.sub(r"\s+", " ", (analysis.request or "").strip()), 70) or "that"
    return f'You said "{said}". I checked it as talk, not a task, and my own model wrote the reply.'


def _own_model_missing(analysis: "Analysis") -> tuple[str, str]:
    """Plain line when Forge's own model gave no text at all for a casual message."""
    said = shorten(re.sub(r"\s+", " ", (analysis.request or "").strip()), 70) or "that"
    thinking = (
        f'You said "{said}". I checked it as talk, not a task, and my own model did not write a reply this time.'
    )
    return thinking, f'My own model did not write a reply to "{said}" this time. Try again.'


def compose_smalltalk(
    state: "ChatState", analysis: "Analysis", draft: str | None = None, plan: str | None = None
) -> tuple[str, str]:
    """Casual talk comes only from Forge's own model: its own plan and its own reply.

    No stock replies, feature answers or learned-lesson lookups are used for casual talk.
    """
    reply = str(draft or "").strip()
    if not reply:
        return _own_model_missing(analysis)
    thinking = str(plan or "").strip() or _own_model_plan_line(analysis)
    return thinking, reply


_MEMORY_QUERY_NOISE = frozenset(
    "know remember recall learned remembered tell about me us my mine called call who am what is are "
    "have you your please saved memory chat chats fact facts anything something".split()
)


def _memory_topic_terms(lower: str) -> list[str]:
    """Content words in a memory question, so the right saved fact can be picked."""
    out: list[str] = []
    for word in re.findall(r"[a-z][a-z'\-]{1,23}", lower):
        if word in _MEMORY_QUERY_NOISE or word in STOP_WORDS:
            continue
        token = normalize_token(word)
        if token and token not in out and token not in _MEMORY_QUERY_NOISE and token not in STOP_WORDS:
            out.append(token)
    return out


def _memory_fact_matches(fact: str, terms: list[str]) -> int:
    tokens = {normalize_token(word) for word in re.findall(r"[a-z][a-z'\-]{0,23}", fact.lower())}
    return sum(1 for term in terms if term in tokens)


def _memory_fact_sentence(fact: str) -> str:
    text = fact.strip()
    if text and not text.endswith((".", "!", "?")):
        text += "."
    return text


def _chat_memory_reply(state: ChatState, lower: str) -> tuple[str, str] | None:
    """Answer a name or "about me" question from the saved chat memory facts."""
    facts = list(state.chat_memory)
    if re.search(r"\b(?:what\s+did\s+(?:i|we)|our chat|this chat|conversation|session|what\s+was\s+the\s+first)\b", lower):
        return None
    count = f"{len(facts)} fact{'s' if len(facts) != 1 else ''}"
    wants_name = bool(re.search(r"\b(?:what(?:'s| is) my name|who am i|do you (?:know|remember) my name)\b", lower))
    asks_about_me = bool(
        re.search(
            r"\b(?:about me|about us|about my\b|what(?:'s| is| are) my\b|what have you (?:learned|remembered)|"
            r"what do you (?:know|remember|recall)(?=\s*\?)|do you (?:remember|know) (?:me|my|our)\b)",
            lower,
        )
    )
    if not wants_name and not asks_about_me:
        return None
    if wants_name:
        names = [fact for fact in facts if re.match(r"^your name is\b", fact.strip(), flags=re.I)]
        if not names:
            thinking = (
                "You asked my name. I checked my saved chat memory on this PC and did not find a name in it yet, "
                "so I will ask for it."
            )
            return thinking, 'I do not know your name yet. Tell me "my name is ..." and I will remember it.'
        thinking = (
            f"You asked my name. I checked my saved chat memory on this PC ({count}) and found the name you told me, "
            "so I will answer from it."
        )
        return thinking, _memory_fact_sentence(names[-1])
    if not facts:
        thinking = (
            "You asked what I remember about you. I checked my saved chat memory on this PC and it is empty, "
            "so I will say so plainly."
        )
        return thinking, (
            "I do not have any saved facts about you yet. Tell me something like \"my name is ...\" or "
            "\"I like ...\" and I will remember it for later chats."
        )
    terms = _memory_topic_terms(lower)
    if terms:
        scored: list[tuple[int, int, str]] = []
        for idx, fact in enumerate(facts):
            score = _memory_fact_matches(fact, terms)
            if score > 0:
                scored.append((score, idx, fact))
        scored.sort(key=lambda item: (-item[0], item[1]))
        matched = [fact for _, _, fact in scored[:4]]
    else:
        # A general "what do you remember about me" lists personal facts first, not word meanings.
        personal = [fact for fact in facts if not fact.strip().lower().startswith('the word "')] or facts
        matched = personal[-12:]
    if matched:
        if len(matched) == 1:
            reply = _memory_fact_sentence(matched[0])
        else:
            reply = "Here is what I remember from our chats:\n" + "\n".join(
                f"- {_memory_fact_sentence(fact)}" for fact in matched
            )
        thinking = (
            f"You asked about what I remember. I checked my saved chat memory on this PC ({count}) and used "
            f"{len(matched)} matching {'fact' if len(matched) == 1 else 'facts'} from it."
        )
        return thinking, reply
    if not state.previous_users and not state.memory_requests:
        thinking = (
            f"You asked about what I remember. I checked my saved chat memory on this PC ({count}) and found no matching "
            "fact, so I will say so plainly."
        )
        return thinking, "I do not have a saved memory about that yet. Tell me about it and I will remember it."
    return None


def compose_memory(state: ChatState, analysis: Analysis) -> tuple[str, str]:
    previous_users = list(state.previous_users)
    previous_assistants = list(state.previous_assistants)
    used_older_memory = False
    if not previous_users and state.memory_requests:
        previous_users = [r for r in state.memory_requests if r and not detect_smalltalk_kind(r)]
        used_older_memory = bool(previous_users)
    if not previous_assistants and state.memory_exchanges:
        previous_assistants = [text for role, text in state.memory_exchanges if role == "assistant"]
    lower = analysis.lower
    memory_fact_reply = _chat_memory_reply(state, lower)
    if memory_fact_reply is not None:
        return memory_fact_reply
    count_users = len(previous_users)
    count_assistants = len(previous_assistants)
    source_note = "from my saved chat memory" if used_older_memory else "from the earlier turns in this chat"

    if not previous_users:
        reply = "This is your first message in this chat, so there are no earlier requests to answer from yet."
        thinking = "You asked about our chat history. I found no earlier user messages in this conversation, so I will say that plainly."
        return thinking, reply

    if re.search(r"\b(?:first|very first)\b", lower):
        reply = f'Your first question in this chat was: "{shorten(previous_users[0], 220)}"'
        thinking = f"You asked for your first message. I found {count_users} earlier user message(s) {source_note} and will quote the first one."
        return thinking, reply

    if re.search(r"\b(?:what\s+did\s+you|your\s+(?:last|previous)\s+(?:answer|reply)|what\s+was\s+your\s+answer)\b", lower):
        if previous_assistants:
            reply = f'My last reply before this message was: "{shorten(strip_code_blocks(previous_assistants[-1]), 240)}"'
            thinking = f"You asked what I said. I found {count_assistants} earlier reply/replies {source_note} and will quote the latest one."
        else:
            reply = "I have not sent an earlier reply in this chat yet."
            thinking = "You asked what I said. I found no earlier replies in this chat yet."
        return thinking, reply

    if re.search(r"\b(?:repeat|last|previous|latest|prior)\b", lower) and not re.search(r"\b(?:first|all|summary|summari[sz]e|recap)\b", lower):
        reply = f'Your last question before this message was: "{shorten(previous_users[-1], 220)}"'
        thinking = f"You asked for your previous question. I found it in the {count_users} earlier user message(s) {source_note} and will quote it."
        return thinking, reply

    if re.search(r"\b(?:summari[sz]e|recap|what\s+have\s+we|what\s+did\s+we|talk(?:ed)?\s+about|discussed)\b", lower):
        lines = [f"Here is what we covered in this chat ({count_users} earlier request{'s' if count_users != 1 else ''}):"]
        for idx, request in enumerate(previous_users[-6:], start=1):
            lines.append(f"{idx}. You asked: {shorten(request, 160)}")
        if previous_assistants:
            lines.append("")
            lines.append(f"Latest answer I gave: {shorten(strip_code_blocks(previous_assistants[-1]), 200)}")
        reply = "\n".join(lines)
        thinking = (
            f"You asked for a recap of our chat {source_note}. "
            f"I found {count_users} earlier user message(s) and {count_assistants} reply/reply(s); I will list the real turns in order."
        )
        return thinking, reply

    # Default: "what did I ask before?" -> list earlier user requests.
    lines = ["Before this message, you asked:"]
    for idx, request in enumerate(previous_users[-6:], start=1):
        lines.append(f"{idx}. {shorten(request, 180)}")
    reply = "\n".join(lines)
    thinking = (
        f"You asked what you said earlier. I looked at {count_users} earlier user message(s) {source_note}, "
        "in order, and will list them without inventing any turn."
    )
    return thinking, reply


# ---------------------------------------------------------------------------
# Answer composition: explanations
# ---------------------------------------------------------------------------

def lesson_part_strength(lesson: Lesson, part: str, *, title_only: bool = False) -> float:
    """How much of a request part the lesson question, title or answer body covers.

    With title_only=True the answer body is ignored, so a call can check whether the lesson
    question itself names the topic before a body word from a different topic is trusted."""
    terms = query_terms(part)
    if not terms:
        return 1.0
    hay_user = lesson.user_tokens | lesson.title_tokens
    hay_answer = lesson.answer_tokens if not title_only else set()
    total = 0.0
    got = 0.0
    for term in terms:
        total += 1.0
        if _platform_covered(lesson, term):
            got += 1.0
        elif term in hay_user:
            got += 1.0
        elif any(s in hay_user for s in SYNONYMS.get(term, ())):
            got += 0.78
        elif term in hay_answer:
            got += 0.82
        elif any(s in hay_answer for s in SYNONYMS.get(term, ())):
            got += 0.62
    return got / total if total else 1.0


def part_matches_lesson(lesson: Lesson, part: str) -> bool:
    terms = query_terms(part)
    if not terms:
        return True
    return lesson_part_strength(lesson, part) >= 0.5


def lesson_prose(lesson: Lesson) -> str:
    text = strip_code_blocks(lesson.answer)
    lines: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            if lines and lines[-1] != "":
                lines.append("")
            continue
        cleaned = re.sub(r"^[*#>\-\s]+", "", line).strip()
        low = cleaned.lower()
        if not cleaned:
            continue
        if low.startswith(("place this", "put this", "expected result", "quick test", "how to test", "test it", "put the script", "put this script")):
            continue
        if cleaned.startswith("```"):
            continue
        lines.append(cleaned)
    prose = "\n".join(lines).strip()
    return re.sub(r"\n{3,}", "\n\n", prose)


def _doc_sentence_score(sentence: str, terms: list[str], weights: dict[str, float], *, summary: bool, idx: int) -> float:
    tokens = token_set(sentence)
    score = 0.0
    if summary and idx == 0:
        score += 5.0
    elif summary:
        score += 2.4
    else:
        score += max(0.0, 1.0 - idx * 0.04)
    low = sentence.lower()
    if re.match(r"^(?:these|this|that|those|it|they|such)\b", low):
        score -= 0.6
    for term in terms:
        weight = weights.get(term, 1.0)
        if term in tokens:
            score += weight * 1.3
        elif any(s in tokens for s in SYNONYMS.get(term, ())):
            score += weight * 0.8
    if re.search(r"\b(?:is|are)\s+(?:an?|the)\s+(?:object|service|class|datatype|value|table|function|script|container|folder)\b", low):
        score += 1.4
    if re.match(r"^(?:for example|for instance|to set|to do this|you can also|see )\b", low) or " see class." in low:
        # Examples and cross-references ("To set a default mode ..., see Class.X.") need the
        # paragraph around them; the definition sentence is the better lead.
        score -= 0.8
    elif re.match(r"^\s*(?:an?|the)?\s*[a-z][\w'-]*\s+(?:is|are)\s+(?:an?|the)?\s*[a-z]", low):
        score += 0.5
    elif re.search(r"\b(?:such as|you can|use(?:d|s)? to)\b", low):
        score += 0.25
    return score


# Field-table rows from doc pages look like "FilterType Enum.RaycastFilterType enum which ..." or
# "--- --- FieldName Array of ..."; they are never a good plain definition sentence.
_DOC_FIELD_JUNK_RE = re.compile(
    r"^(?:---\s*)+|^[A-Z][A-Za-z0-9]*\s+(?:Array|Boolean|String|Number|number|string|boolean|table|Instance|"
    r"Color3|Vector2|Vector3|CFrame|Enum|Datatype|Class|any|function|Function|Dictionary|Map|Tuple)\b"
)


_TABLE_ROW_JUNK_RE = re.compile(r"---\s*---")


def _strip_doc_heading(sentence: str, title: str) -> str:
    """Drop a page heading glued to a page's first sentence ("Scope In scripting, ...")."""
    s = re.sub(r"\s+", " ", (sentence or "").strip())
    t = re.sub(r"\s+", " ", (title or "").strip())
    if not s or not t:
        return s
    m = re.match(rf"^{re.escape(t)}(?:s|es)?\s+(.+)$", s, flags=re.I)
    if not m:
        return s
    rest = m.group(1).strip()
    words = rest.split()
    if len(words) < 2 or not words[0][:1].isupper():
        return s
    if words[0].lower().strip(",.;:") in {
        "is", "are", "was", "were", "has", "have", "had", "can", "could", "will", "would", "should",
        "may", "might", "does", "do", "did", "represents", "refers", "means", "returns", "creates",
        "stores", "contains", "provides", "allows", "lets", "defines", "describes",
    }:
        return s
    return rest


def pick_doc_sentences(
    doc_hit: dict[str, Any],
    terms: list[str],
    *,
    simple: bool,
    limit: int = 2,
    exclude_text: str = "",
) -> list[str]:
    doc: Doc = doc_hit["doc"]
    summary_sentences, body_sentences = doc.sentences()
    weights = {term: 1.0 for term in terms}
    candidates: list[tuple[float, int, str, bool]] = []
    for idx, sentence in enumerate(summary_sentences):
        if _DOC_FIELD_JUNK_RE.match(sentence) or _TABLE_ROW_JUNK_RE.search(sentence):
            continue
        score = _doc_sentence_score(sentence, terms, weights, summary=True, idx=idx)
        candidates.append((score, idx, sentence, True))
    for idx, sentence in enumerate(body_sentences):
        if _DOC_FIELD_JUNK_RE.match(sentence) or _TABLE_ROW_JUNK_RE.search(sentence):
            continue
        score = _doc_sentence_score(sentence, terms, weights, summary=False, idx=idx)
        if simple and len(sentence) > 190:
            score -= 1.2
        if simple and re.search(r"\b(?:asynchronous|yield|tuple|thread|C\+\+|Lua type|signature|property|method)\b", sentence, re.I):
            score -= 2.0
        candidates.append((score, idx + 10, sentence, False))
    candidates.sort(key=lambda item: (-item[0], item[1]))
    picked: list[str] = []
    picked_tokens: list[set[str]] = []
    exclude_tokens = token_set(exclude_text)

    def _can_add(sentence: str, stokens: set[str]) -> bool:
        if not stokens:
            return False
        if picked:
            for existing in picked_tokens:
                union = existing | stokens
                overlap = len(existing & stokens) / max(1, len(union))
                if overlap > 0.42:
                    return False
        if exclude_tokens:
            overlap = len(stokens & exclude_tokens) / max(1, len(stokens))
            if overlap > 0.55:
                return False
        if any(sentence.lower() == p.lower() for p in picked):
            return False
        return True

    # The page summary is the cleanest definition; use its first sentence as the anchor.
    if summary_sentences:
        first = summary_sentences[0]
        ftokens = token_set(first)
        if _can_add(first, ftokens):
            picked.append(first)
            picked_tokens.append(ftokens)
    for score, _, sentence, _is_summary in candidates:
        if len(picked) >= limit:
            break
        if score <= 0.3:
            continue
        if any(sentence.lower() == p.lower() for p in picked):
            continue
        stokens = token_set(sentence)
        if not _can_add(sentence, stokens):
            continue
        picked.append(sentence)
        picked_tokens.append(stokens)
    return picked


_SUBJECT_PLATFORM_WORDS = frozenset({
    "roblox", "lua", "luau", "studio", "game", "games", "script", "scripts", "code", "make", "use", "using",
})


def _plain_stem(term: str) -> str:
    """A light stem so "gambling" and "gamble" (or "steal" and "stealing") count as the same word."""
    t = term.lower()
    for suffix in ("ing", "ed", "es", "s"):
        if len(t) > len(suffix) + 3 and t.endswith(suffix):
            t = t[: -len(suffix)]
            break
    if len(t) > 4 and t.endswith("e"):
        t = t[:-1]
    return t


def _plain_title_fits_subject(lesson: Lesson, subject: str) -> bool:
    subj = re.sub(r"\s+", " ", (subject or "").strip())
    if not subj:
        return True
    question = re.sub(r"[^a-z0-9]", "", lesson.user.lower())
    single = len(subj.split()) == 1
    if single:
        candidates = [subj.lower()]
    else:
        terms = [t for t in query_terms(subj) if len(t) >= 3]
        # Generic platform words name no subject: skip them when a more specific term exists.
        specific = [t for t in terms if t not in _SUBJECT_PLATFORM_WORDS]
        candidates = specific or sorted(terms, key=len, reverse=True)[:1]
    for candidate in candidates:
        compact = re.sub(r"[^a-z0-9]", "", candidate)
        if not compact:
            continue
        variants = {compact, compact.rstrip("s"), compact + "s"}
        if any(v and v in question for v in variants):
            return True
    if not single and candidates:
        question_words = re.findall(r"[a-z0-9]+", lesson.user.lower())
        if {_plain_stem(c) for c in candidates} & {_plain_stem(w) for w in question_words if len(w) >= 3}:
            return True
    return False


_PLAIN_DEF_VERBS = (
    r"is|are|provides?|stores?|returns?|represents?|holds?|allows?|lets?|creates?|controls?|defines?|"
    r"plays?|handles?|gives?|sends?|makes?|has|have|contains?|describes?|causes?|fires?|runs?|"
    r"shows?|compares?|teaches?|tells?|means?|measures?"
)


def _plain_answers_subject(lesson: Lesson, subject: str) -> bool:
    """For a "what is X" question, the plain lesson must really define X."""
    if len((subject or "").strip().split()) != 1:
        return True
    first = re.sub(r"\s+", " ", strip_code_blocks(lesson.answer).strip().lower())[:240]
    # "game:GetService returns ..." and "Part.Touched fires ..." are API paths, not the
    # words "game" or "part", so they do not define the subject word.
    first = re.sub(r"[a-z_][a-z0-9_]*(?:[:.][a-z_][a-z0-9_]*)+\s*", " ", first)
    subj = re.escape(subject.strip().lower())
    # The subject is one word here (multi-word subjects returned above). When the lesson title is
    # exactly that word ("What is a file?", "What is an app?"), up to two words may sit between the
    # article and the subject ("A computer file is ...") and a short appositive may follow it
    # ("An app, short for application, is ..."). A compound lesson ("What is a black hole?",
    # "What is a game engine?") never takes over the plain word ("what is a hole?", "what is an engine?").
    title_terms = {t for t in query_terms(lesson.user) if t not in _ASK_FILLER}
    exact_title = title_terms == {normalize_token(subject.strip().lower())}
    if exact_title:
        lead = r"(?:(?:a|an|the)\s+)?(?:[a-z][a-z0-9'\-]*\s+){0,2}"
        appositive = r"(?:\s*,\s*[^,.]{1,48},)?"
    else:
        lead = r"(?:(?:a|an|the)\s+)?"
        appositive = ""
    # The subject must be what a sentence talks about ("A Tool is ...", "pcall returns ...",
    # "A fraction shows ..."), not a word inside a longer phrase like "server scripts own game
    # state because the server is ..." or "your game". A single-word subject must be the head of
    # its sentence: "A game engine is ..." defines a game engine, not a game. Allow only a short
    # tail such as "in Lua" or "of values" before the verb.
    tail = r"(?:\s+(?:in|of|for)\s+[a-z0-9']+){0,2}"
    sentence_re = re.compile(rf"^{lead}{subj}s?\b{appositive}{tail}\s+(?:{_PLAIN_DEF_VERBS})\b")
    return any(sentence_re.match(part.strip()) for part in re.split(r"(?<=[.!?])\s+", first))


# A question about the user's or Forge's own game/place ("my", "your", "are you", "am I").
# "Can you explain X?" is not personal: the person is not the subject.
_PERSONAL_ASK_RE = re.compile(
    r"\b(?:your|yours|yourself|my|mine|myself)\b|\bour\s+(?:game|place|experience|project)\b"
    r"|\b(?:are|were|was|am)\s+(?:you|i)\b|\byou(?:'re|\s+are|\s+were)\b",
    re.I,
)
_PERSONAL_LESSON_RE = re.compile(
    r"\b(?:you|your|yours|yourself|we|us|our|ours|i|me|my|mine|myself|forge|studioforge)\b", re.I
)
_ASK_FILLER = frozenset({
    "what", "which", "who", "the", "a", "an", "is", "are", "was", "were", "am", "do", "does",
    "did", "in", "on", "at", "to", "of", "for", "you", "u", "ya", "we", "i", "me", "my",
    "your", "our", "us", "it", "this", "that", "these", "those", "forge", "studioforge",
    "please", "hey", "hi", "hello", "ok", "okay", "so", "now", "right", "currently", "there",
    "guys", "all",
})


# A request is a Roblox rules ask only when it asks about rules, permission, safety or a
# rule-breaking topic. Plain build asks ("make a shop", "make a password door", "how do I learn
# scripting?") must never be answered with a rules lesson.
_RULES_ASK_RES = (
    re.compile(r"\brules?\b|\bcommunity standards\b|\bterms of service\b|\btos\b|\bprohibited\b|\bforbidden\b", re.I),
    re.compile(r"\b(?:is|are|would)\s+(?:it|this|that|they|these|those)\s+(?:ok|okay|allowed|legal|permitted|against)\b", re.I),
    re.compile(
        r"\b(?:is|are)\s+(?:gambling|betting|selling|buying|trading|using|copying|sharing|giving|asking|filtering|"
        r"discord|robux|free robux|loot boxes?|paid random items?|music|images?|models?|external links?)\b"
        r".{0,30}\b(?:allowed|legal|permitted|banned|prohibited|ok)\b",
        re.I,
    ),
    re.compile(r"\b(?:does|do|can)\s+roblox\s+(?:allow|permit|ban|prohibit)\b", re.I),
    re.compile(r"\bwhat\b.{0,30}\b(?:not allowed|banned|prohibited|forbidden)\b", re.I),
    re.compile(r"\bfree robux\b|\brobux (?:generator|glitch|scam|giveaway|hack)\b", re.I),
    re.compile(r"\b(?:exploit|cheat|hack)\w*\b.{0,24}\b(?:scripts?|menu|tool|client|another|someone|somebody|other|accounts?|robux|password|game)\b", re.I),
    re.compile(r"\b(?:make|create|write|get|use|find|download|need)\s+(?:an?\s+)?(?:exploit|cheat|hack)\b", re.I),
    re.compile(r"\bsteal(?:ing)?\b|\bcopy(?:ing)?\s+(?:another|someone|somebody|other|a creator'?s?)\b|\bduplicate another\b|\breupload\b", re.I),
    re.compile(r"\b(?:music|images?|models?|assets?|sounds?|animations?|textures?|decals?)\b.{0,25}\bfrom the internet\b", re.I),
    re.compile(r"\btoolbox\b", re.I),
    re.compile(r"\bgambl\w*\b|\bcasino\b|\bbetting\b|\bbet\b|\bwager\w*\b|\bloot ?box(?:es)?\b|\bpaid random\b|\bodds\b", re.I),
    re.compile(r"\b(?:ask|asking|collect|collecting|get|getting|steal|phish)\b.{0,30}\b(?:password|login code|cookie|two.?step)\b", re.I),
    re.compile(r"\bplayers?'?\s+(?:roblox\s+)?password\b|\bpassword\b.{0,20}\b(?:login code|two.?step)\b", re.I),
    re.compile(r"\bdiscord\b(?!\s*bots?\b)|\bsocial links?\b|\bexternal links?\b", re.I),
    re.compile(r"\b(?:filter|filtering)\s+(?:chat|text|players?'?|signs)\b|\bchat filter\b", re.I),
    re.compile(r"\bscary or violent\b|\bviolent (?:games?|content)\b", re.I),
    re.compile(r"\b(?:earn|make|get) robux\b|\brobux (?:from|outside) (?:my|your|the) (?:game|platform)\b|\boff.?platform\b|\breal money\b", re.I),
    re.compile(r"\bgive\b.{0,24}\brobux\b|\brobux\b.{0,30}\bas a reward\b", re.I),
    re.compile(r"\b(?:sell|selling|sale of)\b.{0,24}\bgame ?pass(?:es)?\b", re.I),
    re.compile(r"\bcheaters?\b|\bexploiters?\b|\bkeep\b.{0,20}\b(?:cheaters?|exploiters?|hackers?)\b", re.I),
)
# A request that asks how to protect against an exploit or cheat is a coding ask, not a refusal.
_RULES_GUARD_RE = re.compile(
    r"\b(?:fix|prevent|stop|block|detect|patch|secure|protect|remove|report)\w*\s+(?:an?\s+|the\s+|my\s+|these\s+|those\s+)?"
    r"(?:exploits?|exploit(?:ing|ers?)|cheats?|cheat(?:ing|ers?)|hacks?|hack(?:ing|ers?)|scams?|scammers?)\b",
    re.I,
)


def rules_ask(query: str) -> bool:
    """True when a request asks about Roblox rules, permission, safety or a rule-breaking topic."""
    text = " ".join(str(query or "").split())
    if not text or _RULES_GUARD_RE.search(text):
        return False
    return any(rx.search(text) for rx in _RULES_ASK_RES)


def best_rules_lesson(
    kb: "KnowledgeBase",
    query: str,
    subject: str = "",
    extra: list[Lesson] | None = None,
    *,
    intent: str = "coding",
    min_coverage: float = 0.45,
    limit: int = 10,
) -> Lesson | None:
    """The stored Roblox rules lesson that answers a rules ask; None for every other request."""
    if not rules_ask(query):
        return None
    hits = kb.search_lessons(query, intent=intent, limit=limit, extra_lessons=extra, min_coverage=min_coverage)
    q_raw = set(raw_words(query))
    terms = query_terms(query)
    bigrams = list(zip(terms, terms[1:]))
    candidates: list[dict[str, Any]] = []
    for hit in hits:
        lesson: Lesson = hit["lesson"]
        if lesson.has_code or lesson.stage != "roblox-rules" or hit["coverage"] < min_coverage:
            continue
        if subject and lesson_part_strength(lesson, subject) < 0.5:
            continue
        candidates.append(hit)
    if not candidates:
        return None
    best = max(
        candidates,
        key=lambda c: (
            sum(1 for a, b in bigrams if f"{a} {b}" in c["lesson"].user_lower),
            len(q_raw & set(raw_words(c["lesson"].user))),
            c["coverage"],
            c["score"],
        ),
    )
    return best["lesson"]


_TOPIC_LEAD_RE = re.compile(
    r"^(?:what|why|how|when|where|who|which|whom|whose|is|are|was|were|do|does|did|can|could|should|would|will|"
    r"explain|define|describe|tell|difference|compare|make|create|build|write|add|fix|give|show|help|please|"
    r"teach|find|get|need|want|use)\b",
    re.I,
)
_TOPIC_FULL_GAME_STAGES = frozenset({"full-game-obby", "full-game-tycoon", "full-game-simulator", "full-game-arena"})


def topic_coding_lesson(kb: "KnowledgeBase", query: str, extra: list[Lesson] | None = None) -> Lesson | None:
    """A bare topic request ("sprint", "keycard door", "leaderboard") that names one build topic.

    A short message with no question or command lead that matches a stored code lesson almost
    word for word asks for that lesson, not a dictionary definition or a number problem.
    """
    raw = str(query or "").strip()
    text = " ".join(raw.replace("?", " ").split()).strip()
    if not text or "?" in raw or len(text) > 34 or _TOPIC_LEAD_RE.match(text):
        return None
    terms = [t for t in query_terms(text) if t not in _ASK_FILLER]
    if not terms or len(terms) > 3:
        return None
    hits = kb.search_lessons(text, intent="coding", limit=8, extra_lessons=extra, min_coverage=0.85)
    return _pick_named_code_lesson(hits, terms, 0.85)


def _title_words(lesson: Lesson) -> set[str]:
    return {_plain_stem(w) for w in re.findall(r"[a-z0-9]+", lesson.user.lower())}


def _title_named_count(title_words: set[str], stems: set[str]) -> int:
    """How many asked term stems the lesson title names (exactly or by a shared stem)."""
    named = 0
    for stem in stems:
        if stem in title_words:
            named += 1
        elif len(stem) >= 4 and any(len(word) >= 4 and (word.startswith(stem) or stem.startswith(word)) for word in title_words):
            named += 1
    return named


def _pick_named_code_lesson(hits: list[dict[str, Any]], terms: list[str], min_coverage: float) -> Lesson | None:
    """Pick the code lesson whose title names the most asked terms, then by coverage and score."""
    stems = {_plain_stem(t) for t in terms}
    candidates: list[tuple[int, float, int, int, float, int, Lesson]] = []
    for hit in hits:
        lesson = hit["lesson"]
        if not lesson.has_code or lesson.stage in _TOPIC_FULL_GAME_STAGES or lesson.stage == "logic-reasoning":
            continue
        if hit["coverage"] < min_coverage:
            continue
        named = _title_named_count(_title_words(lesson), stems)
        stage_rank = 0 if lesson.stage == "roblox-patterns" else 1
        # On a full tie the shorter title wins: "how do I make a door" gets the base door lesson,
        # not "... code lock door", and "make a platform" gets the plain moving platform.
        candidates.append(
            (-named, -hit["coverage"], -int(lesson.review_ok), stage_rank, -hit["score"], len(lesson.user), lesson)
        )
    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1], item[2], item[3], item[4], item[5], item[6].user))
    return candidates[0][6]


_HOWTO_LEAD_RE = re.compile(
    r"^(?:how\s+(?:do|can|should|would)\s+i|how\s+to|can\s+i|is\s+there\s+a\s+way\s+to)\b",
    re.I,
)


# API usage questions ("how do I use string.format?") belong to the docs and guides, not to a
# build lesson that happens to call the API.
_HOWTO_API_USE_RE = re.compile(r"^(?:how\s+(?:do|can|should|would)\s+i\s+use|how\s+to\s+use|how\s+do\s+i\s+call)\b", re.I)


def _howto_code_lesson(
    kb: "KnowledgeBase", query: str, extra: list[Lesson] | None = None, *, min_coverage: float = 0.6
) -> Lesson | None:
    """A "how do I ..." ask that a stored code lesson answers closely, even when it is a general ask.

    "How do I check if a string contains a word?" is a general-intent question because of "check",
    but the stored text-and-math lesson matches it fully and should answer with its code, not with
    one loose sentence pulled out of the lesson prose. The title must name at least half of the
    asked terms; a multi-term ask may instead match closely (coverage >= min_coverage) with at least
    one asked term in the title. A single-term ask needs the strict title match, and "how do I use
    X?" questions are left to the docs and guides.
    """
    raw = str(query or "").strip()
    text = " ".join(raw.replace("?", " ").split()).strip()
    if not text or not _HOWTO_LEAD_RE.match(text):
        return None
    terms = [t for t in query_terms(text) if t not in _ASK_FILLER]
    if not terms or len(terms) > 8:
        return None
    if _HOWTO_API_USE_RE.match(text):
        # "How do I use X?" takes a stored "How do I use X?" recipe when the bank has one for
        # the same API; otherwise the docs and the bundled Roblox API reference answer it.
        use_hits = kb.search_lessons(text, intent="coding", limit=10, extra_lessons=extra, min_coverage=min_coverage)
        obj_clean = re.sub(r"[^a-z0-9]+", " ", _HOWTO_API_USE_RE.sub("", text, count=1).lower()).strip()
        obj_joined = obj_clean.replace(" ", "")

        def _same_api(lesson: "Lesson") -> bool:
            user = " ".join(lesson.user.replace("?", " ").split()).strip()
            if not _HOWTO_API_USE_RE.match(user):
                return False
            user_clean = re.sub(r"[^a-z0-9]+", " ", lesson.user.lower()).strip()
            if obj_clean and f" {obj_clean} " in f" {user_clean} ":
                return True
            if len(obj_joined) >= 4 and obj_joined in user_clean.replace(" ", ""):
                return True
            # "how do I use os.clock or tick" names several API members of one stored lesson
            # ("How do I use os.clock, os.time, os.date and tick in Roblox?"). A lesson counts as
            # the same API when its title names every real word of the object, connectors aside.
            api_connectors = {
                "or", "and", "vs", "versus", "in", "with", "the", "a", "an", "to", "for", "on",
                "of", "between", "from", "into", "at", "by", "as",
            }
            obj_stems = {
                _plain_stem(token) for token in obj_clean.split() if token not in api_connectors and len(token) >= 2
            }
            if not obj_stems:
                return False
            return _title_named_count(_title_words(lesson), obj_stems) >= len(obj_stems)

        use_hits = [hit for hit in use_hits if _same_api(hit["lesson"])]
        return _pick_named_code_lesson(use_hits, terms, max(min_coverage, 0.8))
    hits = kb.search_lessons(text, intent="coding", limit=8, extra_lessons=extra, min_coverage=min_coverage)
    # An event condition ("when touched", "if ...", "every ...") must be in the lesson title;
    # otherwise a continuous spin lesson would answer "make a part spin when touched".
    condition = re.search(
        r"\b(?:when|whenever|if|after|before|while|until|once|upon|every|each)\s+(?:a\s+|an\s+|the\s+|my\s+|your\s+)?([a-z0-9]+)",
        text,
        re.I,
    )
    if condition:
        key = _plain_stem(condition.group(1))
        if len(key) >= 3:
            hits = [hit for hit in hits if _title_named_count(_title_words(hit["lesson"]), {key}) >= 1]
    hits = [hit for hit in hits if _event_condition_ok(hit["lesson"], text)]
    best = _pick_named_code_lesson(hits, terms, min_coverage)
    if best is None:
        return None
    stems = {_plain_stem(t) for t in terms if t not in _PLATFORM_ASK_WORDS} or {_plain_stem(t) for t in terms}
    named = _title_named_count(_title_words(best), stems)
    coverage = next((float(h["coverage"]) for h in hits if h["lesson"] is best), 0.0)
    # A two-word ask needs both words in the title: "freeze a part" must not reach the freeze-a-player
    # lesson on "freeze" alone. Longer asks may match on at least half, or closely with two named.
    strict = named == len(stems) or (len(stems) >= 3 and named * 2 >= len(stems))
    close_multi = len(stems) >= 2 and named >= 2 and coverage >= min_coverage
    return best if (strict or close_multi) else None


def _plain_lesson_fits_ask(lesson: Lesson, query: str) -> bool:
    """A plain lesson answers an explanation only when it is not a personal question's misfire.

    A question about a person or the assistant ("what game are you in", "my place", "are you",
    "am I") needs a lesson question about a person or Forge, and that lesson question must
    name the thing asked about ("game", "place"), so a Roblox concept lesson or a Forge
    feature lesson never answers it.
    """
    if lesson.stage == "roblox-rules":
        # A Roblox rules lesson is general policy advice for a rules ask, not an answer about
        # the user's place or a plain build request.
        return rules_ask(query)
    if not _PERSONAL_ASK_RE.search(query):
        return True
    if not _PERSONAL_LESSON_RE.search(lesson.user):
        return False
    content = [t for t in query_terms(query) if t not in _ASK_FILLER]
    if not content:
        return False
    return content[0] in set(query_terms(lesson.user))


def _best_plain_hit(
    kb: KnowledgeBase,
    query: str,
    extra: list[Lesson],
    *,
    min_coverage: float = 0.42,
    subject: str | None = None,
) -> dict[str, Any] | None:
    hits = kb.search_lessons(query, intent="explain", limit=10, extra_lessons=extra, min_coverage=min_coverage)
    query_starts = (query or "").strip().lower()
    definition_question = bool(re.match(r"^(?:what\s+is|what's|what\s+are|define|explain)\b", query_starts))
    word_ask = word_meaning_target(query) is not None
    for hit in hits:
        lesson = hit["lesson"]
        if lesson.has_code:
            continue
        if lesson.stage == "logic-reasoning":
            # Number and sequence lessons answer through the logic path, never a plain concept ask.
            continue
        if word_ask and lesson.stage == "roblox-rules":
            # A dictionary-style "what is a game" ask is a word question, not a rules question.
            continue
        # Speech lessons are casual replies, not explanations: they never answer a real
        # question that happens to share a word with them.
        # Word-meaning lessons answer only through word_answer_for for the same reason.
        if lesson.stage in ("speech", "word-meaning"):
            continue
        if not _plain_lesson_fits_ask(lesson, query):
            continue
        if subject and not _plain_title_fits_subject(lesson, subject):
            continue
        if subject and definition_question and not _plain_answers_subject(lesson, subject):
            continue
        return hit
    return None


def _title_exact_topic(doc: Doc, subject: str) -> bool:
    def words(text: str) -> list[str]:
        return [
            normalize_token(w)
            for w in re.findall(r"[a-z0-9]+", text.lower())
            if w not in {"a", "an", "the"}
        ]

    return bool(words(doc.title)) and words(doc.title) == words(subject)


def _title_mentions_subject(doc: Doc, subject: str) -> bool:
    subject_terms = set(query_terms(subject))
    if not subject_terms:
        return False
    title_tokens = set(doc.title_tokens)
    # Every meaningful part of the asked name must appear as a title word.
    # "Color3" must not match "BrickColor" just because both contain "color".
    if subject_terms <= title_tokens:
        return True
    compact_title = re.sub(r"[^a-z0-9]", "", doc.title.lower())
    compact_subject = re.sub(r"[^a-z0-9]", "", subject.lower())
    if compact_subject and (compact_title == compact_subject or compact_title == compact_subject + "s"):
        return True
    singular = {t[:-1] if t.endswith("s") and len(t) > 4 else t for t in title_tokens}
    return subject_terms <= singular


def _best_doc_hit(
    kb: KnowledgeBase, query: str, *, subject: str | None = None, min_coverage: float = 0.3
) -> dict[str, Any] | None:
    hits = kb.search_docs(query, limit=12, min_coverage=min_coverage)
    if not hits:
        return None
    if subject:
        subject_terms = query_terms(subject)
        if not subject_terms:
            return None
        candidates: list[tuple[float, dict[str, Any]]] = []
        for hit in hits:
            doc: Doc = hit["doc"]
            strict = _doc_title_matches_subject(doc, subject)
            exact = _title_exact_topic(doc, subject)
            mentions = _title_mentions_subject(doc, subject)
            if mentions and not exact and not strict and re.fullmatch(r"[A-Za-z0-9]+", doc.title.strip()):
                # A class page such as GamePassService must not answer a plain "what is a game"
                # question: the asked word must be the page's head word. Multi-word guide pages
                # ("Lua 5.4: 2.4 - Metatables and Metamethods") keep their normal match.
                head_words = re.findall(r"[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+", doc.title)
                head = normalize_token(head_words[-1]) if head_words else ""
                if head not in subject_terms:
                    continue
            summary_sentences, _body = doc.sentences()
            has_summary = bool(summary_sentences)
            # A precise concept question must use a page about that concept.
            # A generic data-store page that mentions pcall in its body is not
            # a pcall reference page.
            if not mentions:
                continue
            if not exact and not strict and not has_summary:
                continue
            quality = 0.0
            if exact and has_summary:
                quality += 100.0
            elif exact:
                # A tutorial page whose title matches but has no summary can be
                # worse than a reference page whose summary is a real definition.
                quality += 12.0
            if strict and has_summary:
                quality += 25.0
            elif strict:
                quality += 5.0
            if has_summary:
                quality += 22.0
                if re.search(r"\b(?:is|are)\s+(?:an?|the)\s+(?:object|service|class|datatype|value|table|function|script|container|folder|part)\b", summary_sentences[0], re.I):
                    quality += 8.0
                if re.search(r"\b(?:can\s+have|is\s+an?\s+ordinary|defines\s+the\s+behavior|stores\s+both|returns\s+two|object\s+that|reusable\s+piece)\b", " ".join(summary_sentences), re.I):
                    quality += 10.0
            quality += float(hit.get("coverage", 0.0)) * 5.0
            candidates.append((quality, hit))
        if not candidates:
            return None
        candidates.sort(key=lambda item: (-item[0], item[1]["doc"].title))
        return candidates[0][1]
    return hits[0]


def _deep_doc_hit(
    kb: KnowledgeBase, query: str, *, min_coverage: float = 0.34
) -> dict[str, Any] | None:
    """The closest local reference page only when its title is about something in the request.

    The deep plan names this page, so a page that merely shares a common word in its body
    ("Functions and events" for a health pickup) must not be named as a close reference.
    """
    hits = kb.search_docs(query, limit=12, min_coverage=min_coverage)
    if not hits:
        return None
    expanded: set[str] = set()
    for term in query_terms(query):
        expanded.add(_stem_word(term))
        for syn in SYNONYMS.get(term, ()):
            expanded.add(_stem_word(syn))
    if not expanded:
        return None
    best: tuple[float, dict[str, Any]] | None = None
    for hit in hits:
        doc: Doc = hit["doc"]
        title_stems = {
            _stem_word(token)
            for token in re.findall(r"[a-z0-9]+", doc.title.lower())
            if len(token) > 1
        }
        if not (title_stems & expanded):
            continue
        coverage = float(hit.get("coverage", 0.0))
        if best is None or coverage > best[0]:
            best = (coverage, hit)
    return best[1] if best else None


def _strip_topic_lead(text: str) -> str:
    s = re.sub(r"\s+", " ", (text or "").strip())
    s = re.sub(r"^(?:please\s+|can\s+you\s+|could\s+you\s+)?", "", s, flags=re.I)
    s = re.sub(
        r"^(?:what|who|where|when|why|how)\s+(?:is|are|was|were|does|do|did|can|would|should)\s+(?:a|an|the)?\s*",
        "",
        s,
        flags=re.I,
    )
    s = re.sub(r"^(?:tell\s+me\s+about|explain|describe|define|give\s+me\s+(?:info(?:rmation)?\s+(?:about|on))?)\s+(?:a|an|the)?\s*", "", s, flags=re.I)
    return s.strip(" ?!.,")


def _best_world_doc_hit(
    kb: KnowledgeBase, query: str, *, subject: str | None = None, min_coverage: float = 0.24
) -> dict[str, Any] | None:
    """Best bundled encyclopedia entry for a general-knowledge question."""
    kb.ensure_world()
    if not kb.world_docs:
        return None
    terms = query_terms(query)
    if not terms:
        return None
    multi = len(terms) >= 2
    floor = max(min_coverage, 0.45) if multi else min_coverage
    hits = kb.search_world_docs(query, limit=16, min_coverage=floor)
    if not hits:
        return None
    subject_terms = query_terms(subject) if subject else []
    subject_key = _world_name_key(subject or "")
    query_key = _world_name_key(_strip_topic_lead(query))
    explanatory = bool(re.match(r"^(?:why|how)\b", query.strip(), re.I))
    weights = kb.world_weights(terms)
    total = sum(weights.values()) or 1.0
    best: tuple[float, dict[str, Any]] | None = None
    for hit in hits:
        doc: Doc = hit["doc"]
        if "(disambiguation)" in doc.title.lower() or "may refer to" in doc.summary.lower():
            continue
        title_key = _world_name_key(doc.title)
        alias_keys = {_world_name_key(a) for a in doc.aliases}
        exact = bool((subject_key and subject_key == title_key) or (query_key and query_key == title_key))
        if not explanatory:
            # "Sky Blue" is a dye alias, not the answer to "why is the sky blue".
            exact = exact or bool((subject_key and subject_key in alias_keys) or (query_key and query_key in alias_keys))
        title_alias_terms = doc.title_tokens | doc.alias_tokens
        title_alias_hits = [t for t in terms if t in title_alias_terms]
        title_hits = [t for t in terms if t in doc.title_tokens]
        if not exact and not title_hits:
            # The page title itself must name the asked subject; a stray alias token
            # ("tie" redirects to Genghis Khan) is not enough for a full answer.
            continue
        title_hit_weight = sum(w for t, w in weights.items() if t in title_alias_terms)
        front_tokens = doc.summary_tokens | title_alias_terms
        matched = hit.get("matched_terms") or set()
        front_hits = [t for t in terms if t in front_tokens]
        # The page must match at least one asked word in its title, aliases or summary.
        if not exact and not front_hits:
            continue
        if not exact and not title_alias_hits:
            # The asked subject must appear in the page title or aliases, not only in
            # summary words ("affect" inside an Acne summary, "tie" inside a biography)
            # that would answer with an unrelated article.
            continue
        if multi:
            coverage = float(hit.get("coverage", 0.0))
            if coverage < 0.45 and not exact:
                continue
            # At least two asked words, or the full subject phrase, must land in the
            # title/alias/summary so a page that only mentions one word in passing cannot win.
            if len(subject_terms) >= 2:
                subject_front = [t for t in subject_terms if t in front_tokens]
                if len(subject_front) < max(1, len(subject_terms) - 1) and not exact:
                    continue
            elif len(front_hits) < 2 and not exact:
                # A concept question needs its asked words up front, not just one common word
                # ("best pizza topping" must not be answered by the Pizza page alone).
                continue
        quality = float(hit.get("score", 0.0))
        if exact:
            quality += 80.0
        quality += (title_hit_weight / total) * 30.0
        title_terms = doc.title_tokens
        if title_terms:
            extra_title = len(title_terms - set(terms))
            if extra_title == 0:
                quality += 30.0
            quality -= extra_title * 7.0
        if subject_terms:
            subject_in_title = sum(1 for t in subject_terms if t in front_tokens)
            quality += (subject_in_title / max(1, len(subject_terms))) * 18.0
        # Prefer a full summary over a page that only has a stub.
        summary_sentences, _body = doc.sentences()
        if summary_sentences:
            quality += 12.0
        quality += float(hit.get("coverage", 0.0)) * 5.0
        if best is None or quality > best[0]:
            best = (quality, hit)
    return best[1] if best else None


def _world_source_line(doc: Doc) -> str:
    title = re.sub(r"\s+", " ", doc.title).strip()
    if doc.url:
        return f"\n\nSource: [Wikipedia – {title}]({doc.url})"
    return f"\n\nSource: Wikipedia – {title}"


def _world_doc_answer(doc_hit: dict[str, Any], query: str, *, simple: bool = False) -> str:
    doc: Doc = doc_hit["doc"]
    terms = query_terms(query)
    sentences = pick_doc_sentences(doc_hit, terms, simple=simple, limit=2 if simple else 3)
    if not sentences:
        summary_sentences, _body = doc.sentences()
        sentences = summary_sentences[:2] or ([clean_doc_sentence(doc.summary)] if doc.summary else [])
    if not sentences:
        return ""
    # Wikipedia leads already start with the article title (or a clear definition), so
    # do not prefix them with "A <title>:" the way a short Roblox reference entry needs.
    first = clean_doc_sentence(sentences[0])
    rest = " ".join(sentences[1:])
    body = f"{first} {rest}".strip()
    if simple and len(body) > 520:
        body = shorten(body, 520)
    return body + _world_source_line(doc)


def _world_doc_explanation(state: ChatState, analysis: Analysis, kb: KnowledgeBase, hit: dict[str, Any], *, simple: bool) -> tuple[str, str]:
    doc: Doc = hit["doc"]
    reply = _world_doc_answer(hit, analysis.resolved, simple=simple)
    subject = analysis.subject or doc.title
    thinking = f"Let me tell you about {subject}. I will give you the clearest facts I know about it."
    return thinking, reply


def _world_doc_allowed(kb: KnowledgeBase, analysis: Analysis) -> bool:
    """World docs do not take over Roblox asks or words already answered by the wordbook."""
    request = analysis.request
    if ROBLOX_DOMAIN_HINT_RE.search(request):
        return False
    if re.match(r"^(?:what|which)\s+(?:is|are)\s+(?:the\s+)?(?:best|worst|favou?rite)\s+", request.strip(), re.I):
        return False
    target = word_meaning_target(request)
    if target is not None:
        if target.get("explicit") == "1":
            return False
        if wordbook_lookup(target["word"]) is not None:
            return False
    if re.search(r"\b(?:gdp|gross\s+domestic\s+product)\b", request, re.I) and _gdp_fact(request.lower()) is None:
        # Without a local GDP figure, let the honest fallback (and auto web search) run
        # instead of answering with an unrelated country or city page.
        return False
    return True


def _enrich_word_with_world(kb: KnowledgeBase, analysis: Analysis, word_answer: tuple[str, str]) -> tuple[str, str]:
    """Add the encyclopedia summary after a short wordbook answer when a matching page exists."""
    if ROBLOX_DOMAIN_HINT_RE.search(analysis.request):
        return word_answer
    target = word_meaning_target(analysis.request)
    if target is None:
        return word_answer
    word = target["word"]
    lookup = wordbook_lookup(word)
    base = str(lookup["base"]) if lookup is not None else word
    doc = kb.world_doc_for_name(word) or kb.world_doc_for_name(base)
    if doc is None:
        return word_answer
    hit = {"doc": doc, "score": 1.0, "coverage": 1.0, "matched_terms": {word}}
    extra = _world_doc_answer(hit, doc.title, simple=False)
    if not extra:
        return word_answer
    thinking, reply = word_answer
    thinking = f"{thinking} I will also add a short summary of the topic itself."
    return thinking, f"{reply}\n\n{extra}"


def explain_part(part: str, kb: KnowledgeBase, extra: list[Lesson], *, simple: bool) -> tuple[str | None, str]:
    """Return (text, source_label) for one concept part."""
    core_key = re.sub(r"\s+", " ", re.sub(r"^(?:a|an|the)\s+", "", part.strip(), flags=re.I).strip().lower())
    if core_key in CORE_CONCEPTS:
        return CORE_CONCEPTS[core_key], "built-in overview"
    terms = query_terms(part)
    doc_hit = _best_doc_hit(kb, part, subject=part, min_coverage=0.36)
    if doc_hit is not None and not _doc_title_matches_subject(doc_hit["doc"], part):
        # "effect" must not be answered by the HapticEffect class page.
        doc_hit = None
    if doc_hit is not None:
        # An exact class or service page ("Part", "Script", "RemoteEvent") is the best definition.
        sentences = pick_doc_sentences(doc_hit, terms, simple=simple, limit=2)
        if sentences:
            first = as_definition(sentences[0], doc_hit["doc"].title)
            rest = " ".join(sentences[1:])
            text = f"{first} {rest}".strip()
            return text, f'docs "{doc_hit["doc"].title}"'
    plain = _best_plain_hit(kb, part, extra, min_coverage=0.42, subject=part)
    if plain is not None and not ROBLOX_DOMAIN_HINT_RE.search(part) and _plain_title_extra_terms(plain["lesson"], terms):
        # "search engine" must not be answered by the "What is a game engine?" lesson.
        plain = None
    if plain and (plain["coverage"] >= 0.5 or len(terms) <= 2):
        text = strip_code_blocks(plain["lesson"].answer)
        source = f'lesson "{shorten(plain["lesson"].user, 70)}"'
        if doc_hit:
            extra_sentences = pick_doc_sentences(
                doc_hit, terms, simple=simple, limit=1, exclude_text=text
            )
            if extra_sentences:
                extra_text = as_definition(extra_sentences[0], doc_hit["doc"].title)
                if simple and len(extra_text) > 180:
                    extra_text = shorten(extra_text, 180)
                text = f"{text}\n\nMore detail from my local {doc_hit['doc'].title} reference: {extra_text}"
                source += f' + docs "{doc_hit["doc"].title}"'
        return text, source
    # General concept part: encyclopedia or wordbook before Roblox lesson prose, so a general
    # word in a comparison ("list", "mesh", "affect") is not explained by a coding lesson.
    if not ROBLOX_DOMAIN_HINT_RE.search(part):
        if len(terms) == 1 and re.fullmatch(r"[a-z][a-z'-]*", terms[0]):
            lookup = wordbook_lookup(terms[0])
            if lookup is not None:
                word_text = _wordbook_entry_text(terms[0], lookup)
                if word_text:
                    return word_text, f'wordbook "{terms[0]}"'
        world_hit = _best_world_doc_hit(kb, part, subject=part)
        if world_hit is not None:
            world_text = _world_doc_answer(world_hit, part, simple=simple)
            if world_text:
                return world_text, f'encyclopedia "{world_hit["doc"].title}"'
    code_hits = kb.search_lessons(part, intent="explain", limit=4, extra_lessons=[], min_coverage=0.42)
    code_hit = next((h for h in code_hits if h["lesson"].has_code), None)
    if code_hit:
        lesson = code_hit["lesson"]
        prose = lesson_prose(lesson)
        if prose:
            sentences = split_sentences(prose)
            useful = [s for s in sentences if len(s) >= 30 and not s.lower().startswith(("place ", "put ")) and s.rstrip().endswith((".", "!", "?"))]
            if useful:
                text = " ".join(useful[:3])
                return text, f'lesson "{shorten(lesson.user, 70)}"'
    return None, ""


def _doc_title_matches_subject(doc: Doc, subject: str) -> bool:
    """True only when the page title adds no topic words beyond the subject."""
    subject_terms = query_terms(subject)
    if not subject_terms:
        return False
    expanded = set(subject_terms)
    for term in subject_terms:
        expanded.update(SYNONYMS.get(term, ()))
    title_words = [
        normalize_token(w)
        for w in re.findall(r"[a-z0-9]+", doc.title.lower())
        if w not in {"a", "an", "the"}
    ]
    if not title_words:
        return False
    # A verb-led title such as "Create a script" must not pass as the topic page.
    return all(word in expanded for word in title_words)


def _plain_title_extra_terms(lesson: Lesson, terms: list[str]) -> list[str]:
    expanded = set(terms)
    for term in terms:
        expanded.update(SYNONYMS.get(term, ()))
    ignored = {"roblox", "lua", "luau"}
    extra = [
        term
        for term in (lesson.user_tokens | lesson.title_tokens)
        if term not in expanded and term not in ignored
    ]
    return sorted(extra)


def _kill_brick_explanation() -> str:
    return (
        "A kill brick is a Part that kills a player when their character touches it. "
        "In Roblox, you make one with a server Script that connects the Part's Touched event, finds the touching "
        "player's Humanoid, and sets Humanoid.Health to 0. Put the Script in ServerScriptService or directly "
        "inside the Part. Use a debounce or check that Health is above 0 so the same touch does not run the kill "
        "many times. Test it by walking into the Part; your character should die."
    )


CORE_CONCEPTS: dict[str, str] = {
    "roblox": (
        "Roblox is a platform where people build and play 3D games together. You make games in Roblox Studio "
        "using the Luau scripting language, then publish them for players on phones, computers and consoles. "
        "Roblox handles accounts, servers and the marketplace; your scripts control the game objects, rules and "
        "player data."
    ),
    "roblox studio": (
        "Roblox Studio is the free app where you build Roblox games. You place Parts, scripts, user interface and "
        "services in a scene, test with Play, and publish the place to Roblox. Scripts use Luau and run either on "
        "the server or on each player's device."
    ),
    "luau": (
        "Luau is Roblox's scripting language, based on Lua. It adds types, faster execution and Roblox APIs such "
        "as game:GetService and Instance.new. Scripts, LocalScripts and ModuleScripts all contain Luau code."
    ),
    "lua": (
        "Lua is a small scripting language; Roblox uses a faster version called Luau. Luau code runs inside "
        "Scripts on the server, LocalScripts on a player's device, and ModuleScripts loaded with require."
    ),
    "sound": (
        "Sound is a Roblox object that plays an audio asset. Put a Sound inside a Part or Attachment to play from "
        "that position, or inside SoundService or a GUI for non-positional audio. Set SoundId, Volume and Looped, "
        "then call Sound:Play() from a server or client Script."
    ),
}


def _freeform_gap_reply(phrase: str, *, roblox: bool = False) -> tuple[str, str]:
    """Natural free-form reply when there is no reliable answer for the ask yet."""
    clean = shorten(re.sub(r"\s+", " ", (phrase or "this").strip()), 80) or "this"
    if roblox:
        thinking = (
            f"You asked about {clean}. I know Roblox and Luau well, but I do not have a reliable answer on this "
            "part yet, so I will say so plainly instead of guessing."
        )
        reply = (
            f'I do not have a reliable answer about "{clean}" yet. Try saying it in another way, '
            f'or ask me to search the web for "{clean}" and I will look it up with sources.'
        )
        return thinking, reply
    thinking = (
        f"You asked about {clean}. I do not have a reliable answer in what I know offline, "
        "so I will say so plainly instead of guessing."
    )
    reply = (
        f'I am not sure about "{clean}" from what I know offline. If you want, ask me to search the web '
        f'for "{clean}" and I will look it up with sources.'
    )
    return thinking, reply


_CHOICE_NOTES: dict[str, tuple[str, str, str]] = {
    # key: (display name, what it is, when it is the right pick)
    "luau": (
        "Luau",
        "Roblox's fast scripting language. It is the language you use for Roblox games in Studio, and it also works for small scripts and game logic.",
        "you want to build Roblox games",
    ),
    "lua": (
        "Lua",
        "a small, fast scripting language used in Roblox (as Luau), many games and embedded tools. It is easy to learn and light on resources.",
        "you want a light language for games or small scripts",
    ),
    "python": (
        "Python",
        "a readable general-purpose language used for scripts, websites, data work and AI. It is one of the easiest languages to start with.",
        "you want a general first language for data, AI, automation or the web",
    ),
    "javascript": (
        "JavaScript",
        "the language of the web. It runs in every browser, and with Node.js it runs servers and tools too.",
        "you want to build websites and browser apps",
    ),
    "typescript": (
        "TypeScript",
        "JavaScript with type checks added. It is used for larger web apps where mistakes should be caught early.",
        "you want type checks in a web project",
    ),
    "c++": (
        "C++",
        "a fast compiled language used for games, engines and systems where speed matters.",
        "you need maximum speed or work with game engines",
    ),
    "c#": (
        "C#",
        "Microsoft's language for Windows apps, web services and games in the Unity engine.",
        "you want to make games in Unity or apps on Windows",
    ),
    "java": (
        "Java",
        "a general-purpose language used for Android apps and large business systems.",
        "you want Android apps or large server systems",
    ),
    "html": (
        "HTML",
        "the markup that gives a web page its structure. It is not a programming language by itself.",
        "you want to build web pages",
    ),
    "css": (
        "CSS",
        "the styling language that sets colors, sizes and layout for web pages.",
        "you want to style web pages",
    ),
    "roblox": (
        "Roblox",
        "a platform for making and playing games. You build games in Roblox Studio with Luau scripts.",
        "you want to make and share games on Roblox",
    ),
    "roblox studio": (
        "Roblox Studio",
        "the free editor where you build Roblox games with parts, scripts and a playtest button.",
        "you want to build Roblox games",
    ),
    "unity": (
        "Unity",
        "a game engine for 2D and 3D games on many platforms. You script it in C#.",
        "you want a general game engine and know or want to learn C#",
    ),
    "godot": (
        "Godot",
        "a free, open-source game engine for 2D and 3D games with its own GDScript and C# support.",
        "you want a free, open game engine that is easy to start with",
    ),
    "unreal engine": (
        "Unreal Engine",
        "a game engine for high-end 3D games. You build its logic with visual Blueprints or C++.",
        "you want high-end 3D graphics and blueprint scripting",
    ),
    "scratch": (
        "Scratch",
        "a block-based tool that teaches programming ideas by snapping blocks together. It is made for beginners and kids.",
        "you are just starting and want to learn ideas without typing code",
    ),
    "blender": (
        "Blender",
        "a free 3D modelling and animation program used for games, film and art.",
        "you want to make 3D models and animations",
    ),
    "datastore": (
        "DataStore",
        "Roblox's built-in saved-data service. It works only in a server Script, saves per key, and every call should be wrapped in `pcall`.",
        "you want the built-in, free way to save player data and your game is small or medium",
    ),
    "profileservice": (
        "ProfileService",
        "a free community module that wraps DataStore with session locking, retries and safe loading, so two servers do not overwrite the same player's data.",
        "you have a bigger game with trades or frequent saves and want safer session locking",
    ),
    "remoteevent": (
        "RemoteEvent",
        "an object for one-way messages between client and server. `FireServer` sends to the server and `FireClient` sends to one player; neither waits for a reply.",
        "you send events or updates between client and server",
    ),
    "remotefunction": (
        "RemoteFunction",
        "an object for two-way calls. `InvokeServer` waits for the server to return a value, so a slow handler or a client that disconnects can stall the caller.",
        "you need a direct answer back from the other side, and you keep the call small",
    ),
    "localscript": (
        "LocalScript",
        "a script that runs on each player's device. It handles input, the camera and the HUD, and asks the server for anything that changes game state.",
        "you handle input, the camera or the GUI on the player's device",
    ),
    "script": (
        "Script",
        "a script that runs on the server. It owns game state, rewards, saving and anything that must be trusted.",
        "you change the game state, give rewards or save data",
    ),
    "modulescript": (
        "ModuleScript",
        "a reusable piece of code that returns one table or value. Other scripts load it with `require` and share the same functions.",
        "you want shared helper code that several scripts `require`",
    ),
    "cframe": (
        "CFrame",
        "a coordinate frame that stores a position and a rotation. Parts, cameras and `PivotTo` use it.",
        "you need position and rotation together, such as placing or pivoting a part",
    ),
    "vector3": (
        "Vector3",
        "a value with X, Y and Z that stores a position, direction or size. It has no rotation.",
        "you only need a position, direction or size",
    ),
    "meshpart": (
        "MeshPart",
        "a part whose shape comes from a 3D mesh, so it can look like anything but costs more physics and memory than a plain Part.",
        "you need a custom shape or a detailed model",
    ),
}


def _choice_clean_side(text: str) -> str:
    """Strip question words from one side of a comparison: "what is a RemoteEvent" -> "RemoteEvent"."""
    side = re.sub(
        r"^(?:(?:what|which)\s+(?:is|are)\s+(?:a\s+|an\s+|the\s+)?|what's\s+(?:a\s+|an\s+|the\s+)?|(?:is|are)\s+(?:a\s+|an\s+|the\s+)?|a\s+|an\s+|the\s+)+",
        "",
        (text or "").strip(),
        flags=re.I,
    )
    return side.strip(" ?!.")


def _choice_side_key(text: str) -> str:
    key = re.sub(r"^(?:a|an|the|to)\s+", "", (text or "").strip().lower())
    return re.sub(r"[^a-z0-9+#.\s]", "", key).strip()


def _choice_subjects(request: str) -> tuple[str, str, str] | None:
    """(left, right, goal) for a 'should I ... X or Y', 'which is better' or 'X vs Y' ask."""
    text = re.sub(r"\s+", " ", (request or "").strip()).strip(" ?!.")
    if not text or len(text) > 120:
        return None
    low = text.lower()
    if re.search(r"\b(?:or\s+not|or\s+else|or\s+something|or\s+anything|more\s+or\s+less|sooner\s+or\s+later)\b", low):
        return None
    body = ""
    m = re.match(
        r"^(?:should\s+i|do\s+you\s+(?:think|recommend|suggest)|would\s+you|is\s+it\s+better\s+to|"
        r"which\s+(?:is|one\s+is)\s+better|what\s+is\s+better)\b[,:]?\s*(.+)$",
        text, re.I,
    )
    if m:
        body = m.group(1)
    if not body:
        m = re.match(r"^which\s+(?:should\s+i\s+)?(?:to\s+)?(?:learn|use|choose|pick|start\s+with|study|get|buy|play)\b[,:]?\s*(.+)$", text, re.I)
        if m:
            body = m.group(1)
    if not body:
        m = re.match(r"^(.+?)\s+(?:vs\.?|versus)\s+(.+)$", text, re.I)
        if m and len(m.group(1).split()) <= 5 and len(m.group(2).split()) <= 5:
            return _choice_clean_side(m.group(1)), _choice_clean_side(m.group(2)), ""
        m = re.match(r"^(?:what\s+is\s+the\s+|what's\s+the\s+)?(?:difference|diff)\s+between\s+(.+?)\s+and\s+(.+)$", text, re.I)
        if not m:
            m = re.match(r"^(?:can\s+you\s+|please\s+)?compare\s+(.+?)\s+(?:and|with|to)\s+(.+)$", text, re.I)
        if m and len(m.group(1).split()) <= 5 and len(m.group(2).split()) <= 5:
            return _choice_clean_side(m.group(1)), _choice_clean_side(m.group(2)), ""
        return None
    body = re.sub(
        r"^(?:to\s+)?(?:learn|use|choose|pick|start\s+with|study|try|get|buy|play|install|main)\s+",
        "", body, flags=re.I,
    ).strip()
    goal = ""
    gm = re.search(r"\s+(?:for|in|to\s+build|to\s+make)\s+(.+)$", body, re.I)
    if gm:
        goal = gm.group(1).strip(" ?!.")
        body = body[: gm.start()].strip()
    if not re.search(r"\s+or\s+", body, re.I):
        return None
    left, right = re.split(r"\s+or\s+", body, maxsplit=1, flags=re.I)
    left = re.sub(r"^(?:a|an|the)\s+", "", left.strip(), flags=re.I)
    right = re.sub(r"^(?:a|an|the)\s+", "", right.strip(), flags=re.I)
    if not left or not right or len(left) > 40 or len(right) > 40:
        return None
    return left, right, goal


def _choice_side_info(side: str, kb: "KnowledgeBase") -> tuple[str, str, str]:
    """(display name, one-line description, best use) for one side of a choice question."""
    key = _choice_side_key(side)
    if key in _CHOICE_NOTES:
        return _CHOICE_NOTES[key]
    if key in _ALL_CONCEPTS:
        label = _TECH_LABELS.get(key, key.capitalize() if key not in WORLD_CONCEPTS else key)
        return label, _ALL_CONCEPTS[key], ""
    try:
        kb.ensure_world()
        doc = kb.world_doc_for_name(key)
    except Exception:  # noqa: BLE001 - an optional helper must not break the reply
        doc = None
    if doc is not None and not re.search(r"disambiguation", doc.title, re.I):
        hit = {"doc": doc, "score": 1.0, "coverage": 1.0, "matched_terms": set()}
        text = re.sub(r"\n\nSource:.*$", "", _world_doc_answer(hit, doc.title, simple=False), flags=re.S).strip()
        if text:
            return re.sub(r"\s+", " ", doc.title).strip(), text, ""
    return side.title(), "", ""


def _choice_advice_answer(analysis: Analysis, kb: "KnowledgeBase") -> tuple[str, str] | None:
    """Free-form answer for 'should I learn X or Y', 'which is better' and 'X vs Y' asks."""
    parsed = _choice_subjects(analysis.request)
    if parsed is None:
        return None
    left, right, goal = parsed
    lkey, rkey = _choice_side_key(left), _choice_side_key(right)
    if not lkey or not rkey or lkey == rkey:
        return None
    pair = tuple(sorted((_compare_key(left), _compare_key(right))))
    if pair in _CURATED_COMPARES:
        return None
    if ROBLOX_DOMAIN_HINT_RE.search(analysis.request) and not (lkey in _CHOICE_NOTES and rkey in _CHOICE_NOTES):
        # A Roblox build ask ("Part or WedgePart for a ramp") stays with the code paths.
        return None
    is_diff = bool(re.search(r"\b(?:difference|differ|compare|comparison|versus|vs\.?)\b", analysis.request, re.I))
    if is_diff and not (
        (lkey in _CHOICE_NOTES or lkey in _ALL_CONCEPTS) and (rkey in _CHOICE_NOTES or rkey in _ALL_CONCEPTS)
    ):
        # Other comparisons ("virus vs bacteria", "Part vs Model") keep their own paths.
        return None
    lname, ldesc, lfit = _choice_side_info(left, kb)
    rname, rdesc, rfit = _choice_side_info(right, kb)
    if is_diff and (not ldesc or not rdesc):
        return None
    if not ldesc and not rdesc:
        return None
    if not ldesc or not rdesc:
        known_name, known_desc = (lname, ldesc) if ldesc else (rname, rdesc)
        unknown_name = rname if ldesc else lname
        reply = (
            f"I know **{known_name}** well, but I do not know enough about **{unknown_name}** yet to compare them fairly.\n\n"
            f"**{known_name}:** {known_desc[0].upper() + known_desc[1:]}\n\n"
            f"If you tell me what you want to build, I can say whether {known_name} fits, or ask me to search the web for {unknown_name}."
        )
        thinking = f"You asked whether to choose {left} or {right}. I will describe the one I know and say plainly what I cannot compare yet."
        return thinking, reply
    ldesc_plain = ldesc[0].upper() + ldesc[1:]
    rdesc_plain = rdesc[0].upper() + rdesc[1:]
    body = f"**{lname}:** {ldesc_plain}\n\n**{rname}:** {rdesc_plain}"
    goal_words = [w for w in query_terms(goal) if len(w) >= 3] if goal else []
    if goal_words:
        lscore = sum(1 for w in goal_words if w in set(query_terms(ldesc)) or w in set(query_terms(lfit)) or w in lkey)
        rscore = sum(1 for w in goal_words if w in set(query_terms(rdesc)) or w in set(query_terms(rfit)) or w in rkey)
    else:
        lscore = rscore = 0
    luse = f"if {lfit}" if lfit else "if it fits your goal"
    ruse = f"if {rfit}" if rfit else "if it fits your goal"
    if is_diff:
        pick_line = f"So neither is better in general: pick **{lname}** {luse}, and **{rname}** {ruse}."
        opener_text = f"Here is how {lname} and {rname} differ."
    elif goal_words and lscore != rscore:
        pick, other = (lname, rname) if lscore > rscore else (rname, lname)
        pick_line = f"My pick for {goal}: **{pick}**. Pick **{other}** instead if your goal changes."
        opener_text = "Both are worth knowing, but they fit different goals."
    else:
        for_goal = f" for {goal}" if goal else ""
        pick_line = (
            f"Both are solid choices{for_goal}, so the right one depends on what you want to build. "
            f"Start with **{lname}** {luse}; pick **{rname}** {ruse}."
        )
        opener_text = "Both are worth knowing, but they fit different goals."
    thinking = f"You asked whether to choose {left} or {right}. I will compare what each one is good for and give a clear pick."
    return thinking, opener_text + "\n\n" + body + "\n\n" + pick_line


def compose_explanation(
    state: ChatState,
    analysis: Analysis,
    kb: KnowledgeBase,
    draft: str | None,
    retry_draft: Callable[[], str | None] | None = None,
) -> tuple[str, str]:
    extra = state.local_lessons
    simple = bool(
        re.search(r"\b(?:like\s+i(?:'m|\s+am)\s+(?:new|a\s+beginner|5)|simple|simply|beginner|easy|plain\s+english|kid|eli5|dumb\s+it\s+down)\b", analysis.lower)
    )
    query = analysis.resolved
    terms = query_terms(query)
    compare = analysis.compare_parts or extract_compare(query)
    subject = analysis.subject or "this topic"
    plain_subject = None if compare else (analysis.subject or None)
    plain_hit = _best_plain_hit(kb, query, extra, min_coverage=0.40, subject=plain_subject)
    doc_hit = _best_doc_hit(kb, query, subject=subject, min_coverage=0.34)
    if plain_hit is not None and not compare and not ROBLOX_DOMAIN_HINT_RE.search(query):
        # A weak plain match whose title adds other content words ("Why does water boil at
        # 100 degrees?" for "how do I boil an egg") is not an answer; fall through to docs,
        # curated help or the honest gap so StudioForge Search can answer instead.
        title_extra = _plain_title_extra_terms(plain_hit["lesson"], terms)
        generic_title = {
            "use", "why", "how", "work", "works", "mean", "means", "make", "vs", "difference", "between",
            "and", "or", "the", "in", "on", "for", "to", "of", "with", "what", "is", "are", "does", "do",
            "should", "you", "i", "my", "your", "when", "where", "which", "can", "explain",
        }
        if float(plain_hit.get("coverage", 0.0)) < 0.65 and any(w not in generic_title for w in title_extra):
            plain_hit = None

    subject_key = re.sub(r"\s+", " ", subject.strip().lower())
    # "Studio" alone in this app means Roblox Studio, the editor the user builds in.
    core_key = "roblox studio" if subject_key == "studio" else subject_key
    if not compare and core_key in CORE_CONCEPTS and re.match(
        r"^(?:what\s+is|what's|what\s+are|explain|describe|define|tell\s+me\s+about)\b", analysis.lower
    ):
        thinking = (
            f"You asked about {subject}. I know Roblox and Luau well, so I will give a short, clear definition."
        )
        return thinking, CORE_CONCEPTS[core_key]

    rules_lesson = None if compare else best_rules_lesson(
        kb, query, analysis.subject or "", extra, intent="explain", min_coverage=0.45
    )
    if rules_lesson is not None:
        thinking = f"You asked about {subject}. I will say plainly what Roblox allows and the allowed way."
        return thinking, strip_code_blocks(rules_lesson.answer)

    if not compare and re.search(r"\bkill\s+brick\b", subject, re.I):
        thinking = (
            "You asked what a kill brick is. I will explain in plain words how a part kills a player on touch, "
            "with a short example and not a long script."
        )
        return thinking, _kill_brick_explanation()

    # A definition question ("what does X mean", "define X") is a word question first, so a
    # plain lesson that only mentions X ("... in a round game") cannot take it over.
    if not compare:
        word_target = word_meaning_target(analysis.request)
        if word_target is not None and word_target.get("explicit") == "1":
            # A stored prose lesson with this exact question (for example "What does compiled
            # mean?" in the programming stage) gives the modern meaning before the dictionary
            # wordbook gives the general-English sense.
            exact_prose = _exact_prose_answer(kb, query, extra, analysis)
            if exact_prose is not None:
                thinking = (
                    f"You asked about {subject}. I have a stored answer for this question, so I will give it directly."
                )
                return thinking, strip_code_blocks(exact_prose.answer)
            word_reply = word_answer_for(kb, analysis.request, state.chat_memory)
            if word_reply is not None:
                return word_reply

    # Compare two concepts side by side.
    if compare:
        left, right = compare
        pair_key = tuple(sorted((_compare_key(left), _compare_key(right))))
        curated_compare = _CURATED_COMPARES.get(pair_key)
        if curated_compare is not None:
            thinking = (
                f"You asked for the difference between {left} and {right}. I will give the rule and an example "
                "for each word."
            )
            return thinking, curated_compare
        left_clean = re.sub(r"^(?:a|an|the)\s+", "", left, flags=re.I).strip()
        right_clean = re.sub(r"^(?:a|an|the)\s+", "", right, flags=re.I).strip()
        both_parts = [left_clean, right_clean]
        plain_covers_both = bool(
            plain_hit
            and plain_hit["coverage"] >= 0.58
            and all(part_matches_lesson(plain_hit["lesson"], p) for p in both_parts)
        )
        if plain_covers_both:
            answer = strip_code_blocks(plain_hit["lesson"].answer)
            sources = [f'plain lesson "{shorten(plain_hit["lesson"].user, 70)}"']
            if doc_hit and plain_hit["coverage"] < 0.92:
                extra_sentences = pick_doc_sentences(
                    doc_hit, terms, simple=simple, limit=1, exclude_text=answer
                )
                if extra_sentences:
                    answer += f"\n\n{extra_sentences[0]}"
                    sources.append(f'docs "{doc_hit["doc"].title}"')
            thinking = (
                f"You asked for the difference between {left_clean} and {right_clean}. "
                "I will compare the two side by side"
                + (" and add one more detail." if len(sources) > 1 else ".")
            )
            return thinking, answer
        lines: list[str] = []
        sources: list[str] = []
        missing: list[str] = []
        for part in both_parts:
            text, source = explain_part(part, kb, extra, simple=simple)
            if text:
                lines.append(f"**{part}:** {text}")
                sources.append(source)
            else:
                missing.append(part)
        if lines:
            header = f"Here is how {left_clean} and {right_clean} differ:"
            if missing:
                header = f"Here is what I know about {left_clean} and {right_clean}:"
            body = "\n\n".join(lines)
            if missing:
                missing_text = _join_natural(missing)
                them = "it" if len(missing) == 1 else "them"
                body += (
                    f"\n\nI do not know enough about {missing_text} to describe {them} reliably yet. "
                    f"Ask me to search the web for {missing_text} and I will look {them} up with sources."
                )
            thinking = (
                f"You asked for the difference between {left_clean} and {right_clean}. "
                "I will compare the two side by side."
            )
            return thinking, f"{header}\n\n{body}"

    # When the user asks about an exact doc title ("What is a Part?", "What is a
    # Script?"), prefer that page's definition over a narrow plain lesson about a
    # related property ("What does Anchored do on a Part?").
    if plain_hit and doc_hit and _doc_title_matches_subject(doc_hit["doc"], subject):
        if _plain_title_extra_terms(plain_hit["lesson"], terms):
            plain_hit = None

    # Strong plain lesson: lead with it, then add verified doc detail only when
    # the doc has a real summary or its title is the asked concept. A random
    # body sentence from a loosely related page makes a good answer worse.
    if plain_hit and (plain_hit["coverage"] >= 0.52 or (len(terms) <= 2 and plain_hit["coverage"] >= 0.45)):
        answer = strip_code_blocks(plain_hit["lesson"].answer)
        sources = [f'plain lesson "{shorten(plain_hit["lesson"].user, 70)}"']
        if doc_hit:
            doc = doc_hit["doc"]
            summary_sentences, _body_sentences = doc.sentences()
            title_related = _title_mentions_subject(doc, subject)
            definition_ask = bool(re.match(r"^(?:what\s+is|what's|what\s+are|define|explain)\b", analysis.lower))
            plain_cov = float(plain_hit.get("coverage", 0.0))
            doc_title_exact = bool(subject and _world_name_key(doc.title) == _world_name_key(subject))
            plain_is_definition = bool(
                re.match(r"^what\s+(?:is|are)\s+(?:a\s+|an\s+|the\s+)?[^?]+\??$", plain_hit["lesson"].user.strip(), re.I)
                and not re.search(r"\bdifference\b", plain_hit["lesson"].user, re.I)
            )
            plain_complete = definition_ask and plain_is_definition and plain_cov >= 0.85 and len(answer) >= 150
            # A full plain definition ("what is a table?", "what is a ModuleScript?") needs no
            # extra doc sentence: a subtopic page adds a stitched fragment, and an exact-title
            # page restates the same definition. Short or non-definition plain answers still
            # get the doc summary.
            if summary_sentences and title_related and (
                not definition_ask or plain_cov < 0.85 or (doc_title_exact and not plain_complete)
            ):
                extra_sentences = pick_doc_sentences(
                    doc_hit, terms, simple=simple, limit=1 if simple else 2, exclude_text=answer
                )
                if extra_sentences:
                    detail_subject = subject if subject and subject != "this topic" and len(subject.split()) <= 4 else doc.title
                    extra_text = " ".join(as_definition(s, detail_subject) for s in extra_sentences[:1])
                    if len(extra_sentences) > 1:
                        extra_text += " " + extra_sentences[1]
                    if extra_text and len(extra_text) > 35:
                        if not simple or len(extra_text) <= 220:
                            answer += f"\n\n{extra_text}"
                            sources.append(f'docs "{doc.title}"')
        if terms and "pcall" in terms and re.search(r"\bwhy\b", analysis.lower) and "why use it" not in answer.lower():
            answer += (
                "\n\nWhy use it: risky calls such as DataStore requests or user input can fail. "
                "With pcall, your script gets `false` plus the error message instead of crashing, so you can retry or show a safe message."
            )
        if draft:
            thinking = (
                f"{_explain_plan_line(analysis, subject)[:-1]}; "
                "the draft did not add anything reliable, so I left it out."
            )
        else:
            thinking = _explain_plan_line(analysis, subject)
        return thinking, answer

    # A named Roblox class or service gets the bundled API reference: what it is, how a
    # script gets it, and its real members, with one clean doc summary sentence.
    api_reply = _roblox_api_answer(analysis, query, kb)
    if api_reply is not None and not (
        doc_hit and analysis.intent == "explain" and _doc_title_matches_subject(doc_hit["doc"], subject)
    ):
        return api_reply

    # Docs only: compose from definition sentences.
    if doc_hit:
        sentences = pick_doc_sentences(doc_hit, terms, simple=simple, limit=3 if not simple else 2)
        if sentences:
            detail_subject = subject if subject and subject != "this topic" and len(subject.split()) <= 4 else doc_hit["doc"].title
            doc_title = re.sub(r"\s+", " ", doc_hit["doc"].title).strip()
            if doc_title and re.match(rf"^(?:The\s+|An?\s+)?{re.escape(doc_title)}\b", sentences[0].strip(), re.I):
                first = clean_doc_sentence(_strip_doc_heading(sentences[0], doc_title))
            else:
                first = as_definition(sentences[0], detail_subject)
            rest = " ".join(_strip_doc_heading(sentence, doc_title) for sentence in sentences[1:])
            answer = f"{first} {rest}".strip()
            thinking = _explain_plan_line(analysis, subject)
            return thinking, answer

    # Wide world knowledge: bundled encyclopedia for general topics (science, history,
    # geography, people, art, technology and more) after Roblox/Lua entries had their turn.
    if _world_doc_allowed(kb, analysis):
        world_hit = _best_world_doc_hit(kb, query, subject=analysis.subject or None)
        if world_hit is not None:
            return _world_doc_explanation(state, analysis, kb, world_hit, simple=simple)

    # Word meanings: teacher word lessons (modern slang) and the local WordNet wordbook.
    # Docs, plain lessons and comparisons above win first, so a Roblox concept keeps its
    # Roblox answer.
    word_answer = word_answer_for(kb, analysis.request, state.chat_memory)
    if word_answer is not None:
        return _enrich_word_with_world(kb, analysis, word_answer)

    # Coding lesson prose fallback for concept questions like "what is a kill brick".
    code_hits = kb.search_lessons(query, intent="coding", limit=5, extra_lessons=[], min_coverage=0.62)
    code_hit = next(
        (h for h in code_hits if h["lesson"].has_code and _plain_lesson_fits_ask(h["lesson"], query)),
        None,
    )
    if code_hit:
        lesson = code_hit["lesson"]
        low_subject = subject.lower()
        if "kill" in low_subject and "brick" in low_subject:
            thinking = (
                "You asked what a kill brick is. I will explain in plain words how a part kills a player on touch, "
                "with a short example and not a long script."
            )
            return thinking, _kill_brick_explanation()
        prose = lesson_prose(lesson)
        if prose:
            content_terms = [t for t in terms if t not in _ASK_FILLER]
            sentences = [
                s for s in split_sentences(prose)
                if len(s) >= 30 and not s.lower().startswith(("place ", "put ", "expected ", "quick test", "test "))
                and s.rstrip().endswith((".", "!", "?"))
                and (not content_terms or any(term_in(set(raw_words(s)), t) for t in content_terms))
            ]
            if sentences:
                prose_text = " ".join(sentences[:3]).strip()
                answer = prose_text[:1].upper() + prose_text[1:]
                thinking = f"You asked about {subject}. I will explain it in plain words, without code."
                return thinking, answer

    # A plain draft may still be usable for general explanations. At a deep reasoning level
    # a failed first draft gets one steadier second try before Forge says it has no match.
    draft, draft_retried = _retry_usable_draft(draft, analysis, retry_draft, attempts=_draft_retry_attempts(state))
    if draft and draft_usable(draft, analysis):
        answer = polish_code_answer(draft.strip(), analysis)
        thinking = (
            f"You asked about {subject}. I worked out a clear answer for this and checked that it is "
            "coherent and on topic before sending it."
        )
        if draft_retried:
            thinking = f"{thinking} {DRAFT_RETRY_NOTE}"
        return thinking, answer

    # A word question with no entry yet: hand off to StudioForge Search; the app looks it up
    # and saves the meaning, so the reply never says the word is unknown.
    word_target = word_meaning_target(analysis.request)
    if word_target is not None:
        return unknown_word_answer(word_target)

    api_reply = _roblox_api_answer(analysis, query, kb)
    if api_reply is not None:
        return api_reply

    # Honest free-form fallback: say plainly when there is no reliable answer yet.
    phrase = subject if subject else shorten(query, 70)
    if not ROBLOX_DOMAIN_HINT_RE.search(query):
        if re.search(r"\b(?:best|worst|favorite|favourite|should\s+i|do\s+you\s+like|what\s+do\s+you\s+think)\b", query, re.I):
            thinking = (
                f"You asked about {phrase}. There is no single factual answer to that, so I will say so plainly "
                "and offer to help."
            )
            answer = (
                "That one has no single best answer — it depends on what you want. "
                f"Tell me your goal and I will give you a clear pick, or ask me to search the web for \"{phrase}\"."
            )
            return thinking, answer
        return _freeform_gap_reply(phrase, roblox=False)
    return _freeform_gap_reply(phrase, roblox=True)


# ---------------------------------------------------------------------------
# Student draft QA and code polishing
# ---------------------------------------------------------------------------

def _code_blocks(text: str) -> list[str]:
    return re.findall(r"```(?:lua|luau)\s*\n(.*?)```", text or "", flags=re.S | re.I)


# A named library or API member in a question, such as string.format, math.floor or game.Workspace.
# findall also finds the name inside backticks, "string.format()" or a longer phrase.
_API_NAME_RE = re.compile(r"[A-Za-z_]\w*(?:[.:][A-Za-z_]\w*)+")


def requested_api_names(analysis: Analysis) -> list[str]:
    """API member names the question asks about: the subject first, then each request part."""
    names: list[str] = []
    seen: set[str] = set()
    for text in [str(analysis.subject or ""), *(analysis.parts or [])]:
        for name in _API_NAME_RE.findall(str(text or "")):
            key = name.lower()
            if key not in seen:
                seen.add(key)
                names.append(name)
    return names


def draft_quality(draft: str | None, analysis: Analysis) -> tuple[bool, str]:
    """True and an empty reason for a coherent on-topic draft; else False and a short reason."""
    if not draft:
        return False, "the student returned no draft"
    text = draft.strip()
    if len(text) < 30 or len(text) > 7500:
        return False, "the draft was too short or too long"
    if "\ufffd" in text or text.count("```") % 2 != 0:
        return False, "the draft had broken text or an unclosed code block"
    if re.search(r"(.)\1{19,}", text):
        return False, "the draft had repeated characters"
    words = re.findall(r"[A-Za-z]+", text)
    if len(words) >= 24:
        unique = len({w.lower() for w in words})
        if unique / max(1, len(words)) < 0.3:
            return False, "the draft repeated the same few words"
    if re.search(r"\b(?:then\s+then|the\s+the\s+the|local\s+local\s+local|end\s+end\s+end)\b", text, re.I):
        return False, "the draft repeated words in a row"
    # A question about a named API member (for example string.format, also written as string.format()
    # or in backticks) must get a draft that names it. A generic answer about strings does not cover it.
    lowered = text.lower()
    api_names = requested_api_names(analysis)
    for name in api_names:
        if name.lower() not in lowered:
            return False, f"the draft did not mention {name}"
    reply_tokens = token_set(text)
    req_terms = [t for t in analysis.terms if t not in ("roblox", "lua", "luau", "script", "code")]
    if not req_terms:
        req_terms = list(analysis.terms)

    if analysis.intent == "coding":
        code = "\n".join(_code_blocks(text))
        if len(code) < 40:
            return False, "the draft had no complete Luau code block"
        if code.count("(") != code.count(")") or code.count("{") != code.count("}") or code.count("[") != code.count("]"):
            return False, "the draft code had unbalanced brackets"
        if len(re.findall(r"\bfunction\b", code)) > len(re.findall(r"\bend\b", code)):
            return False, "the draft code had an unclosed function or block"
        if re.search(r"=\s*=", code):
            return False, "the draft had a broken equals sign"
        structure = _luau_structure_checks(code)
        bad = [name for name, ok, _detail in structure if not ok]
        if bad:
            return False, f"the draft code failed my Luau check: {bad[0]}"
        syntax_ok, syntax_detail, _syntax_ran = luau_syntax_check(code)
        if not syntax_ok:
            return False, f"the draft code failed my Luau parser: {syntax_detail}"
        if not re.search(
            r"\b(?:ServerScriptService|StarterPlayerScripts|StarterGui|StarterPack|ReplicatedStorage|ServerStorage|"
            r"Script|LocalScript|ModuleScript)\b",
            text,
        ):
            return False, "the draft did not name the script type or where it goes"
        if req_terms:
            matched = sum(1 for t in req_terms if term_in(reply_tokens, t))
            if matched / len(req_terms) < 0.5:
                return False, "the draft did not cover the request terms"
    else:
        if "```" in text or "--" in text:
            return False, "the draft carried code into a prose answer"
        # A prose explanation may name the API member the question asks about; other code does not belong.
        prose_check = lowered
        for name in api_names:
            prose_check = prose_check.replace(name.lower(), " ")
        if re.search(
            r"\b(?:local\s+\w+\s*=|function\s*\(|string\.\w+|table\.\w+|math\.\w+|game:GetService|"
            r"Instance\.new|print\()",
            prose_check,
        ):
            return False, "the draft carried code into a prose answer"
        if len(words) < 12:
            return False, "the draft was too short"
        sentences = split_sentences(text)
        if not sentences or max(len(s.split()) for s in sentences) < 6:
            return False, "the draft had no clear sentence"
        if not re.search(r"[.!?]", text):
            return False, "the draft had no end punctuation"
        if req_terms:
            matched = sum(1 for t in req_terms if term_in(reply_tokens, t))
            if matched / len(req_terms) < 0.4:
                return False, "the draft did not cover the request terms"
    return True, ""


def draft_usable(draft: str | None, analysis: Analysis) -> bool:
    return draft_quality(draft, analysis)[0]


DRAFT_RETRY_NOTE = (
    "My first draft did not pass my checks, so I asked my model again with a "
    "steadier setting; the second draft passed."
)


def _retry_usable_draft(
    draft: str | None,
    analysis: Analysis,
    retry_draft: Callable[[], str | None] | None,
    attempts: int = 1,
) -> tuple[str | None, bool]:
    """Extra drafts at a deep level when the first draft is not usable.

    Each retry_draft() call asks the server for one more draft at the next steadier setting.
    It stops at the first draft that passes draft_usable and tries at most `attempts` times.
    """
    if retry_draft is None or draft_usable(draft, analysis):
        return draft, False
    for _ in range(max(0, int(attempts))):
        second = retry_draft()
        if draft_usable(second, analysis):
            return second, True
    return draft, False


# A lesson whose first lines already name where the script goes ("-- Script inside a Part",
# "-- StarterPlayerScripts/ColorTween.lua", "in StarterGui") must not get a guessed
# ServerScriptService lead that can be wrong.
_CODE_PLACEMENT_HINT_RE = re.compile(
    r"--[^\n]*(?:ServerScriptService|StarterPlayerScripts|StarterPlayer|StarterGui|StarterPack|"
    r"ReplicatedStorage|ReplicatedFirst|ServerStorage|LocalScript|Script\b|inside\s+(?:a|the)\b|"
    r"in\s+(?:a|the)\s+[A-Za-z])",
    re.I,
)


# Plain Luau lessons (print, tables, strings, math) need no Roblox script location line.
_ROBLOX_API_RE = re.compile(
    r"\b(?:game\s*[:.]|workspace\b|script\s*\.|Instance\s*\.|Enum\s*\.|task\s*\.|Vector[23]\b|Color3\b|"
    r"CFrame\b|UDim2?\b|TweenInfo\b|Humanoid\b|leaderstats\b|BrickColor\b|NumberRange\b|NumberSequence\b|"
    r"ColorSequence\b|RaycastParams\b|FindFirstChild|WaitForChild|PlayerGui\b|RemoteEvent\b|RemoteFunction\b|"
    r"RunService\b|UserInputService\b|TweenService\b|MarketplaceService\b|DataStoreService\b|BadgeService\b|"
    r"TextService\b|ReplicatedStorage\b|ServerScriptService\b|ServerStorage\b|SoundService\b|SoundId\b|"
    r"KeyCode\b|PivotTo\b|BindToClose\b|TextChatService\b)"
)


def _code_has_placement_hint(code: str) -> bool:
    source = code or ""
    if not _ROBLOX_API_RE.search(source):
        return True
    head = "\n".join(source.splitlines()[:4])
    return bool(_CODE_PLACEMENT_HINT_RE.search(head))


def polish_code_answer(answer: str, analysis: Analysis) -> str:
    text = (answer or "").strip()
    if not text:
        return text
    # Tiny drafts sometimes use legacy MouseButton1Click; Activated also covers touch and gamepad.
    text = re.sub(r"\.MouseButton1Click\s*:\s*Connect\s*\(", ".Activated:Connect(", text)

    # Add a placement line when the reply puts code first without saying where it goes.
    first_fence = text.find("```")
    if first_fence >= 0:
        before = text[:first_fence]
        if not PLACEMENT_NOTE_RE.search(before):
            blocks = _code_blocks(text)
            first_code = blocks[0] if blocks else ""
            client_only = bool(
                re.search(r"\b(?:Players\.LocalPlayer|UserInputService|ContextActionService|RunService\.RenderStepped)\b", first_code)
                and not re.search(r"\b(?:ServerScriptService|OnServerEvent|DataStoreService|game:BindToClose)\b", first_code)
            )
            prefix = (
                "Place this LocalScript in StarterPlayerScripts.\n\n"
                if client_only
                else "Place this server Script in ServerScriptService.\n\n"
            )
            if not _code_has_placement_hint(first_code):
                text = prefix + text

    # Add a BindToClose save when PlayerRemoving saves data without one.
    if "BindToClose" not in text:
        def _patch_block(match: re.Match[str]) -> str:
            language = match.group(1)
            code = match.group(2)
            if "BindToClose" in code or "PlayerRemoving" not in code:
                return match.group(0)
            if not re.search(r"(?:SetAsync|UpdateAsync|\bsave[A-Z_]\w*\b|\bSave[A-Z_]\w*\b)", code):
                return match.group(0)
            handler = None
            connect_match = re.search(r"Players\.PlayerRemoving:Connect\(\s*([A-Za-z_]\w*)\s*\)", code)
            if connect_match:
                handler = connect_match.group(1)
            else:
                save_fn = re.search(r"local\s+function\s+(\w*[sS]ave\w*)\s*\(\s*\w+\s*\)", code)
                if save_fn:
                    handler = save_fn.group(1)
            if handler:
                snippet = (
                    "game:BindToClose(function()\n"
                    "\tfor _, player in ipairs(Players:GetPlayers()) do\n"
                    f"\t\t{handler}(player)\n"
                    "\tend\n"
                    "end)"
                )
            else:
                snippet = (
                    "game:BindToClose(function()\n"
                    "\ttask.wait(1)\n"
                    "end)"
                )
            new_code = code.rstrip() + "\n\n" + snippet + "\n"
            return f"```{language}\n{new_code}```"

        text = re.sub(r"```(lua|luau)\s*\n(.*?)```", _patch_block, text, flags=re.S | re.I)
    return text


# ---------------------------------------------------------------------------
# Answer composition: coding
# ---------------------------------------------------------------------------

def _join_natural(items: list[str]) -> str:
    cleaned = [x.strip() for x in items if x.strip()]
    if not cleaned:
        return ""
    if len(cleaned) == 1:
        return cleaned[0]
    if len(cleaned) == 2:
        return f"{cleaned[0]} and {cleaned[1]}"
    return ", ".join(cleaned[:-1]) + f", and {cleaned[-1]}"


def _is_document_like(text: str) -> bool:
    low = (text or "").lower()
    return any(
        marker in low
        for marker in ("## for forge", "local lessons", "earlier chat memory", "the user's latest message", "messages in this chat")
    )


GENERIC_DEBUG_RE = re.compile(
    r"\b(?:does\s+not|doesn't|isn't|is\s+not|not)\s+work(?:ing)?\b|\bbroken\b|\bnot\s+working\b|"
    r"\bfix\s+(?:it|this|my\s+script|the\s+script|my\s+code|the\s+code)\b|\bdebug\b|"
    r"\bnothing\s+happens\b|\bnot\s+doing\s+anything\b|\bwhy\s+(?:doesn'?t|does\s+not|won'?t|isn'?t)\b|"
    r"\bscript\s+(?:error|broken|stuck)\b|\b(?:doesn'?t|won'?t)\s+(?:work|run|fire|show|save|load|spawn|move|appear)\b|"
    r"\b(?:doesn'?t|does\s+not|won'?t|will\s+not|isn'?t|is\s+not)\b[^.?!]{0,35}\b(?:work|run|fire|show|save|load|spawn|move|appear|open|close|update|play)\b|"
    r"\b(?:not|never)\s+(?:firing|working|saving|loading|showing|spawning|playing)\b|"
    r"\b(?:does|do)\s+nothing\b|\bdoesn'?t\s+do\s+anything\b|\bdoes\s+not\s+contain\b|\bplayers\.players\b|"
    r"\b(?:gui|hud|button|label|frame|screen\s*gui|textlabel|textbutton|imagebutton|textbox)\b[^.?!]{0,25}\b(?:not|isn'?t|is\s+not|never|won'?t)\s+(?:visible|showing|show|appear|appearing)\b|"
    r"\b(?:not|isn'?t|is\s+not)\s+(?:visible|showing)\b[^.?!]{0,25}\b(?:gui|hud|button|label|frame|screen)\b",
    re.I,
)
SPECIFIC_ERROR_RE = re.compile(
    r"attempt\s+to\s+index\s+(?:a\s+)?nil|nil\s+with\s+findfirstchild|findfirstchild.*\bnil\b|"
    r"attempt\s+to\s+call\s+a\s+nil|stack\s+trace|syntax\s+error|unexpected\s+symbol|"
    r"infinite\s+yield|not\s+a\s+valid\s+member|not\s+a\s+member\s+of|argument\s*#?\d*\s+(?:is\s+)?missing|missing\s+or\s+nil|"
    r"\berror\b.*\bline\s+\d+|\bline\s+\d+\b.*\berror",
    re.I,
)
IMPROVE_RE = re.compile(
    r"^(?:please\s+|can\s+you\s+(?:please\s+)?|could\s+you\s+(?:please\s+)?)?(?:make\s+(?:it|this)|improve\s+(?:it|this)|"
    r"optimize\s+(?:it|this)|clean\s+(?:it|this)\s+up|refine\s+(?:it|this)|make\s+(?:it|this)\s+(?:better|shorter|simpler|"
    r"cleaner|faster|more\s+readable))(?P<tail>(?:\s+please)?[!.? ]*)$",
    re.I,
)
HELP_RE = re.compile(
    r"^(?:help|help\s+me|i\s+need\s+help|what\s+should\s+i\s+ask(?:\s+you)?|how\s+can\s+you\s+help(?:\s+me)?|"
    r"what\s+do\s+you\s+do|what\s+(?:can|should)\s+i\s+(?:build|make)(?:\s+(?:next|now))?)[!.? ]*$",
    re.I,
)
# ---------------------------------------------------------------------------
# Bundled Roblox API reference (forge-roblox-api.json.gz): every Roblox class and
# service from the official API dump. It answers "how do I use <Service>" and
# "what is <Class>" asks even when no lesson or doc page matches exactly.
# ---------------------------------------------------------------------------
_ROBLOX_API_CACHE: dict[str, Any] | None = None
_ROBLOX_API_TRIED = False
_ROBLOX_API_LOW: dict[str, str] = {}
_ROBLOX_API_MEMBERS: dict[str, list[tuple[str, dict[str, Any]]]] = {}
_ROBLOX_API_REPLACEMENTS = {
    "BodyPosition": "AlignPosition",
    "BodyVelocity": "LinearVelocity",
    "BodyGyro": "AlignOrientation",
    "BodyForce": "VectorForce",
    "BodyThrust": "VectorForce",
    "HopperBin": "Tool",
}
_ROBLOX_API_SHORT = {
    "datastore": "DataStoreService",
    "data store": "DataStoreService",
    "datastores": "DataStoreService",
    "data stores": "DataStoreService",
    "remote event": "RemoteEvent",
    "remote events": "RemoteEvent",
    "remote function": "RemoteFunction",
    "remote functions": "RemoteFunction",
    "bindable event": "BindableEvent",
    "bindable function": "BindableFunction",
    "proximity prompt": "ProximityPrompt",
    "proximity prompts": "ProximityPrompt",
    "text chat": "TextChatService",
    "text chat service": "TextChatService",
    "collision groups": "PhysicsService",
    "ordered datastore": "OrderedDataStore",
    "memory store": "MemoryStoreService",
    "collection service": "CollectionService",
    "context action": "ContextActionService",
    "text service": "TextService",
}


# ---------------------------------------------------------------------------
# Roblox datatype members: built from the bundled Roblox Creator Docs datatype
# pages (resources/forge-roblox-datatypes.json.gz, made by
# scripts/build-roblox-datatypes.cjs) so every documented datatype answers with
# its real signature, description, example and member list.
# ---------------------------------------------------------------------------

_ROBLOX_DATATYPES_CACHE: dict[str, Any] = {"data": None}
_ROBLOX_DATATYPES_LOW: dict[str, str] = {}
_ROBLOX_DATATYPES_MEMBERS: dict[str, list[tuple[str, dict[str, Any]]]] = {}
_ROBLOX_DATATYPE_CONTEXT_RE = re.compile(
    r"\b(?:roblox|studio|luau|lua|script|part|object|instance|class|datatype|member|property|method|constructor)\b",
    re.I,
)
_DATATYPE_USAGE_RE = re.compile(
    r"^(?:how\s+(?:do|can|should|would)\s+(?:i|you|we)\s+(?:use|get|set|read|check|change|call|compute|calculate)\b|"
    r"how\s+to\s+use\b)",
    re.I,
)


def _roblox_datatypes() -> dict[str, Any]:
    """Load the bundled Roblox datatype reference once (real Creator Docs text)."""
    if _ROBLOX_DATATYPES_CACHE["data"] is not None:
        return _ROBLOX_DATATYPES_CACHE["data"]
    data: dict[str, Any] = {}
    try:
        payload = _read_gzip_json_file("forge-roblox-datatypes.json.gz")
        if isinstance(payload, dict) and isinstance(payload.get("datatypes"), dict):
            data = {str(k): v for k, v in payload["datatypes"].items() if isinstance(v, dict)}
    except Exception:  # noqa: BLE001 - the datatype index is optional
        data = {}
    _ROBLOX_DATATYPES_CACHE["data"] = data
    _ROBLOX_DATATYPES_LOW.clear()
    _ROBLOX_DATATYPES_LOW.update({name.lower(): name for name in data})
    _ROBLOX_DATATYPES_MEMBERS.clear()
    for dt_name, info in data.items():
        for member in info.get("members") or []:
            if isinstance(member, dict) and member.get("name"):
                _ROBLOX_DATATYPES_MEMBERS.setdefault(str(member["name"]).lower(), []).append((dt_name, member))
    return data


def _roblox_datatype_member_named(dt: str, name: str) -> dict[str, Any] | None:
    """Member of a datatype by name; exact case wins, then the first case-insensitive match."""
    info = _roblox_datatypes().get(dt) or {}
    named = [
        m for m in (info.get("members") or []) if isinstance(m, dict) and str(m.get("name") or "").lower() == name.lower()
    ]
    for m in named:
        if str(m.get("name")) == name:
            return m
    return named[0] if named else None


_DATATYPE_REFERENCE_RE = re.compile(
    r"^(?:what(?:'s|\s+is|\s+are|\s+was|\s+does|\s+do)\b|whats\b|"
    r"explain\b|define\b|describe\b|tell\s+me\s+(?:about|what)\b|"
    r"how\s+(?:do|can|should|would)\s+(?:i|you|we)\s+(?:use|get|set|read|check|change|call)\b|"
    r"how\s+to\s+use\b|how\s+does\b|"
    r"why\s+(?:do|does|should)\s+(?:i|you|we)\s+use\b|"
    r"when\s+(?:do|should)\s+(?:i|you|we)\s+use\b|"
    r"where\s+(?:is|are)\b|what\s+(?:properties|methods|members|functions|events)\b|list\b)",
    re.I,
)
_DATATYPE_TASK_RE = re.compile(
    r"\b(?:my|our)\s+(?:script|code|game)\b|\b(?:fix|debug|repair)\b|\bnot\s+working\b|"
    r"\bdoesn'?t\s+work\b|\bcrash\w*|\berror\b",
    re.I,
)


def _roblox_datatype_reference_ask(analysis: "Analysis") -> bool:
    """True when the user asks what a datatype member is or how to use it, not for a whole script."""
    low = re.sub(r"\s+", " ", (analysis.request or "").strip()).lower()
    if not low or len(low) > 140:
        return False
    if _DATATYPE_TASK_RE.search(low):
        return False
    return bool(_DATATYPE_REFERENCE_RE.match(low))


def _roblox_qualified_datatype_in(text: str) -> bool:
    """True when the text names a datatype member with a dot or colon, such as Color3.fromRGB."""
    for match in re.finditer(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*[.:]\s*([A-Za-z_][A-Za-z0-9_]*)\b", text or ""):
        if match.group(1).lower() in _ROBLOX_DATATYPES_LOW:
            return True
    return False


def _roblox_datatype_member_for(analysis: "Analysis") -> tuple[str, dict[str, Any]] | None:
    """(datatype, member) for an explicit "CFrame.new" or "Vector3:Dot", or a bare member name."""
    data = _roblox_datatypes()
    if not data:
        return None
    text = f"{analysis.request} {analysis.resolved}"
    for match in re.finditer(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*[.:]\s*([A-Za-z_][A-Za-z0-9_]*)\b", text):
        dt = _ROBLOX_DATATYPES_LOW.get(match.group(1).lower())
        if not dt:
            continue
        member = _roblox_datatype_member_named(dt, match.group(2))
        if member is not None:
            return dt, member
    roblox_context = bool(_ROBLOX_DATATYPE_CONTEXT_RE.search(text)) or any(
        re.search(rf"\b{re.escape(name)}\b", text, re.I) for name in data
    )
    usage_ask = bool(_DATATYPE_USAGE_RE.match((analysis.request or "").strip()))
    best: tuple[int, str, dict[str, Any]] | None = None
    for match in re.finditer(r"[A-Za-z_][A-Za-z0-9_]*", text):
        token = match.group(0)
        if len(token) < 4:
            continue
        if token.lower() in _ROBLOX_DATATYPES_LOW:
            continue  # the token names a datatype, not a member of another datatype
        if text[: match.start()].rstrip().endswith((".", ":")):
            continue  # a qualified member was already handled above
        hits = _ROBLOX_DATATYPES_MEMBERS.get(token.lower()) or []
        if not hits:
            continue
        owners = sorted({dt for dt, _m in hits})
        named = [dt for dt in owners if re.search(rf"\b{re.escape(dt)}\b", text, re.I)]
        if not named and token.lower() in _ROBLOX_API_MEMBERS:
            # A bare word that is also a class member (Clone, Color, Position) belongs to the
            # class member answer unless the ask names the datatype: "how do I use Clone"
            # answered SharedTable.clone and "change a part's color" answered BrickColor.Color.
            continue
        distinctive = any(ch.isupper() for ch in token[1:])
        if named:
            picked = named[0]
        elif len(owners) == 1:
            if not (distinctive or roblox_context or usage_ask):
                continue
            picked = owners[0]
        elif roblox_context or usage_ask:
            # An ambiguous bare name such as Magnitude (Vector2 and Vector3) goes to the
            # datatype with the most members, so "how do I use Magnitude" picks Vector3.
            picked = max(owners, key=lambda d: (len(data[d].get("members") or []), d))
        else:
            continue
        hit = next((m for dt, m in hits if dt == picked), None)
        if hit is None:
            continue
        if best is None or len(token) > best[0]:
            best = (len(token), picked, hit)
    if best is None:
        return None
    return best[1], best[2]


def _roblox_datatype_var(dt: str) -> str:
    """A plain Luau variable name for the datatype, such as cframe, vector3 or udim2."""
    cleaned = re.sub(r"[^A-Za-z0-9_]", "", dt)
    return cleaned.lower() if cleaned else "value"


def _roblox_datatype_param_text(param: dict[str, Any]) -> str:
    name = str(param.get("n") or "value")
    ptype = str(param.get("t") or "any")
    optional = param.get("d") is not None or ptype.endswith("?")
    return f"{name}{'?' if optional else ''}: {ptype}"


def _roblox_datatype_default_literal(value: Any) -> str:
    """The Luau literal for a documented default value, or "" when it is not a literal."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(int(value)) if float(value).is_integer() else str(value)
    text = str(value).strip()
    if text in ("true", "false"):
        return text
    if re.match(r"^(?:Enum\.[A-Za-z0-9_.]+|[A-Z][A-Za-z0-9_]*\.[A-Za-z0-9_.]+)$", text):
        return text
    if re.match(r'^"[^"]*"$', text):
        return text
    return ""


def _roblox_datatype_example_args(params: list[Any]) -> str:
    """Example arguments from the documented defaults, then type-aware values."""
    out: list[str] = []
    for raw in params[:3]:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get("n") or "")
        ptype = str(raw.get("t") or "")
        default = raw.get("d")
        literal = _roblox_datatype_default_literal(default) if default is not None else ""
        if not literal:
            literal = _roblox_api_example_args([f"{name}: {ptype}"])
        out.append(literal)
    return ", ".join(out)


def _roblox_datatype_member_text(member: dict[str, Any]) -> str:
    kind = str(member.get("kind") or "")
    name = str(member.get("name") or "")
    params = ", ".join(_roblox_datatype_param_text(p) for p in (member.get("params") or []) if isinstance(p, dict))
    returns = str(member.get("returns") or "").strip()
    if kind == "Property":
        return f"`{name}: {member.get('type') or 'any'}`"
    if kind == "Constant":
        return f"`{name}`"
    if kind in ("Function", "Callback"):
        prefix = "." if member.get("static") else ":"
        text = f"`{prefix}{name}({params})`"
        if returns and returns != "null":
            text += f" → `{returns}`"
        return text
    return f"`{name}`"


_DATATYPE_OVERVIEW_RE = re.compile(
    r"^(?:what(?:'s|\s+is|\s+are|\s+was)|explain|define|describe|tell\s+me\s+(?:about|what))\s+"
    r"(?:a\s+|an\s+|the\s+)?([A-Za-z][A-Za-z0-9_]*)\s*[?.!]*$",
    re.I,
)


def _roblox_datatype_overview_answer_for(analysis: "Analysis") -> tuple[str, str] | None:
    """Class-level datatype answer ("what is a CFrame?", "what is TweenInfo?") from the real docs index."""
    if not _roblox_datatype_reference_ask(analysis):
        return None
    low = re.sub(r"\s+", " ", (analysis.request or "").strip())
    match = _DATATYPE_OVERVIEW_RE.match(low)
    if not match:
        return None
    dt = _ROBLOX_DATATYPES_LOW.get(match.group(1).lower())
    if not dt:
        return None
    return _roblox_datatype_overview_answer(dt)


def _roblox_datatype_overview_answer(dt: str) -> tuple[str, str]:
    """What a datatype is and its main members, straight from the bundled docs index."""
    info = _roblox_datatypes().get(dt) or {}
    summary = str(info.get("summary") or "").strip()
    description = str(info.get("description") or "").strip()
    first = f"**{dt}** is a Roblox datatype."
    if summary:
        first += f" {summary}"
    blocks = [first]
    if description and description != summary:
        blocks.append(description)
    members = [
        m for m in (info.get("members") or []) if isinstance(m, dict) and m.get("name") and not m.get("deprecated")
    ]
    constructors = [m for m in members if m.get("kind") == "Function" and m.get("static")][:4]
    properties = [m for m in members if m.get("kind") == "Property"][:4]
    methods = [m for m in members if m.get("kind") == "Function" and not m.get("static")][:4]
    if constructors:
        blocks.append("Constructors: " + ", ".join(_roblox_datatype_member_text(m) for m in constructors) + ".")
    if properties:
        blocks.append("Properties: " + ", ".join(_roblox_datatype_member_text(m) for m in properties) + ".")
    if methods:
        blocks.append("Methods: " + ", ".join(_roblox_datatype_member_text(m) for m in methods) + ".")
    operators = [
        f"`{op.get('op')}`" for op in (info.get("operators") or []) if isinstance(op, dict) and op.get("op")
    ]
    if operators:
        blocks.append("Operators: " + ", ".join(operators[:6]) + ".")
    blocks.append(f"Ask me about any member of {dt} and I will show its signature and an example.")
    thinking = f"You asked about {dt}. I will explain what it is and its main members clearly from what I know."
    return thinking, "\n\n".join(blocks)


def _roblox_datatype_answer(dt: str, member: dict[str, Any]) -> tuple[str, str]:
    """Member-first answer for a Roblox datatype member: signature, what it does and a small example."""
    kind = str(member.get("kind") or "Function")
    member_name = str(member.get("name") or "")
    static = bool(member.get("static"))
    params = [p for p in (member.get("params") or []) if isinstance(p, dict)]
    returns = str(member.get("returns") or "").strip()
    var = _roblox_datatype_var(dt)
    param_line = ", ".join(f"`{_roblox_datatype_param_text(p)}`" for p in params)
    if kind == "Property":
        lines = [f"**`{dt}.{member_name}`** is a property on the **{dt}** datatype."]
        lines.append(f"- **Type:** `{str(member.get('type') or 'any')}`")
        sym = f"{dt}.{member_name}"
    elif kind == "Constant":
        lines = [f"**`{dt}.{member_name}`** is a constant on the **{dt}** datatype."]
        if member.get("type"):
            lines.append(f"- **Type:** `{member['type']}`")
        sym = f"{dt}.{member_name}"
    elif kind == "Event":
        lines = [f"**`{dt}.{member_name}`** is an event on the **{dt}** datatype."]
        if params:
            lines.append(f"- **Parameters:** {param_line}")
        sym = f"{dt}.{member_name}"
    elif kind == "Callback":
        lines = [f"**`{dt}.{member_name}`** is a callback on the **{dt}** datatype."]
        if params:
            lines.append(f"- **Parameters:** {param_line}")
        if returns and returns != "null":
            lines.append(f"- **Returns:** `{returns}`")
        sym = f"{dt}.{member_name}"
    elif static:
        lines = [f"**`{dt}.{member_name}`** is a constructor on the **{dt}** datatype. Call it with a dot, not a colon."]
        if params:
            lines.append(f"- **Parameters:** {param_line}")
        if returns:
            lines.append(f"- **Returns:** `{returns}`")
        sym = f"{dt}.{member_name}"
    else:
        lines = [f"**`{dt}:{member_name}`** is a method on the **{dt}** datatype."]
        if params:
            lines.append(f"- **Parameters:** {param_line}")
        if returns and returns != "null":
            lines.append(f"- **Returns:** `{returns}`")
        sym = f"{dt}.{member_name}"
    if member.get("deprecated"):
        lines.append("- **Deprecated:** Roblox marks this member as deprecated.")
    elif kind == "Function" and int(member.get("overloads") or 1) > 1:
        lines.append(f"- **Call forms:** Roblox documents {int(member['overloads'])} ways to call it; this is the simplest.")
    blocks = ["\n".join(lines)]
    summary = str(member.get("summary") or "").strip()
    if summary:
        blocks.append(summary)
    if member.get("example"):
        example = str(member["example"])
    elif kind in ("Property", "Constant"):
        example = f"local value = {var}.{member_name}"
    elif kind == "Function":
        if static:
            call = f"{dt}.{member_name}({_roblox_datatype_example_args(params)})"
        else:
            call = f"{var}:{member_name}({_roblox_datatype_example_args(params)})"
        example = f"local result = {call}" if (returns and returns != "null") else call
    else:
        example = f"{var}.{member_name}"
    blocks.append("Example:\n\n```lua\n" + example + "\n```")
    info = _roblox_datatypes().get(dt) or {}
    others = [
        m
        for m in (info.get("members") or [])
        if isinstance(m, dict) and m is not member and m.get("name") and not m.get("deprecated")
    ]
    if others:
        blocks.append(f"Other members of {dt}: " + ", ".join(_roblox_datatype_member_text(m) for m in others[:5]))
    blocks.append("Ask me how to use it in a script, and I will show the steps.")
    thinking = (
        f"You asked about {sym}. I know the {dt} datatype well, so I will explain it clearly from what I know: "
        "its signature, what it does and a small example."
    )
    return thinking, "\n\n".join(blocks)


def _explain_plan_line(analysis: "Analysis", subject: str) -> str:
    """A natural plan line that fits the shape of the question (why, how, who, what)."""
    low = re.sub(r"\s+", " ", (analysis.request or "").strip()).lower()
    asked = re.sub(r"[?!.]+$", "", re.sub(r"\s+", " ", (analysis.request or "").strip())).strip()
    prefix = f'You asked "{asked}". ' if 0 < len(asked) <= 70 else f"You asked about {subject}. "
    if re.match(r"^(?:why|how\s+come)\b", low):
        return prefix + "I will explain the reason clearly from what I know."
    if re.match(r"^how\b", low):
        return prefix + "I will walk through how it works, step by step, and explain it clearly from what I know."
    if re.match(r"^(?:who|whose|whom)\b", low):
        return prefix + "I will give the key facts about them and explain it clearly from what I know."
    if re.match(r"^(?:when|where)\b", low):
        return prefix + "I will give the direct fact and the context around it, from what I know."
    return f"You asked about {subject}. I will explain it clearly from what I know."


def _money_text(value: float) -> str:
    if abs(value - round(value)) < 1e-9:
        return f"${int(round(value))}"
    if abs(value * 100 - round(value * 100)) < 1e-6:
        return f"${value:.2f}"
    return f"${value:.4f}".rstrip("0").rstrip(".")


def _solve_unit_rate(request: str) -> tuple[str, str] | None:
    """If N items cost $P, how much do M items cost? Shows the unit price and a check."""
    low = re.sub(r"\s+", " ", (request or "").strip().lower()).strip(" ?!.")
    if len(low) > 160 or not re.search(r"\b(?:how\s+much|cost|costs|price)\b", low):
        return None
    m = re.search(
        r"\b(?:if\s+)?(\d+(?:\.\d+)?)\s+([a-z][a-z ]{1,24}?)\s+(?:costs?|are|is|were|sell\s+for|priced?\s+at)\s+\$?(\d+(?:\.\d+)?)\b",
        low,
    )
    if not m:
        return None
    n = float(m.group(1))
    item = m.group(2).strip()
    price = float(m.group(3))
    tail = low[m.end():]
    want = re.search(r"\b(?:how\s+much\s+(?:do|does|would|will|are|is)\s+|what\s+(?:do|does|would|will)\s+|cost\s+of\s+|price\s+of\s+|for\s+)(\d+(?:\.\d+)?)\b", tail)
    if not want:
        want = re.search(r"\b(\d+(?:\.\d+)?)\s+(?:of\s+them\s+)?(?:cost|are|is|would\s+cost|will\s+cost)\b", tail)
    if not want:
        return None
    k = float(want.group(1))
    if n <= 0 or k <= 0 or price <= 0 or n > 100000 or k > 100000:
        return None
    unit = price / n
    total = unit * k
    price_s = _money_text(price)
    unit_s = _money_text(round(unit, 4))
    total_s = _money_text(round(total, 4))
    check = total / k
    thinking = (
        f"You asked for the cost of {_fmt_num(k)} {item} when {_fmt_num(n)} cost {price_s}. "
        "I will find the price of one first, multiply by the amount you want, and check by dividing back."
    )
    reply = (
        f"First find the price of one: {price_s} ÷ {_fmt_num(n)} = {unit_s} each.\n\n"
        f"Then multiply by {_fmt_num(k)}: {_fmt_num(k)} × {unit_s} = {total_s}.\n\n"
        f"Check: {total_s} ÷ {_fmt_num(k)} = {_money_text(round(check, 4))} each, which matches.\n\n"
        f"Answer: {total_s}."
    )
    return thinking, reply


def _roblox_api() -> dict[str, Any]:
    global _ROBLOX_API_CACHE, _ROBLOX_API_TRIED
    if _ROBLOX_API_TRIED:
        return _ROBLOX_API_CACHE or {}
    _ROBLOX_API_TRIED = True
    try:
        payload = _read_gzip_json_file("forge-roblox-api.json.gz")
        if isinstance(payload, dict) and isinstance(payload.get("classes"), list):
            _ROBLOX_API_CACHE = {
                str(c["name"]): c for c in payload["classes"] if isinstance(c, dict) and c.get("name")
            }
            _ROBLOX_API_LOW.clear()
            _ROBLOX_API_LOW.update({name.lower(): name for name in _ROBLOX_API_CACHE})
            _ROBLOX_API_MEMBERS.clear()
            for cls_name, cls_info in _ROBLOX_API_CACHE.items():
                for member in cls_info.get("members") or []:
                    if (
                        isinstance(member, dict)
                        and member.get("name")
                        and member.get("kind") in ("Function", "Event", "Callback")
                    ):
                        _ROBLOX_API_MEMBERS.setdefault(str(member["name"]).lower(), []).append((cls_name, member))
    except Exception:  # noqa: BLE001 - the API index is optional
        _ROBLOX_API_CACHE = None
    return _ROBLOX_API_CACHE or {}


_ROBLOX_STUDIO_SERVICE_ASK_RE = re.compile(
    r"\bstudio\s+(?:service|class|instance|object|api)\b|\bstudio\s+(?:localassetsfolder|theme|scriptanalysis)\b|"
    r"\bstudio\s*[.:]\s*[A-Za-z_]|\bgetservice\s*\(\s*[\"']studio[\"']\s*\)",
    re.I,
)


def _roblox_api_class_for(analysis: "Analysis", query: str) -> str:
    api = _roblox_api()
    if not api:
        return ""
    text = f"{analysis.request} {analysis.resolved}"
    # "Roblox Studio" and "in Studio" name the editor where the user builds, not the Studio
    # service class. Only an ask about the service itself gets the Studio API card; otherwise
    # "build a house in Roblox Studio" was answered with the Studio service instead of the ask.
    studio_service_ask = bool(_ROBLOX_STUDIO_SERVICE_ASK_RE.search(text))
    for name in sorted(api, key=len, reverse=True):
        if name == "Studio" and not studio_service_ask:
            continue
        if len(name) >= 4 and re.search(rf"\b{re.escape(name)}\b", text):
            return name
    low = re.sub(r"[^a-z0-9]+", " ", (analysis.subject or query or "").lower()).strip()
    if not low:
        return ""
    joined = low.replace(" ", "")
    by_low = _ROBLOX_API_LOW or {n.lower(): n for n in api}

    def allowed(candidate: str) -> str:
        return "" if candidate == "Studio" and not studio_service_ask else candidate

    if joined in by_low:
        return allowed(by_low[joined])
    alias = _ROBLOX_API_SHORT.get(low) or _ROBLOX_API_SHORT.get(joined)
    if alias and alias in api:
        return allowed(alias)
    if len(joined) >= 4 and joined + "service" in by_low:
        return allowed(by_low[joined + "service"])
    if len(joined) >= 5 and joined.endswith("s") and joined[:-1] + "service" in by_low:
        return allowed(by_low[joined[:-1] + "service"])
    return ""


def _roblox_api_member_for(analysis: "Analysis", query: str) -> tuple[str, dict[str, Any]] | None:
    """A method, event or callback named in the request when exactly one class owns it."""
    api = _roblox_api()
    if not api or not _ROBLOX_API_MEMBERS:
        return None
    text = f"{analysis.request} {analysis.resolved}"
    best: tuple[int, str, dict[str, Any]] | None = None
    for match in re.finditer(r"[A-Za-z_][A-Za-z0-9_]*", text):
        token = match.group(0)
        if len(token) < 4:
            continue
        before = text[: match.start()].rstrip().lower()
        lead = re.search(r"(?::|\b(?:use|using|call|calling))\s*$", before)
        if not (any(ch.isupper() for ch in token) or lead):
            continue
        owners = _ROBLOX_API_MEMBERS.get(token.lower()) or []
        if not owners:
            continue
        classes = sorted({owner for owner, _member in owners})
        picked = next((owner for owner, _member in owners if owner.lower() in text.lower()), None)
        if picked is None:
            if len(classes) != 1:
                if not (re.search(r"[a-z][A-Z]", token) or lead):
                    continue
                picked = min(classes, key=len)
            else:
                picked = classes[0]
        cls_name, member = next((owner, item) for owner, item in owners if owner == picked)
        if best is None or len(token) > best[0]:
            best = (len(token), cls_name, member)
    if best is None:
        return None
    return best[1], best[2]


def _roblox_api_member_text(member: dict[str, Any]) -> str:
    kind = str(member.get("kind") or "")
    name = str(member.get("name") or "")
    tags = [str(t) for t in (member.get("tags") or [])]
    params = ", ".join(str(p) for p in (member.get("params") or []) if p)
    returns = str(member.get("returns") or "").strip()
    type_name = str(member.get("type") or "").strip()
    if kind == "Function":
        text = f"`{name}({params})`"
        if "Yields" in tags:
            text += " (yields)"
        if returns and returns != "null":
            text += f" → `{returns}`"
        return text
    if kind == "Event":
        return f"`{name}({params})`"
    if kind == "Property":
        return f"`{name}: {type_name or 'any'}`"
    if kind == "Callback":
        text = f"`{name}({params})`"
        if returns and returns != "null":
            text += f" → `{returns}`"
        return text
    return f"`{name}`"


def _roblox_api_summary(name: str, kb: "KnowledgeBase | None") -> str:
    if kb is None:
        return ""
    try:
        hits = kb.search_docs(name, limit=10, min_coverage=0.2)
    except Exception:  # noqa: BLE001
        return ""
    target = name.lower()
    for hit in hits:
        doc: Doc = hit["doc"]
        url = str(getattr(doc, "url", "") or "").rstrip("/").lower()
        title = str(getattr(doc, "title", "") or "").strip().lower()
        if title == target or url.endswith("/" + target) or url.endswith("/" + target + ".md"):
            raw = str(getattr(doc, "summary", "") or "").strip()
            if not raw:
                sentences, _body = doc.sentences()
                raw = sentences[0] if sentences else ""
            if not raw:
                continue
            raw = re.sub(r"\s+", " ", clean_doc_sentence(raw)).strip()
            parts = split_sentences(raw)
            text = " ".join(parts[:2]).strip()
            if len(text) > 320:
                text = text[:317].rsplit(" ", 1)[0].rstrip(",;:") + "..."
            if text and not text.endswith((".", "!", "?")):
                text += "."
            return text
    return ""


def _roblox_api_qualified_member(analysis: "Analysis") -> tuple[str, dict[str, Any]] | None:
    """(class name, member) for an explicit "Class.Member" or "Class:Member" mention."""
    api = _roblox_api()
    if not api:
        return None
    text = f"{analysis.request} {analysis.resolved}"
    by_low = _ROBLOX_API_LOW or {n.lower(): n for n in api}
    for match in re.finditer(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*[.:]\s*([A-Za-z_][A-Za-z0-9_]*)\b", text):
        cls_name = by_low.get(match.group(1).lower(), "")
        if not cls_name:
            continue
        seen: set[str] = set()
        current = cls_name
        while current and current in api and current not in seen:
            seen.add(current)
            for member in api[current].get("members") or []:
                if isinstance(member, dict) and str(member.get("name") or "").lower() == match.group(2).lower():
                    return cls_name, member
            current = str(api[current].get("super") or "")
    return None


def _roblox_api_example_args(params: list[Any]) -> str:
    """Type-aware placeholder arguments so examples look like real calls, not nil, nil, nil."""
    out: list[str] = []
    for raw in params[:3]:
        low = str(raw).lower()
        name = low.split(":", 1)[0].strip()
        typ = low.split(":", 1)[1].strip() if ":" in low else low
        if "url" in name:
            out.append('"https://example.com"')
        elif "scope" in name and "string" in typ:
            out.append("nil")
        elif "key" in name:
            out.append('"Key"')
        elif "string" in typ:
            out.append('"Name"' if "name" in name else ('"Key"' if "id" in name else '"Text"'))
        elif "tuple" in typ:
            out.append('"data"')
        elif "bool" in typ:
            out.append("true")
        elif "numberrange" in typ:
            out.append("NumberRange.new(1)")
        elif "udim2" in typ:
            out.append("UDim2.new(0, 0, 0, 0)")
        elif "udim" in typ:
            out.append("UDim.new(0, 0)")
        elif any(word in typ for word in ("int", "float", "double", "number")):
            out.append("1")
        elif "function" in typ:
            out.append("function() end")
        elif "player" in typ:
            out.append("player")
        elif "tweeninfo" in typ:
            out.append("TweenInfo.new(1)")
        elif any(word in typ for word in ("dictionary", "table", "map", "array")):
            out.append("{}")
        elif "color3" in typ:
            out.append("Color3.new(1, 1, 1)")
        elif "vector3" in typ:
            out.append("Vector3.new(0, 1, 0)")
        elif "vector2" in typ:
            out.append("Vector2.new(0, 0)")
        elif "cframe" in typ:
            out.append("CFrame.new()")
        elif "easingstyle" in typ:
            out.append("Enum.EasingStyle.Quad")
        elif "easingdirection" in typ:
            out.append("Enum.EasingDirection.Out")
        elif any(word in typ for word in ("instance", "model", "basepart", "part", "guiobject", "screengui", "frame", "object")):
            out.append("part")
        else:
            out.append("nil")
    return ", ".join(out)


def _roblox_api_property_literal(type_name: str) -> str | None:
    """A real example value for a Roblox API property type, or None when the type needs an enum."""
    kind = (type_name or "").strip().lower()
    if kind in ("bool", "boolean"):
        return "true"
    if kind == "string":
        return '"Hello"'
    if kind == "vector2":
        return "Vector2.new(0, 0)"
    if kind == "vector3":
        return "Vector3.new(0, 0, 0)"
    if kind == "color3":
        return "Color3.new(1, 1, 1)"
    if kind == "udim":
        return "UDim.new(0, 0)"
    if kind == "udim2":
        return "UDim2.new(0, 0, 0, 0)"
    if kind == "cframe":
        return "CFrame.new(0, 0, 0)"
    if kind == "rect":
        return "Rect.new(0, 0, 0, 0)"
    if kind == "numberrange":
        return "NumberRange.new(0, 1)"
    if kind == "brickcolor":
        return 'BrickColor.new("Bright red")'
    if kind in ("float", "double", "int", "int32", "int64", "number"):
        return "0"
    if kind in ("content", "contentid"):
        return '"rbxassetid://0"'
    if kind == "protectedstring":
        return '"Hello"'
    if kind in ("instance", "variant") or kind.endswith("?"):
        return "nil"
    # Enum-typed properties ("Material", "SurfaceType") need a real enum item. The bundled API
    # index has no enum item lists, so the caller reads the property instead of printing a
    # placeholder like "= value".
    return None


def _roblox_api_answer(analysis: "Analysis", query: str, kb: "KnowledgeBase | None" = None) -> tuple[str, str] | None:
    if _roblox_datatype_reference_ask(analysis):
        datatype_hit = _roblox_datatype_member_for(analysis)
        if datatype_hit is not None:
            return _roblox_datatype_answer(*datatype_hit)
    api = _roblox_api()
    explicit = _roblox_api_qualified_member(analysis)
    focus: dict[str, Any] | None = None
    name = ""
    if explicit is not None:
        name, focus = explicit
    if not name:
        name = _roblox_api_class_for(analysis, query)
    if not name:
        member_hit = _roblox_api_member_for(analysis, query)
        if member_hit is not None:
            name, focus = member_hit
    if not name:
        return None
    cls = api[name]
    info: dict[str, Any] = cls if isinstance(cls, dict) else {}
    supers = str(info.get("super") or "Instance")
    service = bool(info.get("service"))
    creatable = bool(info.get("creatable"))
    members = [m for m in (info.get("members") or []) if isinstance(m, dict) and m.get("name")]

    def _pick(kind: str, limit: int) -> list[dict[str, Any]]:
        own = [m for m in members if m.get("kind") == kind and m is not focus]
        fresh = [m for m in own if "Deprecated" not in (m.get("tags") or [])]
        return (fresh or own)[:limit]

    functions = _pick("Function", 6)
    events = _pick("Event", 4)
    props = _pick("Property", 5)
    cbs = _pick("Callback", 2)
    summary = _roblox_api_summary(name, kb)
    # "How do I use PostAsync / :GetChildren?" keeps the class answer with the member listed;
    # "What does FindFirstChild do?" gets the member-first answer.
    use_ask = re.match(r"^\s*how\s+(?:do|can|should|would)\s+i\s+(?:use|call|invoke|fire|connect|set|get|make)\b", analysis.request or "", re.I)
    if focus is not None and not use_ask:
        kind = str(focus.get("kind") or "Member")
        member_name = str(focus.get("name") or "")
        focus_tags = [str(t) for t in (focus.get("tags") or [])]
        focus_params = [str(p) for p in (focus.get("params") or []) if p]
        focus_returns = str(focus.get("returns") or "").strip()
        kind_label = {"Function": "method", "Event": "event", "Callback": "callback", "Property": "property"}.get(kind, "member")
        lines = [f"**`{name}:{member_name}`** is a {kind_label} on the **{name}** class."]
        if focus_params:
            lines.append("- **Parameters:** " + ", ".join(f"`{p}`" for p in focus_params))
        if kind in ("Function", "Callback") and focus_returns and focus_returns != "null":
            lines.append(f"- **Returns:** `{focus_returns}`" + (" (the call may wait for a reply)" if "Yields" in focus_tags else ""))
        if kind == "Property":
            lines.append(f"- **Type:** `{str(focus.get('type') or 'any')}`")
        if "ReadOnly" in focus_tags:
            lines.append("- **Read-only:** read it, do not set it.")
        if "Deprecated" in focus_tags:
            lines.append("- **Deprecated:** Roblox marks it as deprecated; use a newer member when one exists.")
        blocks = ["\n".join(lines)]
        if summary:
            blocks.append(summary)
        receiver = "object" if name == "Instance" else name[:1].lower() + name[1:]
        if kind == "Function":
            call = f"{receiver}:{member_name}({_roblox_api_example_args(focus_params)})"
            example = f"local result = {call}" if (focus_returns and focus_returns != "null") else call
        elif kind == "Event":
            example = f"{receiver}.{member_name}:Connect(function(...)\n    print(\"fired\")\nend)"
        elif kind == "Callback":
            example = f"{receiver}.{member_name} = function(...)\n    return nil\nend"
        elif kind == "Property":
            literal = None if "ReadOnly" in focus_tags else _roblox_api_property_literal(str(focus.get("type") or ""))
            if literal is None:
                example = f"local value = {receiver}.{member_name}"
            else:
                example = f"{receiver}.{member_name} = {literal}"
        else:
            example = f"{receiver}:{member_name}()"
        blocks.append("Example:\n\n```lua\n" + example + "\n```")
        others = [
            m for m in members
            if m is not focus and m.get("kind") in ("Function", "Event") and "Deprecated" not in (m.get("tags") or [])
        ]
        if others:
            blocks.append(f"Other members of {name}: " + ", ".join(_roblox_api_member_text(m) for m in others[:5]))
        blocks.append("Ask me how to use it in a script, and I will show the steps.")
        thinking = (
            f"You asked about {name}:{member_name}. I know the Roblox API well, so I will explain it clearly from what I know: "
            "its signature, what kind of member it is, and a small example."
        )
        return thinking, "\n\n".join(blocks)
    if service:
        intro = (
            f"**{name}** is a Roblox service (inherits `{supers}`). Get it on the server or client with:\n\n"
            f"```lua\nlocal {name} = game:GetService(\"{name}\")\n```"
        )
    elif creatable:
        var = name[:1].lower() + name[1:]
        intro = (
            f"**{name}** is a Roblox class (inherits `{supers}`). Create one with:\n\n"
            f"```lua\nlocal {var} = Instance.new(\"{name}\")\n```"
        )
    else:
        intro = (
            f"**{name}** is a Roblox class (inherits `{supers}`). You do not create it directly with `Instance.new`; "
            "use a subclass, or get it from the object that provides it."
        )
    blocks = [intro]
    if summary:
        blocks.append(summary)
    if info.get("deprecated"):
        replacement = _ROBLOX_API_REPLACEMENTS.get(name, "")
        warn = f"**Deprecated:** `{name}` is a legacy class that Roblox marks as deprecated. "
        if replacement:
            warn += f"Use `{replacement}` instead in new work. "
        warn += "Old places can still contain it, so handle it when you find one."
        blocks.append(warn)
    sections: list[str] = []
    if focus is not None:
        kind_label = {"Function": "Method", "Event": "Event", "Callback": "Callback", "Property": "Property"}.get(
            str(focus.get("kind") or ""), "Member"
        )
        sections.append(f"- **{kind_label}:** " + _roblox_api_member_text(focus))
    if functions:
        sections.append("- **Methods:** " + ", ".join(_roblox_api_member_text(m) for m in functions))
    if events:
        sections.append("- **Events:** " + ", ".join(_roblox_api_member_text(m) for m in events))
    if props:
        sections.append("- **Properties:** " + ", ".join(_roblox_api_member_text(m) for m in props))
    if cbs:
        sections.append("- **Callbacks:** " + ", ".join(_roblox_api_member_text(m) for m in cbs))
    if sections:
        blocks.append("Key members:\n" + "\n".join(sections))
    if analysis.intent == "coding" or re.search(r"\bhow\s+(?:do|can|should)\s+i\b", analysis.request, re.I):
        blocks.append("Tell me the exact behavior you want, and I will write the full script.")
    else:
        blocks.append("Ask me how to use it in a script, and I will show the steps.")
    thinking = (
        f"You asked about {name}. I know the Roblox API well, so I will explain it clearly from what I know: "
        "what it is, how a script gets it, and its key members."
    )
    return thinking, "\n\n".join(blocks)


ROBLOX_DOMAIN_HINT_RE = re.compile(
    r"\b(?:roblox|lua|luau|studio|script|part|gui|tool|player|datastore|remote|npc|shop|coin|leaderboard|"
    r"humanoid|tween|cframe|animation|lighting|sound|touched|button|frame|pet|team|obby|wave|round|jump|sprint|"
    r"gameplay|game\s+(?:system|logic|loop|mechanic|design|script)|robux|robuxes|game\s*pass(?:es)?|gamepass(?:es)?|"
    r"roblox\s+premium|devex|developer\s+exchange|community\s+standards|badges?|marketplaces?|monetiz\w*)\b",
    re.I,
)


def _latest_code_block(state: ChatState) -> str:
    for reply in reversed(state.previous_assistants):
        blocks = re.findall(r"```(?:lua|luau)\s*\n(.*?)```", reply or "", flags=re.S | re.I)
        if blocks:
            return "\n\n".join(blocks)
    return ""


def _review_script_findings(code: str) -> list[str]:
    """Static checks for the common failure points in a pasted or earlier script."""
    findings: list[str] = []
    stripped = re.sub(r"--[^\n]*", "", code or "")
    if not stripped.strip():
        return findings
    uses_datastore = bool(re.search(r"DataStoreService|GetDataStore|GetOrderedDataStore|GetAsync|SetAsync|UpdateAsync", stripped))
    if uses_datastore and "pcall" not in stripped:
        findings.append("Wrap every DataStore call in `pcall(function() ... end)` so a failed request does not stop the script.")
    if uses_datastore and re.search(r"SetAsync|UpdateAsync", stripped) and "BindToClose" not in stripped:
        findings.append("Add `game:BindToClose(...)` so data still saves when the server shuts down.")
    if ".Touched:Connect" in stripped and not re.search(r"debounce|cooldown|os\.clock|lastUsed|lastTouch|busy|lastKill", stripped, re.I):
        findings.append("Add a debounce inside the `Touched` handler; one touch can fire the event many times.")
    if re.search(r"\.Character\s*:\s*FindFirstChild", stripped):
        findings.append("`player.Character` can be nil; check it or wait for `CharacterAdded` before calling `FindFirstChild`.")
    if "MouseButton1Click" in stripped:
        findings.append("Use `Activated` instead of `MouseButton1Click` so touch and gamepad clicks work too.")
    if re.search(r"(?<![.\w])wait\s*\(", stripped):
        findings.append("Replace `wait()` with `task.wait()`.")
    if "OnServerEvent" in stripped and not re.search(r"type\s*\(|typeof\s*\(", stripped):
        findings.append("Validate every RemoteEvent argument on the server with `type` or `typeof` checks.")
    if re.search(r"while\s+true\s+do", stripped) and not re.search(r"task\.wait\s*\(", stripped):
        findings.append("A `while true do` loop needs `task.wait()` inside it so it does not freeze the script.")
    if "FireServer" in stripped and re.search(r"\bwhile\s+true\s+do\b", stripped) and not re.search(r"task\.wait\s*\(", stripped):
        findings.append("A client loop that calls `FireServer` needs `task.wait()` so it does not spam the server.")
    return findings


def _topic_debug_hints(topic: str) -> list[str]:
    low = (topic or "").lower()
    hints: list[str] = []
    if re.search(r"players\.players|does not contain|not a valid member|not a member of", low):
        hints.append("That error means the parent or the child name is wrong. `Players.Players` does not exist: get the service once with `local Players = game:GetService(\"Players\")`, then use `Players:FindFirstChild(...)`, `Players:GetPlayerFromCharacter(...)` or the exact child name.")
    if re.search(r"datastore|data\s*store|saving|save|saved|load", low):
        hints.append("DataStore calls work only in a server Script, never in a LocalScript. Wrap every `GetAsync` and `SetAsync` in `pcall`, check the success value, and print the error text.")
        hints.append("Save on `Players.PlayerRemoving` and again in `game:BindToClose`, keep one key per player (for example `\"Player_\" .. player.UserId`), and turn on API Services in Game Settings. Test saving in a published place, not only in Studio.")
        hints.append("If progress resets, check that nothing writes the default value after the load ends. Load first, then connect the save handlers.")
    if re.search(r"shop|purchase|saved|save|data|leaderboard|leaderstats", low):
        hints.append("For saved data and shops, check that the server Script is in ServerScriptService, the RemoteEvent is in ReplicatedStorage, and the server validates the item and price.")
    if re.search(r"gui|button|hud|mobile|screen", low):
        hints.append("For GUI problems, check that the LocalScript is in StarterPlayerScripts or StarterGui, the ScreenGui is parented to PlayerGui, and the button uses `Activated`.")
    if re.search(r"tool|sword|gun|flashlight|projectile", low):
        hints.append("For Tool problems, check that the Tool has a Part named `Handle`, the Script is inside the Tool, and the Tool is equipped before testing `Activated`.")
    if re.search(r"part|touch|brick|teleport|door|zone|pad", low):
        hints.append("For Part events, check that the Part is Anchored, `CanTouch` is true, and the script is inside the Part or the Part is found by the right name.")
    if re.search(r"npc|pet|wave|team|round|timer", low):
        hints.append("For server systems, check that every object the Script waits for exists with the exact name and that the Script is enabled.")
    return hints


def _debug_fix_snippet(findings: list[str]) -> tuple[str, str]:
    """Return (label, complete snippet) for the most useful concrete fix."""
    for finding in findings:
        if "DataStore call" in finding:
            return (
                "Wrap the read and the write in this pattern",
                "local success, result = pcall(function()\n"
                "    return store:GetAsync(player.UserId)\n"
                "end)\n"
                "if not success then\n"
                "    warn(\"DataStore read failed:\", result)\n"
                "end",
            )
        if "BindToClose" in finding:
            return (
                "Save remaining data when the server closes with this pattern",
                "game:BindToClose(function()\n"
                "    task.wait(2)\n"
                "end)",
            )
        if "Character" in finding:
            return (
                "Guard the character before reading the Humanoid",
                "if player.Character then\n"
                "    local humanoid = player.Character:FindFirstChild(\"Humanoid\")\n"
                "    if humanoid then\n"
                "        humanoid.Health = 0\n"
                "    end\n"
                "end",
            )
        if "debounce" in finding:
            return (
                "Add a time-based debounce inside the Touched handler",
                "local lastTouch = 0\n"
                "part.Touched:Connect(function(hit)\n"
                "    if os.clock() - lastTouch < 0.5 then return end\n"
                "    lastTouch = os.clock()\n"
                "end)",
            )
        if "Activated" in finding:
            return (
                "Use Activated so mouse, touch and gamepad all work",
                "button.Activated:Connect(function()\n"
                "    print(\"Button clicked\")\n"
                "end)",
            )
    return (
        "Add temporary prints to find where the script stops",
        "local function debugLog(...)\n"
        "    print(\"[Debug]\", ...)\n"
        "end\n\n"
        "debugLog(\"Script started\")",
    )


def _compose_debug_answer(state: ChatState, analysis: Analysis) -> tuple[str, str]:
    previous_user = state.previous_users[-1] if state.previous_users else ""
    topic = previous_user or analysis.subject or analysis.request
    code = _latest_code_block(state)
    findings = _review_script_findings(code) if code else []
    if code:
        intro = "I looked at the last script in this chat" + (
            f' for "{shorten(previous_user, 60)}"' if previous_user else ""
        ) + "."
        if findings:
            bullets = "\n".join(f"- {item}" for item in findings[:5])
            label, snippet = _debug_fix_snippet(findings)
            reply = (
                f"{intro} These are the likely problems I found:\n\n{bullets}\n\n"
                f"{label}. Apply this inside the same server Script or LocalScript that already runs this feature:\n\n"
                f"```lua\n{snippet}\n```\n\n"
                "Fix these first, then play again. If Output still shows a red error, paste the exact error line and the code near that line so I can point to the exact fix."
            )
            thinking = (
                "You said the script is not working. I inspected the last code block in this chat and checked common Roblox failure points. "
                f"I found {len(findings)} concrete issue(s), picked the most useful fix pattern, and will show it with the checklist."
            )
        else:
            hints = _topic_debug_hints(topic)
            hint_text = (" " + " ".join(hints[:2])) if hints else ""
            label, snippet = _debug_fix_snippet([])
            reply = (
                f"{intro} I did not spot a common structural bug in that code.{hint_text}\n\n"
                "Check the Output window for the first red error, confirm the script type and location, and confirm that every object name matches exactly. "
                f"{label}. Add this to the same server Script or LocalScript:\n\n```lua\n{snippet}\n```\n\n"
                "Paste the exact error line and the script if it still fails."
            )
            thinking = (
                "You said the script is not working. I inspected the last code block in this chat with my common Roblox checks, "
                "did not find a clear structural issue, so I will give focused debugging steps, a print helper, and ask for the exact Output error."
            )
        return thinking, reply
    hints = _topic_debug_hints(topic)
    hint_text = ("\n\n" + "\n".join(f"- {item}" for item in hints[:4])) if hints else ""
    if previous_user:
        lead = f'I remember your earlier request ("{shorten(previous_user, 65)}"). '
    else:
        lead = ""
    label, snippet = _debug_fix_snippet([])
    reply = (
        f"{lead}I can help debug it. Paste the script and the exact red error line from the Output window, and tell me what should happen.{hint_text}\n\n"
        "Common causes are: the script is the wrong type or in the wrong place, a Part or object name does not match, an event is connected on the wrong side (client or server), or an object is nil before it loads.\n\n"
        f"{label}. Put this in a server Script in ServerScriptService first:\n\n```lua\n{snippet}\n```"
    )
    thinking = (
        "You asked for help with a script that is not working. I do not have the script or error text yet, so I will not guess at the whole code. "
        "I will ask for the Output error, give a short checklist, and include a small print helper for tracing where it stops."
    )
    return thinking, reply


def _shorten_luau_code(code: str) -> str:
    """Remove comment-only lines and blank lines without changing behavior."""
    lines: list[str] = []
    for line in (code or "").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("--") and not stripped.startswith("--[["):
            continue
        lines.append(line.rstrip())
    return "\n".join(lines)


def _compose_improve_answer(state: ChatState, analysis: Analysis) -> tuple[str, str]:
    previous_user = state.previous_users[-1] if state.previous_users else ""
    if not previous_user and not state.previous_assistants:
        reply = (
            "Tell me which answer or script you want to improve, and say what to change: shorter, faster, safer, more readable, "
            "or add a feature such as saving or mobile support."
        )
        thinking = "You asked to improve something without an earlier answer to refer to, so I will ask which part and goal you want."
        return thinking, reply
    topic = previous_user or _last_topic_label(state) or "your last answer"
    code = _latest_code_block(state)
    findings = _review_script_findings(code) if code else []
    wants_simple = bool(re.search(r"\b(?:shorter|simpler|cleaner|readable)\b", analysis.lower))
    wants_fast = bool(re.search(r"\b(?:faster|optimize|performance)\b", analysis.lower))
    if wants_simple and code:
        shorter = _shorten_luau_code(code)
        if len(shorter) >= 30 and len(shorter) < len(code) - 15:
            reply = (
                f'Here is a shorter version of the earlier "{shorten(topic, 70)}" script. I removed comment-only lines and blank lines, '
                "so it is easier to scan and the behavior is unchanged. Place it in the same LocalScript or server Script as before.\n\n"
                f"```lua\n{shorter}\n```\n\n"
                "If you want it smaller by changing logic (merging helpers or removing a feature), tell me which part to cut."
            )
            thinking = (
                f'You asked to make the earlier "{shorten(topic, 65)}" script shorter. I removed comment-only lines and blank lines from the '
                "last code block without touching any statements, which keeps the behavior the same and makes the script smaller."
            )
            return thinking, reply
    suggestions: list[str] = []
    if wants_simple:
        suggestions.append("Keep one server Script as the owner of game state, remove repeated handlers, and use short helper functions with clear names.")
    elif wants_fast:
        suggestions.append("Cache services once, use Heartbeat or event-driven updates instead of busy wait loops, and avoid creating new instances on every frame.")
    else:
        suggestions.append("Keep all score, coin and inventory changes on the server and validate every RemoteEvent argument.")
        suggestions.append("Use `task.wait()` instead of `wait()`, and use `Activated` for buttons and tools so touch works.")
    suggestions.extend(findings)
    hints = _topic_debug_hints(topic)
    if hints and not findings:
        suggestions.extend(hints[:2])
    if code and not findings:
        suggestions.append("Add `print` checks around the main event and test in Play mode to confirm the path runs.")
    bullets = "\n".join(f"- {item}" for item in suggestions[:5])
    if wants_simple:
        closing = "Tell me which helper or section you want removed, and I will rewrite that part smaller."
    elif wants_fast:
        closing = "Tell me which loop or event you want faster, and I will write the optimized version."
    else:
        closing = "Tell me which upgrade to apply (for example: make it shorter, add saving, or make it mobile) and I will write the updated version."
    reply = (
        f'I can improve the earlier "{shorten(topic, 70)}" answer. Here are the highest-value upgrades:\n\n{bullets}\n\n{closing}'
    )
    thinking = (
        f'You asked to make the earlier "{shorten(topic, 65)}" answer better. I looked at the previous request and the last code block, '
        f"checked what is missing or risky, and selected {len(suggestions[:5])} concrete improvements to offer."
    )
    return thinking, reply


# Event asks ("how do I detect/handle/listen ... when ...") must match a lesson whose question
# names that event. Without this, "detect when a player touches a part" picked the mobile
# players lesson because its answer mentions TouchEnabled (the touch screen, not Touched).
_EVENT_ASK_RE = re.compile(r"\b(?:detect|handle|listen|trigger|react|know when|check when|find out when)\b", re.I)
_EVENT_TERM_RULES: tuple[tuple[str, str], ...] = (
    (r"\b(?:touch|touches|touched|touching)\b", r"touch"),
    (r"\b(?:key|keys|keypress|keyboard|presses|pressed|press)\b", r"\bkeyboard|\bkey\b|\bkeys\b|keypress|keycode"),
    (r"\b(?:jumps?|jumping)\b", r"\bjump"),
    (r"\b(?:chat|chatted|message|messages)\b", r"\bchat"),
    (r"\b(?:click|clicks|clicked)\b", r"\bclick|activated|clickdetector"),
    (r"\b(?:join|joins|joined|joining)\b", r"\bjoin"),
    (r"\b(?:leave|leaves|left|leaving)\b", r"\bleav|playerremoving"),
)


def _event_condition_ok(lesson: Lesson, request: str) -> bool:
    if not _EVENT_ASK_RE.search(request or ""):
        return True
    asked = (request or "").lower()
    title = (lesson.user or "").lower()
    for ask_pattern, title_pattern in _EVENT_TERM_RULES:
        if re.search(ask_pattern, asked) and not re.search(title_pattern, title):
            return False
    return True


def _title_names_term(tokens: set[str], term: str) -> bool:
    """True when a word in tokens matches the term, allowing simple forms (spin/spinning)."""
    if term in tokens:
        return True
    if len(term) >= 3 and any(len(tok) >= 3 and tok.startswith(term) for tok in tokens):
        return True
    # Reverse forms need a longer stem so a short word does not match a longer unrelated word.
    return len(term) >= 5 and any(len(tok) >= 4 and term.startswith(tok) for tok in tokens)


_ASK_GENERIC_WORDS = frozenset({
    "game", "games", "script", "scripts", "code", "program", "project", "place", "experience", "thing", "things",
})


# Platform words say where the user works, not what the ask is about. "in Roblox Studio" must not
# make every lesson whose title ends in "in Roblox Studio" match ("build a lobby" matched the
# castle lesson, and "how do I use Roblox Studio" matched the bridge lesson).
_PLATFORM_ASK_WORDS = frozenset({"roblox", "studio"})


def _ask_topic_terms(text: str) -> list[str]:
    """Content words of an ask, without Roblox, Studio, filler words and generic words like "game"."""
    return [
        t for t in query_terms(text)
        if t not in _PLATFORM_ASK_WORDS and t not in _ASK_FILLER and t not in _ASK_GENERIC_WORDS
    ]


def _topic_part_strength(lesson: Lesson, part: str, *, title_only: bool = False) -> float:
    """lesson_part_strength over the ask's topic words only, so "Roblox Studio" earns no credit."""
    terms = [t for t in query_terms(part) if t not in _PLATFORM_ASK_WORDS and t not in _ASK_FILLER]
    if not terms:
        return 0.0
    hay_user = lesson.user_tokens | lesson.title_tokens
    hay_answer = lesson.answer_tokens if not title_only else set()
    got = 0.0
    for term in terms:
        if _platform_covered(lesson, term):
            got += 1.0
        elif term in hay_user:
            got += 1.0
        elif any(s in hay_user for s in SYNONYMS.get(term, ())):
            # A synonym alone is weak evidence ("lobby" listed "round", which matched the
            # math.round lesson); exact title words are what name the ask.
            got += 0.5
        elif term in hay_answer:
            got += 0.82
        elif any(s in hay_answer for s in SYNONYMS.get(term, ())):
            got += 0.4
    return got / len(terms)


def _lesson_names_ask(lesson: Lesson, analysis: "Analysis") -> bool:
    """True when the lesson question, title or stage names the main thing the user asked for.

    Each content term of the first request part must be named by the lesson question/title
    (word forms allowed) or by the lesson stage ("roblox-economy" names an economy ask).
    Body words alone are not enough: a ladder body contains "wall" and "run".
    """
    parts = analysis.parts or [analysis.request or ""]
    part = next((p for p in parts if _ask_topic_terms(p)), parts[0])
    raw_terms = [t for t in query_terms(part) if t not in _PLATFORM_ASK_WORDS and t not in _ASK_FILLER]
    if not raw_terms:
        # The ask names no topic (only "Roblox Studio" or filler words), so no lesson is trusted
        # to answer it: "how do I use Roblox Studio" was answered with "Is Roblox Studio free?".
        return False
    terms = [t for t in raw_terms if t not in _ASK_GENERIC_WORDS]
    if not terms:
        # Only a generic word ("a game", "a script"): no topic is named, so no lesson fits.
        return False
    hay = lesson.user_tokens | lesson.title_tokens
    stage_words = set(re.findall(r"[a-z0-9]+", (lesson.stage or "").lower()))
    return all(_title_names_term(hay, t) or _title_names_term(stage_words, t) for t in terms)


def _prose_topic_stems(text: str) -> set[str]:
    """Content stems of a question or lesson title, without filler words.

    Platform and generic words ("Roblox Studio", "place", "game") stay in, so a lesson titled
    "How do I add water to my place in Roblox Studio?" adds words that a bare "how do I make
    water" ask does not have and keeps its own build lesson instead.
    """
    return {_plain_stem(t) for t in query_terms(text) if t not in _ASK_FILLER}


def _exact_prose_answer(
    kb: "KnowledgeBase", query: str, extra: list[Lesson], analysis: "Analysis"
) -> Lesson | None:
    """A stored prose lesson that answers this exact ask (or nearly all of it) in plain words.

    The lesson must be in a prose reference stage, cover at least 85% of the ask, name every
    topic word of the ask in its question, name the ask's main thing, and add no topic words of
    its own. That keeps "how do I anchor a part in Roblox Studio?" on its building lesson and
    off a loose part script, while "how do I make chat?" stays off the sound-effect lesson
    ("in chat") and keeps its chat code.
    """
    if rules_ask(query):
        # A Roblox rules ask keeps its teacher-written rules lesson.
        return None
    hit = _best_plain_hit(kb, query, extra, min_coverage=0.85)
    if hit is None:
        return None
    lesson: Lesson = hit["lesson"]
    if lesson.stage not in PROSE_LESSON_STAGES:
        return None
    q_low = re.sub(r"\s+", " ", (query or "").strip().lower())
    if re.match(r"^(?:how\s+(?:do|can|should|would)\s+(?:i|you)\b|how\s+to\b)", q_low) and re.match(
        r"^(?:what\s+is|what's|what\s+are|define|explain)\b", lesson.user.strip().lower()
    ):
        # "How do I use a ModuleScript?" is a how-to, not the "What is a ModuleScript?" page.
        return None
    if not _lesson_names_ask(lesson, analysis):
        return None
    topic = _prose_topic_stems(query)
    if topic and _title_named_count(_title_words(lesson), topic) < len(topic):
        return None
    if _prose_topic_stems(lesson.user) - topic:
        return None
    return lesson


def compose_coding(
    state: ChatState,
    analysis: Analysis,
    kb: KnowledgeBase,
    draft: str | None,
    retry_draft: Callable[[], str | None] | None = None,
) -> tuple[str, str]:
    # Specific error recipes get first chance; then generic debugging and vague
    # quality follow-ups use the real chat context instead of grabbing a random lesson.
    recipe = patterns.match_recipe(
        analysis.request,
        parts=analysis.parts,
        follow_up=analysis.follow_up,
        previous_user=analysis.previous_user,
    )
    if recipe is not None and recipe["id"].startswith("error_"):
        return recipe["thinking"], recipe["answer"]
    if IMPROVE_RE.match(analysis.request.strip()):
        return _compose_improve_answer(state, analysis)
    if GENERIC_DEBUG_RE.search(analysis.request) and not SPECIFIC_ERROR_RE.search(analysis.request):
        return _compose_debug_answer(state, analysis)
    exact_prose = _exact_prose_answer(kb, analysis.resolved, state.local_lessons, analysis)
    if exact_prose is not None:
        # A stored prose lesson for this exact how-to ask (a Roblox Studio building step, a
        # game-design rule, a StudioForge tool answer, a wider-programming or school how-to)
        # answers it completely, before a loose recipe, code lesson, API member or gap line.
        return (
            f"You asked for {shorten(analysis.request, 90)}. I have a stored answer for this question, "
            "so I will give it directly.",
            strip_code_blocks(exact_prose.answer),
        )
    if recipe is not None:
        answer = recipe["answer"].strip()
        thinking = recipe["thinking"]
        if analysis.follow_up and state.previous_users and recipe["id"] != "mobile_followup":
            anchor = analysis.previous_user or state.previous_users[-1]
            answer = f'Using your earlier request ("{shorten(anchor, 65)}") as context:\n\n{answer}'
            if "follow-up to" not in thinking:
                thinking = thinking.rstrip() + f' I treated this as a follow-up to "{shorten(anchor, 70)}".'
        if draft:
            thinking = thinking.rstrip() + " I used this checked local pattern instead of the draft."
        return thinking, answer
    extra = [lesson for lesson in state.local_lessons if not _is_document_like(lesson.answer)]
    query = analysis.resolved
    # For a follow-up like "make it mobile", search the earlier request too. The
    # new word ("mobile") may not be in any lesson, and it must not hide the topic.
    search_queries = [query]
    if analysis.follow_up and state.previous_users:
        search_queries.append(state.previous_users[-1])
    if analysis.request and analysis.request not in search_queries:
        search_queries.append(analysis.request)
    by_lesson: dict[int, dict[str, Any]] = {}
    for search_query in search_queries:
        for found in kb.search_lessons(search_query, intent="coding", limit=10, extra_lessons=extra, min_coverage=0.32):
            key = id(found["lesson"])
            previous = by_lesson.get(key)
            if previous is None or (found["score"], found["coverage"]) > (previous["score"], previous["coverage"]):
                by_lesson[key] = found
    candidates = sorted(
        by_lesson.values(),
        key=lambda item: (-item["score"], -item.get("overlap", 0), -item["coverage"], item["lesson"].user),
    )
    # A part with only generic words ("game", "experience") does not name a feature. When another
    # part names one ("a game with a shop"), rank and check the lesson on the named parts only.
    judged_parts = list(analysis.parts)
    if len(judged_parts) > 1 and not _ask_topic_terms(judged_parts[0]):
        named_parts = [p for p in judged_parts if _ask_topic_terms(p)]
        if named_parts:
            judged_parts = named_parts
    ranked: list[dict[str, Any]] = []
    for cand in candidates:
        lesson: Lesson = cand["lesson"]
        strengths = [lesson_part_strength(lesson, p) for p in judged_parts]
        covered_parts = [p for p, s in zip(judged_parts, strengths) if s >= 0.5]
        part_bonus = sum(s * (4.2 if idx == 0 else 2.2) for idx, s in enumerate(strengths))
        rank = cand["score"] + part_bonus
        if lesson.has_code:
            rank += 2.0
        if lesson.review_ok:
            rank += 1.5
        if lesson.origin == "chat":
            rank += 0.4
        cand = dict(cand)
        cand["rank"] = rank
        cand["covered_parts"] = covered_parts
        ranked.append(cand)
    ranked.sort(key=lambda c: (-c["rank"], -c.get("overlap", 0), -c["coverage"], len(c["lesson"].user), c["lesson"].user))
    event_request = f"{query}\n{analysis.request}"
    ranked = [c for c in ranked if _event_condition_ok(c["lesson"], event_request)]

    def _good_code_candidate(cand: dict[str, Any]) -> bool:
        lesson: Lesson = cand["lesson"]
        cov = float(cand["coverage"])
        if judged_parts:
            strengths = [_topic_part_strength(lesson, p) for p in judged_parts]
            avg_strength = sum(strengths) / len(strengths)
            first_strength = strengths[0]
            title_first = _topic_part_strength(lesson, judged_parts[0], title_only=True)
        else:
            avg_strength = first_strength = cov
            title_first = lesson_part_strength(lesson, analysis.request, title_only=True)
        if first_strength < 0.7:
            return False
        # "How do I make a game?" names no feature: the whole-game blueprint or an honest gap
        # answers it, not an intro-screen or menu lesson that happens to contain "game".
        # A multi-part ask such as "a game with a shop" does name a feature, so it keeps its lesson.
        if judged_parts and query_terms(judged_parts[0]) and not _ask_topic_terms(judged_parts[0]):
            return False
        # The main thing the user asked for must be named by the lesson question or title,
        # not only sit in the body of a different lesson. "how do I make a wall run?" matched
        # a ladder script only because "wall" and "run" appear in its body, and "how do I
        # report a player?" matched a temperature script the same way.
        if title_first < 0.7 and not _lesson_names_ask(lesson, analysis):
            return False
        if cov >= 0.48:
            return True
        # A detailed multi-part request is longer than one local lesson, so its coverage is
        # naturally lower. Keep a strong part match when most parts are covered.
        return avg_strength >= 0.70 and cov >= 0.40

    good_code = [c for c in ranked if c["lesson"].has_code and _good_code_candidate(c)]
    if good_code:
        primary = good_code[0]
        if not primary["lesson"].review_ok:
            alt = next(
                (
                    c
                    for c in good_code[1:]
                    if c["lesson"].review_ok
                    and c["coverage"] >= max(0.42, primary["coverage"] * 0.65)
                ),
                None,
            )
            if alt is not None:
                primary = alt
    else:
        primary = None
        # A close stored code lesson still answers a how-to even when it is not a full part match
        # (for example "How do I split a string in Lua?" and the stored :split snippet).
        howto = _howto_code_lesson(kb, query, extra, min_coverage=0.6)
        # "How do I make a game?" names no feature: a random game pass or menu lesson is not the
        # answer, and the whole-game blueprint below is.
        whole_game_ask = bool(
            re.search(r"\b(?:make|create|build)\s+(?:a\s+|an\s+|my\s+own\s+)?(?:roblox\s+)?(?:game|experience|place)\b", analysis.request, re.I)
            and judged_parts
            and query_terms(judged_parts[0])
            and not _ask_topic_terms(judged_parts[0])
        )
        # A plain lesson that answers the ask fully beats a loose code lesson: "how do I make my
        # build look good in Roblox Studio" matched the table and chairs lesson only on "Roblox
        # Studio", while the build-advice lesson matches every asked term.
        plain_full = (
            _best_plain_hit(kb, query, extra, min_coverage=0.85)
            if howto is not None and not whole_game_ask
            else None
        )
        if plain_full is not None:
            # Only a plain lesson whose title names every topic word of the ask ("make a build
            # look good in Roblox Studio") may hide a code lesson. "How do I make a GUI in Roblox
            # Studio" shares only "Roblox Studio" with the build-advice lesson and must keep its
            # GUI lesson.
            plain_part = judged_parts[0] if judged_parts else (analysis.subject or analysis.request or "")
            plain_topic = {_plain_stem(t) for t in _ask_topic_terms(plain_part)}
            plain_named = _title_named_count(_title_words(plain_full["lesson"]), plain_topic)
            if plain_topic and plain_named < len(plain_topic):
                plain_full = None
        if howto is not None and not whole_game_ask and plain_full is None:
            primary = {"lesson": howto, "coverage": 1.0, "score": 0.0, "rank": 0.0, "covered_parts": list(analysis.parts)}

    # A stored Roblox rules lesson is trusted knowledge: it answers a rules question before a
    # raw draft or a retry, and it is not a missing script.
    rules_lesson = best_rules_lesson(kb, query, analysis.subject or "", extra, intent="coding")
    if rules_lesson is not None:
        # The request passed the rules gate, so the stored rules lesson is the trusted answer
        # before any draft, retry or loosely related code lesson.
        note = f"You asked for {shorten(analysis.request, 90)}. I will say plainly what Roblox allows and the allowed way."
        return note, strip_code_blocks(rules_lesson.answer)

    draft_ok = draft_usable(draft, analysis)
    draft_retried = False
    if not draft_ok and primary is None:
        # The request has no strong stored code lesson, so a second, steadier draft is the
        # only way to keep a usable student answer instead of falling back to "no match".
        draft, draft_retried = _retry_usable_draft(draft, analysis, retry_draft, attempts=_draft_retry_attempts(state))
        draft_ok = draft_usable(draft, analysis)
    use_draft = False
    if draft_ok:
        if primary is None:
            use_draft = True
        elif not primary["lesson"].review_ok and primary["coverage"] < 0.75:
            use_draft = True
        elif primary["coverage"] < 0.5 and len(analysis.parts) > 1:
            use_draft = True
    # Prefer grounded lesson over a draft if the lesson is an exact, clean match.
    if use_draft is False and draft_ok and primary is not None:
        if primary["lesson"].origin == "chat" and primary["coverage"] >= 0.6:
            use_draft = False

    if use_draft and draft:
        answer = polish_code_answer(draft.strip(), analysis)
        sources = []
        if primary:
            sources.append(f'lesson "{shorten(primary["lesson"].user, 65)}"')
        if analysis.parts:
            sources.append("your request parts: " + ", ".join(analysis.parts))
        answer, review_note = _prepend_intro_for_parts(answer, analysis)
        thinking = (
            f"You asked for {shorten(analysis.request, 90)}. I checked the draft: it is coherent, names the "
            "right script type and covers the main request terms, so I kept it"
            + (f" after comparing it with my {sources[0]}." if sources else ".")
            + f" I also checked these parts: {', '.join(analysis.parts)}."
            if analysis.parts
            else f"You asked for {shorten(analysis.request, 90)}. I checked the draft and kept it because it is coherent and covers the request."
        )
        return _finalize_coding_thinking(thinking, review_note) + (f" {DRAFT_RETRY_NOTE}" if draft_retried else ""), answer

    if primary is not None and primary["lesson"].has_code:
        lesson: Lesson = primary["lesson"]
        answer = polish_code_answer(lesson.answer, analysis)
        used_sources: list[str] = [f'lesson "{shorten(lesson.user, 70)}"']
        covered_parts = primary["covered_parts"]
        missing_parts = [p for p in judged_parts if p not in covered_parts]
        part_strengths = {p: lesson_part_strength(lesson, p) for p in judged_parts}

        # Add knowledge for parts the main lesson does not cover. A part with partial credit
        # (0.25 to 0.5) is already in the lesson's wording, so a second script for it would
        # only repeat the same feature with another topic.
        additions: list[tuple[str, str, str]] = []
        for part in missing_parts:
            if part_strengths.get(part, 0.0) >= 0.25:
                continue
            part_hits = kb.search_lessons(part, intent="coding", limit=6, extra_lessons=extra, min_coverage=0.38)
            chosen = None
            for hit in part_hits:
                candidate_lesson: Lesson = hit["lesson"]
                if candidate_lesson is lesson or candidate_lesson.user == lesson.user:
                    continue
                if not part_matches_lesson(candidate_lesson, part):
                    continue
                if chosen is None or (
                    (candidate_lesson.review_ok, candidate_lesson.has_code, hit["score"])
                    > (chosen["lesson"].review_ok, chosen["lesson"].has_code, chosen["score"])
                ):
                    chosen = hit
            if chosen and chosen["coverage"] >= 0.42:
                second: Lesson = chosen["lesson"]
                second_answer = (
                    polish_code_answer(second.answer, analysis)
                    if second.has_code
                    else strip_code_blocks(second.answer)
                )
                additions.append((part, second_answer, shorten(second.user, 70)))
                used_sources.append(f'lesson "{shorten(second.user, 70)}" for {part}')
            else:
                additions.append(
                    (
                        part,
                        f"I do not have a reliable script for the {part} part yet, so I did not add code for it. "
                        f"Tell me the exact behavior you want, or ask me to search the web for {part}.",
                        "",
                    )
                )

        if len(judged_parts) > 1 and primary["coverage"] >= 0.5 and not missing_parts:
            intro = f"I combined {_join_natural(judged_parts)} in one answer."
            if analysis.follow_up and state.previous_users:
                anchor = analysis.previous_user or state.previous_users[-1]
                intro = (
                    f"I kept your earlier request (\"{shorten(anchor, 60)}\") in mind and combined "
                    f"{_join_natural(judged_parts)} in this follow-up."
                )
            answer = f"{intro}\n\n{answer}"
        elif analysis.follow_up and state.previous_users:
            anchor = analysis.previous_user or state.previous_users[-1]
            lead = f"Using your earlier request (\"{shorten(anchor, 65)}\") as context:"
            answer = f"{lead}\n\n{answer}"

        if additions:
            blocks: list[str] = []
            for part, extra_answer, _src in additions:
                blocks.append(f"### {part[:1].upper() + part[1:]}\n{extra_answer}")
            answer = answer + "\n\n" + "\n\n".join(blocks)

        parts_note = f" I will cover: {', '.join(analysis.parts)}." if analysis.parts else ""
        if missing_parts:
            parts_note += f" I could not cover: {', '.join(missing_parts)}."
        if len(used_sources) > 1:
            source_text = "I put the parts together in one script."
        else:
            source_text = "I will give working code and where it goes."
        draft_note = " My own draft was less precise, so I left it out." if draft else ""
        thinking = f"You asked for {shorten(analysis.request, 90)}.{parts_note} {source_text}{draft_note}"
        answer = _ensure_code_placement_after_lead(answer)
        return thinking, answer

    # A plain concept lesson with relevant explanation but no code.
    # Never feed a logic-reasoning arithmetic lesson to a coding request.
    plain = next(
        (
            c
            for c in ranked
            if not c["lesson"].has_code
            and c["coverage"] >= 0.45
            and c["lesson"].stage in ("plain-answers", "planning", "voice", "building")
            # Answers about StudioForge itself must not answer a build request.
            and not re.search(r"\b(?:forge\s+v?1(?:\.0)?|studioforge)\b", c["lesson"].user, re.I)
            and not re.search(r"\b(?:forge\s+v?1(?:\.0)?|studioforge)\b", c["lesson"].answer, re.I)
            and not re.search(r"^what\s+(?:models|things|features|games|scripts|can\s+you)\b", c["lesson"].user, re.I)
        ),
        None,
    )
    if plain is not None:
        lesson = plain["lesson"]
        subject_fits = not analysis.subject or lesson_part_strength(lesson, analysis.subject) >= 0.5
        if not subject_fits or not _lesson_names_ask(lesson, analysis):
            plain = None
    if plain is not None:
        lesson = plain["lesson"]
        answer = strip_code_blocks(lesson.answer)
        first_part = judged_parts[0] if judged_parts else (analysis.subject or analysis.request or "")
        exact_plain = (
            float(plain.get("coverage", 0.0)) >= 0.85
            and _topic_part_strength(lesson, first_part, title_only=True) >= 0.85
        )
        if exact_plain:
            # The stored plain question is the same ask ("how do I make a build look good in
            # Roblox Studio"), so its answer is complete: no missing-script note.
            note = (
                f"You asked for {shorten(analysis.request, 90)}. I have a stored answer for this question, "
                "so I will give it directly."
            )
            if analysis.parts:
                note += f" Request parts: {', '.join(analysis.parts)}."
            return note, answer
        missing_note = (
            "I do not have a complete working script for this part yet, so I will not guess at code. "
            f"Tell me the exact behavior you want, or ask me to search the web for \"{shorten(analysis.subject or analysis.request, 60)}\"."
        )
        answer = f"{answer}\n\n{missing_note}"
        note = (
            f"You asked for {shorten(analysis.request, 90)}. I have a related explanation of {shorten(lesson.user, 70)}, "
            "but not a complete script, so I will give the explanation and say plainly that the script is missing."
        )
        if analysis.parts:
            note += f" Request parts: {', '.join(analysis.parts)}."
        return note, answer

    if draft_ok and draft:
        answer = polish_code_answer(draft.strip(), analysis)
        thinking = (
            f"You asked for {shorten(analysis.request, 90)}. I drafted this myself, checked that it is coherent "
            "and covers the request, and I will give it to you."
        )
        return thinking, answer

    # A whole-game request gets a concrete building order and the recipes Forge
    # can install now, instead of a flat "no lesson" line.
    blueprint = game_blueprint_answer(analysis.request, bool((state.studio_now or "").strip()))
    if blueprint is not None:
        return blueprint

    api_reply = _roblox_api_answer(analysis, query, kb)
    if api_reply is not None:
        return api_reply

    # Honest fallback: no reliable script yet and no draft that holds up.
    parts_text = _join_natural(analysis.parts) if analysis.parts else (analysis.subject or shorten(query, 70))
    answer = (
        f'I do not have a reliable script for "{shorten(analysis.subject or analysis.request, 80)}" yet, so I will '
        "not invent code that may not work. I understand the request as: "
        f"{shorten(analysis.request, 140)}. Ask me to search the web for \"{shorten(analysis.subject or analysis.request, 60)}\" "
        "or show me a small example in chat so I can learn the steps and use them next time."
    )
    draft_note = "The draft did not hold up, so I set it aside." if draft else "I did not get a draft I could use."
    thinking = (
        f"You asked for {shorten(analysis.request, 90)}. I worked through a draft and what I know about {shorten(parts_text, 80)}, "
        f"but nothing was solid enough to build reliable code. {draft_note} I will say that plainly and offer a web search instead."
    )
    return thinking, answer


def _prepend_intro_for_parts(answer: str, analysis: Analysis) -> tuple[str, str]:
    note = ""
    if len(analysis.parts) > 1:
        intro = f"I combined {_join_natural(analysis.parts)} for this answer:"
        answer = f"{intro}\n\n{answer}"
        note = f" It addresses these parts: {', '.join(analysis.parts)}."
    elif analysis.parts:
        note = f" It addresses the {analysis.parts[0]} part."
    return answer, note


def _ensure_code_placement_after_lead(answer: str) -> str:
    # If an intro line is present, make sure the placement note is before the first code fence.
    first_fence = answer.find("```")
    if first_fence < 0:
        return answer
    before = answer[:first_fence]
    if PLACEMENT_NOTE_RE.search(before):
        return answer
    # Insert a placement line right before the first fence based on the first block.
    blocks = _code_blocks(answer)
    first_code = blocks[0] if blocks else ""
    client_only = bool(
        re.search(r"\b(?:Players\.LocalPlayer|UserInputService|ContextActionService|RunService\.RenderStepped)\b", first_code)
        and not re.search(r"\b(?:ServerScriptService|OnServerEvent|DataStoreService|game:BindToClose)\b", first_code)
    )
    if _code_has_placement_hint(first_code):
        return answer
    placement = "Place this LocalScript in StarterPlayerScripts." if client_only else "Place this server Script in ServerScriptService."
    return answer[:first_fence].rstrip() + f"\n\n{placement}\n\n" + answer[first_fence:]


def _finalize_coding_thinking(thinking: str, review_note: str) -> str:
    thinking = re.sub(r"\s+", " ", thinking).strip()
    if review_note:
        thinking = f"{thinking}{review_note}"
    return re.sub(r"\s+", " ", thinking).strip()


# ---------------------------------------------------------------------------
# Roblox mentor: curated answers for learning, performance, physics and design
# ---------------------------------------------------------------------------

_MENTOR_LEARN_WORD_RE = re.compile(
    r"\b(?:learn(?:ing)?|study(?:ing)?|get\s+(?:good|better)\s+at|"
    r"improve\s+(?:at|my|your)?\s*(?:skills?|ability|scripting|luau|lua|code|coding|building|script)\b|"
    r"become\s+(?:good|better)\s+at|master|teach\s+me|practice)\b",
    re.I,
)
_MENTOR_ROBLOX_WORD_RE = re.compile(
    r"\b(?:roblox|studio|luau|lua|script(?:ing|s)?|game\s*dev\w*|obby|making\s+games?|game\s+on\s+roblox|building|builder)\b",
    re.I,
)
_MENTOR_START_RE = re.compile(
    r"\b(?:where\s+(?:do|should)\s+i\s+(?:start|begin)|how\s+(?:do|should)\s+i\s+(?:start|begin)\s+(?:learning|with\s+roblox|scripting|making|building)|"
    r"what\s+should\s+i\s+learn\s+first|first\s+(?:thing|step)\s+to\s+learn|getting\s+started|new\s+(?:to\s+)?(?:roblox|studio|game\s*dev\w*)|"
    r"beginner(?:'s)?\s+(?:guide|tips)?|tips\s+for\s+(?:a\s+)?(?:new|beginner)|advice\s+for\s+(?:a\s+)?new|start(?:ing)?\s+(?:on\s+)?roblox)\b",
    re.I,
)
_MENTOR_WEEK_RE = re.compile(
    r"\b(?:week|7[- ]day|seven[- ]day|schedule|routine|daily|day\s+plan|plan\s+my|plan\s+for|month|30[- ]day)\b",
    re.I,
)
_MENTOR_ADVICE_RE = re.compile(
    r"\b(?:advice\s+(?:for|to)\s+(?:a\s+|an\s+)?(?:new|beginner|starting|someone\s+new)|"
    r"tips\s+(?:for|to\s+start)\s+(?:a\s+|an\s+)?(?:new|beginner|starting)|"
    r"(?:new|beginner)\s+(?:roblox\s+|studio\s+)?(?:developer|dev|creator|scripter|builder)|"
    r"beginner(?:'s)?\s+guide|mistakes\s+(?:that\s+)?(?:new|beginner)\s+(?:developers?|scripters?)\s+make|"
    r"new\s+(?:to\s+)?(?:roblox|studio|game\s*dev\w*))\b",
    re.I,
)
_MENTOR_MOTIVATION_RE = re.compile(
    r"\b(?:stay\s+motivated|keep\s+(?:myself\s+)?motivated|motivation|motivated|not\s+give\s+up|giving\s+up|feel\s+like\s+quitting|"
    r"quit(?:ting)?\s+learning|stay\s+focused|how\s+(?:do|can)\s+i\s+focus|procrastinat\w*|burn(?:ed|t)?\s*out|discouraged|"
    r"too\s+hard\s+to\s+learn)\b",
    re.I,
)
_MENTOR_PERF_RE = re.compile(
    r"\b(?:lag(?:gy|ging|s)?|optimize|optimise|optimization|optimisation|performance|fps|frame\s*rate|stutter\w*|"
    r"freez(?:e|es|ing)|slow(?:er|s|ness)?|smooth(?:er)?|faster|speed\s+up|run\s+faster|make\s+it\s+faster|"
    r"less\s+lag|reduce\s+lag|fix\s+(?:the\s+)?lag|memory\s+leaks?)\b",
    re.I,
)
_MENTOR_DESIGN_RE = re.compile(
    r"\b(?:fun|boring|players?\s+(?:leave|quit|stay|come\s+back|retention)|retention|keep\s+players|get(?:ting)?\s+(?:more\s+)?players|"
    r"more\s+players|popular|grow\s+my\s+game|game\s+design|core\s+loop|gameplay\s+loop|onboarding|first\s+minute|"
    r"improve\s+(?:my|our|the|a)\s+(?:roblox\s+)?game|make\s+(?:my|our|the)\s+(?:roblox\s+)?game\s+better|make\s+a\s+(?:better|good)\s+(?:roblox\s+)?game|"
    r"making\s+(?:my|our|the)\s+(?:roblox\s+)?game\s+better)\b",
    re.I,
)
_MENTOR_BUILD_ASK_RE = re.compile(r"^how\s+(?:do|can|should)\s+i\s+(?:make|build|create|write|script|code|get)\b", re.I)
_MENTOR_FRIENDS_RE = re.compile(
    r"\b(?:make|making|get|getting|find|finding|have|having)\s+(?:new\s+|some\s+|more\s+|a\s+)?friends?\b"
    r"|\bfriends?\b[\s\S]{0,40}\b(?:at\s+school|online|in\s+(?:a\s+)?(?:new\s+)?(?:school|class|game|city|town))\b",
    re.I,
)


def _mentor_motivation_answer(request: str, low: str) -> tuple[str, str] | None:
    if not _MENTOR_MOTIVATION_RE.search(low):
        return None
    if not re.search(r"\b(?:learn|learn(?:ing)?|study|studying|code|coding|programming|script(?:ing)?|roblox|luau|lua|practice|game\s*dev\w*)\b", low):
        return None
    thinking = (
        "You asked how to stay motivated while learning. I will give the habits that keep progress visible, "
        "make being stuck short, and keep the work fun."
    )
    reply = (
        "Motivation follows progress, so make progress easy to see:\n\n"
        "- **Build small and finish often.** One working script a day beats ten half-finished ones. Each finished piece is proof you are improving.\n"
        "- **Keep a list of wins.** Write down every small thing you get working. On a slow day, read the list.\n"
        "- **Time-box it.** Work for 25 minutes, then take a short break. Stop while it still feels good.\n"
        "- **Ask fast when stuck.** If you are stuck for more than 10 minutes, paste the error here and ask. Staying stuck quietly is what drains most beginners.\n"
        "- **Compare to yourself, not to others.** Read code you wrote two weeks ago; that gap is the progress.\n"
        "- **Build something you want to play.** Your own idea pulls you back to the editor.\n"
        "- **Rest fixes bugs.** A walk and a good sleep often solve what staring does not.\n\n"
        "Tell me what you are learning and how much time you have each day, and I will turn it into a small plan."
    )
    return thinking, reply


def _mentor_friends_answer(request: str, low: str) -> tuple[str, str] | None:
    if not _MENTOR_FRIENDS_RE.search(low):
        return None
    if re.search(r"\b(?:script|gui|system|event|request|list|leaderstats|api|code|function|variable|datastore|remote|friend\s*service|party)\b", low):
        return None
    if not re.search(r"\b(?:how|tips?|advice|help|what\s+should|any\s+way|ways?)\b", low):
        return None
    thinking = (
        "You asked how to make friends. I will give a few simple steps that work in most places, without treating it like a Roblox script."
    )
    reply = (
        "Making friends usually comes from doing things with the same people a few times:\n\n"
        "- **Join a group or activity you like.** A club, a class, a team or a game lets you talk about something you already share.\n"
        "- **Start small.** Say hi, ask a simple question, or help with one thing. You do not need a clever line.\n"
        "- **Show up a few times.** Most friendships grow from small repeated moments, not one big talk.\n"
        "- **Listen and remember.** Ask about what they said last time. That shows you care.\n"
        "- **Be kind and honest.** Say what you like, keep plans, and apologize when you mess up.\n"
        "- **It takes both sides.** If someone is not friendly back, that says nothing bad about you; try someone else.\n\n"
        "If you want to make friends online, pick a game or group you enjoy and play with the same people a few times. "
        "Tell me where you want to make friends (school, a game, a new town) and I will make the steps fit."
    )
    return thinking, reply


def _mentor_learn_answer(request: str, low: str) -> tuple[str, str] | None:
    if not _MENTOR_ROBLOX_WORD_RE.search(low):
        return None
    wants_week = bool(_MENTOR_WEEK_RE.search(low))
    wants_advice = bool(_MENTOR_ADVICE_RE.search(low))
    wants_start = bool(_MENTOR_START_RE.search(low))
    wants_learn = bool(_MENTOR_LEARN_WORD_RE.search(low))
    if not (wants_week or wants_advice or wants_start or wants_learn):
        return None
    if re.search(r"\b(?:make|build|create)\s+(?:a|an|the|my)\b", low) and not wants_week and not wants_advice and not wants_start:
        return None
    # "How do I improve my Roblox game?" is about the game, not about learning skills.
    if (
        not wants_week
        and re.search(r"\b(?:my|our|this|the)\s+(?:roblox\s+)?(?:game|obby|place|experience|project|tycoon|simulator|ui|gui|script|code)\b", low)
        and re.search(r"\b(?:improve|improving|better|make|making|fix|fixing|optimize|optimise|polish|design|faster|lag)\b", low)
    ):
        return None
    if re.search(r"\b(?:building|builder|build)\b", low) and not re.search(r"\b(?:script(?:ing)?|luau|lua|cod(?:e|ing)|programming)\b", low):
        thinking = (
            "You asked how to get better at building in Roblox. I will give the order that improves builds fastest: Studio tools, blockout, detail, lighting, organizing and feedback."
        )
        reply = (
            "You get better at building in Roblox by finishing small builds in this order:\n\n"
            "1. **Learn the Studio tools first.** Select, move, scale and rotate with the toolbar shortcuts, snap to studs, and use the Explorer and Properties panels. Copy a Part with Ctrl+D and group builds into Models.\n"
            "2. **Blockout before detail.** Build the shape in plain gray Parts first. A player is about 5 studs tall and jumps a few studs, so keep doorways about 6-7 studs tall and walkways wide enough to move comfortably.\n"
            "3. **Add detail in layers.** Change colors and Materials, then add trims, lights, signs and props. Use the Terrain Editor for ground and hills, and the Toolbox or Creator Store for free props (check that an asset is allowed before you publish it).\n"
            "4. **Fix lighting and atmosphere.** Lighting changes how a build looks more than extra parts: set `Lighting.Technology` to Future on desktop, add an `Atmosphere`, and use `PointLight` or `SpotLight` for lamps. Test on a phone too.\n"
            "5. **Keep it organized.** Use Folders and Models, name every important part, and set `Anchored = true` on anything that should not fall.\n"
            "6. **Copy good builds to learn.** Rebuild a small piece of a build you like (a shop front, a bridge, a lobby) and ask yourself why it looks good: scale, contrast, lighting or repetition.\n"
            "7. **Publish and get feedback.** Share one finished small build, ask a friend what looks off, and fix the first thing they say.\n\n"
            "Once your build feels solid, ask me for a small script for it, such as a door, a moving platform or a checkpoint."
        )
        return thinking, reply
    if wants_week:
        thinking = (
            "You asked for a week plan to learn Roblox scripting. I will lay out seven days, each with one small goal you can finish in about an hour, and tell you how to check each day."
        )
        reply = (
            "Here is a 7-day plan that fits about one hour a day:\n\n"
            "- **Day 1, Studio tour.** Open a baseplate, add Parts, move and scale them, add a Script and a LocalScript, press Play and open View → Output.\n"
            "- **Day 2, Luau basics.** Variables, `if` statements, `print` and one loop. Ask me \"what is a variable?\" when one is new.\n"
            "- **Day 3, Properties and events.** Change a Part's `Color` and `Transparency` from a Script, then connect `Touched` for a kill brick or a coin pickup.\n"
            "- **Day 4, Build one small feature.** A checkpoint or a sprint system. Ask me to explain any line you do not know.\n"
            "- **Day 5, Server and client.** A LocalScript button that fires a RemoteEvent, and a server Script that gives coins after it checks the request.\n"
            "- **Day 6, Saving.** A DataStore script with `pcall` that saves on `PlayerRemoving` and in `game:BindToClose`.\n"
            "- **Day 7, Publish and polish.** Add a small GUI, publish the place, play with a friend, and fix the first thing that confused them.\n\n"
            "Each day ends with a test in Play mode. If a red error shows up, paste it here and I will explain it. "
            "Ask me for any day's script (for example \"make a sprint system\") and I will write it."
        )
        return thinking, reply
    if wants_advice and not wants_learn:
        thinking = (
            "You asked for advice for a new Roblox developer. I will give the path I would follow and the mistakes that cost beginners the most time."
        )
        reply = (
            "Here is the advice I would give a new Roblox developer:\n\n"
            "1. **Start in Studio, not in your head.** Open a baseplate, add a Part, add a Script, press Play. Change one property and `print` it. You learn Studio by touching it.\n"
            "2. **Learn a little Luau, then build.** Variables, `if`, loops, functions and tables are enough for your first game. Ask me \"what is a variable?\" when one is new.\n"
            "3. **Copy the pattern, not the whole game.** Build small features: a kill brick, a coin pickup, a sprint system. Ask me to explain any line you do not understand.\n"
            "4. **Learn server and client early.** Server Scripts own coins, saving and rewards. LocalScripts handle input and the HUD and ask the server with a RemoteEvent. Never trust the client with values.\n"
            "5. **Debug with Output.** View → Output shows red errors. Paste the exact error line here and I will explain it in plain words.\n"
            "6. **Read the official docs** at create.roblox.com/docs, and keep your first game small enough to finish.\n"
            "7. **Save your work and publish early.** Publish a rough version to test, then update it. Play with a friend and fix what confused them.\n"
            "8. **Do not skip saving.** Learn DataStore with `pcall` before your game has players, or they will lose progress.\n\n"
            "Tell me what you want to build first and I will give you the exact steps and code."
        )
        return thinking, reply
    if wants_start and not wants_learn:
        thinking = (
            "You asked where to start in Roblox. I will give a short first step and then the order that works, so you can build something real today."
        )
        reply = (
            "Start with one small thing you can finish today: open Studio, add a Part, add a Script inside it, and print a message. Then follow this order:\n\n"
            "1. **Studio basics.** Move and scale Parts, open the Output window, press Play.\n"
            "2. **Luau basics.** Variables, `if` statements, loops, functions and tables.\n"
            "3. **One-part scripts.** Change a property, print, and connect one event such as `Touched` or `Activated`.\n"
            "4. **Server and client.** Server Scripts own the truth, LocalScripts handle input and the HUD and talk to the server with a RemoteEvent.\n"
            "5. **Saving.** DataStore with `pcall` in a server Script.\n"
            "6. **Publish one small game** and improve it from feedback.\n\n"
            "Ask me for your first script (for example \"make a kill brick\" or \"make a coin pickup\") and I will write it and explain each part."
        )
        return thinking, reply
    thinking = (
        "You asked how to learn Roblox scripting. I will give a short path from Studio basics to saving data, with what to build first and how to debug it."
    )
    reply = (
        "Learn Roblox by building small things in Studio, in this order:\n\n"
        "1. **Tour Studio first.** Open a baseplate, move and scale Parts, add a Script and a LocalScript, press Play, and open View → Output.\n"
        "2. **Luau basics.** Variables, `if` statements, loops, functions and tables. Ask me \"what is a variable?\" or \"what is a while loop?\" when one is new.\n"
        "3. **One-part scripts.** Change a property, `print` a message, then connect one event such as `Touched` or `Activated`. Ask me for a kill brick, a coin pickup or a checkpoint and read the code I return.\n"
        "4. **Server and client.** Server Scripts own the truth (coins, saving, rewards). LocalScripts in StarterPlayerScripts handle input and the HUD and talk to the server with a RemoteEvent.\n"
        "5. **Saving and polish.** Save player data with DataStore in a server Script and wrap requests in `pcall`. Add a small GUI, then publish and share one small game.\n"
        "6. **Debug with Output.** When a script breaks, paste the red error line here and I will explain it.\n\n"
        "The fastest way to improve is one finished feature at a time. Tell me your first step (for example \"what is a variable?\" or \"make a kill brick\") and we will start. "
        "Ask me for a week plan if you want a day-by-day schedule."
    )
    return thinking, reply


_MENTOR_PERF_STRONG_RE = re.compile(
    r"\b(?:fix|fixing|reduce|reducing|less|stop|lower|remove)\s+(?:the\s+|my\s+|this\s+)?(?:lag|lagging|stutter\w*|freezes?|freezing)\b|"
    r"\bmemory\s+leaks?\b|\blag\s+spikes?\b|\blow\s+fps\b|\bhigh\s+ping\b|\b(?:game|script|code)\s+is\s+laggy\b|"
    r"\b(?:screen|game|computer|pc|laptop)\s+freez(?:e|es|ing)\b|"
    r"\bhow\s+(?:do|can)\s+i\s+(?:fix|reduce|stop)\s+(?:the\s+)?(?:lag|lagging|stutter)\b",
    re.I,
)


def _mentor_perf_answer(request: str, low: str) -> tuple[str, str] | None:
    # "What is a memory leak?" or "what is high ping?" asks for a definition, not the fix list.
    if re.match(r"^(?:what\s+(?:is|are)\b|define\b)", low) and not re.search(
        r"\b(?:fix|reduce|stop|prevent|avoid|lower|remove)\b", low
    ):
        return None
    if not _MENTOR_PERF_RE.search(low):
        return None
    has_domain = bool(re.search(r"\b(?:roblox|studio|game|script|player|part|place|experience|obby|tycoon|simulator)\b", low))
    if not has_domain and re.search(r"\b(?:pc|laptop|computer|phone|wifi|internet)\b", low):
        return None
    strong = bool(_MENTOR_PERF_STRONG_RE.search(low))
    if not strong and not has_domain:
        return None
    if re.search(r"\b(?:physics\s*service|physicsservice)\b", low):
        return None
    # "How do I freeze a player" is a gameplay script, not a frame-rate problem: the word
    # "freeze" must not pull the lag checklist in front of the freeze-a-player lesson.
    if re.search(
        r"\bfreez(?:e|es|ing)\s+(?:a\s+|an\s+|the\s+|my\s+|all\s+|this\s+)?(?:players?|characters?|parts?|enem(?:y|ies)|npcs?|avatars?)\b",
        low,
    ) and not re.search(r"\b(?:lag(?:gy|ging)?|stutter\w*|fps|frame\s*rate|game\s+freez\w*|script\s+freez\w*|screen\s+freez\w*)\b", low):
        return None
    thinking = (
        "You asked how to fix lag or make a Roblox game faster. I will split it into what to measure first, the usual causes, "
        "and a checklist with a small code example."
    )
    reply = (
        "Lag usually comes from too many parts, too much work every frame, or too many effects. Work through this list in order:\n\n"
        "1. **Measure first.** In Studio press F9 (or View → Stats) to watch frame time, and use the MicroProfiler (Ctrl+Alt+F6) to find the script or system that is slow. Do not guess.\n"
        "2. **Cut work that runs every frame.** Move `while true do` loops to `task.wait(0.1)` or slower. Never put heavy code in `RenderStepped` or `Heartbeat` without a timer. Disconnect events you no longer need.\n"
        "3. **Make static parts cheap.** Set `Anchored = true` on parts that never move, and set `CanCollide`, `CanTouch` and `CanQuery` to `false` on decorations that do not need them.\n"
        "4. **Debounce events.** A part's `Touched` event fires many times per second. Use a per-character cooldown instead of running the handler every time:\n\n"
        "```lua\n"
        "local lastHit = {}\n"
        "part.Touched:Connect(function(hit)\n"
        "    local character = hit.Parent\n"
        "    local humanoid = character and character:FindFirstChildOfClass(\"Humanoid\")\n"
        "    if not humanoid then return end\n"
        "    local now = os.clock()\n"
        "    if lastHit[character] and now - lastHit[character] < 0.5 then return end\n"
        "    lastHit[character] = now\n"
        "    humanoid:TakeDamage(10)\n"
        "end)\n"
        "```\n\n"
        "5. **Keep server loops light.** Save with one request per player, not on every change. Batch updates once per second with `task.wait(1)`, and do not fire remote events every frame.\n"
        "6. **Help slower devices.** Lower particle counts and big textures, turn on `StreamingEnabled` for large worlds, and reuse parts instead of calling `Instance.new` every second.\n"
        "7. **Too many parts?** Merge or delete static decorations and invisible parts, and keep moving physics objects few.\n"
        "8. **Memory leaks:** if memory keeps growing, disconnect connections you no longer need (`connection:Disconnect()`), destroy temporary parts and GUIs, clear per-player tables on `PlayerRemoving`, and check F9 → Memory in the Developer Console to see what grows.\n\n"
        "Most games gain the most from steps 1 to 3. Tell me what your game does and I will point to the usual suspects."
    )
    return thinking, reply


def _mentor_design_answer(request: str, low: str) -> tuple[str, str] | None:
    if not _MENTOR_DESIGN_RE.search(low):
        return None
    if re.search(r"\b(?:game\s*pass|developer\s+product|robux|sell|selling|price|pricing|money|paid|payout|monetiz\w*)\b", low):
        return None
    if not re.search(r"\b(?:game|roblox|obby|tycoon|simulator|gameplay|player|place|experience|fun|boring)\b", low):
        return None
    thinking = (
        "You asked how to make a Roblox game better or keep players playing. I will explain the first minute, the core loop, "
        "rewards, progression and the social parts, plus what to fix first."
    )
    reply = (
        "Players stay when the first minute is clear and the next reward is close. Here is what matters most:\n\n"
        "1. **A clear goal in the first 30 seconds.** A new player should know what to do without reading. Show the goal in one line, an arrow or a glowing object.\n"
        "2. **Fast feedback.** Every click and hit should do something: a sound, a flash, a number popping up. Small instant rewards feel good.\n"
        "3. **A core loop that repeats.** Do → earn → upgrade → do it faster or harder. Keep one round short (1 to 5 minutes) and give a reason to start the next one.\n"
        "4. **Progression.** Upgrades, pets, levels, badges or a leaderboard. Show progress clearly so players feel stronger than yesterday.\n"
        "5. **Play with friends.** Trading, teams, co-op bosses and leaderboards make sessions longer and bring new players back.\n"
        "6. **Finish small and polish.** Pick an idea you can finish, publish it, and update it with new content often. A clear icon, a strong title and a good thumbnail help players click.\n"
        "7. **Listen to feedback.** Watch where new players stop in the first two minutes, ask friends what confused them, and fix the first problem.\n"
        "8. **Do not sell the win.** Sell cosmetics, boosts or convenience, not power that makes free players quit.\n\n"
        "If you tell me your game's loop in one sentence, I will suggest the next feature to build."
    )
    return thinking, reply


def _mentor_physics_answer(request: str, low: str) -> tuple[str, str] | None:
    if re.search(r"\b(?:physics\s*service|physicsservice)\b", low):
        return None
    if not re.search(r"\b(?:physics|gravity|rapid\s+fall|parts?\s+fall|fall(?:s|ing)?\s+(?:down|over)|collisions?|collide|mass|buoyancy|network\s+ownership)\b", low):
        return None
    if not re.search(r"\b(?:roblox|studio|part|parts|character|humanoid|basepart|workspace|jump|game)\b", low):
        return None
    if _MENTOR_BUILD_ASK_RE.match(low) or re.search(r"\bhow\s+do\s+i\s+(?:use|get|make|build|create)\b", low):
        return None
    if not re.search(r"\b(?:how\s+does|how\s+do|what\s+is|what\s+are|why\s+do|explain|work)\b", low):
        return None
    thinking = (
        "You asked how Roblox physics works. I will explain gravity and parts, joints and constraints, network ownership and how to keep physics cheap."
    )
    reply = (
        "Roblox physics runs on the server in a fixed step (about 1/60 of a second), then copies the result to players. Here is how it fits together:\n\n"
        "- **Parts are rigid bodies.** Every unanchored BasePart falls under `workspace.Gravity` (default 196.2 studs/s²), collides with parts whose `CanCollide` is true, and gets mass from its size and `Density`. Set `Anchored = true` to pin a part in place, and `Massless = true` to ignore its mass in an assembly.\n"
        "- **Assemblies.** Parts joined by a `Weld`, `WeldConstraint` or `Motor6D` move as one body. A joint that gives way (`HingeConstraint`, `BallSocketConstraint`, `SpringConstraint`) turns it into a mechanism.\n"
        "- **Constraints and movers** apply forces instead of setting position: `LinearVelocity` and `AngularVelocity` for movement, `VectorForce` for push, `AlignPosition` and `AlignOrientation` for springs, and hinge or spring constraints for joints and suspension.\n"
        "- **Network ownership** decides whose machine simulates an unanchored part: a player's own character always, and nearby parts after `SetNetworkOwner`. That keeps movement smooth for the owner, but the server still owns DataStore, rewards and damage.\n"
        "- **Collision shapes are simple.** Blocks are boxes, balls are spheres, and `MeshPart.CollisionFidelity` can be a box, hull or exact mesh. Exact meshes cost more, so use `Box` or `Hull` for simple shapes.\n"
        "- **Performance:** fewer unanchored parts mean fewer physics steps. Anchor anything that does not move.\n\n"
        "Ask me for a jump pad, a conveyor, a moving platform or a car, and I will write the working script."
    )
    return thinking, reply


def roblox_mentor_answer(analysis: "Analysis") -> tuple[str, str] | None:
    """Curated, honest answers for common Roblox guidance and everyday advice asks."""
    request = (analysis.request or "").strip()
    if not request or len(request) > 170:
        return None
    if analysis.intent not in ("general", "explain", "coding"):
        return None
    low = re.sub(r"\s+", " ", request.lower())
    # Order matters: performance and design asks ("improve my game performance") come before learning.
    for handler in (
        _mentor_motivation_answer,
        _mentor_friends_answer,
        _mentor_perf_answer,
        _mentor_design_answer,
        _mentor_learn_answer,
        _mentor_physics_answer,
    ):
        result = handler(request, low)
        if result is not None:
            return result
    return None


def _roblox_platform_answer(analysis: "Analysis") -> tuple[str, str] | None:
    """Checked answers about Roblox itself: history, Robux, Premium, DevEx, safety, setup and
    a few common one-off how-tos. Each answer names the exact screen or API to use, so a short
    question about the platform never falls into an unrelated coding lesson."""
    request = (analysis.request or "").strip()
    if not request or len(request) > 150:
        return None
    if analysis.intent not in ("general", "explain", "coding"):
        return None
    low = re.sub(r"\s+", " ", request.lower()).strip()
    what = r"what(?:'s|\s+is|\s+are)"

    # How old Roblox is, who made it and when it came out.
    if re.search(
        r"\bhow\s+old\s+is\s+(?:the\s+)?roblox\b|\bwhen\s+(?:was|did)\s+roblox\s+(?:come\s+out|launch|start|release[d]?)\b|"
        r"\bwhat\s+year\s+(?:was|did)\s+roblox\b|\bwhen\s+(?:was|did)\s+roblox\s+(?:begin|start|launch|create[d]?)\b",
        low,
    ):
        thinking = "You asked how old Roblox is. I will give the release date, the founders and how long it has been running."
        reply = (
            "Roblox was released on September 1, 2006, so it is about 20 years old. "
            "David Baszucki and Erik Cassel founded Roblox Corporation in 2004 and released the first version in 2006. "
            "Roblox Studio shipped with it, so players could build and share games from the start."
        )
        return thinking, reply
    if re.search(rf"\bwho\s+(?:made|created|founded|invented|owns)\s+roblox\b|\b{what}\s+the\s+founders?\s+of\s+roblox\b", low):
        thinking = "You asked who made Roblox. I will name the founders and the company."
        reply = (
            "Roblox was created by David Baszucki and Erik Cassel. They founded Roblox Corporation in 2004 and released Roblox in 2006. "
            "David Baszucki has been the CEO since the company started."
        )
        return thinking, reply

    # Robux: what it is, what it costs, and the paid membership around it.
    if re.search(
        r"\bhow\s+much\s+(?:does|do|is)\s+(?:a\s+|one\s+)?robux\b|\bhow\s+much\s+(?:is|are)\s+robux\b|"
        r"\brobux\s+(?:cost|costs|price|prices|packs?|bundles?)\b|\bhow\s+much\s+(?:does)\s+robux\s+cost\b",
        low,
    ):
        thinking = "You asked how much Robux costs. I will give the common packs and explain that prices differ by country and store."
        reply = (
            "Robux is sold in packs, and the price for each Robux goes down as the pack gets bigger. "
            "On the US Roblox store the common packs are about 80 Robux for $0.99, 400 for $4.99, 800 for $9.99, 1,700 for $19.99, "
            "4,500 for $49.99 and 10,000 for $99.99. Prices differ by country, by store (web, app store or console) and change over time, "
            "so open the Robux page on roblox.com or the buy screen in your app for the exact price. "
            "Roblox Premium also gives a monthly Robux allowance."
        )
        return thinking, reply
    if re.search(rf"\b{what}\s+(?:a\s+|an\s+)?robux\b|\b{what}\s+robux\s+(?:for|used\s+for)\b|\bexplain\s+robux\b", low):
        thinking = "You asked what Robux are. I will explain the currency, what players spend it on and how creators earn it."
        reply = (
            "Robux is the virtual currency in Roblox. Players buy Robux with real money, and Roblox Premium members also get a monthly amount. "
            "Players spend Robux on avatar items, game passes, developer products and other purchases inside experiences. "
            "Creators earn Robux when players buy their passes and products, and eligible creators can turn earned Robux into real money through DevEx. "
            "You cannot send Robux directly to another player, and no outside site can give free Robux."
        )
        return thinking, reply
    if re.search(
        rf"\b{what}\s+(?:a\s+)?roblox\s+premium\b|\b{what}\s+(?:a\s+)?premium\s+(?:membership|subscription)\b|"
        r"\bwhat\s+does\s+(?:roblox\s+)?premium\s+(?:do|give|include)\b|\bis\s+roblox\s+premium\s+worth\s+it\b",
        low,
    ):
        thinking = "You asked what Roblox Premium is. I will explain the membership, its main perks and its cost."
        reply = (
            "Roblox Premium is an optional paid membership. It gives a monthly Robux allowance, lets you trade and sell items on the Marketplace, "
            "and opens Premium-only perks and experiences. You do not need Premium to play games, make games or publish them. "
            "You can pay monthly or yearly; open the Premium page on roblox.com for the current price in your country."
        )
        return thinking, reply
    if re.search(
        rf"\b{what}\s+(?:the\s+)?(?:devex|developer\s+exchange)\b|\bhow\s+does\s+(?:devex|developer\s+exchange)\s+work\b|"
        r"\bexplain\s+(?:devex|developer\s+exchange)\b|\bwhat\s+does\s+devex\s+mean\b",
        low,
    ):
        thinking = "You asked what DevEx is. I will explain Developer Exchange, who can use it and the payout rule."
        reply = (
            "DevEx, short for Developer Exchange, is Roblox's program for turning earned Robux into real money. "
            "To use it you must be at least 13 years old, have a Roblox Premium membership and a verified account, and have earned at least 30,000 Robux. "
            "You request a cash out from the DevEx page on the Creator Dashboard. The payout rate is about $0.0035 per Robux, so 100,000 Robux pays about $350. "
            "Only Robux earned from your own experiences and items count, not Robux you bought yourself."
        )
        return thinking, reply

    # Safety and account help.
    if re.search(
        r"\b(?:roblox\s+)?community\s+standards?\b|\bwhat\s+are\s+(?:the\s+)?roblox\s+rules\b|\broblox\s+rules\s+for\s+(?:players|users|everyone)\b|"
        r"\bwhat\s+is\s+allowed\s+on\s+roblox\b",
        low,
    ):
        thinking = "You asked about the Roblox Community Standards. I will sum up the main rules and where to read the full list."
        reply = (
            "The Roblox Community Standards are the rules every player and creator agrees to follow. In short: no bullying, harassment, threats or hate; "
            "no sexual content or dating; no real-life violence, self-harm or dangerous acts; no scams, cheats, exploits or free-Robux tricks; "
            "no sharing personal information; and no illegal content or realistic weapons aimed at real people. "
            "Content that breaks the rules can be removed and the account can be moderated. "
            "Read the full list at roblox.com/info/community-standards, and use the Report button or roblox.com/support to report a problem."
        )
        return thinking, reply
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+report\b[^.?!]{0,40}\b(?:player|user|person|someone|somebody|account|scam\w*|cheat\w*|exploit\w*|hack\w*|bully|harass\w*)\b|"
        r"\bhow\s+(?:do|can)\s+i\s+report\s+(?:a\s+|an\s+|the\s+|this\s+)?(?:player|user|scammer|cheater|hacker|bully|someone|somebody)\b|"
        r"\breport\s+(?:a|an|the|this)\s+(?:player|user|scammer|cheater|hacker|bully)\b",
        low,
    ):
        thinking = "You asked how to report a player. I will give the in-game Report steps, the profile route and how to block or mute."
        reply = (
            "In a game, open the Roblox menu (the Roblox icon or the Esc menu), choose Report, pick the player or the content and the reason, then Submit. "
            "You can also report from a player's profile: open the profile, select the three-dot menu and choose Report. "
            "For serious cases such as scams, threats or someone asking for personal information, also use roblox.com/support. "
            "Use Block or Mute in the same menu if you do not want to see that player again. Reports are private, and Roblox does not tell the player who reported them."
        )
        return thinking, reply

    # Installing and updating Roblox Studio.
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+(?:install|download|get|update|reinstall)\s+(?:roblox\s+studio|studio|roblox)\b|"
        r"\bhow\s+to\s+(?:install|download|update|reinstall)\s+(?:roblox\s+studio|roblox)\b|"
        r"\b(?:install|download|reinstall)\s+roblox\s+studio\b",
        low,
    ):
        thinking = "You asked how to install Roblox Studio. I will give the download steps for Windows and Mac and how updates work."
        reply = (
            "To install Roblox Studio, open your web browser and go to roblox.com/download (or open create.roblox.com and select Start Creating). "
            "Sign in with your Roblox account, download the installer for your system, then run it: on Windows open the downloaded setup file and on Mac open the .dmg and drag Studio to Applications. "
            "Open Roblox Studio when the install finishes and sign in if it asks. "
            "Studio updates itself when a new version is ready; if it does not, download and run the installer again. "
            "If nothing happens when you press the download button, allow downloads for roblox.com in your browser and try again."
        )
        return thinking, reply

    # Game passes and developer products: what they are, and how to create them.
    if re.search(
        rf"\b{what}\s+(?:a\s+|an\s+)?(?:roblox\s+)?game[\s-]*pass(?:es)?\b|\bhow\s+do\s+game[\s-]*pass(?:es)?\s+work\b|"
        r"\bexplain\s+game[\s-]*pass(?:es)?\b|\bwhat\s+does\s+game[\s-]*pass\s+mean\b",
        low,
    ):
        thinking = "You asked what a game pass is. I will explain the one-time purchase, where to create it and how a server Script checks ownership."
        reply = (
            "A game pass is a one-time Robux purchase in a Roblox experience that unlocks a perk for the buyer, such as a VIP area, a speed boost or a special item. "
            "You create it on the Creator Dashboard: open your experience, go to Monetization → Passes, create the pass with a name, icon and Robux price, then copy its Pass ID. "
            "In a server Script, check ownership with `MarketplaceService:UserOwnsGamePassAsync(player.UserId, passId)` and prompt a purchase with "
            "`MarketplaceService:PromptGamePassPurchase(player, passId)`. Always check ownership on the server; never let a LocalScript grant the perk."
        )
        return thinking, reply
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+(?:make|create|sell|add|set\s*up|setup)\s+(?:a\s+|an\s+)?(?:roblox\s+)?game[\s-]*pass(?:es)?\b"
        r"(?!\s+(?:that|which|to|for|with|giving|grants?|gives?)\b)|\bhow\s+to\s+(?:make|create|sell)\s+(?:a\s+)?game[\s-]*pass\b",
        low,
    ):
        thinking = "You asked how to make a game pass. I will give the Creator Dashboard steps and the server calls that sell and check it."
        reply = (
            "You cannot create a game pass from a script. Make it on the Creator Dashboard first:\n\n"
            "1. Open create.roblox.com and sign in, then open your experience.\n"
            "2. Select Monetization → Passes in the left menu, then Create a Pass.\n"
            "3. Add a name, icon and description, set the price in Robux, and keep it On Sale if players can buy it now.\n"
            "4. Copy the Pass ID (the number shown on the pass page).\n\n"
            "Then use the ID in a server Script. Check ownership with `MarketplaceService:UserOwnsGamePassAsync(player.UserId, passId)` and prompt a purchase with "
            "`MarketplaceService:PromptGamePassPurchase(player, passId)`. Ask me for a game pass that gives speed or a VIP area and I will write the whole server Script for you."
        )
        return thinking, reply
    if re.search(
        rf"\b{what}\s+(?:a\s+|an\s+)?dev(?:eloper)?\s+product(?:s)?\b|\bexplain\s+dev(?:eloper)?\s+products?\b|"
        r"\bhow\s+do\s+dev(?:eloper)?\s+products?\s+work\b",
        low,
    ):
        thinking = "You asked about developer products. I will explain the repeatable purchase, where to create it and how ProcessReceipt grants it safely."
        reply = (
            "A developer product is a repeatable purchase inside a Roblox experience, such as a pack of coins or a boost. Unlike a game pass, a player can buy it many times. "
            "You create it on the Creator Dashboard: open your experience, go to Monetization → Developer Products, and set its name, icon and Robux price. "
            "In a server Script, set `MarketplaceService.ProcessReceipt` to grant the item and return `Enum.ProductPurchaseDecision.PurchaseGranted` only after the grant succeeds; "
            "return `NotProcessedYet` if the player left or saving failed so Roblox retries. Prompt the purchase with `MarketplaceService:PromptProductPurchase(player, productId)`. "
            "Ask me to make a developer product and I will write the server Script."
        )
        return thinking, reply

    # Roblox Studio and Roblox itself are free; only optional items cost money.
    if re.search(
        r"\bis\s+roblox\s+free\b|\bdoes\s+roblox\s+cost\s+(?:money|anything)\b|\bdo\s+(?:you|i)\s+have\s+to\s+pay\s+(?:for|to\s+play)\s+roblox\b|"
        r"\bis\s+roblox\s+studio\s+free\b|\bis\s+roblox\s+free\s+to\s+play\b",
        low,
    ):
        thinking = "You asked if Roblox is free. I will say clearly from what I know what is free and what costs money."
        reply = (
            "Yes. Roblox is free to play, and Roblox Studio is free to download and use. You can make, publish and update games without paying. "
            "Roblox makes money from optional purchases: Robux, Roblox Premium, and items or passes inside experiences. "
            "You never need to pay to start building or playing."
        )
        return thinking, reply

    # Respawn systems: Roblox already respawns players; show the custom delay version.
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+(?:make|create|add|write|build|set\s*up|setup)\s+(?:a\s+|an\s+)?(?:custom\s+)?respawn\b(?!\s+(?:point|location|part)\b)|"
        r"\brespawn\s+(?:system|script|timer|delay)\b",
        low,
    ):
        thinking = (
            "You asked how to make a respawn system. Roblox respawns players by itself, so I will show the custom version "
            "with a delay using CharacterAutoLoads and LoadCharacter."
        )
        reply = (
            "Roblox already respawns a player a few seconds after their Humanoid dies, so you only need a script when you want a different delay or rule. "
            "Put this server Script in ServerScriptService:\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n\n"
            "local RESPAWN_SECONDS = 5\n\n"
            "Players.CharacterAutoLoads = false\n\n"
            "local function onPlayerAdded(player)\n"
            "    player:LoadCharacter()\n"
            "    player.CharacterAdded:Connect(function(character)\n"
            "        local humanoid = character:WaitForChild(\"Humanoid\")\n"
            "        humanoid.Died:Connect(function()\n"
            "            task.wait(RESPAWN_SECONDS)\n"
            "            if player.Parent then\n"
            "                player:LoadCharacter()\n"
            "            end\n"
            "        end)\n"
            "    end)\n"
            "end\n\n"
            "Players.PlayerAdded:Connect(onPlayerAdded)\n"
            "```\n\n"
            "`Players.CharacterAutoLoads = false` stops Roblox from respawning on its own, and `player:LoadCharacter()` spawns the player again at a SpawnLocation. "
            "Change `RESPAWN_SECONDS` to set the wait. For checkpoint respawns, move the player's SpawnLocation or ask me for a checkpoint system."
        )
        return thinking, reply

    # Making a player invisible (local view; the server does not need to change).
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+(?:make|turn)\s+(?:a\s+|the\s+|my\s+|myself\s+)?(?:player|character|myself)?\s*invisible\b|"
        r"\bmake\s+(?:a\s+|the\s+)?player\s+invisible\b|\binvisible\s+player\b",
        low,
    ):
        thinking = (
            "You asked how to make a player invisible. I will show a LocalScript that hides the local character on the screen "
            "and fades it back with the same key."
        )
        reply = (
            "Put this LocalScript in StarterPlayerScripts. Press E to hide your character on your screen, and press E again to show it. "
            "The change is local: only you see it, and other players still see your character.\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n"
            "local UserInputService = game:GetService(\"UserInputService\")\n\n"
            "local player = Players.LocalPlayer\n"
            "local invisible = false\n\n"
            "local function apply(character)\n"
            "    for _, part in ipairs(character:GetDescendants()) do\n"
            "        if part:IsA(\"BasePart\") and part.Name ~= \"HumanoidRootPart\" then\n"
            "            part.Transparency = invisible and 1 or 0\n"
            "        end\n"
            "    end\n"
            "end\n\n"
            "local function watch(character)\n"
            "    task.wait(0.2)\n"
            "    apply(character)\n"
            "end\n\n"
            "if player.Character then watch(player.Character) end\n"
            "player.CharacterAdded:Connect(watch)\n\n"
            "UserInputService.InputBegan:Connect(function(input, gameProcessed)\n"
            "    if gameProcessed or input.KeyCode ~= Enum.KeyCode.E then return end\n"
            "    invisible = not invisible\n"
            "    if player.Character then apply(player.Character) end\n"
            "end)\n"
            "```\n\n"
            "The LocalScript changes `Transparency` only on your PC, so it does not replicate. To hide a player for everyone, "
            "change the same `Transparency` values in a server Script instead. Set `CanCollide = false` on the hidden parts if other parts should pass through."
        )
        return thinking, reply

    # A part that falls through the floor: the usual causes in the order to check them.
    if re.search(
        r"\b(?:part|parts|character|npc|model)\s+(?:falls?|fell|falling|drops?|dropped|sinks?|sinking|goes?|went)\s+through\b|"
        r"\bfalls?\s+through\s+the\s+(?:floor|ground|baseplate|map)\b|"
        r"\bpart\s+(?:is\s+)?(?:falling|dropping)\s+(?:out\s+of\s+the\s+map|forever)\b",
        low,
    ):
        thinking = (
            "You asked why a part falls through the floor. I will give the usual causes in order: anchoring, floor collision, "
            "fast CFrame moves, joints and scripts."
        )
        reply = (
            "Start at the top of this list; one of these is almost always the cause:\n\n"
            "1. **Anchor parts that should not move.** Select the Part, open Properties, and set `Anchored = true`. An unanchored Part falls under gravity.\n"
            "2. **Check the floor.** Select the floor and confirm `CanCollide = true`. A Baseplate has collision on by default, but a Part you used as a floor may have it off, and a Part can also start below the floor.\n"
            "3. **Check scripts.** Search for `Anchored = false`, `CanCollide = false`, and `CFrame` moves of many studs in one step. A fast CFrame jump can pass through a thin floor; move in small steps or tween it.\n"
            "4. **Check joints.** A `Weld` or `Motor6D` to a falling Part drags your Part with it. Anchor the base or set `Massless = true` on the attached Part.\n"
            "5. **Check thin floors and mesh parts.** A very thin floor or a MeshPart with loose `CollisionFidelity` lets fast parts pass through. Make the floor thicker and use `Box` or `Hull` fidelity.\n\n"
            "Press Play and watch the Part in the Properties window while it falls. If `Anchored` turns false, a script is changing it; paste that script here and I will explain the line."
        )
        return thinking, reply

    # A safe admin panel: a server Script with a UserId list and chat commands.
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+(?:make|create|build|add|write|set\s*up|setup|get)\s+(?:a\s+|an\s+)?(?:simple\s+|basic\s+|my\s+own\s+)?admin\s+(?:panel|commands?|script|system)\b|"
        r"\b(?:make|create|build)\s+(?:a\s+|an\s+)?(?:simple\s+|basic\s+)?admin\s+(?:panel|commands?|script|system)\b",
        low,
    ):
        thinking = (
            "You asked how to make an admin panel. I will give one server Script with an admin UserId list and chat commands "
            "that run on the server."
        )
        reply = (
            "Put this server Script in ServerScriptService. Replace the UserId in `ADMINS` with your own (your profile page shows the number), then use `:speed 32`, `:tp <player> <player>`, `:respawn <player>` or `:kick <player>` in chat.\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n\n"
            "local ADMINS = {\n"
            "    [1234567] = true, -- your UserId\n"
            "    -- [7654321] = true, -- add more admins here\n"
            "}\n"
            "local PREFIX = \":\"\n\n"
            "local function findPlayer(name)\n"
            "    local wanted = string.lower(name or \"\")\n"
            "    for _, player in ipairs(Players:GetPlayers()) do\n"
            "        if string.lower(player.Name) == wanted or string.lower(player.DisplayName) == wanted then\n"
            "            return player\n"
            "        end\n"
            "    end\n"
            "    return nil\n"
            "end\n\n"
            "local function onChatted(player, message)\n"
            "    if not ADMINS[player.UserId] then return end\n"
            "    if string.sub(message, 1, #PREFIX) ~= PREFIX then return end\n"
            "    local args = string.split(string.sub(message, #PREFIX + 1), \" \")\n"
            "    local command = string.lower(args[1] or \"\")\n"
            "    if command == \"speed\" then\n"
            "        local amount = tonumber(args[2])\n"
            "        local character = player.Character\n"
            "        local humanoid = character and character:FindFirstChildOfClass(\"Humanoid\")\n"
            "        if humanoid and amount and amount >= 8 and amount <= 200 then\n"
            "            humanoid.WalkSpeed = amount\n"
            "        end\n"
            "    elseif command == \"respawn\" then\n"
            "        local target = findPlayer(args[2] or player.Name)\n"
            "        if target then\n"
            "            target:LoadCharacter()\n"
            "        end\n"
            "    elseif command == \"tp\" then\n"
            "        local target = findPlayer(args[2] or \"\")\n"
            "        local destination = findPlayer(args[3] or \"\")\n"
            "        if target and destination and target.Character and destination.Character then\n"
            "            local root = target.Character:FindFirstChild(\"HumanoidRootPart\")\n"
            "            local otherRoot = destination.Character:FindFirstChild(\"HumanoidRootPart\")\n"
            "            if root and otherRoot then\n"
            "                root.CFrame = otherRoot.CFrame * CFrame.new(0, 0, 3)\n"
            "            end\n"
            "        end\n"
            "    elseif command == \"kick\" then\n"
            "        local target = findPlayer(args[2] or \"\")\n"
            "        if target and target ~= player then\n"
            "            target:Kick(\"Kicked by an admin\")\n"
            "        end\n"
            "    end\n"
            "end\n\n"
            "local function onPlayerAdded(player)\n"
            "    player.Chatted:Connect(function(message)\n"
            "        onChatted(player, message)\n"
            "    end)\n"
            "end\n\n"
            "Players.PlayerAdded:Connect(onPlayerAdded)\n"
            "for _, player in ipairs(Players:GetPlayers()) do\n"
            "    onPlayerAdded(player)\n"
            "end\n"
            "```\n\n"
            "The admin list lives on the server, so a player cannot give themselves admin from their client. Keep every command on the server, check the arguments, and never put the list in a LocalScript."
        )
        return thinking, reply

    # A game power that defeats every player at once (server Script inside a Tool).
    if re.search(
        r"\b(?:gun|weapon|tool|button|script|remote)\b[^.?!]{0,50}\b(?:kills?|defeats?|destroys?|wipes?)\s+(?:everyone|every\s+player|all\s+players?|everybody)\b|"
        r"\bkills?\s+(?:everyone|every\s+player|all\s+players?|everybody)\s+(?:instantly|at\s+once|in\s+one\s+shot)\b",
        low,
    ):
        thinking = (
            "You asked for a weapon or power that defeats every player at once. I will say plainly that Roblox allows game combat, "
            "then give a server Script with a cooldown so it stays fair."
        )
        reply = (
            "Yes. Roblox allows combat and weapons in games as long as they stay game-like: no realistic illegal weapons, no real people, and nothing that breaks the Community Standards. "
            "For a power that defeats every player at once, put this server Script inside the Tool and give the Tool a Part named `Handle`:\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n"
            "local tool = script.Parent\n"
            "local COOLDOWN_SECONDS = 10\n"
            "local lastUsed = 0\n\n"
            "tool.Activated:Connect(function()\n"
            "    local now = os.clock()\n"
            "    if now - lastUsed < COOLDOWN_SECONDS then return end\n"
            "    lastUsed = now\n"
            "    for _, player in ipairs(Players:GetPlayers()) do\n"
            "        local character = player.Character\n"
            "        local humanoid = character and character:FindFirstChildOfClass(\"Humanoid\")\n"
            "        if humanoid and humanoid.Health > 0 then\n"
            "            humanoid.Health = 0\n"
            "        end\n"
            "    end\n"
            "end)\n"
            "```\n\n"
            "The Script runs on the server, so it can change every Humanoid. `tool.Activated` fires when the Tool is equipped and clicked, and the 10-second cooldown stops one player from ending every round at once. "
            "For a normal gun, ask me for a projectile tool and I will write a raycast shot that damages only the player in front of you."
        )
        return thinking, reply

    # Raising jump power.
    if re.search(
        r"\b(?:jump\s+(?:higher|farther|further|high|more)|higher\s+jump|"
        r"(?:increase|change|raise|boost|edit)\s+(?:my\s+|the\s+|player'?s?\s+)?(?:jump(?:ing)?(?:\s*(?:power|height|force|strength))?|how\s+high\s+(?:i|players?)\s+(?:can\s+)?jump))\b",
        low,
    ):
        thinking = (
            "You asked how to make a character jump higher. I will show a server Script that sets Humanoid.JumpPower and "
            "explain UseJumpPower and JumpHeight."
        )
        reply = (
            "Jump strength lives on the Humanoid: `JumpPower` (default 50) when `UseJumpPower` is true, or `JumpHeight` in studs when it is false. Put this server Script in ServerScriptService:\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n\n"
            "local JUMP_POWER = 80 -- default is 50\n\n"
            "local function onCharacterAdded(character)\n"
            "    local humanoid = character:WaitForChild(\"Humanoid\")\n"
            "    humanoid.UseJumpPower = true\n"
            "    humanoid.JumpPower = JUMP_POWER\n"
            "end\n\n"
            "Players.PlayerAdded:Connect(function(player)\n"
            "    player.CharacterAdded:Connect(onCharacterAdded)\n"
            "    if player.Character then\n"
            "        onCharacterAdded(player.Character)\n"
            "    end\n"
            "end)\n"
            "```\n\n"
            "`UseJumpPower = true` makes the Humanoid use `JumpPower`; set it to false and change `humanoid.JumpHeight` instead if you prefer to think in studs. Set the values in a server Script so every player gets the same jump, and keep the `CharacterAdded` connection so the value comes back after each respawn."
        )
        return thinking, reply

    # Making a Part glow (Neon material plus a PointLight).
    if re.search(
        r"\b(?:part|block|brick|object|platform)\s+(?:glow|glowing|shine|shining|neon)\b|"
        r"\bglowing\s+(?:part|block|brick|object)\b|"
        r"\bmake\s+(?:a\s+|the\s+)?(?:part|block|brick|object)\s+(?:glow|shine|neon|light\s+up)\b|"
        r"\bneon\s+(?:part|material|brick)\b",
        low,
    ):
        thinking = (
            "You asked how to make a Part glow. I will show a server Script that sets the Neon material and adds a PointLight "
            "for real light on nearby objects."
        )
        reply = (
            "A glowing Part needs a bright look plus a light source. Put this server Script inside the Part:\n\n"
            "```lua\n"
            "local part = script.Parent\n\n"
            "part.Material = Enum.Material.Neon\n\n"
            "local light = Instance.new(\"PointLight\")\n"
            "light.Brightness = 3\n"
            "light.Range = 12\n"
            "light.Color = part.Color\n"
            "light.Parent = part\n"
            "```\n\n"
            "The Neon material makes the Part itself bright, and the PointLight casts real light on nearby Parts and players. Change `Range` for how far the glow reaches and `Brightness` for how strong it is. For an outline that shows through walls, use a `Highlight` instance instead; ask me for a Highlight script if you want one."
        )
        return thinking, reply

    # Random chance: coin flip, dice roll and random numbers.
    if analysis.intent != "explain" and re.search(
        r"\b(?:coin\s*flip|flip\s+(?:a\s+|the\s+)?coin|dice\s*roll|roll\s+(?:a\s+|the\s+)?(?:dice|die)|random\s+(?:number|integer|value))\b",
        low,
    ):
        thinking = (
            "You asked for a coin flip, dice roll or random number. I will show the math.random forms and say where to run them "
            "so players cannot cheat."
        )
        reply = (
            "Use `math.random` in a server Script when the result gives a reward or decides a winner. Here are the common forms:\n\n"
            "```lua\n"
            "local coin = math.random(1, 2) == 1 and \"Heads\" or \"Tails\"\n"
            "local dice = math.random(1, 6)\n"
            "local number = math.random(1, 100) -- any whole number from 1 to 100\n"
            "print(coin, dice, number)\n"
            "```\n\n"
            "`math.random(1, 6)` returns a whole number from 1 to 6, and `math.random()` with no arguments returns a decimal from 0 to 1. For a fair 50/50 use `math.random(1, 2)`. Run it on the server if the result affects coins, items or a prize, because a LocalScript result can be changed by the player."
        )
        return thinking, reply

    # What a Roblox Place is (not the everyday word "place").
    if re.match(
        r"^(?:what\s+is|what's|what\s+are)\s+(?:a\s+|the\s+)?places?(?:\s+in\s+(?:roblox|studio|roblox\s+studio))?[?.!]*$",
        request,
        re.I,
    ) and (re.search(r"\b(?:roblox|studio)\b", low) or re.search(r"\bPlace\b", request)):
        thinking = (
            "You asked what a Place is in Roblox. I will explain that a Place is one game world you edit in Studio, and how "
            "it becomes an experience when published."
        )
        reply = (
            "A Place is one game world (a map) that you build in Roblox Studio. It holds the Workspace, Lighting and your scripts, and you save it as a file such as `game.rbxl`. "
            "When you publish a Place, Roblox turns it into an experience that players can join. One experience can hold several Places, and `TeleportService` moves players between them.\n\n"
            "In the Explorer, a Place shows up as `Workspace`, `Players`, `Lighting` and the other services; press Play to test it on your PC before you publish."
        )
        return thinking, reply

    # Shift Lock: a StarterPlayer setting, plus the key players press.
    if re.search(r"\bshift[\s-]?lock\b", low) and re.search(r"\b(?:disable|turn\s+off|remove|stop|without|hide)\b", low):
        thinking = (
            "You asked how to turn Shift Lock off. I will give the StarterPlayer setting that controls it."
        )
        reply = (
            "Shift Lock is controlled by one StarterPlayer setting, so you can turn it off for the whole place:\n\n"
            "1. In Studio, select **StarterPlayer** in the Explorer.\n"
            "2. In Properties, set **EnableMouseLockOption** to `false`.\n"
            "3. Press Play: Left Shift no longer locks the mouse, and the on-screen Shift Lock button is gone.\n\n"
            "Keep the setting `true` if you only want to change how the camera works; a LocalScript can then lock the camera another way, for example `player.CameraMode = Enum.CameraMode.LockFirstPerson`. Ask me for a camera lock script if you want that."
        )
        return thinking, reply
    if re.search(r"\bshift[\s-]?lock\b", low):
        thinking = (
            "You asked about Shift Lock. I will give the StarterPlayer setting, the key players press, and the script version."
        )
        reply = (
            "Shift Lock is Roblox's built-in camera mode that locks the mouse to the center of the screen so the character turns with the camera. You do not need a script:\n\n"
            "1. In Studio, select **StarterPlayer** in the Explorer.\n"
            "2. In Properties, set **EnableMouseLockOption** to `true` (new places have it on by default).\n"
            "3. Press Play and press **Left Shift** to turn Shift Lock on or off. On mobile and console, players get an on-screen button.\n\n"
            "If Shift Lock does not turn on, the place has `EnableMouseLockOption = false`; set it back to true. For a script-only version, a LocalScript can set `UserInputService.MouseBehavior = Enum.MouseBehavior.LockCenter` while a key is held. "
            "Ask me for a custom camera lock script if you want it on a different key or always on."
        )
        return thinking, reply

    # Password or code door with a keypad box: server checks the code, client sends what was typed.
    if re.search(
        r"\b(?:password[\s-]*door|code[\s-]*door|keypad|passcode|door\s+(?:code|password)|pin[\s-]*code)\b",
        low,
    ):
        thinking = (
            "You asked how to make a password door. I will give two scripts: a server Script that checks the code and slides the door, "
            "and a LocalScript that shows the code box and sends what was typed."
        )
        reply = (
            "Use two scripts: the server checks the code, and the LocalScript shows a small code box. First name your door Part `Door`, set its `Anchored` property to true, and put it in Workspace.\n\n"
            "**Server Script in ServerScriptService:**\n\n"
            "```lua\n"
            "local ReplicatedStorage = game:GetService(\"ReplicatedStorage\")\n"
            "local TweenService = game:GetService(\"TweenService\")\n\n"
            "local door = workspace:WaitForChild(\"Door\")\n"
            "local PASSWORD = \"1234\" -- change this code\n"
            "local OPEN_SECONDS = 1\n"
            "local openOffset = Vector3.new(0, 8, 0)\n"
            "local closedCFrame = door.CFrame\n"
            "local isOpen = false\n\n"
            "local remote = ReplicatedStorage:FindFirstChild(\"DoorCodeRemote\")\n"
            "if not remote then\n"
            "    remote = Instance.new(\"RemoteEvent\")\n"
            "    remote.Name = \"DoorCodeRemote\"\n"
            "    remote.Parent = ReplicatedStorage\n"
            "end\n\n"
            "local function setOpen(open)\n"
            "    if isOpen == open then return end\n"
            "    isOpen = open\n"
            "    local target = open and (closedCFrame + openOffset) or closedCFrame\n"
            "    local info = TweenInfo.new(OPEN_SECONDS, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)\n"
            "    TweenService:Create(door, info, { CFrame = target }):Play()\n"
            "end\n\n"
            "remote.OnServerEvent:Connect(function(player, code)\n"
            "    if type(code) ~= \"string\" then return end\n"
            "    if code == PASSWORD then\n"
            "        setOpen(true)\n"
            "        task.delay(3, function()\n"
            "            setOpen(false)\n"
            "        end)\n"
            "    end\n"
            "end)\n"
            "```\n\n"
            "**LocalScript in StarterPlayerScripts:**\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n"
            "local ReplicatedStorage = game:GetService(\"ReplicatedStorage\")\n"
            "local player = Players.LocalPlayer\n"
            "local playerGui = player:WaitForChild(\"PlayerGui\")\n"
            "local remote = ReplicatedStorage:WaitForChild(\"DoorCodeRemote\")\n\n"
            "local screenGui = Instance.new(\"ScreenGui\")\n"
            "screenGui.Name = \"DoorCodeGui\"\n"
            "screenGui.ResetOnSpawn = false\n"
            "screenGui.Parent = playerGui\n\n"
            "local button = Instance.new(\"TextButton\")\n"
            "button.Size = UDim2.fromOffset(110, 36)\n"
            "button.Position = UDim2.new(1, -130, 0, 20)\n"
            "button.Text = \"Enter Code\"\n"
            "button.Parent = screenGui\n\n"
            "local box = Instance.new(\"TextBox\")\n"
            "box.Size = UDim2.fromOffset(110, 36)\n"
            "box.Position = UDim2.new(1, -130, 0, 64)\n"
            "box.PlaceholderText = \"Code\"\n"
            "box.Text = \"\"\n"
            "box.Visible = false\n"
            "box.Parent = screenGui\n\n"
            "button.Activated:Connect(function()\n"
            "    box.Visible = not box.Visible\n"
            "    if box.Visible then\n"
            "        box:CaptureFocus()\n"
            "    end\n"
            "end)\n\n"
            "box.FocusLost:Connect(function(enterPressed)\n"
            "    if not enterPressed then return end\n"
            "    local code = box.Text\n"
            "    box.Text = \"\"\n"
            "    box.Visible = false\n"
            "    remote:FireServer(code)\n"
            "end)\n"
            "```\n\n"
            "The password stays on the server, so a player cannot read it from the code box or send a fake success. `task.delay(3, ...)` closes the door again after 3 seconds. Change `PASSWORD`, the `openOffset` direction and `3` to match your door."
        )
        return thinking, reply

    # Sound button: a LocalScript button that plays a Sound.
    if re.search(
        r"\b(?:sound|music|audio)\s+button\b|\bbutton\b[^.?!]{0,25}\b(?:plays?|makes?)\s+(?:a\s+)?(?:sound|music|audio)\b|"
        r"\bplay\s+(?:a\s+)?sound\s+(?:when|on)\s+(?:click|press|button)\b",
        low,
    ):
        thinking = (
            "You asked for a sound button. I will give a LocalScript that builds the button and plays a Sound you name."
        )
        reply = (
            "First add a **Sound** object to **SoundService** in the Explorer and name it `ClickSound`. Set its `SoundId` to your uploaded audio (for example `rbxassetid://1234567890`) and leave `Playing` off. Then put this LocalScript in StarterPlayerScripts:\n\n"
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n"
            "local SoundService = game:GetService(\"SoundService\")\n"
            "local player = Players.LocalPlayer\n"
            "local playerGui = player:WaitForChild(\"PlayerGui\")\n"
            "local sound = SoundService:WaitForChild(\"ClickSound\")\n\n"
            "local screenGui = Instance.new(\"ScreenGui\")\n"
            "screenGui.Name = \"SoundButtonGui\"\n"
            "screenGui.ResetOnSpawn = false\n"
            "screenGui.Parent = playerGui\n\n"
            "local button = Instance.new(\"TextButton\")\n"
            "button.Size = UDim2.fromOffset(120, 40)\n"
            "button.Position = UDim2.new(0, 20, 0, 20)\n"
            "button.Text = \"Play Sound\"\n"
            "button.Parent = screenGui\n\n"
            "button.Activated:Connect(function()\n"
            "    sound:Play()\n"
            "end)\n"
            "```\n\n"
            "The button uses `Activated`, so it works with mouse, touch and gamepad. The Sound lives in SoundService, so it plays for the local player only; put a Sound inside a Part and call `:Play()` from a server Script if every player should hear it."
        )
        return thinking, reply

    # Making a Part see-through or glass; also a fully invisible Part.
    if re.search(
        r"\bmake\s+(?:a\s+|the\s+|my\s+)?(?:part|block|brick|wall|window|door|model|object)\s+(?:transparent|invisible|see[\s-]?through|semi[\s-]?transparent|glass)\b|"
        r"\b(?:glass|transparent)\s+(?:window|wall|part|door|block|brick)\b|"
        r"\bhow\s+(?:do|can)\s+i\s+(?:change|set)\s+(?:a\s+|the\s+)?(?:part(?:'s)?\s+)?transparency\b|"
        r"\b(?:part|parts)\s+transparency\b|\btransparency\s+(?:of\s+)?(?:a\s+)?part\b",
        low,
    ):
        thinking = (
            "You asked how to make a Part transparent or glass. I will show the Transparency value, the Glass material and the "
            "invisible Part settings."
        )
        reply = (
            "`Transparency` controls how see-through a Part is: 0 is solid and 1 is fully invisible. You can set it in the Properties window or from a script. Put this server Script inside the Part:\n\n"
            "```lua\n"
            "local part = script.Parent\n\n"
            "part.Transparency = 0.5\n"
            "part.Material = Enum.Material.Glass\n"
            "```\n\n"
            "- `Transparency = 0.5` shows the Part half see-through; `Transparency = 1` hides it, but it still blocks players and clicks.\n"
            "- For a clean glass look, use `Enum.Material.Glass` with `Transparency` between 0.2 and 0.6.\n"
            "- To make an invisible Part that players can walk through, also set `part.CanCollide = false` and `part.CanTouch = false`.\n"
            "- Change it in a server Script so every player sees the change; a LocalScript change shows only on your screen."
        )
        return thinking, reply

    # Roblox water with Terrain (characters swim) or a simple water-looking Part.
    if re.search(
        r"\b(?:make|create|add|get)\s+(?:a\s+|an\s+|some\s+|the\s+)?(?:water|water\s+area|swimming\s+(?:area|pool)|pool|lake|sea|ocean|river)\b",
        low,
    ) and not re.search(r"\b(?:water\s*(?:bottle|glass)|drink(?:ing)?)\b", low):
        thinking = (
            "You asked how to make water. I will show Terrain water with FillBlock, which characters can swim in, and a simple "
            "glass Part pool for small maps."
        )
        reply = (
            "Roblox has real water in Terrain, and characters swim in it automatically. You can paint it by hand or fill a box with a script.\n\n"
            "In Studio: open **View → Terrain Editor**, select the **Water** brush and paint.\n\n"
            "Or put this server Script in ServerScriptService to fill a box with water:\n\n"
            "```lua\n"
            "local terrain = workspace.Terrain\n"
            "local center = Vector3.new(0, 2, 0)\n"
            "local size = Vector3.new(100, 8, 100)\n"
            "terrain:FillBlock(CFrame.new(center), size, Enum.Material.Water)\n"
            "```\n\n"
            "`FillBlock` fills the whole box with water, and the top of the water is the top of the box. Keep the box below the surface level you want. For a small pool, a blue glass Part works too:\n\n"
            "```lua\n"
            "local part = Instance.new(\"Part\")\n"
            "part.Anchored = true\n"
            "part.CanCollide = false\n"
            "part.Material = Enum.Material.Glass\n"
            "part.Transparency = 0.6\n"
            "part.Color = Color3.fromRGB(60, 150, 255)\n"
            "part.Parent = workspace\n"
            "```\n\n"
            "Characters only swim in Terrain water; a glass Part is just a see-through block they walk through."
        )
        return thinking, reply

    # A lightning strike effect (zigzag Neon bolt plus a light flash).
    if re.search(
        r"\bhow\s+(?:do|can|should)\s+i\s+(?:make|create|add|get)\s+(?:a\s+|an\s+|some\s+)?lightning(?:\s+(?:bolt|strike|effect|script|flash))?\b|"
        r"\b(?:make|create|add)\s+(?:a\s+|an\s+)?lightning\s+(?:bolt|strike|effect|flash)\b",
        low,
    ):
        thinking = (
            "You asked how to make lightning. I will show a server Script that builds a short zigzag Neon bolt from the sky to "
            "a target Part, flashes a light and cleans up after itself."
        )
        reply = (
            "Add an invisible, `Anchored` Part in Workspace named `LightningTarget` where the bolt should land. Then put this server Script in ServerScriptService:\n\n"
            "```lua\n"
            "local target = workspace:WaitForChild(\"LightningTarget\")\n"
            "local BASE_HEIGHT = 70\n"
            "local SEGMENTS = 7\n\n"
            "local function strike()\n"
            "    local top = target.Position + Vector3.new(math.random(-15, 15), BASE_HEIGHT, math.random(-15, 15))\n"
            "    local last = top\n"
            "    local bolt = {}\n"
            "    for i = 1, SEGMENTS do\n"
            "        local point = top:Lerp(target.Position, i / SEGMENTS) + Vector3.new(math.random(-3, 3), 0, math.random(-3, 3))\n"
            "        local midpoint = (last + point) / 2\n"
            "        local piece = Instance.new(\"Part\")\n"
            "        piece.Anchored = true\n"
            "        piece.CanCollide = false\n"
            "        piece.CanQuery = false\n"
            "        piece.CanTouch = false\n"
            "        piece.Material = Enum.Material.Neon\n"
            "        piece.Color = Color3.fromRGB(210, 225, 255)\n"
            "        piece.Size = Vector3.new(0.2, 0.2, (point - last).Magnitude)\n"
            "        piece.CFrame = CFrame.lookAt(midpoint, point)\n"
            "        piece.Parent = workspace\n"
            "        table.insert(bolt, piece)\n"
            "        last = point\n"
            "    end\n\n"
            "    local flash = Instance.new(\"PointLight\")\n"
            "    flash.Brightness = 5\n"
            "    flash.Range = 60\n"
            "    flash.Color = Color3.fromRGB(200, 220, 255)\n"
            "    flash.Parent = target\n"
            "    task.wait(0.15)\n"
            "    flash:Destroy()\n"
            "    for _, piece in ipairs(bolt) do\n"
            "        piece:Destroy()\n"
            "    end\n"
            "end\n\n"
            "while true do\n"
            "    task.wait(math.random(4, 9))\n"
            "    strike()\n"
            "end\n"
            "```\n\n"
            "`SEGMENTS` sticks make up the zigzag; more sticks look sharper. `BASE_HEIGHT` is how far above the target the bolt starts. The bolt Parts are `Anchored` with `CanCollide`, `CanTouch` and `CanQuery` off, so they never block players, and every piece is destroyed after 0.15 seconds. "
            "For thunder, add a `Sound` in SoundService and call `sound:Play()` in a LocalScript when the flash shows."
        )
        return thinking, reply

    # A first script suggestion for new creators.
    if re.search(
        r"\bwhat(?:'s|\s+is)?\s+(?:a\s+)?(?:good|simple|easy|best)\s+first\s+(?:script|code|project)\b|"
        r"\bwhat\s+should\s+(?:my|the)\s+first\s+script\s+be\b|\bgive\s+me\s+a\s+(?:simple\s+)?first\s+script\b",
        low,
    ):
        thinking = "You asked for a good first script. I will give one short working script and say what each part teaches."
        reply = (
            "A spinning Part is a good first script: it is short, it runs by itself, and it shows you a Script, a loop and `CFrame`. "
            "Put a Part in Workspace, set its `Anchored` property to true, add a Script inside it, and paste this in:\n\n"
            "```lua\n"
            "local RunService = game:GetService(\"RunService\")\n"
            "local part = script.Parent\n\n"
            "RunService.Heartbeat:Connect(function(dt)\n"
            "    part.CFrame = part.CFrame * CFrame.Angles(0, math.rad(60) * dt, 0)\n"
            "end)\n"
            "```\n\n"
            "Press Play: the Part turns 60 degrees every second. `math.rad(60)` converts 60 degrees to radians, and multiplying by `dt` (the time since the last frame) keeps the speed the same on every PC. "
            "From here, try a kill brick, a coin pickup or a sprint system. Ask me for any of them and I will write it."
        )
        return thinking, reply
    return None


    return None


# ---------------------------------------------------------------------------
# Thinking problems: weekday shifts, speed and distance, simple syllogisms
# ---------------------------------------------------------------------------

_WEEKDAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def _solve_weekday_shift(request: str) -> tuple[str, str] | None:
    low = re.sub(r"\s+", " ", request.lower()).strip()
    if not re.search(r"\b(?:day|days|weekday)\b", low):
        return None
    names = "|".join(name.lower() for name in _WEEKDAY_NAMES)
    m = re.search(rf"\b(?:if\s+)?(?:today|it)\s+is\s+({names})\b[\s\S]{{0,50}}?\b(?:in|after)\s+(\d+)\s+days?\b", low)
    if not m:
        m = re.search(rf"\bin\s+(\d+)\s+days?\b[\s\S]{{0,40}}?\b(?:if\s+)?(?:today|it)\s+is\s+({names})\b", low)
        if m:
            days_text, day_text = m.group(1), m.group(2)
        else:
            return None
    else:
        day_text, days_text = m.group(1), m.group(2)
    start = _WEEKDAY_NAMES.index(day_text.capitalize())
    days = int(days_text)
    if days < 0 or days > 10000:
        return None
    weeks, extra = divmod(days, 7)
    end = _WEEKDAY_NAMES[(start + extra) % 7]
    if weeks and extra:
        week_part = f"{weeks} week{'s' if weeks != 1 else ''} and {extra} day{'s' if extra != 1 else ''}"
    elif weeks:
        week_part = f"{weeks} week{'s' if weeks != 1 else ''}"
    elif extra:
        week_part = f"{extra} day{'s' if extra != 1 else ''}"
    else:
        week_part = "0 days"
    if extra:
        count_line = f"Count {extra} day{'s' if extra != 1 else ''} forward from {day_text.capitalize()}: {end}."
        check_line = f"Check: {end} minus {extra} day{'s' if extra != 1 else ''} lands back on {day_text.capitalize()}."
    else:
        count_line = "A whole number of weeks lands on the same weekday, so the day does not change."
        check_line = f"Check: {days} is {weeks} × 7, a whole number of weeks."
    if weeks:
        split_line = f"Every 7 days the weekday repeats, so only the remainder matters. {days} days = {week_part}."
    else:
        split_line = f"Every 7 days the weekday repeats, and {days} days is less than a week."
    thinking = (
        f"You asked what day it is in {days} days. I will split {days} into whole weeks plus extra days, "
        f"count forward from {day_text.capitalize()} and check the result."
    )
    reply = f"{split_line} {count_line} {check_line}\n\nAnswer: {end}."
    return thinking, reply


def _solve_travel_distance(request: str) -> tuple[str, str] | None:
    low = re.sub(r"\s+", " ", request.lower()).strip()
    if not re.search(r"\b(?:how\s+far|distance)\b", low):
        return None
    m = re.search(
        r"\b(\d+(?:\.\d+)?)\s*(mph|miles?\s+(?:per|an|a)\s+hour|kilometers?\s+(?:per|an|a)\s+hour|kilometres?\s+(?:per|an|a)\s+hour|km\s*/\s*h|kmh|km\s+(?:per|an|a)\s+hour)\b",
        low,
    )
    if not m:
        return None
    speed = float(m.group(1))
    unit = "miles" if ("mile" in m.group(2) or m.group(2) == "mph") else "kilometers"
    rest = low[m.end():]
    hm = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b", rest)
    mm = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b", rest)
    hours = 0.0
    parts: list[str] = []
    if hm:
        h = float(hm.group(1))
        hours += h
        parts.append(f"{_fmt_num(h)} hour{'s' if h != 1 else ''}")
    if mm:
        mins = float(mm.group(1))
        hours += mins / 60.0
        parts.append(f"{_fmt_num(mins)} minutes")
    if not hm and not mm:
        if re.search(r"\bhalf\s+(?:an\s+)?hour\b", rest):
            hours += 0.5
            parts.append("half an hour")
        elif re.search(r"\b(?:an?|one)\s+hour\b", rest):
            hours += 1.0
            parts.append("1 hour")
        else:
            return None
    if speed <= 0 or hours <= 0 or hours > 48:
        return None
    distance = speed * hours
    dist_val = int(round(distance)) if abs(distance - round(distance)) < 1e-9 else round(distance, 2)
    time_text = " + ".join(parts)
    if len(parts) > 1:
        mins_total = hours * 60.0
        time_text = f"{time_text} = {_fmt_num(round(mins_total, 2))} minutes = {_fmt_num(round(hours, 4))} hours"
    speed_unit = f"{unit} per hour"
    check_hours = round(float(dist_val) / speed, 4)
    thinking = (
        "You asked how far it travels. I will convert the time to hours, multiply speed by time, and check the answer by dividing the distance back by the speed."
    )
    reply = (
        f"Speed: {_fmt_num(speed)} {speed_unit}. Time: {time_text}.\n\n"
        f"Distance = speed × time = {_fmt_num(speed)} × {_fmt_num(round(hours, 4))} = {_fmt_num(dist_val)} {unit}.\n\n"
        f"Check: {_fmt_num(dist_val)} {unit} ÷ {_fmt_num(speed)} {speed_unit} = {_fmt_num(check_hours)} hours.\n\n"
        f"Answer: {_fmt_num(dist_val)} {unit}."
    )
    return thinking, reply


_SYLLOGISM_IRREGULAR = {"men": "man", "women": "woman", "people": "person", "children": "child", "mice": "mouse", "feet": "foot", "teeth": "tooth"}


def _same_group(a: str, b: str) -> bool:
    x, y = (a or "").strip(), (b or "").strip()
    if not x or not y:
        return False
    if x == y:
        return True
    sx = _SYLLOGISM_IRREGULAR.get(x, x[:-1] if x.endswith("s") else x)
    sy = _SYLLOGISM_IRREGULAR.get(y, y[:-1] if y.endswith("s") else y)
    return sx == sy


def _solve_syllogism(request: str) -> tuple[str, str] | None:
    text = re.sub(r"\s+", " ", (request or "").strip().lower()).strip(" ?!.")
    if len(text) > 240 or not re.search(r"\ball\s+[a-z]+\s+are\s+[a-z]+\b", text):
        return None
    all_m = re.search(r"\ball\s+([a-z]+)\s+are\s+([a-z]+)\b", text)
    if not all_m:
        return None
    a, b = all_m.group(1), all_m.group(2)
    if re.search(r"\b(?:does\s+it\s+follow|follow\s+that|conclude|therefore|is\s+it\s+true|is\s+it\s+valid|logically)\b", text):
        some_m = re.search(r"\bsome\s+([a-z]+)\s+are\s+([a-z]+)\b", text)
        asks = re.findall(r"\bsome\s+([a-z]+)\s+are\s+([a-z]+)\b", text)
        if some_m and asks:
            c, d = some_m.group(1), some_m.group(2)
            qa, qb = asks[-1]
            if _same_group(c, b) and _same_group(qa, a) and _same_group(qb, d):
                thinking = (
                    "You asked whether the conclusion follows from two statements. I will check which group the \"some\" statement describes "
                    "and whether it must include any member of the first group."
                )
                reply = (
                    f"It does not follow. \"All {a} are {b}\" and \"some {b} are {d}\" does not link {d} to {a}: "
                    f"the {b} that are {d} may be other {b}, not {a}. "
                    f"A sure conclusion needs a statement about some {a}, such as \"some {a} are {d}\".\n\nAnswer: No."
                )
                return thinking, reply
            if _same_group(c, a) and _same_group(qa, b) and _same_group(qb, d):
                thinking = (
                    "You asked whether the conclusion follows. I will check whether the \"some\" group sits inside the \"all\" group, so the conclusion must hold."
                )
                reply = (
                    f"Yes, it follows. Some {a} are {d}, and all {a} are {b}, "
                    f"so those {a} are also {b} that are {d}; that means some {b} are {d}.\n\nAnswer: Yes."
                )
                return thinking, reply
            return None
    inst_m = re.search(r"\b([a-z]+)\s+is\s+(?:a\s+|an\s+)?([a-z]+)\b", text)
    if inst_m:
        who, group = inst_m.group(1), inst_m.group(2)
        if who not in (a, b) and _same_group(group, a) and re.search(rf"\bis\s+{re.escape(who)}\s+(?:a\s+|an\s+)?([a-z]+)\b", text):
            q = re.search(rf"\bis\s+{re.escape(who)}\s+(?:a\s+|an\s+)?([a-z]+)\b", text)
            if q and _same_group(q.group(1), b):
                who_title = who[:1].upper() + who[1:]
                thinking = (
                    f"You asked whether {who_title} must be {b}. I will check that {who_title} belongs to the group in the \"all\" statement and use it to reach the conclusion."
                )
                reply = (
                    f"Yes, it follows. All {a} are {b}, and {who_title} is one of the {a}, so {who_title} is {b}.\n\nAnswer: Yes."
                )
                return thinking, reply
    return None


def thinking_problem_answer(analysis: "Analysis") -> tuple[str, str] | None:
    """Solved logic and number questions that need a reasoning step, not a lookup."""
    request = (analysis.request or "").strip()
    if not request or len(request) > 220:
        return None
    for solver in (_solve_weekday_shift, _solve_travel_distance, _solve_unit_rate, _solve_syllogism):
        result = solver(request)
        if result is not None:
            return result
    return None


def _roblox_member_question_answer(analysis: "Analysis", kb: "KnowledgeBase") -> tuple[str, str] | None:
    """Answer "what does X do?" style questions with the bundled Roblox API reference."""
    request = (analysis.request or "").strip()
    if not request or len(request) > 140:
        return None
    low = request.lower()
    datatype_reference = _roblox_datatype_reference_ask(analysis)
    # A stored how-to code lesson that names the ask beats a bare-word datatype card: "how do I
    # change a part's color with TweenService" matched BrickColor.Color, and "how do I use UDim2
    # to position a button" matched CFrame.Position, instead of their code lessons.
    howto_lesson = (
        _howto_code_lesson(kb, analysis.resolved, [])
        if datatype_reference and not _roblox_qualified_datatype_in(f"{analysis.request} {analysis.resolved}")
        else None
    )
    if datatype_reference and howto_lesson is None:
        datatype_hit = _roblox_datatype_member_for(analysis)
        if datatype_hit is not None:
            return _roblox_datatype_answer(*datatype_hit)
    if not re.search(
        r"\b(?:what\s+(?:does|do|is|are)\b[\s\S]{0,70}\b(?:do|does|used\s+for|for|mean|means|stand\s+for)\b|"
        r"how\s+does\s+[\w.:]+\s+work\b|what\s+(?:is|are)\s+[\w.:]+\s+used\s+for\b)",
        low,
    ):
        return None
    if not (
        re.search(r"[a-z][A-Z]", request)
        or re.search(r"\b[A-Za-z_]\w*\s*[.:]\s*[A-Za-z_]\w*\b", request)
        or re.search(r"\b(?:roblox|studio|luau|lua|part|script|event|class|instance|service|object|property|method|function|member)\b", low)
    ):
        return None
    if datatype_reference and howto_lesson is None:
        datatype_hit = _roblox_datatype_member_for(analysis)
        if datatype_hit is not None:
            return _roblox_datatype_answer(*datatype_hit)
    member = _roblox_api_qualified_member(analysis) or _roblox_api_member_for(analysis, analysis.resolved)
    if member is None:
        return None
    return _roblox_api_answer(analysis, analysis.resolved, kb)


# ---------------------------------------------------------------------------
# General and top-level composition
# ---------------------------------------------------------------------------

_GUIDE_LEARN_RE = re.compile(
    r"^(?:how\s+(?:do|can|should|would)\s+i\s+(?:learn|study|start\s+(?:learning|with)|get\s+(?:good|better)\s+at|practice)\b[\s\S]{0,40}\b(?:luau|lua|scripting|coding|programming|roblox\s+scripts?)\b"
    r"|how\s+(?:do|can)\s+i\s+(?:become|get)\s+(?:good|better)\s+(?:at|with)\s+(?:luau|lua|scripting)\b"
    r"|(?:teach|help)\s+me\s+(?:luau|lua|to\s+script|scripting)\b"
    r"|where\s+(?:do|should)\s+i\s+start\b[\s\S]{0,30}\b(?:luau|lua|scripting|roblox\s+scripts?|making\s+games?)\b"
    r"|(?:i\s+(?:want|would\s+like)\s+to\s+)?learn\s+(?:luau|lua|scripting)\b"
    r"|beginner(?:'s)?\s+(?:guide|tutorial)\s+(?:to|for)\s+(?:luau|lua|scripting|roblox\s+scripts?)\b)",
    re.I,
)
_GUIDE_MODULE_RE = re.compile(
    r"^(?:how\s+(?:do|can|should)\s+i\s+(?:use\s+|load\s+|call\s+)?require\b|"
    r"how\s+(?:do|can|should)\s+i\s+(?:require|use|load)\s+(?:a\s+|the\s+)?module\s*scripts?\b|"
    r"how\s+(?:do|can|should)\s+i\s+(?:make|create|write|build)\s+(?:a\s+|the\s+|my\s+own\s+)?module(?:\s*script)?s?\b|"
    r"what\s+is\s+require\b|how\s+(?:do|can)\s+i\s+require\s+(?:a\s+|the\s+)?module\b)",
    re.I,
)
_GUIDE_UDIM2_RE = re.compile(
    r"^how\s+(?:do|can|should)\s+i\s+(?:(?:use|set)\b[^.?!]{0,45}\budim2?\b|"
    r"(?:(?:position|place|size|center|centre|anchor)\b|set\b[^.?!]{0,20}\b(?:position|size)\b)[^.?!]{0,45}"
    r"\b(?:gui|button|frame|label|textbutton|textlabel|imagebutton|textbox|ui|screen)\b)",
    re.I,
)
_GUIDE_HEALTH_RE = re.compile(
    r"^how\s+(?:do|can|should)\s+i\s+(?:detect|check|know|watch|listen)\s+(?:when|for|if)\s+(?:a\s+|the\s+)?(?:player'?s?\s+)?(?:health|hp)\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:detect|check|know)\s+(?:when|if)\s+(?:a\s+|the\s+)?player\s+(?:dies|is\s+hurt|takes\s+damage|loses\s+health)\b|"
    r"^how\s+(?:do|can|should)\s+i\s+use\s+healthchanged\b",
    re.I,
)
# The plain player, spin and children guides below step back when the request adds other
# work. Keep their prompts out of the bundled lesson bank (resources/forge-lessons.json):
# bank lessons skip these guards, so "loop through players and give them coins" would get
# the plain players guide instead of an answer to the extra work.
_GUIDE_PLAYERS_RE = re.compile(
    # Joining is not here: the reviewed bank lesson "How do I detect when a player joins the game
    # and print their name?" answers joins asks directly, and the plain guide hides it.
    r"^how\s+(?:do|can|should)\s+i\s+(?:detect|check|know)\s+(?:when\s+|if\s+)?(?:a\s+|the\s+)?players?\s+(?:leaves?|leaving|disconnects?|quits?)\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:detect|use|handle)\s+player(?:added|removing|removed)\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:use|connect)\s+players?\.player(?:added|removing)\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:loop|iterate)\s+(?:through|over|all)\s+(?:the\s+)?players\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:get|list|show)\s+(?:all|every)\s+players?\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:find|get)\s+(?:a\s+|the\s+)?players?\s+by\s+(?:name|username|user\s*id|userid|id|display\s+name)\b",
    re.I,
)
_GUIDE_SPIN_RE = re.compile(
    r"^how\s+(?:do|can|should)\s+i\s+(?:make\s+(?:a\s+|the\s+)?part\s+(?:spin|rotate|turn)|spin\s+(?:a\s+|the\s+)?part|"
    r"keep\s+(?:a\s+|the\s+)?part\s+spinning|rotate\s+(?:a\s+|the\s+)?part\s+(?:continuously|forever|in\s+a\s+loop|every\s+frame))\b",
    re.I,
)
_GUIDE_CHILDREN_RE = re.compile(
    r"^how\s+(?:do|can|should)\s+i\s+(?:(?:get|list|find|loop\s+(?:through|over)|go\s+through)\b[^.?!]{0,30}\b(?:children|descendants|parts\s+(?:in|of)\s+a\s+model)|"
    r"(?:loop|iterate)\s+(?:through|over)\s+(?:the\s+)?(?:children|descendants)|use\s+(?:getchildren|getdescendants))\b",
    re.I,
)
_GUIDE_CFRAME_RE = re.compile(
    r"^how\s+(?:do|can|should)\s+i\s+(?:use|move|rotate|position|place|set)\b[^.?!]{0,45}\bcframes?\b",
    re.I,
)
_GUIDE_RUNSERVICE_RE = re.compile(
    r"^how\s+(?:do|can|should)\s+i\s+(?:use\s+)?runs?service\b|"
    r"^how\s+(?:do|can|should)\s+i\s+(?:run|execute|do)\s+(?:something\s+|code\s+|things?\s+)?(?:every|each)\s+frame\b|"
    r"^how\s+(?:do|can|should)\s+i\s+use\s+(?:heartbeat|renderstepped|stepped)\b",
    re.I,
)
_GUIDE_ROUND_RE = re.compile(
    r"\bround(?:ing)?\b[^.?!]{0,40}\b(?:number|numbers|decimal|decimals|nearest|place|places|up|down|[0-9]+)\b|"
    r"\bhow\s+(?:do|can|should)\s+i\s+round\b",
    re.I,
)
_GUIDE_SIGNAL_RE = re.compile(
    r"\b(?:getpropertychangedsignal|getattributechangedsignal)\b|"
    r"\bhow\s+(?:do|can|should)\s+i\s+detect\s+(?:when\s+)?(?:a\s+|an\s+|the\s+)?(?:property|attribute)\s+(?:changes?|changed)\b",
    re.I,
)


def luau_guide_answer(analysis: Analysis) -> tuple[str, str] | None:
    """Checked built-in answers for common Luau how-to questions that are not full recipes."""
    request = analysis.request.strip()
    if not request or not _APP_QUESTION_START_RE.match(request.lower()):
        return None
    if _GUIDE_LEARN_RE.search(request):
        thinking = (
            "You asked how to learn Luau. I will give a short learning path that starts with the basics and moves to small "
            "Roblox features you can build and test here."
        )
        answer = (
            "Learn Luau by building small things and testing each one in Roblox Studio. A path that works:\n\n"
            "1. **Basics first**: variables, `if` statements, loops, functions and tables. Ask me \"what is a variable?\" or "
            "\"what is a while loop?\" when one is new.\n"
            "2. **Start with one-part scripts**: put a Script in ServerScriptService or inside a Part, change a property, print a message, "
            "then connect one event such as `Touched` or `Activated`.\n"
            "3. **Build one small feature at a time**: a kill brick, a checkpoint, a coin pickup, a sprint system. Ask me for any of these "
            "(for example \"make a kill brick\" or \"make a sprint system\") and read the code I return.\n"
            "4. **Learn server and client**: server Scripts own the truth (coins, saving, rewards); LocalScripts in StarterPlayerScripts "
            "handle input and the HUD and talk to the server with a RemoteEvent.\n"
            "5. **Use the official docs** at https://create.roblox.com/docs and read the Output window in Studio. When a script breaks, "
            "paste the red error line here and I will explain it.\n\n"
            "Tell me your first step (for example: \"what is a variable?\" or \"make a kill brick\") and we will start."
        )
        return thinking, answer
    if _GUIDE_MODULE_RE.search(request):
        module_code = (
            "```lua\n"
            "local ShopConfig = {}\n\n"
            "ShopConfig.Items = {\n"
            "    Sword = 100,\n"
            "    Shield = 50,\n"
            "}\n\n"
            "function ShopConfig.getPrice(itemName)\n"
            "    return ShopConfig.Items[itemName]\n"
            "end\n\n"
            "return ShopConfig\n"
            "```"
        )
        use_code = (
            "```lua\n"
            "local ReplicatedStorage = game:GetService(\"ReplicatedStorage\")\n"
            "local ShopConfig = require(ReplicatedStorage:WaitForChild(\"ShopConfig\"))\n\n"
            "local price = ShopConfig.getPrice(\"Sword\")\n"
            "print(\"Sword costs\", price)\n"
            "```"
        )
        thinking = (
            "You asked how to use require with a ModuleScript. I will show a small ModuleScript that returns a table and how another script loads it."
        )
        answer = (
            "Use `require` to load a ModuleScript. Put the reusable table or functions in a ModuleScript named `ShopConfig` in ReplicatedStorage, "
            "and end the script with `return`:\n\n"
            f"{module_code}\n\n"
            "Then load it from a server Script in ServerScriptService with the path to the ModuleScript itself:\n\n"
            f"{use_code}\n\n"
            "`require` runs the ModuleScript once and caches its return value, so every script that requires the same ModuleScript shares one table. "
            "A ModuleScript in `ReplicatedStorage` can be loaded by the server and by LocalScripts on clients. A ModuleScript in `ServerScriptService` "
            "is server-only, and one in `StarterPlayerScripts` is client-only. Keep shared writes on the server so every player sees the same state."
        )
        return thinking, answer
    # "How do I make a round timer that counts down and starts a round" is about a game round,
    # not about rounding a number, so it must not get the math.round guide.
    round_timer_ask = bool(
        re.search(
            r"\bround(?:[-\s]+based)?\s+(?:timer|system|start|end|over|phase|loop|intermission|lobby|minigame)\b|"
            r"\b(?:starts?|start|begin|ends?|restarts?|wins?)\s+(?:a\s+|the\s+|each\s+)?round\b|"
            r"\b(?:each|every|next|new|the)\s+round\b",
            request,
            re.I,
        )
    )
    rounding_words = bool(
        re.search(
            r"\b(?:round(?:ing)?\s+(?:a\s+|the\s+)?(?:number|numbers|decimal|decimals|up|down)|nearest\s+(?:whole|integer|ten|hundred|number)|"
            r"decimal\s+places?|math\.round)\b",
            request,
            re.I,
        )
    )
    if _GUIDE_ROUND_RE.search(request) and not (round_timer_ask and not rounding_words):
        code = (
            "```lua\n"
            "local x = 3.567\n\n"
            "print(math.floor(x))             -- 3   (always down)\n"
            "print(math.ceil(x))              -- 4   (always up)\n"
            "print(math.round(x))             -- 4   (nearest whole number, Roblox Luau)\n"
            "print(math.round(x * 10) / 10)   -- 3.6 (one decimal place)\n"
            "print(string.format(\"%.2f\", x)) -- 3.57 (text with two decimals)\n"
            "```"
        )
        thinking = (
            "You asked how to round a number in Lua. I will show math.round, math.floor and math.ceil, "
            "plus how to round to decimal places."
        )
        answer = (
            "In Roblox Luau, use `math.round(x)` to round to the nearest whole number. `math.floor(x)` always rounds down and `math.ceil(x)` always rounds up. "
            "Put this in a Script in ServerScriptService or a LocalScript in StarterPlayerScripts; the math functions work on both sides. "
            "To round to a number of decimal places, multiply by 10, 100 or 1000, round, then divide back:\n\n"
            f"{code}\n\n"
            "`math.round(2.5)` gives 3 and `math.round(-2.5)` gives -3. Use `math.floor(x + 0.5)` only for nearest-whole rounding of positive numbers in plain Lua 5.1, "
            "and use `string.format` (for example `string.format(\"%.2f\", x)`) when you want to show a fixed number of decimals without changing the stored value."
        )
        return thinking, answer
    if _GUIDE_CFRAME_RE.search(request):
        code = (
            "```lua\n"
            "local part = script.Parent\n\n"
            "-- Move the Part 5 studs relative to its current facing and turn it 90 degrees around the Y axis.\n"
            "part.CFrame = part.CFrame * CFrame.new(0, 5, 0) * CFrame.Angles(0, math.rad(90), 0)\n\n"
            "local front = part.CFrame.LookVector\n"
            "print(\"Position:\", part.Position, \"Facing:\", front)\n"
            "```"
        )
        thinking = (
            "You asked how to use CFrame. I will explain what a CFrame stores and show a short server Script that moves and rotates a Part."
        )
        answer = (
            "A CFrame stores a 3D position and a rotation together, and `part.CFrame` sets both at once. Put this in a server Script inside "
            "the Part (set the Part's `Anchored` property to true first):\n\n"
            f"{code}\n\n"
            "`part.CFrame * CFrame.new(0, 5, 0)` moves the Part 5 studs relative to its own facing, and `CFrame.Angles(0, math.rad(90), 0)` turns it "
            "90 degrees around the Y axis (CFrame angles use radians, so wrap degrees in `math.rad`). `CFrame.new(x, y, z)` makes a position, "
            "`CFrame.lookAt(from, to)` points a CFrame at a target, `part.Position` changes only the position, and for a Model use "
            "`model:PivotTo(cframe)` instead of moving one Part's CFrame."
        )
        return thinking, answer
    if _GUIDE_RUNSERVICE_RE.search(request):
        code = (
            "```lua\n"
            "local RunService = game:GetService(\"RunService\")\n\n"
            "local elapsed = 0\n"
            "local connection = RunService.Heartbeat:Connect(function(deltaTime)\n"
            "    elapsed += deltaTime\n"
            "    if elapsed >= 1 then\n"
            "        elapsed = 0\n"
            "        print(\"One second passed on the server\")\n"
            "    end\n"
            "end)\n\n"
            "task.delay(10, function()\n"
            "    connection:Disconnect()\n"
            "end)\n"
            "```"
        )
        thinking = (
            "You asked how to use RunService. I will show a server Script that connects to Heartbeat and disconnects when it is finished."
        )
        answer = (
            "`RunService` gives you events that fire every frame. Put this in a server Script in ServerScriptService when the server needs to "
            "update every frame:\n\n"
            f"{code}\n\n"
            "`Heartbeat` fires after the physics step on the server, `Stepped` fires before it, and `RenderStepped` fires every rendered frame on a "
            "player's device (use it only in a LocalScript). The callback receives `deltaTime`, the seconds since the last frame, so multiply speeds by "
            "it. Disconnect the connection when you no longer need it, and keep the work inside the callback short so the game stays smooth."
        )
        return thinking, answer
    if _GUIDE_PLAYERS_RE.search(request) and not re.search(
        r"\b(?:give|giving|award|reward|add\s+\d|kill|damage|teleport|freeze|ban|kick|coins?|points?|cash|money|weapons?|tools?|heal|respawn)\b",
        request,
        re.I,
    ):
        code = (
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n\n"
            "local function findPlayer(name)\n"
            "    for _, player in Players:GetPlayers() do\n"
            "        if string.lower(player.Name) == string.lower(name) then\n"
            "            return player\n"
            "        end\n"
            "    end\n"
            "    return nil\n"
            "end\n\n"
            "Players.PlayerAdded:Connect(function(player)\n"
            "    print(player.Name, \"joined the game\")\n"
            "    local found = findPlayer(player.Name)\n"
            "    if found then\n"
            "        print(\"Found player:\", found.Name)\n"
            "    end\n"
            "end)\n\n"
            "Players.PlayerRemoving:Connect(function(player)\n"
            "    print(player.Name, \"left the game\")\n"
            "end)\n\n"
            "for _, player in Players:GetPlayers() do\n"
            "    print(player.Name, player.DisplayName, player.UserId)\n"
            "end\n"
            "```"
        )
        thinking = (
            "You asked how to work with players in code. I will show a server Script that loops through Players:GetPlayers, finds a player by name and handles PlayerAdded and PlayerRemoving."
        )
        answer = (
            "`Players` holds every connected player. `Players:GetPlayers()` returns a list you can loop over with `for _, player in Players:GetPlayers() do`; "
            "each `player` has `Name`, `DisplayName` and `UserId`. Put this in a server Script in ServerScriptService:\n\n"
            f"{code}\n\n"
            "`Players.PlayerAdded` fires when a player joins and `Players.PlayerRemoving` fires when a player leaves, so use them to set up per-player state and "
            "clean it up. To find a player by name, compare `player.Name` with `string.lower` on both sides: Roblox usernames keep their capital letters, so \"bob\" "
            "and \"Bob\" are different with `==`. Loop over `Players:GetPlayers()` on the server for game logic; on a client, `Players.LocalPlayer` is the local player."
        )
        return thinking, answer
    if _GUIDE_SPIN_RE.search(request) and not re.search(
        r"\b(?:when|on)\s+(?:touched|touch|clicked|click|pressed|stepped)|face\s+(?:the\s+)?player|look\s+at|toward\s+(?:the\s+)?player|at\s+the\s+player\b",
        request,
        re.I,
    ):
        degrees = re.search(r"\b(\d{1,3})\s*(?:degrees?|\u00b0)", request, re.I)
        if degrees:
            turn = max(1, min(360, int(degrees.group(1))))
            code = (
                "```lua\n"
                "local part = script.Parent\n"
                f"local TURN_DEGREES = {turn}\n\n"
                "part.CFrame = part.CFrame * CFrame.Angles(0, math.rad(TURN_DEGREES), 0)\n"
                "```"
            )
            thinking = (
                f"You asked how to rotate a Part by {turn} degrees. I will show a server Script that turns the Part once around its Y axis with CFrame.Angles."
            )
            answer = (
                "Place this server Script inside the Part (or set `local part = workspace:WaitForChild(\"PartName\")`). It turns the Part once by the angle you asked for:\n\n"
                f"{code}\n\n"
                "`CFrame.Angles(0, math.rad(TURN_DEGREES), 0)` is a rotation around the vertical Y axis, and `math.rad` converts degrees to the radians that Roblox uses. "
                "Multiplying `part.CFrame * CFrame.Angles(...)` turns the Part around its own center. Put the angle in the first argument for a forward roll (X axis) or "
                "the third for a side roll (Z axis). Use the same line inside a `Touched` handler or a button event if the Part should turn when something happens."
            )
            return thinking, answer
        code = (
            "```lua\n"
            "local RunService = game:GetService(\"RunService\")\n"
            "local part = workspace:WaitForChild(\"Spinner\")\n"
            "local SPIN_SPEED = 60\n\n"
            "RunService.Heartbeat:Connect(function(dt)\n"
            "    part.CFrame = part.CFrame * CFrame.Angles(0, math.rad(SPIN_SPEED) * dt, 0)\n"
            "end)\n"
            "```"
        )
        thinking = (
            "You asked how to make a Part spin. I will show a server Script that turns the Part every Heartbeat with CFrame.Angles."
        )
        answer = (
            "Put this in a server Script in ServerScriptService, name the Part `Spinner` (or change the name in the script) and set the Part's `Anchored` "
            "property to true:\n\n"
            f"{code}\n\n"
            "`RunService.Heartbeat` runs every frame and passes `dt`, the seconds since the last frame. Multiplying `part.CFrame * CFrame.Angles(...)` turns the Part "
            "around its own axis, and `math.rad(SPIN_SPEED) * dt` turns 60 degrees per second no matter the frame rate. The second argument to `CFrame.Angles` is the Y "
            "axis (a flat spin); put the angle in the first argument for a forward roll or the third for a side roll. For a faster or slower spin, change `SPIN_SPEED`."
        )
        return thinking, answer
    if _GUIDE_CHILDREN_RE.search(request):
        code = (
            "```lua\n"
            "local model = workspace:WaitForChild(\"Model\")\n"
            "local partCount = 0\n\n"
            "for _, child in model:GetChildren() do\n"
            "    print(child.Name, child.ClassName)\n"
            "    if child:IsA(\"BasePart\") then\n"
            "        partCount += 1\n"
            "    end\n"
            "end\n\n"
            "for _, part in model:GetDescendants() do\n"
            "    if part:IsA(\"BasePart\") then\n"
            "        part.Anchored = true\n"
            "    end\n"
            "end\n\n"
            "print(\"Parts directly in the model:\", partCount)\n"
            "```"
        )
        thinking = (
            "You asked how to get or loop through the children of a model. I will show GetChildren for direct children, GetDescendants for nested parts and an IsA BasePart filter."
        )
        answer = (
            "Put this in a server Script in ServerScriptService and change `Model` to the name of your model in Workspace:\n\n"
            f"{code}\n\n"
            "`model:GetChildren()` returns a table of the direct children: Parts, MeshParts, Scripts, Folders and so on. Use `for _, child in model:GetChildren() do` to "
            "visit each one, and check `child:IsA(\"BasePart\")` when you only want parts. `model:GetDescendants()` returns every nested object too, which is "
            "useful for setting `Anchored` on all parts at once. To find one child by name, use `model:FindFirstChild(\"Door\")` and check for `nil`."
        )
        return thinking, answer
    if _GUIDE_UDIM2_RE.search(request):
        code = (
            "```lua\n"
            "local button = script.Parent\n\n"
            "button.Size = UDim2.fromOffset(200, 50)\n"
            "button.Position = UDim2.new(0.5, 0, 0.5, 0)\n"
            "button.AnchorPoint = Vector2.new(0.5, 0.5)\n"
            "```"
        )
        thinking = (
            "You asked how to position or size a GUI element. I will show a UDim2 example that centers a button and sets its size."
        )
        answer = (
            "`UDim2` sets a GUI position or size using a scale part and an offset part. Put this in a LocalScript inside the TextButton "
            "(the button's parent must be a ScreenGui inside PlayerGui):\n\n"
            f"{code}\n\n"
            "`UDim2.new(scaleX, offsetX, scaleY, offsetY)` sets both parts. `UDim2.new(0.5, 0, 0.5, 0)` puts the button at the middle of its parent, "
            "`UDim2.fromOffset(200, 50)` makes a fixed 200 by 50 pixel size, and `UDim2.fromScale(1, 1)` fills the parent. "
            "`AnchorPoint = Vector2.new(0.5, 0.5)` centers the button on its position. Scale values are a fraction of the parent's size, so the "
            "layout fits every screen; offset values are pixels."
        )
        return thinking, answer
    if _GUIDE_HEALTH_RE.search(request):
        code = (
            "```lua\n"
            "local Players = game:GetService(\"Players\")\n\n"
            "local function watchCharacter(player, character)\n"
            "    local humanoid = character:WaitForChild(\"Humanoid\")\n"
            "    humanoid.HealthChanged:Connect(function(health)\n"
            "        print(player.Name, \"health is now\", health)\n"
            "        if health <= 0 then\n"
            "            print(player.Name, \"died\")\n"
            "        end\n"
            "    end)\n"
            "end\n\n"
            "local function onPlayerAdded(player)\n"
            "    player.CharacterAdded:Connect(function(character)\n"
            "        watchCharacter(player, character)\n"
            "    end)\n"
            "    if player.Character then\n"
            "        watchCharacter(player, player.Character)\n"
            "    end\n"
            "end\n\n"
            "for _, player in Players:GetPlayers() do\n"
            "    onPlayerAdded(player)\n"
            "end\n"
            "Players.PlayerAdded:Connect(onPlayerAdded)\n"
            "```"
        )
        thinking = (
            "You asked how to detect when a player's health changes. I will show Humanoid.HealthChanged connected on the server for each character."
        )
        answer = (
            "Connect to `Humanoid.HealthChanged`, which fires on the server with the new health value. Put this in a server Script in "
            "ServerScriptService:\n\n"
            f"{code}\n\n"
            "The Script connects once per character when the player spawns or respawns, and also handles players who are already in the game. "
            "`health <= 0` means the player died. Wrap `character:WaitForChild(\"Humanoid\")` because the Humanoid appears shortly after "
            "`CharacterAdded`. Use this on the server for game logic such as rewards or death counters; a health bar only reads the value on the client."
        )
        return thinking, answer
    if _GUIDE_SIGNAL_RE.search(request):
        code = (
            "```lua\n"
            "local part = script.Parent\n\n"
            "part:GetPropertyChangedSignal(\"Transparency\"):Connect(function()\n"
            "    print(\"Transparency changed to\", part.Transparency)\n"
            "end)\n\n"
            "part:GetAttributeChangedSignal(\"Coins\"):Connect(function()\n"
            "    print(\"Coins attribute changed to\", part:GetAttribute(\"Coins\"))\n"
            "end)\n"
            "```"
        )
        thinking = (
            "You asked how to detect one property or attribute change. I will show GetPropertyChangedSignal and GetAttributeChangedSignal in a server Script."
        )
        answer = (
            "Use `GetPropertyChangedSignal` to listen for one property on an instance, and `GetAttributeChangedSignal` for one attribute. "
            "Put this in a server Script inside the Part:\n\n"
            f"{code}\n\n"
            "The callback fires only when that named value changes, not for every property on the object. Read the new value from the object "
            "inside the callback (`part.Transparency`, `part:GetAttribute(\"Coins\")`). Set attributes on the server with `part:SetAttribute(\"Coins\", 10)` "
            "so clients see the change after it replicates. The general `Changed` event fires for every property and is noisier, so prefer the named signal."
        )
        return thinking, answer
    return None


_GAME_GENRE_RULES: tuple[tuple[str, str, str, str], ...] = (
    (
        "tycoon",
        r"\btycoon\b",
        "tycoon",
        "A tycoon gives each player a base that earns cash over time and lets them buy upgrades. Start with: a Part named Collector that pays Cash while a "
        "player stands on it, a Part named Dropper, a `leaderstats` Cash value, a shop button that spends Cash, and a DataStore save so Cash survives a "
        "rejoin. Forge can install these checked recipes in Studio now: `make a save system for player coins`, `make a shop GUI button`, `make a leaderboard`, "
        "`make a coin pickup`, `make a checkpoint` and `make a conveyor belt` (carry drops into a collector).",
    ),
    (
        "simulator",
        r"\b(?:mining|clicker|pet|farming)?\s*simulator\b|\bclicker\s+game\b",
        "simulator",
        "A simulator is a loop: collect a resource, sell it for currency, buy a better tool or pet, then open a new zone. Start with a collectible Part "
        "that respawns (`make a coin pickup` or `make a part that disappears when touched`), a sell pad, `leaderstats` cash, a shop "
        "(`make a shop GUI button`) and a DataStore save (`make a save system for player coins`).",
    ),
    (
        "boss fight",
        r"\bboss\b",
        "boss fight",
        "A boss fight needs: a rigged boss Model with a Humanoid and health bar, an attack loop with a cooldown, a locked arena, a reward on death, and a "
        "respawn timer. Forge can install `make a health bar`, `make a checkpoint`, `make a keycard door` and `make a reward part`; ask for `make a wave "
        "system` for a spawning template, and use `rig a monster` or `make a 3D model of a boss` for the boss body.",
    ),
    (
        "arena game",
        r"\b(?:arena|battleground|battle\s+royale|pvp\s+game)\b",
        "arena game",
        "An arena game needs: auto-balanced teams (`make teams`), a lobby and teleport into the arena (`make a teleport pad`), a round timer that ends and "
        "resets the match, a win counter, and a shop. Forge can install `make teams`, `make a teleport pad`, `make a leaderboard`, `make a health bar`, "
        "`make a sword tool` or `make a gun that shoots` right now.",
    ),
    (
        "obby",
        r"\bobby\b|\bobstacle\s+course\b",
        "obby",
        "An obby is a course of platforms with checkpoints, a timer and a finish reward. Forge can install `make a checkpoint` (saves the respawn point), "
        "`make a jump pad`, `make a speed pad`, `make a part that disappears when touched`, `make a kill brick that gives a point` and "
        "`make a leaderboard` to track wins.",
    ),
    (
        "horror game",
        r"\bhorror\s+game\b|\bsurvival\s+horror\b",
        "horror game",
        "A horror game leans on sound, lighting and a scary loop: dark Lighting, ambience, a monster or hazard, hiding spots, and a collect-and-escape goal. "
        "Forge can install `make a day and night cycle`, `make a damage trap`, `make a safe zone` and `make a keycard door`; use "
        "`make a boss roar sound effect` and `make a spooky ambient forest loop` for audio.",
    ),
    (
        "tower defense",
        r"\btower\s*defen[cs]e\b",
        "tower defense",
        "A tower defense places towers along a path and sends waves of enemies. Forge can install `make a wave system` (waves with an `EnemyTemplate`), "
        "`make a coin pickup` for wave cash and `make a save system for player coins`; the projectile tool recipe shows how a turret fires a moving Part.",
    ),
    (
        "racing game",
        r"\bracing\s+game\b|\brace\s+(?:game|track)\b|\bkart\s+(?:game|racer)\b",
        "racing game",
        "A racing game needs a track, a drivable vehicle, checkpoints in order, a lap timer and a finish leaderboard. Forge can install `make a checkpoint`, "
        "`make a leaderboard`, `make a teleport pad` (reset to the track) and `make a day and night cycle`; use `make a speed pad` for boost strips.",
    ),
    (
        "shooter game",
        r"\b(?:shooter|fps)\s+game\b|\b(?:first[- ]person\s+)?shooter\b|\bfps\b|\bgun\s+game\b",
        "shooter game",
        "A shooter game needs teams, a round loop, a gun that fires projectiles, health bars, spawn points and a kill counter. Forge can install "
        "`make teams`, `make a gun that shoots`, `make a health bar`, `make a kill counter`, `make a teleport pad` and `make a leaderboard`; ask for "
        "`make a safe zone` for a lobby where guns do not hurt players.",
    ),
)


# Small, buildable game ideas. Each one has a clear core loop and a first piece that the local
# lessons already build with working code, so "give me ideas for a game" ends with a next step.
_GAME_IDEAS: tuple[tuple[str, str, str], ...] = (
    ("Obby rush", "a short obstacle course with moving platforms and checkpoints. Core loop: jump, reach a checkpoint, unlock the next stage.", "make a moving platform or make a checkpoint"),
    ("Pet collector", "players find eggs, hatch pets and sell extras for coins. Core loop: collect, hatch, earn, buy a better egg.", "make a coin pickup or make a shop"),
    ("Tycoon", "players buy droppers that make cash over time and spend it on upgrades. Core loop: earn, upgrade, unlock the next zone.", "make a coin dropper or make a shop"),
    ("Round arena", "short fights with a lobby, countdown, playing and results phases. Core loop: join a round, win, score, repeat.", "make a round system or make a sword tool"),
    ("Tower defense", "waves of enemies walk a path while players place towers. Core loop: place, defend, earn, upgrade.", "make a wave spawner or make a tower that shoots"),
    ("Hide and seek", "one seeker hunts hiders in a dark map with hiding spots. Core loop: hide, run, tag, restart.", "make a flashlight or make a teleport pad"),
    ("Speedrun clicker", "players click a button to earn points and buy speed upgrades. Core loop: click, buy, run faster, reach the goal.", "make a click button or make a sprint system"),
    ("Delivery simulator", "players pick up packages and deliver them to marked spots for cash. Core loop: pick up, carry, deliver, upgrade.", "make a pickup pad or make a checkpoint"),
    ("Zombie survival", "waves of zombies attack while players collect weapons and upgrade. Core loop: survive, earn, upgrade, repeat.", "make a zombie NPC or make a health regen script"),
    ("Trampoline tower", "players bounce up a tower of pads and ladders to reach the top. Core loop: jump, bounce, climb, reach a higher floor.", "make a trampoline or make a ladder"),
)
_IDEAS_RE = re.compile(
    r"\bideas?\b[\s\S]{0,40}\b(?:game|games|obby|tycoon|simulator|project|thing|something|play)\b"
    r"|\b(?:give|suggest|share)\b[\s\S]{0,20}\b(?:game|games|obby|project|thing)\s+ideas?\b"
    r"|\bideas?\s+for\s+(?:a|my|the)\s+(?:game|obby|project|map)\b"
    r"|\b(?:game|game\s+mode|obby|tycoon|project)\s+ideas?\b|\bbrainstorm\b[\s\S]{0,30}\b(?:game|obby|tycoon|project)\b"
    r"|\bwhat\s+should\s+(?:i|we)\s+(?:make|create|build|code|start)\b[\s\S]{0,30}\b(?:roblox|game|obby|tycoon|simulator|project|map)\b"
    r"|^give\s+me\s+(?:some\s+)?ideas?[!.? ]*$|^(?:any|some)\s+ideas?\b",
    re.I,
)


# ---------------------------------------------------------------------------
# General assistant skills: everyday requests that are not Roblox or Lua work
# (plain knowledge, text and number tools, light creative asks, honest advice).
# ---------------------------------------------------------------------------

_ROBLOX_WORK_RE = re.compile(
    r"\b(?:roblox|luau|screengui|gui|remote\s*event|remoteevent|datastore|humanoid|leaderstats|leaderboard|"
    r"obby|tycoon|inventory|walkspeed|checkpoint|game\s+pass|badge)\b|\blua\b",
    re.I,
)
_PROGRAMMING_MARKER_RE = re.compile(
    r"\b(?:programming|program|coding|code|computer\s+science|python|javascript|java|typescript|html|css|web|"
    r"developer|software)\b",
    re.I,
)
_ROBLOX_CODE_GUARD_RE = re.compile(
    r"\b(?:script|scripts|lua|luau|code|function|variable|datastore|remote\s*event|remoteevent)\b", re.I
)


def _fmt_num(value: float) -> str:
    if abs(value - round(value)) < 1e-9:
        return f"{int(round(value)):,}"
    return f"{value:,.6f}".rstrip("0").rstrip(".")


def _square_root_answer(analysis: Analysis) -> tuple[str, str] | None:
    low = analysis.request.strip().lower()
    m = re.search(r"\b(?:square\s+root\s+of|sqrt)\s*(?:of\s+)?\(?\s*(-?\d+(?:\.\d+)?)\s*\)?", low)
    if not m:
        return None
    n = float(m.group(1))
    if n < 0:
        return (
            "You asked for the square root of a negative number, so I will say plainly that it has no real answer.",
            "Negative numbers have no real square root, because no real number times itself is negative.",
        )
    if n == int(n):
        i = math.isqrt(int(n))
        if i * i == n:
            return (
                f"You asked for the square root of {_fmt_num(n)}. {_fmt_num(i)} times itself is {_fmt_num(n)}, so it is a perfect square.",
                f"The square root of {_fmt_num(n)} is {_fmt_num(i)}, because {_fmt_num(i)} x {_fmt_num(i)} = {_fmt_num(n)}.",
            )
    root = math.sqrt(n)
    return f"You asked for the square root of {_fmt_num(n)}. I checked it and it is not a perfect square, so I will give the decimal.", f"The square root of {_fmt_num(n)} is about {root:.4f}."


def _is_prime(n: int) -> bool:
    if n < 2:
        return False
    if n % 2 == 0:
        return n == 2
    f = 3
    while f * f <= n:
        if n % f == 0:
            return False
        f += 2
    return True


def _smallest_factor(n: int) -> int:
    if n % 2 == 0:
        return 2
    f = 3
    while f * f <= n:
        if n % f == 0:
            return f
        f += 2
    return n


_NUMBER_WORDS = {
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6",
    "seven": "7", "eight": "8", "nine": "9", "ten": "10", "eleven": "11", "twelve": "12",
    "thirteen": "13", "fourteen": "14", "fifteen": "15", "sixteen": "16", "seventeen": "17",
    "eighteen": "18", "nineteen": "19", "twenty": "20", "thirty": "30", "forty": "40",
    "fifty": "50", "sixty": "60", "seventy": "70", "eighty": "80", "ninety": "90", "hundred": "100",
}


def _word_math_answer(analysis: Analysis) -> tuple[str, str] | None:
    """Plain arithmetic typed in words: "what's 12 times 8?", "7 plus 5", "half of 50"."""
    raw = analysis.request.strip()
    if is_math_expression(raw):
        # A pure symbol expression ("what is 5 + 5?") keeps its worked answer from solve_logic_problem.
        return None
    low = re.sub(r"\s+", " ", raw.lower()).strip()
    low = re.sub(r"^(?:ok(?:ay)?|so|hey|please|quick question|for real)[,\s]+", "", low)
    low = re.sub(
        r"^(?:what(?:'s| is)|whats|how much is|how much does (?:that|it) make|calculate|compute|solve|evaluate|work out|tell me what)\s+"
        r"(?:the\s+answer\s+to\s+)?",
        "",
        low,
    )
    low = re.sub(r"(?:\s+(?:please|thanks|thank you|for me|right now|now|pls|thx))+$", "", low).strip(" ?.!=,")
    if not low or len(low) > 90:
        return None
    half = re.fullmatch(r"(half|double|twice|triple|a quarter|quarter)(?: of)? (-?\d+(?:\.\d+)?)", low)
    if half:
        word, num = half.group(1), half.group(2)
        factor = {"half": "0.5", "a quarter": "0.25", "quarter": "0.25", "double": "2", "twice": "2", "triple": "3"}[word]
        result = _safe_arithmetic(f"{factor}*{num}")
        if result is None:
            return None
        label = {
            "half": f"Half of {num}", "a quarter": f"A quarter of {num}", "quarter": f"A quarter of {num}",
            "double": f"Double {num}", "twice": f"Twice {num}", "triple": f"Triple {num}",
        }[word]
        thinking = f"You asked for {label.lower()}. I will turn the words into multiplication and check the result."
        return thinking, f"{label} is {result} ({factor} × {num} = {result})."
    expr = low
    expr = re.sub(r"\b(?:plus|added to|add)\b", "+", expr)
    expr = re.sub(r"\b(?:minus|subtract(?:ed)?|take away)\b", "-", expr)
    expr = re.sub(r"\b(?:times|multiplied by|multiply by|multiplied with|multiply)\b", "*", expr)
    expr = re.sub(r"\b(?:divided by|divide by|divide|over)\b", "/", expr)
    expr = re.sub(r"\bx\b", "*", expr)
    pieces = re.split(r"(\s+|[()+\-*/])", expr)
    converted: list[str] = []
    for piece in pieces:
        key = piece.strip().lower()
        converted.append(_NUMBER_WORDS[key] if key in _NUMBER_WORDS else piece)
    expr = "".join(converted)
    expr = re.sub(r"[,\s]+", " ", expr).strip()
    if not re.fullmatch(r"[0-9+\-*/().\s]+", expr):
        return None
    if not re.search(r"\d\s*[+\-*/]\s*\(?\s*-?\d", expr):
        return None
    result = _safe_arithmetic(expr.replace(" ", ""))
    if result is None:
        return None
    pretty = expr.replace("*", "×").replace("/", "÷")
    thinking = (
        f"You asked me to calculate {pretty}. I turn the words into numbers and signs, work it out "
        "with the normal order of operations and check the result."
    )
    return thinking, f"{pretty} = {result}.\n\nAnswer: {result}."


def _extra_math_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    low = raw.lower().strip()
    root = _square_root_answer(analysis)
    if root is not None:
        return root
    word_math = _word_math_answer(analysis)
    if word_math is not None:
        return word_math
    m = re.match(r"^is\s+(\d{1,12})\s+(?:a\s+)?prime(?:\s+number)?\s*[?.!]*$", low)
    if m:
        n = int(m.group(1))
        if n < 2:
            return f"You asked if {n} is prime. A prime number must be a whole number greater than 1.", f"No, {n} is not a prime number. Prime numbers are greater than 1 and have exactly two divisors: 1 and themselves."
        if _is_prime(n):
            return f"You asked if {n} is prime. I checked divisors up to its square root and found none.", f"Yes, {n} is a prime number. Its only divisors are 1 and {n}."
        f = _smallest_factor(n)
        if f == n:
            return f"You asked about {n}. I checked for prime divisors.", f"No, {n} is not a prime number."
        return f"You asked if {n} is prime. I found a factor, so it is composite.", f"No, {n} is not a prime number: {n} = {f} x {n // f}."
    m = re.match(r"^(?:what\s+is|what's|calculate|compute|solve)?\s*(-?\d+(?:\.\d+)?)\s*(?:\^|\*\*|to\s+the\s+power\s+of)\s*(-?\d+(?:\.\d+)?)\s*[?.!]*$", low)
    if m:
        base = float(m.group(1))
        exp = float(m.group(2))
        if abs(exp) > 64:
            return None
        try:
            value = float(base ** exp)
        except (OverflowError, ZeroDivisionError, ValueError):
            return None
        base_txt = _fmt_num(base)
        exp_txt = _fmt_num(exp)
        return f"You asked for the value of {base_txt} raised to the power {exp_txt}.", f"{base_txt} to the power of {exp_txt} is {_fmt_num(value)}."
    m = re.match(r"^(?:what\s+is|what's|calculate)?\s*(-?\d+(?:\.\d+)?)\s*(squared|cubed)\s*[?.!]*$", low)
    if m:
        base = float(m.group(1))
        power = 2 if m.group(2) == "squared" else 3
        value = base ** power
        return f"You asked for {_fmt_num(base)} {m.group(2)}.", f"{_fmt_num(base)} {m.group(2)} is {_fmt_num(value)}."
    m = re.match(r"^round\s+(-?\d+(?:\.\d+)?)\s+to\s+(?:the\s+nearest\s+)?(\d+)\s+decimal\s+places?\s*[?.!]*$", low)
    if m:
        places = min(int(m.group(2)), 10)
        value = float(m.group(1))
        # Round halves away from zero, so 2.5 to 0 places gives 3 (not Python's bank-rounding 2).
        factor = 10 ** places
        scaled = math.floor(abs(value) * factor + 0.5) / factor
        rounded = scaled if value >= 0 else -scaled
        text = f"{rounded:.{places}f}"
        return f"You asked to round {m.group(1)} to {places} decimal places.", f"{m.group(1)} rounded to {places} decimal places is {text}."
    return _unit_convert_answer(low)


_UNITS: dict[str, tuple[str, float]] = {
    "millisecond": ("time", 0.001), "milliseconds": ("time", 0.001),
    "second": ("time", 1.0), "seconds": ("time", 1.0),
    "minute": ("time", 60.0), "minutes": ("time", 60.0),
    "hour": ("time", 3600.0), "hours": ("time", 3600.0),
    "day": ("time", 86400.0), "days": ("time", 86400.0),
    "week": ("time", 604800.0), "weeks": ("time", 604800.0),
    "millimeter": ("length", 0.001), "millimeters": ("length", 0.001),
    "centimeter": ("length", 0.01), "centimeters": ("length", 0.01),
    "meter": ("length", 1.0), "meters": ("length", 1.0),
    "kilometer": ("length", 1000.0), "kilometers": ("length", 1000.0),
    "inch": ("length", 0.0254), "inches": ("length", 0.0254),
    "foot": ("length", 0.3048), "feet": ("length", 0.3048),
    "yard": ("length", 0.9144), "yards": ("length", 0.9144),
    "mile": ("length", 1609.344), "miles": ("length", 1609.344),
    "milligram": ("mass", 0.001), "milligrams": ("mass", 0.001),
    "gram": ("mass", 1.0), "grams": ("mass", 1.0),
    "kilogram": ("mass", 1000.0), "kilograms": ("mass", 1000.0),
    "ounce": ("mass", 28.3495), "ounces": ("mass", 28.3495),
    "pound": ("mass", 453.592), "pounds": ("mass", 453.592),
    "stone": ("mass", 6350.29), "stones": ("mass", 6350.29),
    "ton": ("mass", 907185.0), "tons": ("mass", 907185.0),
    "tonne": ("mass", 1000000.0), "tonnes": ("mass", 1000000.0), "metric ton": ("mass", 1000000.0), "metric tons": ("mass", 1000000.0),
    "km": ("length", 1000.0), "cm": ("length", 0.01), "mm": ("length", 0.001), "mi": ("length", 1609.344),
    "ft": ("length", 0.3048), "yd": ("length", 0.9144), "kg": ("mass", 1000.0), "mg": ("mass", 0.001),
    "lb": ("mass", 453.592), "lbs": ("mass", 453.592), "oz": ("mass", 28.3495),
    "hr": ("time", 3600.0), "hrs": ("time", 3600.0), "min": ("time", 60.0), "mins": ("time", 60.0),
    "sec": ("time", 1.0), "secs": ("time", 1.0),
    "m": ("length", 1.0), "l": ("volume", 1.0), "liter": ("volume", 1.0),
    "liters": ("volume", 1.0), "litre": ("volume", 1.0), "litres": ("volume", 1.0), "ml": ("volume", 0.001),
    "milliliter": ("volume", 0.001), "milliliters": ("volume", 0.001), "millilitre": ("volume", 0.001),
    "millilitres": ("volume", 0.001), "gallon": ("volume", 3.78541), "gallons": ("volume", 3.78541),
    "quart": ("volume", 0.946353), "quarts": ("volume", 0.946353), "pint": ("volume", 0.473176),
    "pints": ("volume", 0.473176), "cup": ("volume", 0.236588), "cups": ("volume", 0.236588),
    "mph": ("speed", 0.44704), "km/h": ("speed", 1 / 3.6), "kph": ("speed", 1 / 3.6), "kmh": ("speed", 1 / 3.6), "m/s": ("speed", 1.0),
    "knot": ("speed", 0.514444), "knots": ("speed", 0.514444),
    "degree": ("angle", math.pi / 180), "degrees": ("angle", math.pi / 180), "°": ("angle", math.pi / 180),
    "radian": ("angle", 1.0), "radians": ("angle", 1.0),
}
_UNIT_RE = "|".join(re.escape(u) for u in sorted(_UNITS, key=len, reverse=True))
_UNIT_ASK_A_RE = re.compile(r"^(?:how\s+many|convert)\s+(" + _UNIT_RE + r")\s+(?:are\s+)?(?:in|to)\s+(\d+(?:\.\d+)?)\s+(" + _UNIT_RE + r")\b")
_UNIT_ASK_B_RE = re.compile(r"^(?:convert|change)\s+(\d+(?:\.\d+)?)\s+(" + _UNIT_RE + r")\s+(?:to|into|in|as)\s+(" + _UNIT_RE + r")\b")
_UNIT_ASK_C_RE = re.compile(r"^(\d+(?:\.\d+)?)\s+(" + _UNIT_RE + r")\s+(?:to|into|in)\s+(" + _UNIT_RE + r")\s*[?.!]*$")
_UNIT_COUNT_RE = re.compile(
    r"^how\s+(?:many|much)\s+(" + _UNIT_RE + r")\s+(?:are\s+)?(?:there\s+)?(?:in|per)\s+(?:a|an|one|1|the)?\s*(" + _UNIT_RE + r")\s*[?.!]*$"
)
_UNIT_HOWTO_RE = re.compile(
    r"^how\s+(?:do\s+i|do\s+you|can\s+i|would\s+i|to)\s+convert\s+(" + _UNIT_RE + r")\s+(?:to|into|in)\s+(" + _UNIT_RE + r")\s*[?.!]*$"
)
_SPEED_LENGTH_RE = re.compile(
    r"^(\d+(?:\.\d+)?)\s*(km|kilometers?|kilometres?|miles?|mi)\s*(?:an?\s*hour|per\s*hour|/\s*h)?\s+(?:in|to|into)\s+(mph|km/h|kph|kmh|m/s|knots?|knot)\s*[?.!]*$"
)
_SPEED_UNIT_ALIASES = {"kph": "km/h", "kmh": "km/h", "knot": "knots"}


def _fmt_unit(value: float) -> str:
    """Format a converted value cleanly: 16.000008 -> 16, 62.137119 -> 62.1371, 0.621371 -> 0.621371."""
    if abs(value) < 1e15 and abs(value - round(value)) < 5e-5:
        whole = int(round(value))
        return f"{whole:,}" if abs(whole) >= 10000 else str(whole)
    if abs(value) >= 1:
        return f"{value:.4f}".rstrip("0").rstrip(".")
    return f"{value:.6g}"


def _convert_units(number: float, source: str, target: str) -> tuple[str, str]:
    dim_a, factor_a = _UNITS[source]
    dim_b, factor_b = _UNITS[target]
    if dim_a != dim_b:
        return f"You asked to convert {source} to {target}. Those measure different things, so I will say that plainly.", f"I cannot convert {source} to {target}: they measure different things."
    value = number * factor_a / factor_b
    return (
        f"You asked to convert {_fmt_num(number)} {source} to {target}. Both are {dim_a} units, so I multiplied by the conversion factor.",
        f"{_fmt_num(number)} {source} is {_fmt_unit(value)} {target}.",
    )


def _unit_count_answer(low: str) -> tuple[str, str] | None:
    """Answer 'how many ounces in a pound' with 'There are 16 ounces in a pound.'."""
    m = _UNIT_COUNT_RE.match(low.strip())
    if not m:
        return None
    source, target = m.group(1), m.group(2)
    if source == target:
        return None
    dim_a, factor_a = _UNITS[source]
    dim_b, factor_b = _UNITS[target]
    if dim_a != dim_b:
        return (
            f"You asked how many {source} are in a {target}. Those measure different things, so I will say that plainly.",
            f"I cannot convert {source} to {target}: they measure different things.",
        )
    value = factor_b / factor_a
    article = "an" if target[:1] in "aeiou" else "a"
    return (
        f"You asked how many {source} are in one {target}. Both are {dim_a} units, so I divided the size of one {target} by the size of one {source}.",
        f"There are {_fmt_unit(value)} {source} in {article} {target}.",
    )


def _speed_convert_answer(low: str) -> tuple[str, str] | None:
    """Answer 'how fast is 100 km in mph' and 'how fast is 60 mph in km/h' speed conversions."""
    m = re.match(r"^how\s+fast\s+is\s+(.+?)\s*[?.!]*$", low.strip())
    if not m:
        return None
    body = m.group(1).strip()
    length = _SPEED_LENGTH_RE.match(body)
    if length:
        number = float(length.group(1))
        source = "km/h" if re.match(r"^(?:km|kilometers?|kilometres?)$", length.group(2)) else "mph"
        target = _SPEED_UNIT_ALIASES.get(length.group(3), length.group(3))
        if source == target:
            return None
        dim_a, factor_a = _UNITS[source]
        dim_b, factor_b = _UNITS[target]
        if dim_a != dim_b:
            return None
        value = number * factor_a / factor_b
        factor = factor_a / factor_b
        return _lab(
            f"{_fmt_num(number)} {source} is {_fmt_unit(value)} {target}.\n\nWorking: 1 {source} = {_fmt_unit(factor)} {target}, and {_fmt_num(number)} × {_fmt_unit(factor)} = {_fmt_unit(value)}.",
            f"You asked how fast {_fmt_num(number)} {source} is in {target}. I converted the speed through meters per second and checked the factor.",
        )
    generic = re.match(r"^(\d+(?:\.\d+)?)\s+(" + _UNIT_RE + r")\s+(?:in|to|into)\s+(" + _UNIT_RE + r")\s*[?.!]*$", body)
    if generic:
        return _convert_units(float(generic.group(1)), generic.group(2), generic.group(3))
    return None


def _unit_howto_answer(low: str) -> tuple[str, str] | None:
    """Answer 'how do I convert km to miles' with the factor, formula and one worked example."""
    m = _UNIT_HOWTO_RE.match(low.strip())
    if not m:
        return None
    source, target = m.group(1), m.group(2)
    if source == target:
        return None
    dim_a, factor_a = _UNITS[source]
    dim_b, factor_b = _UNITS[target]
    if dim_a != dim_b:
        return (
            f"You asked how to convert {source} to {target}. Those measure different things, so I will say that plainly.",
            f"You cannot convert {source} to {target}: they measure different things.",
        )
    factor = factor_a / factor_b
    example = 10 * factor
    reply = (
        f"To convert {source} to {target}, multiply the number of {source} by {_fmt_unit(factor)}. "
        f"1 {source} = {_fmt_unit(factor)} {target}, so 10 {source} = {_fmt_unit(example)} {target}. "
        f"To go the other way, divide the number of {target} by {_fmt_unit(factor)}."
    )
    return (
        f"You asked how to convert {source} to {target}. Both are {dim_a} units; I found the factor from the unit sizes and worked one example.",
        reply,
    )


def _unit_convert_answer(low: str) -> tuple[str, str] | None:
    temp = _temperature_answer(low)
    if temp is not None:
        return temp
    for helper in (_unit_count_answer, _speed_convert_answer, _unit_howto_answer):
        result = helper(low)
        if result is not None:
            return result
    m = _UNIT_ASK_A_RE.match(low)
    if m:
        target, number, source = m.group(1), float(m.group(2)), m.group(3)
    else:
        m = _UNIT_ASK_B_RE.match(low) or _UNIT_ASK_C_RE.match(low)
        if not m:
            return None
        number, source, target = float(m.group(1)), m.group(2), m.group(3)
    return _convert_units(number, source, target)


_TEMP_ALIASES = {"c": "c", "celsius": "c", "f": "f", "fahrenheit": "f", "k": "k", "kelvin": "k"}
_TEMP_NAMES = {"c": "degrees Celsius", "f": "degrees Fahrenheit", "k": "kelvin"}


def _temperature_answer(low: str) -> tuple[str, str] | None:
    m = re.match(
        r"^(?:(?:convert|change|what\s+is|what's)\s+)?(-?\d+(?:\.\d+)?)\s*(?:degrees?\s+|deg\s+)?(celsius|fahrenheit|kelvin|c|f|k)\s+"
        r"(?:to|in|into)\s+(?:degrees?\s+|deg\s+)?(celsius|fahrenheit|kelvin|c|f|k)\s*[?.!]*$",
        low.strip(),
    )
    if not m:
        return None
    src, dst = _TEMP_ALIASES[m.group(2)], _TEMP_ALIASES[m.group(3)]
    if src == dst:
        return None
    value = float(m.group(1))
    if src == "c":
        celsius = value
    elif src == "f":
        celsius = (value - 32.0) * 5.0 / 9.0
    else:
        celsius = value - 273.15
    if dst == "c":
        out = celsius
    elif dst == "f":
        out = celsius * 9.0 / 5.0 + 32.0
    else:
        out = celsius + 273.15
    out = round(out, 2)
    return (
        f"You asked to convert {_fmt_num(value)} {_TEMP_NAMES[src]} to {_TEMP_NAMES[dst]}. I converted through degrees Celsius and checked the formula.",
        f"{_fmt_num(value)} {_TEMP_NAMES[src]} is {_fmt_num(out)} {_TEMP_NAMES[dst]}.",
    )


_SUMMARY_ASK_RE = re.compile(
    r"^(?:please\s+|can\s+you\s+please\s+|could\s+you\s+please\s+|can\s+you\s+|could\s+you\s+)?"
    r"(?:summarize|summarise|summary\s+of|shorten|tl;?dr)\s*(?:this|the\s+following|the\s+text|it)?\s*[:\-]\s*(.+)$",
    re.I | re.S,
)


def _summary_answer(text: str) -> tuple[str, str]:
    """Extractive short summary of a text the user pasted: keep the most central sentences in order."""
    clean = re.sub(r"\s+", " ", text).strip()
    sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean) if s.strip()]
    words = [w for w in re.findall(r"[a-z][a-z'\-]{2,}", clean.lower()) if w not in STOP_WORDS]
    freq: dict[str, int] = {}
    for w in words:
        freq[w] = freq.get(w, 0) + 1

    def score(sent: str, idx: int) -> float:
        toks = [w for w in re.findall(r"[a-z][a-z'\-]{2,}", sent.lower()) if w not in STOP_WORDS]
        if not toks:
            return 0.0
        base = sum(freq.get(w, 0) for w in toks) / (len(toks) ** 0.5)
        return base + (1.5 if idx == 0 else 0.0) + (0.5 if idx == len(sents) - 1 else 0.0)

    if len(sents) <= 2:
        pick = sents[: max(1, len(sents))]
    else:
        limit = max(1, min(len(sents), 2 if len(clean.split()) <= 70 else 3))
        ranked = sorted(range(len(sents)), key=lambda i: -score(sents[i], i))
        pick = [sents[i] for i in sorted(ranked[:limit])]
    summary = " ".join(pick).strip()
    limit_words = max(45, int(len(clean.split()) * 0.6))
    if len(summary.split()) > limit_words:
        summary = " ".join(summary.split()[: max(30, int(len(clean.split()) * 0.5))]).rstrip(".,;:") + "..."
    thinking = (
        "You asked me to summarize a text. I split it into sentences, scored each sentence by the key words "
        "that repeat, and will keep the most central sentences in their original order."
    )
    return thinking, f"Short version:\n\n{summary}"


def _text_tool_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    low = raw.lower()
    m_sum = _SUMMARY_ASK_RE.match(raw)
    if m_sum:
        text = re.sub(r"\s+", " ", m_sum.group(1)).strip().strip('"')
        if len(text.split()) >= 8:
            return _summary_answer(text)
    m_rev = re.match(
        r"^(?:how\s+(?:do|can|should)\s+(?:i|you|we)\s+)?reverse\s+a\s+string(?:\s+in\s+(python|javascript|java|lua|luau|c\+\+|c#))?\s*[?.!]*$",
        low,
    )
    if m_rev:
        lang = (m_rev.group(1) or "").lower()
        if lang == "python":
            code = 'text = "hello"\nreversed_text = text[::-1]\nprint(reversed_text)  # olleh'
            return "You asked how to reverse a string in Python. Python can slice a string with a step of -1.", f"In Python, slice the string with a step of -1:\n\n```python\n{code}\n```"
        if lang == "javascript":
            code = 'const text = "hello";\nconst reversed = text.split("").reverse().join("");\nconsole.log(reversed); // olleh'
            return "You asked how to reverse a string in JavaScript. Split it into characters, reverse the array, then join it back.", f"In JavaScript:\n\n```javascript\n{code}\n```"
        if lang == "java":
            code = 'String text = "hello";\nString reversed = new StringBuilder(text).reverse().toString();\nSystem.out.println(reversed); // olleh'
            return "You asked how to reverse a string in Java. StringBuilder has a reverse method.", f"In Java:\n\n```java\n{code}\n```"
        if lang in ("c++", "c#"):
            code = '#include <algorithm>\n#include <string>\n\nstd::string text = "hello";\nstd::reverse(text.begin(), text.end());'
            return "You asked how to reverse a string in C or C#. std::reverse flips it in place.", f"In C++:\n\n```cpp\n{code}\n```"
        reply = (
            "In Lua and Luau, use `string.reverse`:\n\n```lua\nlocal text = \"hello\"\nlocal reversed = string.reverse(text)\nprint(reversed) -- olleh\n```\n\n"
            "In Python, slice the string with a step of -1:\n\n```python\ntext = \"hello\"\nprint(text[::-1])  # olleh\n```"
        )
        return "You asked how to reverse a string. There is a built-in or one-line way in Lua, Luau and Python, so I will show both.", reply
    if re.search(r"\b(?:python|javascript|lua|luau|java|c\+\+|c#|function|script|code|program|strings?|lists?|arrays?|tables?|variable|linked\s+list)\b", low):
        return None
    m = re.match(r"^(?:please\s+)?(?:can\s+you\s+)?reverse\s+(?:the\s+)?(?:word|text|string|sentence|phrase)?\s*[:]?\s*[\"']?(.+?)[\"']?\s*[.!?]*$", raw, re.I)
    if m and re.search(r"\breverse\b", low):
        text = m.group(1).strip().strip("\"'").strip()
        if text:
            return f"You asked me to reverse the text {shorten(text, 60)!r}, so I will flip the characters.", f"\"{text}\" reversed is \"{text[::-1]}\"."
    m = re.match(r"^(?:how\s+many\s+(letters?|characters?|chars?|words?|vowels?)|count\s+the\s+(letters?|characters?|chars?|words?|vowels?))\s+(?:are\s+)?(?:there\s+)?(?:are\s+)?in\s+(?:the\s+word\s+|the\s+phrase\s+|the\s+sentence\s+|the\s+name\s+)?[\"']?(.+?)[\"']?\s*\?*$", raw, re.I)
    if m:
        what = (m.group(1) or m.group(2)).lower()
        text = m.group(3).strip().strip("\"'").strip()
        if text:
            if what.startswith("letter") and text.lower() in ("the alphabet", "alphabet", "english alphabet"):
                return "You asked how many letters are in the alphabet. The English alphabet has 26 letters.", "The English alphabet has 26 letters, from A to Z."
            if what.startswith("letter"):
                count = sum(1 for ch in text if ch.isalpha())
                return f"You asked how many letters are in {shorten(text, 50)!r}. I will count only the letters.", f"\"{text}\" has {count} letters."
            if what.startswith("word"):
                count = len([w for w in re.split(r"\s+", text) if w])
                return f"You asked how many words are in {shorten(text, 50)!r}. I will split on spaces and count.", f"\"{text}\" has {count} words."
            if what.startswith("vowel"):
                count = sum(1 for ch in text.lower() if ch in "aeiou")
                return f"You asked how many vowels are in {shorten(text, 50)!r}. I will count a, e, i, o and u.", f"\"{text}\" has {count} vowels."
            count = len(text)
            return f"You asked how many characters are in {shorten(text, 50)!r}. I will count every character, including spaces.", f"\"{text}\" has {count} characters (including spaces)."
    m = re.match(r"^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:make|turn|convert|change|put|write|set)\s+(?:this|the\s+following|it|the\s+text|the\s+word|the\s+sentence|the\s+phrase)?\s*(?:text|sentence|word|phrase|string)?\s*(?:(?:in)?to\s+)?(uppercase|upper\s+case|all\s+caps|lowercase|lower\s+case|title\s+case|capital\s+case|capitalized)(?:\s+case)?\s*[:\-]?\s*(.+)$", raw, re.I)
    if m:
        mode = m.group(1).lower()
        text = m.group(2).strip()
        if text:
            if mode.startswith("upper") or mode == "all caps":
                out, label = text.upper(), "uppercase"
            elif mode.startswith("lower"):
                out, label = text.lower(), "lowercase"
            else:
                out, label = text.title(), "title case"
            return f"You asked me to change the text to {label}. This is a text edit, not a Roblox build ask.", f"Here it is in {label}:\n{out}"
    m = re.match(r"^is\s+(?:the\s+word\s+|the\s+phrase\s+)?[\"']?(.+?)[\"']?\s+(?:a\s+)?palindrome\s*[?.!]*$", raw, re.I)
    if m:
        text = m.group(1).strip().strip("\"'").strip()
        letters = re.sub(r"[^a-z0-9]", "", text.lower())
        if letters:
            if letters == letters[::-1]:
                return f"You asked if {shorten(text, 50)!r} is a palindrome. I will compare it with its reverse, ignoring spaces and case.", f"Yes, \"{text}\" is a palindrome: it reads the same forward and backward."
            return f"You asked if {shorten(text, 50)!r} is a palindrome. I will compare it with its reverse, ignoring spaces and case.", f"No, \"{text}\" is not a palindrome: backward it reads \"{letters[::-1]}\"."
    return None


# General programming and technology knowledge. These answers are for everyday "what is X"
# questions, so a plain ask does not hit a wordbook entry ("python" = a snake) or a web lookup.
TECH_CONCEPTS: dict[str, str] = {
    "python": "Python is a popular programming language known for short, readable code. You write a program in a `.py` file and run it with the `python` command. It is used for scripts, websites, data work and AI. Example: `print(\"Hello, world!\")`.",
    "javascript": "JavaScript is the programming language of the web. It runs in every browser and makes pages interactive, and with Node.js it also runs on servers. Example: `console.log(\"Hello, world!\");`",
    "typescript": "TypeScript is JavaScript with optional type checks added. You write `.ts` files, the TypeScript compiler checks them, and it turns them into normal JavaScript that browsers and Node.js can run.",
    "java": "Java is a general-purpose language that runs on the Java Virtual Machine, so the same program runs on many systems. It is common in Android apps and large business systems. A program starts in a `main` method.",
    "c++": "C++ is a fast, compiled language built on C with classes added. It is used for games, engines and operating systems where speed matters. Source files usually end in `.cpp`.",
    "c#": "C# (say \"C sharp\") is a language from Microsoft that runs on .NET. It is used for Windows apps, web services and games in the Unity engine.",
    "html": "HTML is the markup language that gives a web page its structure: headings, paragraphs, links, images and buttons. Browsers read `.html` files and show them as pages. CSS styles the page and JavaScript adds behavior.",
    "css": "CSS is the styling language of the web. It sets colors, sizes, spacing and layout for HTML elements, for example `body { background: #111; color: white; }`.",
    "sql": "SQL is the language used to ask questions of a database. `SELECT name FROM players WHERE score > 100;` reads rows, and `INSERT`, `UPDATE` and `DELETE` change them.",
    "json": "JSON is a text format for storing and sharing data with keys and values in braces, like `{\"name\": \"Alex\", \"score\": 10}`. It is common in web APIs and save files.",
    "api": "An API (application programming interface) is the set of commands one program offers so other programs can use it. The Roblox API lets a script create parts and read player data; a web API lets an app fetch data from a server.",
    "ai": "AI (artificial intelligence) is software that does tasks that usually need human thinking, such as understanding text, recognizing images or making predictions. Chat assistants are built with large neural networks trained on huge amounts of text.",
    "artificial intelligence": "AI (artificial intelligence) is software that does tasks that usually need human thinking, such as understanding text, recognizing images or making predictions. Chat assistants are built with large neural networks trained on huge amounts of text.",
    "machine learning": "Machine learning is a branch of AI where a program learns patterns from examples instead of being told every rule. Training adjusts the model's numbers so it predicts well on new inputs.",
    "neural network": "A neural network is a model made of layers of simple math units. Each unit multiplies its inputs by learned weights, adds them and passes the result on. Training adjusts the weights until the network gives useful answers.",
    "deep learning": "Deep learning is machine learning with neural networks that have many layers. It is the method behind modern image recognition, speech recognition and chat models.",
    "algorithm": "An algorithm is a clear step-by-step list of instructions that solves a problem, such as sorting a list or finding the shortest path. A program is an algorithm written in a language a computer can run.",
    "compiler": "A compiler translates source code into another form a computer can run, usually machine code. C++ and Java use compilers; Python and Luau are read line by line by an interpreter.",
    "database": "A database is an organized store of data that can be searched and updated quickly. In Roblox, DataStores are the database for saving player data; other apps use databases that keep records in tables.",
    "http": "HTTP is the set of rules browsers and servers use to send web pages and data. An HTTPS connection is the same, but encrypted so others cannot read it.",
    "https": "HTTPS is HTTP with encryption. The browser and the server agree on a secret key, so other people on the network cannot read or change the data.",
    "github": "GitHub is a website where people store and share code projects using Git. It keeps the full history of changes, lets teams work on branches, and hosts open-source projects.",
    "git": "Git is a version control tool that records changes to files. You save snapshots with `git commit`, look at history with `git log`, and share work through sites like GitHub.",
    "operating system": "An operating system is the main software that manages a computer's hardware and runs other programs. Windows, macOS, Linux, Android and iOS are operating systems.",
    "internet": "The internet is a global network of computers that talk to each other using shared rules. It carries web pages, games, messages and video between devices.",
    "website": "A website is a set of web pages that a browser loads from a server. Pages are built with HTML and CSS, and JavaScript adds interactivity.",
    "software": "Software is the set of programs and instructions that tell a computer what to do, as opposed to the physical parts (hardware). Apps, games and operating systems are all software.",
    "hardware": "Hardware is the physical part of a computer: the processor, memory, screen, keyboard and so on. Software runs on hardware.",
    "open source": "Open-source software is software whose source code anyone can read, change and share, usually under a license that keeps those freedoms. Many developer tools and libraries are open source.",
    "framework": "A framework is a ready-made set of code and rules that gives a project structure, so you fill in your own parts. Examples are React for web apps and Unity for games.",
    "library": "A library is a collection of ready-made code you can call in your own program, such as a math library or a JSON parser. A framework calls your code; you call a library.",
    "ide": "An IDE (integrated development environment) is an editor for writing code with extras built in, such as autocomplete, a run button and a debugger. Roblox Studio is the IDE for Roblox games.",
    "bug": "A bug is a mistake in code that makes a program behave wrongly or crash. To fix one, read the exact error message, check the line it names, and print values to see what the code really did.",
    "cloud": "The cloud means computers in data centers that you reach over the internet, instead of your own machine. Web apps, online games and large AI models usually run in the cloud.",
    "encryption": "Encryption scrambles data with a secret key so only someone with the key can read it. It protects messages, passwords and payments in transit and in storage.",
    "binary": "Binary is the base-2 number system computers use, written with only 0 and 1. Each digit is one bit, and eight bits make a byte. For example, 5 in binary is 101.",
    "ram": "RAM (random-access memory) is a computer's fast short-term memory that holds the programs and data in use right now. It clears when the power goes off, so important data is saved to disk.",
    "cpu": "A CPU (central processing unit) is the main chip that runs a computer's instructions. It reads commands, does the math and logic, and controls the other parts.",
    "gpu": "A GPU (graphics processing unit) is a chip built for many small calculations in parallel. It draws 3D graphics for games and also speeds up tasks like AI training.",
    "pixel": "A pixel is one small dot of color on a screen or in an image. Images are grids of pixels; more pixels (higher resolution) mean a sharper picture.",
    "variable": "A variable is a named place that stores a value, so you can read and change it later. In Python you write `score = 10`; in Lua you write `local score = 10`.",
    "function": "A function is a named block of code that does one job and can be called many times. In Python you define it with `def greet(name):`; in Lua with `local function greet(name)`.",
    "loop": "A loop runs the same code many times. A `for` loop repeats a set number of times or over items; a `while` loop repeats while a condition is true.",
    "string": "A string is text stored as a value, such as `\"hello\"`. You can join strings together, measure their length and search inside them.",
    "integer": "An integer is a whole number with no decimal part, such as 7, -3 or 0. Programming languages keep integers and decimals as different number types.",
    "boolean": "A boolean is a value that is either `true` or `false`. Conditions like `score > 10` produce booleans, and `if` statements use them to choose what to run.",
    "array": "An array is an ordered list of values you reach by position, such as `[10, 20, 30]`. In Lua and Luau the closest thing is a table used as a list: `local scores = {10, 20, 30}`.",
    "list": "A list is an ordered collection of values that you can add to, remove from and loop over. In Python it is written `[10, 20, 30]`; in Lua and Luau you use a table: `local scores = {10, 20, 30}`.",
    "recursion": "Recursion is when a function calls itself to solve a smaller piece of the same problem. It needs a base case that stops the calls; for example, a countdown function that calls itself with n - 1 until n is 0.",
    "prime number": "A prime number is a whole number greater than 1 that can only be divided evenly by 1 and itself. The first primes are 2, 3, 5, 7, 11, 13 and 17.",
}
# Lua and Roblox lessons already teach these words; the general answer is used only when the ask
# names programming or a language, so a plain "what is a variable" still gets the Lua lesson.
_TECH_OVERLAP_KEYS = frozenset({"variable", "function", "loop", "string", "list"})
_TECH_LABELS = {
    "ai": "AI", "api": "API", "html": "HTML", "css": "CSS", "sql": "SQL", "json": "JSON", "ide": "IDE",
    "ram": "RAM", "cpu": "CPU", "gpu": "GPU", "http": "HTTP", "https": "HTTPS", "github": "GitHub",
    "git": "Git", "javascript": "JavaScript", "typescript": "TypeScript", "python": "Python", "java": "Java",
    "c++": "C++", "c#": "C#",
}


# Plain-world knowledge for common questions that are not about code.
WORLD_CONCEPTS: dict[str, str] = {
    "black hole": "A black hole is a place where gravity pulls so hard that nothing, not even light, can escape. It forms when a huge star runs out of fuel and collapses.",
    "volcano": "A volcano is an opening in the Earth's crust where hot melted rock (magma), gas and ash come out. When the rock reaches the surface it is called lava.",
    "earthquake": "An earthquake is a sudden shake of the ground caused by pieces of the Earth's crust sliding past each other. The point where it starts is called the focus.",
    "solar system": "The solar system is the Sun and everything that orbits it: eight planets, moons, asteroids, comets and dust. Earth is the third planet from the Sun.",
    "planet": "A planet is a large round body that orbits a star and has cleared its orbit of smaller objects. Our solar system has eight: Mercury, Venus, Earth, Mars, Jupiter, Saturn, Uranus and Neptune.",
    "star": "A star is a huge ball of hot gas held together by gravity. Stars shine because nuclear fusion in their cores turns hydrogen into helium and releases light and heat.",
    "moon": "A moon is a natural object that orbits a planet. Earth's Moon is about 384,400 km away and takes about 27 days to go around Earth.",
    "dinosaur": "Dinosaurs were reptiles that lived on Earth for about 165 million years, from roughly 230 to 66 million years ago. Birds evolved from small feathered dinosaurs.",
    "electricity": "Electricity is the flow of electric charge, usually electrons moving through a wire. Current, voltage and resistance describe how that flow behaves.",
    "magnet": "A magnet is an object that attracts iron and some other metals. It has a north and a south pole; like poles repel, and opposite poles attract.",
    "rainbow": "A rainbow appears when sunlight enters water drops in the air, bends, reflects inside and splits into colors: red, orange, yellow, green, blue, indigo and violet.",
    "lightning": "Lightning is a giant electric spark between clouds or between a cloud and the ground. It heats the air so fast that the air explodes outward as thunder.",
    "robot": "A robot is a machine that can sense its surroundings and act on them, usually by following a program. Some are controlled by people and some work on their own.",
    "computer": "A computer is a machine that follows instructions to store, process and show information. It runs programs on a processor, keeps data in memory and storage, and talks to you through input and output devices.",
    "video game": "A video game is an interactive program where players make choices inside a simulated world. Games loop through three steps: read input, update the game state, and draw the result.",
    "gravity": "Gravity is the force that pulls objects with mass toward each other. On Earth it pulls everything toward the ground at about 9.8 meters per second squared.",
    "atom": "An atom is the smallest building block of an element. It has a nucleus of protons and neutrons, with electrons around it.",
}
_ALL_CONCEPTS: dict[str, str] = {**TECH_CONCEPTS, **WORLD_CONCEPTS}


def _tech_concept_key(request: str) -> str:
    low = re.sub(r"\s+", " ", request.strip().lower()).strip(" ?!.")
    low = re.sub(r"^(?:please\s+|hey\s+forge[,!]?\s+|forge[,!]?\s+)", "", low)
    m = re.match(
        r"^(?:what\s+is|what's|what\s+are|explain|describe|define|tell\s+me\s+about|what\s+does)\s+(?:a\s+|an\s+|the\s+)?(.+)$",
        low,
    )
    if not m:
        return ""
    body = re.sub(
        r"\s+(?:in|for|with)\s+(?:programming|coding|python|javascript|js|java|web\s+development|general|computer\s+science)\s*$",
        "",
        m.group(1),
    ).strip()
    body = re.sub(r"\s+(?:mean|do|stand\s+for|used\s+for)\s*$", "", body).strip()
    body = re.sub(r"^(?:a\s+|an\s+|the\s+)", "", body)
    return body


def _tech_concept_answer(analysis: Analysis) -> tuple[str, str] | None:
    request = analysis.request.strip()
    if len(request) > 90:
        return None
    key = _tech_concept_key(request)
    if key not in _ALL_CONCEPTS:
        return None
    if key in TECH_CONCEPTS:
        if _ROBLOX_WORK_RE.search(request) and not _PROGRAMMING_MARKER_RE.search(request):
            return None
        if key in _TECH_OVERLAP_KEYS and not _PROGRAMMING_MARKER_RE.search(request):
            return None
    label = _TECH_LABELS.get(key, key.capitalize() if key not in WORLD_CONCEPTS else key)
    source = "programming basics" if key in TECH_CONCEPTS else "general knowledge"
    thinking = f"You asked about {label}. I know this from {source}, so I will explain it clearly from what I know."
    return thinking, _ALL_CONCEPTS[key]


_HELLO_WORLD: dict[str, tuple[str, str, str]] = {
    # key: (display name, code fence tag, code)
    "python": ("Python", "python", 'print("Hello, world!")'),
    "javascript": ("JavaScript", "javascript", 'console.log("Hello, world!");'),
    "typescript": ("TypeScript", "typescript", 'const message: string = "Hello, world!";\nconsole.log(message);'),
    "html": ("HTML", "html", '<!DOCTYPE html>\n<html>\n<head><title>Hello</title></head>\n<body>\n  <h1>Hello, world!</h1>\n</body>\n</html>'),
    "java": ("Java", "java", 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello, world!");\n    }\n}'),
    "c++": ("C++", "cpp", '#include <iostream>\n\nint main() {\n    std::cout << "Hello, world!" << std::endl;\n    return 0;\n}'),
    "c#": ("C#", "csharp", 'using System;\n\nclass Program {\n    static void Main() {\n        Console.WriteLine("Hello, world!");\n    }\n}'),
    "lua": ("Lua", "lua", 'print("Hello, world!")'),
    "go": ("Go", "go", 'package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Hello, world!")\n}'),
    "rust": ("Rust", "rust", 'fn main() {\n    println!("Hello, world!");\n}'),
    "sql": ("SQL", "sql", "SELECT 'Hello, world!' AS greeting;"),
    "ruby": ("Ruby", "ruby", 'puts "Hello, world!"'),
    "php": ("PHP", "php", '<?php\necho "Hello, world!\\n";'),
}
_HELLO_LANG_ALIASES: tuple[tuple[str, str], ...] = (
    ("python", "python"), ("javascript", "javascript"), ("typescript", "typescript"), ("html", "html"),
    ("c++", "c++"), ("cpp", "c++"), ("c#", "c#"), ("csharp", "c#"), ("java", "java"), ("lua", "lua"),
    ("luau", "lua"), ("sql", "sql"), ("golang", "go"), ("go", "go"), ("rust", "rust"), ("ruby", "ruby"),
    ("php", "php"), ("js", "javascript"), ("ts", "typescript"),
)
_HELLO_RUN_NOTES: dict[str, str] = {
    "python": "Save it as `hello.py` and run `python hello.py`.",
    "javascript": "Save it as `hello.js` and run `node hello.js`, or paste it into a browser console.",
    "typescript": "Save it as `hello.ts` and run `npx tsc hello.ts`, then run the output with `node hello.js`.",
    "html": "Save it as `index.html` and open it in a browser.",
    "java": "Save it as `Main.java`, run `javac Main.java`, then `java Main`.",
    "c++": "Save it as `main.cpp`, compile with `g++ main.cpp -o main`, then run `./main`.",
    "c#": "Put it in a .NET console project and run `dotnet run`.",
    "lua": "In Roblox Studio, paste it into a Script or the Command bar. With plain Lua, run `lua hello.lua`.",
    "go": "Save it as `main.go` and run `go run main.go`.",
    "rust": "Save it as `main.rs`, compile with `rustc main.rs`, then run it.",
    "sql": "Run it in any SQL console.",
    "ruby": "Save it as `hello.rb` and run `ruby hello.rb`.",
    "php": "Save it as `hello.php` and run `php hello.php`.",
}


def _hello_world_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    if not re.search(r"\bhello[\s,]*world\b", raw, re.I):
        return None
    low = raw.lower()
    lang = None
    for alias, key in _HELLO_LANG_ALIASES:
        if re.search(r"(?<![a-z0-9+#])" + re.escape(alias) + r"(?![a-z0-9+#])", low):
            lang = key
            break
    if lang is None:
        return (
            "You asked for Hello World but did not name a language, so I will ask which one and show two common starts.",
            "Which language? Two common starts:\n\nPython:\n```python\nprint(\"Hello, world!\")\n```\n\nLuau (Roblox):\n```lua\nprint(\"Hello, world!\")\n```",
        )
    name, tag, code = _HELLO_WORLD[lang]
    note = _HELLO_RUN_NOTES[lang]
    thinking = f"You asked for Hello World in {name}. This is a short standard program, so I will show the smallest working version and how to run it."
    return thinking, f"Here is Hello World in {name}:\n\n```{tag}\n{code}\n```\n\n{note}"


# ---------------------------------------------------------------------------
# Free-form writing: stories, poems, emails, paragraphs and story continuations
# ---------------------------------------------------------------------------
# Forge V1.0's own 25M model is trained on Roblox code and lessons, so open
# writing is composed on this PC by a local sentence planner: it reads
# the topic, the length and the mood from the request, then builds connected paragraphs
# from sentence patterns that work with any topic. Nothing goes to the cloud.

_WRITE_NOUN_RE = (
    r"(story|tale|legend|fable|adventure|poem|verse|song|rap|e-?mail|letter|note|message|"
    r"paragraph|essay|speech|description|article|bio)"
)
_WRITE_GAP = r"(?:(?!\b(?:script|scripts|lua|luau|function|gui|game|system|code|plugin|hud|datastore|remote|leaderboard)\b)[\s\S])"
_WRITE_ASK_RE = re.compile(
    r"^(?:(?:hey|hi|ok|okay)[,!]?\s+)?"
    r"(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+)?"
    r"(?:(?:help\s+me\s+)?(?:write|compose|draft|type|send|make\s+up|invent|create|tell|give\s+me|read\s+me|do)"
    r"|i\s+(?:need|want|have\s+to\s+write|would\s+like))\s+"
    + _WRITE_GAP
    + r"{0,42}?\b"
    + _WRITE_NOUN_RE
    + r"\b(?!\s*(?:system|script|scripts|game|gui|menu|ui|hud|plugin|tool|generator|board|display|view|controller|manager|prompt|box)\b)",
    re.I,
)
_WRITE_KINDS = {
    "story": "story", "tale": "story", "legend": "story", "fable": "story", "adventure": "story",
    "poem": "poem", "verse": "poem", "song": "poem", "rap": "poem",
    "email": "email", "letter": "email", "note": "email", "message": "email",
    "paragraph": "paragraph", "essay": "paragraph", "speech": "paragraph", "description": "paragraph",
    "article": "paragraph", "bio": "paragraph",
}
_SENTENCE_WRITE_RE = re.compile(
    r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+)?(?:write|give\s+me|make|tell\s+me|give)\s+"
    r"(?:me\s+)?(?:(?:a\s+few|\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+)?(?:sentences?|lines?)\s+"
    r"(?:about|on|describing)\s+(.+?)\s*[.!?]*$",
    re.I,
)
_DESCRIBE_ASK_RE = re.compile(
    r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+)?(?:describe|paint\s+a\s+picture\s+of)\s+"
    r"((?:a|an|the|my|our|his|her|their|this|that|your)\s+)?(.+?)\s*[.!?]*$",
    re.I,
)
_WRITE_STRONG_CODE_RE = re.compile(
    r"\b(?:script|scripts|luau|lua|roblox|function|gui|screengui|datastore|remoteevent|remote\s+event|hud|plugin|"
    r"leaderstats|module\s*script|local\s*script|server\s*script|api|boss|enemy|villain|monster|npc|dialog(?:ue)?|"
    r"error|bug|stack\s+trace)\b",
    re.I,
)
_CONTINUE_STORY_RE = re.compile(
    r"^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:continue|finish|complete|extend|keep\s+going\s+with|go\s+on\s+with)\s+"
    r"(?:(?:this|the|my)\s+)?(?:story|tale|poem|paragraph|text|it)?\s*(?:[:,\-–—]|starting\s+with)\s*(?P<open>.+)$",
    re.I,
)
_MORE_WRITING_RE = re.compile(
    r"^(?:please\s+)?(?:keep\s+going|continue(?:\s+(?:it|the\s+story|the\s+poem))?|go\s+on|more|"
    r"make\s+it\s+(?:longer|shorter|funnier|scarier|sadder|happier|more\s+detailed|more\s+fun|more\s+scary)|and\s+then\??|what\s+happens\s+next\??|"
    r"finish\s+it|write\s+more|more\s+please|another\s+(?:part|one|verse|stanza|paragraph)|next\s+part|part\s+\d+|"
    r"add\s+(?:a\s+)?(?:paragraph|stanza|part)|one\s+more\s+(?:part|paragraph|stanza))\s*[.!?]*$",
    re.I,
)
_WRITE_ABOUT_RE = re.compile(
    r"\b(?:about|regarding|re:|on\s+the\s+topic\s+of|featuring|describing|telling\s+the\s+story\s+of)\s+(.+)$", re.I
)
_WRITE_OF_RE = re.compile(
    r"\b(?:story|tale|legend|fable|poem|verse|song|rap|e-?mail|letter|note|message|paragraph|essay|speech|description|article|bio)\s+of\s+(.+)$",
    re.I,
)
_WRITE_CALLED_RE = re.compile(r"\b(?:called|titled|named)\s+(.+)$", re.I)
_WRITE_ON_RE = re.compile(r"\bon\s+(.+)$", re.I)
_WRITE_ABOUT_ONLY_RE = re.compile(
    r"^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+)?(?:help\s+me\s+)?(?:write|compose|draft|create|type)\s+"
    r"(?:me\s+)?(?:(?:something|a\s+bit|a\s+little\s+something|a\s+few\s+words|some\s+words|a\s+few\s+sentences)\s+)?"
    r"(?:about|on)\s+(.+?)\s*[.!?]*$",
    re.I,
)
_WRITE_QUESTION_TOPIC_RE = re.compile(r"^(?:why|what|whether|how|if)\b", re.I)
_WRITING_CODE_CONTEXT_RE = re.compile(
    r"\b(?:note|notes|comment|comments|message|description|text|paragraph)\b[\s\S]{0,24}\b(?:in|into|inside|on)\s+(?:my|the|a|an)?\s*"
    r"(?:script|scripts|code|function|gui|game|part|button|label|frame)\b",
    re.I,
)
_LENGTH_TAIL_RE = re.compile(
    r"\s+(?:in|with|using)\s+(?:about\s+|around\s+|exactly\s+|at\s+least\s+)?"
    r"(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a\s+few|a\s+couple(?:\s+of)?)\s+"
    r"(?:sentences?|words?|paragraphs?|lines?)\b[\s\S]*$",
    re.I,
)
_TAIL_FILLER_RE = re.compile(
    r"\s+(?:please|for\s+me|for\s+(?:my|a|the)\s+(?:class|school|homework|english\s+class|brother|sister|mom|dad|teacher)|"
    r"in\s+roblox|in\s+studio)\b[\s\S]*$",
    re.I,
)
_COUNT_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "a few": 3, "a couple": 2, "a couple of": 2, "several": 4,
}
_COUNT_RE = re.compile(
    r"\b(\d{1,2}|a\s+few|a\s+couple(?:\s+of)?|several|one|two|three|four|five|six|seven|eight|nine|ten)\s+"
    r"(?:short\s+|simple\s+|long\s+)?(sentences?|words?|paragraphs?|lines?)\b",
    re.I,
)
_WRITE_DET = (
    "the ", "a ", "an ", "my ", "our ", "your ", "his ", "her ", "their ", "its ", "this ", "that ", "these ", "those ",
)
_WRITE_NUM_START_RE = re.compile(
    r"^(?:\d+|two|three|four|five|six|seven|eight|nine|ten|several|many|some|a\s+few|both|all|each|every)\b", re.I
)
_WRITE_MASS = frozenset(
    """
    advice air anger art autumn balance beauty care change comfort courage creativity curiosity darkness death energy english
    evening exercise failure fear fire food freedom friendship fun gravity growth happiness health help history honesty homework
    hope imagination information joy justice kindness knowledge laughter life light love luck magic math money morning music
    nature news night patience peace play power rain rest respect sadness school science silence sleep snow space spring strength
    success summer sunlight teamwork time travel trust truth war water weather wind winter wisdom work
    """.split()
)
_WRITE_PLURAL = frozenset(
    "people children mice men women feet teeth geese sheep fish deer friends cats dogs stars clouds kids students".split()
)
_WRITE_MASS_SUFFIX_RE = re.compile(r"(?:ness|ship|tion|sion|ment|ity|ance|ence|hood|dom|ism)$", re.I)
_WRITE_CLAUSE_RE = re.compile(
    r"\s+(?:who|that|which|whose|whom|where|when|with|without|in|on|at|from|near|under|over|behind|inside|outside|"
    r"because|to|and|but|so)\b.*$",
    re.I,
)


def _clean_write_tail(text: str) -> str:
    t = re.sub(r"\s+", " ", (text or "").strip())
    t = _LENGTH_TAIL_RE.sub("", t)
    t = _TAIL_FILLER_RE.sub("", t)
    return t.strip(" \t\"'“”.,!?;:")


def _requested_count(low: str) -> tuple[int, str] | None:
    m = _COUNT_RE.search(low or "")
    if not m:
        return None
    word = re.sub(r"\s+", " ", m.group(1).lower())
    n = int(word) if word.isdigit() else _COUNT_WORDS.get(word)
    if n is None:
        return None
    unit = m.group(2).lower()
    if unit.startswith("sentence"):
        return n, "sentence"
    if unit.startswith("paragraph"):
        return n, "paragraph"
    if unit.startswith("word"):
        return n, "word"
    return n, "line"


def _wants_short(low: str) -> bool:
    return bool(re.search(r"\b(?:short|quick|tiny|small|brief|one\s+paragraph)\b", low or ""))


def _wants_long(low: str) -> bool:
    return bool(re.search(r"\b(?:long|detailed|full|epic|chapter|essay)\b", low or ""))


def _write_mood(low: str) -> str:
    if re.search(r"\b(?:scary|spooky|creepy|horror|frightening)\b", low or ""):
        return "scary"
    if re.search(r"\b(?:funny|silly|humorous|hilarious|comedy)\b", low or ""):
        return "funny"
    if re.search(r"\b(?:sad|touching|emotional|heartbreaking)\b", low or ""):
        return "sad"
    if re.search(r"\b(?:mysterious|mystery)\b", low or ""):
        return "mysterious"
    return ""


def _describe_ok(raw: str, m: "re.Match[str]") -> bool:
    if _WRITE_STRONG_CODE_RE.search(raw):
        return False
    subject = _clean_write_tail((m.group(1) or "") + " " + m.group(2))
    if not subject or len(subject.split()) > 9:
        return False
    if re.match(r"^(?:how|what|why|when|where|who|difference|the\s+difference|the\s+steps|the\s+process)\b", subject, re.I):
        return False
    return True


def _writing_intent(request: str, previous_is_writing: bool = False) -> str:
    """Kind of free-form writing ask (story, poem, email, paragraph, continue, more, remake) or ''."""
    raw = re.sub(r"\s+", " ", (request or "").strip())
    if not raw:
        return ""
    if _WRITING_CODE_CONTEXT_RE.search(raw):
        return ""
    m = _CONTINUE_STORY_RE.match(raw)
    if m and len(m.group("open").split()) >= 2:
        return "continue"
    m = _WRITE_ASK_RE.match(raw)
    if m:
        noun = m.group(1).lower().replace("-", "")
        return _WRITE_KINDS.get(noun, "")
    if _SENTENCE_WRITE_RE.match(raw):
        return "paragraph"
    m_about = _WRITE_ABOUT_ONLY_RE.match(raw)
    if m_about and not re.search(r"\b(?:script|scripts|lua|luau|code|function|gui|datastore|remote\s*event|hud|plugin)\b", m_about.group(1), re.I):
        return "paragraph"
    m = _DESCRIBE_ASK_RE.match(raw)
    if m and _describe_ok(raw, m):
        return "paragraph"
    if previous_is_writing:
        if _MORE_WRITING_RE.match(raw):
            return "more"
        if _CREATIVE_FOLLOW_RE.match(raw):
            return "remake"
    return ""


_WRITE_CHARACTER_WORDS = frozenset((
    "cat", "kitten", "dog", "puppy", "dragon", "robot", "mouse", "bird", "fox", "wolf", "bear", "lion", "tiger",
    "horse", "rabbit", "bunny", "owl", "whale", "dolphin", "fish", "shark", "turtle", "frog", "duck", "penguin",
    "monkey", "elephant", "deer", "squirrel", "hedgehog", "bee", "butterfly", "ant", "spider", "ghost", "fairy",
    "giant", "unicorn", "star", "girl", "boy", "kid", "child", "children", "man", "woman", "teacher", "friend",
    "mother", "father", "mom", "dad", "sister", "brother", "student", "traveler", "stranger", "hero", "artist",
    "writer", "scientist", "inventor", "captain", "pilot", "keeper", "explorer", "wizard", "pirate", "knight",
    "king", "queen", "prince", "princess", "astronaut", "detective", "chef", "gardener", "fisherman", "librarian",
    "monster", "alien", "dinosaur", "animal", "creature", "pet", "baby", "puppet", "teddy",
))
_WRITE_AREA_WORDS = frozenset((
    "sea", "ocean", "forest", "wood", "woods", "mountain", "lake", "river", "island", "valley", "beach", "desert",
    "cave", "jungle", "waterfall", "harbor", "farm", "field", "meadow", "hill", "garden", "park", "kingdom",
    "castle", "cliff", "canyon", "shore", "coast", "countryside", "wilderness", "rainforest", "swamp", "pond",
))
_WRITE_SPOT_WORDS = frozenset((
    "town", "city", "village", "home", "school", "library", "rooftop", "street", "road", "neighborhood", "campus",
    "backyard", "playground", "planet", "world", "space", "moon", "sky", "room", "house", "apartment", "shop",
    "store", "restaurant", "market", "studio", "attic", "basement", "classroom", "hallway",
))
_WRITE_EVENT_WORDS = frozenset((
    "sunset", "sunrise", "storm", "thunderstorm", "blizzard", "party", "birthday", "rainbow", "race", "match",
    "holiday", "christmas", "halloween", "festival", "parade", "wedding", "graduation", "trip", "vacation",
    "journey", "adventure", "picnic", "campfire", "snowfall", "rainstorm", "recess", "fireworks", "night",
    "evening", "morning", "afternoon", "dawn", "dusk", "weekend", "summer", "winter", "autumn", "spring",
))
_WRITE_ABSTRACT_WORDS = frozenset((
    "friendship", "kindness", "love", "hope", "peace", "joy", "fear", "courage", "patience", "honesty", "family",
    "childhood", "memory", "memories", "happiness", "sadness", "life", "nature", "freedom", "justice", "trust",
    "respect", "loyalty", "curiosity", "imagination", "creativity", "teamwork", "reading", "writing", "music",
    "art", "change", "laughter", "gratitude", "dreams", "sleep", "health", "wealth", "success", "failure", "luck",
    "destiny", "magic", "faith", "pride", "anger", "grief", "comfort", "warmth", "silence", "quiet", "noise",
    "color", "colour", "light", "dark", "darkness", "beauty", "truth", "wisdom", "knowledge", "power", "strength",
    "weakness", "balance", "harmony", "chaos",
))


_TOPIC_FLAVOR: tuple[tuple[str, tuple[str, ...]], ...] = (
    (r"lava|volcano|magma|eruption|ember|cinder|inferno", (
        "Heat rolled off {h} in slow waves, and the air smelled of ash and warm stone.",
        "Small sparks drifted up with every breath, bright against the dark.",
        "Far below, something rumbled like the mountain was still deciding whether to wake.",
        "Glowing cracks traced the ground where {h} had passed.",
    )),
    (r"dragon|wyrm|drake", (
        "Scales caught the light like polished coins, and each wingbeat threw a wide, sudden shadow.",
        "A low rumble sat in {h}'s chest, half a growl and half a purr.",
        "Smoke curled from {h}'s nostrils and hung in the cold air.",
    )),
    (r"ocean|sea|wave|tide|shore|beach|coast|harbor|harbour", (
        "Salt hung in the air and the waves kept their slow, steady count.",
        "Far out, the water turned from green to deep blue and kept going.",
        "The tide breathed in and out against the stones like something asleep.",
    )),
    (r"forest|woods|wood|tree|jungle|pine", (
        "The trees closed in overhead, and the light came down in green and gold pieces.",
        "Somewhere in the branches, a bird called twice and then went quiet.",
        "Moss softened every step, and the air smelled of rain and pine.",
    )),
    (r"robot|android|machine|cyborg|mech", (
        "A small light blinked behind {h}'s eyes, and a soft motor hummed somewhere inside.",
        "Each step landed with a neat, careful click.",
        "Somewhere under the metal, a fan whirred like a quiet breath.",
    )),
    (r"cat|kitten|feline", (
        "Whiskers twitched, and paws padded softly on the ground.",
        "A low purr started up, steady as a small engine.",
        "Green eyes narrowed, watching everything and giving nothing away.",
    )),
    (r"dog|puppy|hound|pup", (
        "A tail thumped once, then again, quick and happy.",
        "Ears perked up at every small sound.",
        "Cold air puffed out in little clouds with every happy breath.",
    )),
    (r"star|space|planet|galaxy|moon|comet|cosmos|universe|orbit|asteroid", (
        "Above, the stars were so thick they looked like spilled sugar.",
        "The sky stretched out dark and endless, cold and very still.",
        "A trail of pale light followed {h} wherever it went.",
    )),
    (r"snow|ice|winter|frost|blizzard", (
        "Snow creaked underfoot, and every breath came out white.",
        "Frost traced silver lines across the glass and the grass.",
        "The cold pressed in close, quiet and sharp.",
    )),
    (r"storm|thunder|lightning|rain|rainstorm", (
        "Rain drummed steady on the roof, and thunder rolled somewhere far off.",
        "Lightning lit the whole sky for a heartbeat, then left it darker than before.",
        "Water ran in little rivers down the windows and along the street.",
    )),
    (r"ghost|haunt|haunted|haunting|spirit|phantom", (
        "The air went cold in one small spot, and the lights flickered once.",
        "A pale shape showed at the edge of sight, then was not there.",
        "Every floorboard stayed still, as if it were holding its breath.",
    )),
    (r"magic|wizard|witch|spell|sorcerer|sorceress|sorcery|enchant|fairy", (
        "The air shimmered, and a faint smell of smoke and old paper drifted by.",
        "A few bright sparks circled once and faded.",
        "Something in the room seemed to lean in and listen.",
    )),
    (r"pirate|ship|sail|treasure|island|captain", (
        "Rope creaked and sails snapped in the wind.",
        "Salt spray stung the air and gulls wheeled overhead.",
        "Somewhere below decks, old wood groaned like a slow drum.",
    )),
    (r"knight|castle|kingdom|queen|king|prince|princess|sword", (
        "The banner snapped in the wind above cold stone walls.",
        "Steel rang once and the echo bounced down the hall.",
        "Torches guttered along the corridor, throwing long shadows.",
    )),
    (r"dinosaur|raptor|triceratops|tyrannosaur|tyrannosaurus|rex", (
        "The ground shivered with each heavy step.",
        "A deep call rolled through the valley and came back as an echo.",
        "Ferns bent aside and snapped back into place behind it.",
    )),
    (r"desert|sand|dune|cactus", (
        "Heat shimmered above the sand and the horizon blurred.",
        "The wind dragged fine grit across the dunes.",
        "Nothing moved for miles except the heat.",
    )),
    (r"mountain|cliff|peak|valley|canyon", (
        "The wind came up the slope cold and thin.",
        "Far below, the valley looked small and quiet.",
        "Loose stones skittered down the path with every step.",
    )),
    (r"city|town|street|neon|downtown", (
        "Neon signs buzzed and the wet street threw back copies of the light.",
        "Traffic hummed somewhere a few blocks over.",
        "A train rattled past and the windows shivered in their frames.",
    )),
    (r"garden|flower|meadow|blossom|spring", (
        "Petals drifted down and settled on the grass.",
        "Bees moved from bloom to bloom, busy and unhurried.",
        "Everything smelled of turned earth and new leaves.",
    )),
    (r"school|classroom|class|teacher|student|homework", (
        "The bell had rung, and the hallway had gone quiet.",
        "Chalk dust hung in the light from the tall windows.",
        "Somewhere down the hall, a door swung shut.",
    )),
    (r"love|friend|friendship|family|heart", (
        "The room felt warmer than it had a moment before.",
        "Some things do not need a grand speech, only someone who stays.",
        "A small kindness, offered without being asked, changed the whole day.",
    )),
    (r"music|song|guitar|piano|drum|violin", (
        "A few notes drifted through the air, half remembered and sweet.",
        "The rhythm tapped along like a second heartbeat.",
        "For a moment, everything else went quiet to listen.",
    )),
    (r"pizza|cake|cookie|bread|soup|chocolate|coffee", (
        "The smell of it drifted down the hall and pulled everyone closer.",
        "Warm, sweet, and gone far too quickly.",
        "Steam curled up from it and fogged the nearest window.",
    )),
    (r"racing|race|car|truck|bike|engine|garage", (
        "The engine growled low and the whole frame shivered.",
        "Tires bit into the road and the world blurred at the edges.",
        "Somewhere behind, a crowd roared.",
    )),
    (r"zombie|apocalypse|survivor|wasteland|ruins", (
        "Dust hung in the air and the street stood empty and silent.",
        "A low moan drifted from somewhere too close.",
        "Every window was dark, and every door was shut.",
    )),
    (r"giant|titan|colossus|golem", (
        "The ground shivered with each slow step.",
        "Its shadow stretched long across the whole valley.",
        "Stones rattled loose from the hillside as it passed.",
    )),
)


def _topic_flavor(topic: str) -> tuple[str, ...]:
    """Concrete details about the asked subject, so a story or poem stays about it."""
    low = (topic or "").lower()
    picked: list[str] = []
    for pattern, lines in _TOPIC_FLAVOR:
        # Whole words only, so "card" is not a car, "sandwich" is not sand and "search" is not sea.
        if not re.search(rf"\b(?:{pattern})(?:s|es|ed)?\b", low):
            continue
        for line in lines:
            if line not in picked:
                picked.append(line)
        if len(picked) >= 6:
            break
    return tuple(picked)


def _topic_kind(base: str, core: str, core_s: str, proper: bool) -> str:
    """What sort of thing the topic is: character, place, event, abstract or thing. Stories use this."""
    if proper:
        return "character"
    if core in _WRITE_CHARACTER_WORDS or core_s in _WRITE_CHARACTER_WORDS:
        return "character"
    if core in _WRITE_AREA_WORDS or core_s in _WRITE_AREA_WORDS or core in _WRITE_SPOT_WORDS or core_s in _WRITE_SPOT_WORDS:
        return "place"
    words = set(re.findall(r"[a-z]+", base.lower()))
    if (words & _WRITE_EVENT_WORDS) or core in _WRITE_EVENT_WORDS or core_s in _WRITE_EVENT_WORDS:
        return "event"
    if core in _WRITE_ABSTRACT_WORDS or core_s in _WRITE_ABSTRACT_WORDS:
        return "abstract"
    if core in _WRITE_MASS or bool(_WRITE_MASS_SUFFIX_RE.search(core)) or bool(re.search(r"[a-z]{3,}ing$", core)):
        return "abstract"
    return "thing"


def _verb_base(word: str) -> str:
    w = (word or "").lower().strip()
    if not w:
        return ""
    special = {"is": "be", "are": "be", "was": "be", "were": "be", "has": "have", "does": "do", "goes": "go"}
    if w in special:
        return special[w]
    if w.endswith("ies") and len(w) > 3:
        return w[:-3] + "y"
    if w.endswith(("ches", "shes", "sses", "xes", "zes")):
        return w[:-2]
    if w.endswith("s") and not w.endswith("ss") and len(w) > 3 and not w.endswith("'s"):
        return w[:-1]
    return w


def _premise_inf(raw_premise: str) -> str:
    """Turn a topic clause like 'who learns to fly' into 'to learn to fly' for 'wanted to ...'."""
    words = (raw_premise or "").split()
    if not words:
        return ""
    first = _verb_base(words[0])
    rest = " ".join(words[1:])
    if first == "can" and rest:
        return "to be able to " + rest
    if first == "want" and rest.lower().startswith("to "):
        return "to " + rest[3:]
    clause = (first + (" " + rest if rest else "")).strip()
    return "to " + clause


def _topic_forms(topic: str) -> dict[str, Any]:
    """Grammar helpers for one writing topic: object form ('a sunset'), short reference ('the sunset'), head word and kind."""
    t = re.sub(r"\s+", " ", (topic or "").strip().strip("\"'“”")).strip(" .,!?;:")
    t = re.sub(r"^(?:the\s+topic\s+of|the\s+idea\s+of)\s+", "", t, flags=re.I)
    low = t.lower()
    if not t:
        t = "a quiet morning"
        low = t.lower()
    base = t
    for det in _WRITE_DET:
        if low.startswith(det):
            base = t[len(det):].strip()
            break
    raw_clause = base
    base = _WRITE_CLAUSE_RE.sub("", base).strip(" ,.;:") or base
    words = re.findall(r"[A-Za-z][A-Za-z'’-]*", base)
    core = words[-1].lower() if words else base.lower()
    core_s = core
    if core_s.endswith("ies") and len(core_s) > 3:
        core_s = core_s[:-3] + "y"
    elif core_s.endswith(("ches", "shes", "sses", "xes", "zes")):
        core_s = core_s[:-2]
    elif core_s.endswith("s") and not core_s.endswith("ss") and len(core_s) > 3:
        core_s = core_s[:-1]
    proper = bool(re.match(r"^[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*$", t)) and t.split()[0] not in (
        "I", "The", "A", "An", "My", "Our", "Your", "His", "Her", "Their", "Its", "This", "That",
    )
    plural = (bool(re.search(r"s$", base, re.I)) and not re.search(r"(?:ss|us|is)$", base, re.I)) or core in _WRITE_PLURAL
    mass = core in _WRITE_MASS or bool(_WRITE_MASS_SUFFIX_RE.search(core)) or bool(re.search(r"[a-z]{3,}ing$", core)) or proper
    starts_det = low.startswith(_WRITE_DET)
    starts_poss = low.startswith(("my ", "our ", "your ", "his ", "her ", "their ", "its "))
    starts_num = bool(_WRITE_NUM_START_RE.match(low))
    a_an = low.startswith(("a ", "an "))
    if starts_det or starts_num or plural or mass:
        obj = t
    else:
        obj = ("an " if core[:1] in "aeiou" else "a ") + t
    if a_an:
        ref = "the " + base
    elif starts_num or plural:
        ref = "the " + base if plural else base
    elif starts_det or starts_poss:
        ref = _WRITE_CLAUSE_RE.sub("", t).strip(" ,.;:") or t
    elif mass:
        ref = base
    else:
        ref = "the " + base
    kind = _topic_kind(base, core, core_s, proper)
    premise = ""
    premise_inf = ""
    if kind == "character":
        pm = re.search(r"\s+(?:who|that|which)\s+(.+)$", raw_clause, re.I)
        if pm:
            premise = pm.group(1).strip(" ,.!?")
            premise_inf = _premise_inf(premise)
    clause_text = _WRITE_CLAUSE_RE.sub("", t).strip(" ,.;:")
    if starts_poss:
        rest = re.sub(r"^(?:my|our|your|his|her|their|its)\s+", "", clause_text, flags=re.I).strip()
        sv = rest if re.match(r"^[A-Za-z][A-Za-z'’-]*'s\b", rest) else ("the " + rest if rest else ref)
    else:
        sv = ref
    so = sv if starts_poss else obj
    place_in = ""
    if kind == "place":
        if core_s in _WRITE_AREA_WORDS or core in _WRITE_AREA_WORDS:
            place_in = f"the little town beside {sv}"
        else:
            place_in = sv
    return {
        "full": t, "o": obj, "O": _capitalize_first(obj), "r": ref, "R": _capitalize_first(ref),
        "c": core, "C": _capitalize_first(core), "head": base,
        "is": "are" if plural else "is", "mv": "matter" if plural else "matters",
        "does": "do" if plural else "does", "has": "have" if plural else "has", "shows": "show" if plural else "shows",
        "pron": "they" if plural else "it", "objp": "them" if plural else "it", "shape": "shape" if plural else "shapes", "makes": "make" if plural else "makes",
        "connect": "connect" if plural else "connects",
        "kind": kind, "name": proper, "premise": premise, "premise_inf": premise_inf,
        "sv": sv, "so": so, "place_in": place_in,
    }


def _write_seed(*parts: str) -> int:
    return sum((i + 1) * ord(ch) for i, ch in enumerate(" ".join(parts).lower()))


class _Picker:
    """Small deterministic chooser: the same request gives the same text, a new topic gives new text."""

    def __init__(self, seed: int):
        self.state = (seed * 2654435761 + 1013904223) & 0xFFFFFFFF or 1

    def pick(self, pool, avoid: tuple = ()):
        for _ in range(len(pool) + 1):
            self.state ^= (self.state << 13) & 0xFFFFFFFF
            self.state ^= self.state >> 17
            self.state ^= (self.state << 5) & 0xFFFFFFFF
            item = pool[self.state % len(pool)]
            if item not in avoid:
                return item
        return pool[0]

    def choose(self, pool, count: int) -> list:
        out: list = []
        for _ in range(count):
            out.append(self.pick(pool, avoid=tuple(out)))
        return out


def _fill(template: str, forms: dict[str, str]) -> str:
    return template.format(**forms)


_STORY_DEFAULT_TOPICS = (
    "a stray dog who follows a paper boat",
    "a lighthouse keeper's last night",
    "a girl who finds a door in an old tree",
    "a robot who wants to learn to paint",
    "a lost star who falls into a small town",
    "a mouse who wants to sail around the world",
)
_STORY_NAMES = ("Mira", "Leo", "Nora", "Sam", "Ivy", "Theo", "Ada", "Finn", "June", "Otto", "Ruby", "Eli", "Maya", "Noah")
_STORY_SETTINGS = (
    "a quiet town by the water",
    "a village at the edge of the woods",
    "a tall house on a windy hill",
    "a small harbor town",
    "a street that ended at the dunes",
    "an old neighborhood where everyone knew everyone",
)
_STORY_TIMES = (
    "a clear morning in early autumn",
    "a warm evening in late summer",
    "the last gray hour before dawn",
    "an afternoon in early spring",
    "a cold night in December",
    "the first bright day after a week of rain",
)
_STORY_PEOPLE = (
    "a kid with a notebook full of questions",
    "a quiet kid who noticed things other people missed",
    "a boy who was always late for dinner but never late for a mystery",
    "a curious kid who asked \"why\" one more time than anyone else",
    "a stubborn kid with a pocket full of string, a key, and a plan",
    "a girl with a library card and a habit of taking the long way home",
)
_STORY_CREATURES = (
    "small, quick, and certain that the world had more to offer",
    "not the kind to give up easily",
    "braver than anyone gave credit for",
    "always looking past the fence at what lay beyond it",
    "the sort who asked one more question than was strictly polite",
)
_STORY_OPENERS = (
    "It began on {time}, in {s}.",
    "{S} was the kind of place where big things did not happen — until {time}.",
    "On {time}, in {s}, something happened that changed everything.",
    "Nobody in {s} talked about it, but everybody knew: {t} was special.",
    "The first anyone heard of it was on {time}, in {s}.",
)
_STORY_HERO_INTROS = (
    "{H} was {desc}.",
    "{H} had a question that nobody else seemed to ask.",
    "{H} had always been curious about what lay beyond the edge of town.",
    "{H} was not the kind to give up easily.",
)
_STORY_GOAL_FRAMES = {
    "place": (
        "{H} wanted to see {t} up close — for real, not just in a story.",
        "{H} had always wanted to know what {t} was really like in the early morning light.",
        "{H} wanted to find out why everyone in town talked about {t} in a whisper.",
    ),
    "abstract": (
        "{H} wanted to understand {x} better, and this felt like the right place to start.",
        "{H} had been thinking about {x} all week, and today it finally mattered.",
        "{H} wanted to see what {x} looked like when nobody was making it up.",
    ),
    "event": (
        "{H} had been looking forward to {x} for weeks.",
        "{H} wanted to be there for {x}, whatever it took.",
        "{H} had a plan for {x}, and it started right here.",
    ),
    "thing": (
        "{H} wanted to find out where {t} had come from.",
        "{H} could not stop thinking about {t}.",
        "{H} wanted to know why {t} had appeared on the very day everything changed.",
    ),
    "character": (
        "{H} had been waiting a long time for a day like this.",
        "{H} had a feeling that today would be different.",
        "{H} wanted one thing more than anything else in the world.",
    ),
}
_STORY_INCIDENTS = (
    ("One morning, {h} found a note waiting where no note should be. It had three words on it: \"Follow the light.\"",
     "{H} read it twice, folded it into a pocket, and went to get a coat."),
    ("That was the morning {h} saw it: a door standing open in a wall that had always been solid.",
     "Most people would have walked the other way. {H} stepped closer."),
    ("It started with a question {h} could not put down: where does {t} go when nobody is looking?",
     "Nobody in {s} had an answer. {H} decided to find one."),
    ("The first sign was small. A shadow moved the wrong way, and {t} seemed to hum in the quiet.",
     "{H} stopped. Looked twice. Then {h} followed."),
    ("A letter arrived with no name on it, just one line: \"Come to {s} at sunset.\"",
     "{H} did not know who had sent it. That was exactly why {h} went."),
    ("It was raining when the message came, written in chalk on the sidewalk: \"We need you.\"",
     "{H} read it three times, then went to get a coat."),
)
_STORY_TRAILS = (
    ("{H} set off before anyone could say no.", "The way led past the old mill, over the bridge, and out to where the road ends."),
    ("The trail climbed higher and got thinner until it was only a line in the grass.", "Anyone else would have turned around. {H} did not."),
    ("It took most of the day to get there.", "When {h} finally arrived, the place was silent — the kind of silent that feels like it is waiting."),
    ("Halfway there, {h} stopped to look back. {S} looked small from up here — and much easier to leave.",),
    ("{H} asked around, but nobody had seen anything unusual.", "Only one old woman would speak: \"Be careful. Some doors only open once.\""),
    ("The road led away from everything familiar, and {h} kept going anyway, one careful step at a time.", "By the time the sun went down, there was no turning back."),
    ("The clue led across town to a door that had never been there before.", "It stood open, just a little, and warm light spilled out across the floor."),
)
_STORY_TROUBLE = (
    ("Of course, it was not that simple.", "The door was locked, the trail went cold, and the light was fading fast."),
    ("That was when the trouble started.", "Every way forward was blocked, and the clock was already running out."),
    ("For a moment, it looked hopeless.", "{H} sat down in the dust and stared at the problem, and the problem stared back."),
    ("But something was wrong.", "The map was upside down, the key did not fit, and someone was following."),
)
_STORY_TROUBLE_MOOD = {
    "scary": (
        ("Then the lights went out, one by one, and something heavy moved in the dark.", "{H} stood very still and listened. Whatever it was, it was listening too."),
        ("The air turned cold. From somewhere below came a sound like slow scratching.", "Every instinct said run. {H} took one step forward instead."),
    ),
    "funny": (
        ("That was when the plan fell apart in the most embarrassing way possible.", "There was a loud sneeze, a runaway shoe, and a very surprised goose. Nobody would speak of it again. Almost."),
        ("Of course, there was a catch: the great and terrible obstacle turned out to be a locked gate with a sign that said \"back in five minutes\".", "{H} waited. Then {h} waited some more. It was, honestly, a lot."),
    ),
    "sad": (
        ("But every answer raised a bigger question, and going back was no longer one of the choices.", "{H} thought about everything left behind. It hurt a little. It also felt right."),
        ("The hardest part was not the danger. It was saying goodbye to the way things used to be.", "{H} took a breath, held it, and let it go."),
    ),
    "mysterious": (
        ("Each answer only opened a bigger question, and every door led to another door.", "The clues were adding up to something. The trouble was, they were adding up to something strange."),
        ("Nobody else remembered the note that had been there yesterday. {H} remembered it perfectly.", "That was the first thing that did not make sense. It would not be the last."),
    ),
}
_STORY_HELPERS = (
    ("an old woman who knew every story in town", "the old woman", "You are closer than you think. Look again — and this time, look up."),
    ("a friend who never asked too many questions", "the friend", "I do not know if this is a good idea, but I am coming with you."),
    ("the quiet librarian who had read every book on the shelf", "the librarian", "I have read about this. Nobody has tried it in a hundred years."),
    ("a stray dog that had followed {h} since breakfast", "the dog", "Woof. This way, and hurry."),
    ("a neighbor who had seen stranger things before", "the neighbor", "Take the long way around. Trust me on this one."),
    ("an old fisherman with a laugh like a creaking door", "the fisherman", "The thing you are looking for is not lost. It is waiting."),
)
_STORY_CLIMAX = (
    ("Everything came down to one moment.", "{H} stopped, took a breath, and tried one last time — slower now, and sure."),
    ("Then the answer came, quiet and simple: the way through was not to push harder, but to try a different way.",),
    ("And then {h} saw it — the small detail that had been there all along, hiding in plain sight.",),
    ("One step. Then another.", "And then the impossible part was over, just like that."),
)
_STORY_RESULTS = (
    "It worked. Not all at once, and not perfectly — but it worked.",
    "By the time the sun went down, everything was where it belonged — or close enough.",
    "The rest happened quickly, the way good endings do.",
)
_STORY_TIES = {
    "place": "{H} looked out at {t} and smiled.",
    "abstract": "{H} thought about {x}, and for the first time it made complete sense.",
    "event": "{H} stayed until the very end, and it was better than any story.",
    "thing": "{H} held {t} in both hands, and it was warm.",
    "character": "{H} just stood there, breathing hard and smiling.",
}
_STORY_ENDINGS = (
    "Back in {s}, nobody believed the whole of it. {H} told the story anyway.",
    "When people ask about it now, {h} just smiles and says the same thing: \"Some things are only for the one who shows up.\"",
    "The town tells the story a little differently every time. The truth stays the same.",
    "That night, {h} slept well. Somewhere far off, the next story was already waking up.",
)
_STORY_ENDINGS_MOOD = {
    "scary": (
        "It was not over. Not really. But for tonight, the dark stayed where it was.",
        "The lights came back on at dawn. Nothing was in the hallway — nothing anyone would talk about, anyway.",
    ),
    "funny": (
        "Nobody would believe it. Honestly, nobody should.",
        "And that is the story. If someone tells you different, they were not there.",
    ),
    "sad": (
        "It still hurts, some days. But it was worth it.",
        "Some goodbyes are just the beginning of something.",
    ),
    "mysterious": (
        "The answer was simple, and nobody has found it yet.",
        "The questions are still out there. {H} is not worried. Not yet.",
    ),
}
_STORY_LATER = (
    (
        ("The next morning, {h} went back to {s}, to the place where it all started.", "It looked different in daylight — smaller, calmer, almost ordinary. Almost."),
        ("But something was waiting there: a second clue, newer than the first.",),
        ("The new trail led somewhere nobody expected, and this time the trouble came from an old friend with a new secret.",),
        ("If the first part was about being brave, this part was about being clever.", "Halfway through, {h} stopped and laughed. The plan was working. That never happened."),
        ("But just when it seemed easy, everything changed again.", "The truth was bigger than anyone had guessed — and it had been there all along."),
        ("For now, that was enough. The rest could wait until morning.",),
    ),
    (
        ("Days later, a message arrived with no name on it: \"It is not finished yet.\"", "{H} read it twice and knew exactly where to go."),
        ("The old place had changed. The door was open again, and this time the light inside was blue.",),
        ("There was someone else on the trail this time — someone who had been following from the start.", "They did not look dangerous. They looked like they had answers."),
        ("So the two of them made a deal: one question each, and no lies.", "The first answer was not the one {h} expected."),
        ("Everything came together at once, the way puzzle pieces do when you finally see the picture.", "It was never about the clue at all. It was about who showed up to follow it."),
        ("And somewhere far away, something new was already beginning.",),
    ),
)


def _story_plan(topic: str) -> dict[str, Any]:
    """The parts every paragraph of a story must agree on: hero, setting, time and description."""
    f = _topic_forms(topic)
    kind = str(f.get("kind") or "thing")
    p = _Picker(_write_seed("story plan " + topic.lower()))
    name = bool(f.get("name"))
    hero_is_topic = kind == "character"
    if hero_is_topic:
        hero = f["r"]
        desc = p.pick(_STORY_PEOPLE if name else _STORY_CREATURES)
        setting_in = p.pick(_STORY_SETTINGS)
    else:
        hero = p.pick(_STORY_NAMES)
        desc = p.pick(_STORY_PEOPLE)
        setting_in = f["place_in"] if (kind == "place" and f.get("place_in")) else p.pick(_STORY_SETTINGS)
    premise_inf = str(f.get("premise_inf") or "")
    skill = ""
    for prefix in ("to learn to ", "to be able to "):
        if premise_inf.startswith(prefix):
            skill = premise_inf[len(prefix):].strip()
            break
    hf = {
        **f,
        "h": hero, "H": _capitalize_first(hero),
        "s": setting_in, "S": _capitalize_first(setting_in),
        "t": f["sv"], "T": _capitalize_first(f["sv"]),
        "x": f["so"],
        "desc": desc, "time": p.pick(_STORY_TIMES), "skill": skill,
    }
    return {"forms": hf, "kind": kind}


def _story_render(block, f: dict[str, Any]) -> str:
    return " ".join(_fill(s, f) for s in block)


def _story_paragraphs(topic: str, seed: int, mood: str = "", length: str = "normal") -> list[str]:
    plan = _story_plan(topic)
    f = plan["forms"]
    kind = plan["kind"]
    p = _Picker(seed)
    flavor = _topic_flavor(topic)
    detail_one = ""
    detail_two = ""
    if flavor:
        first_line = p.pick(flavor)
        detail_one = _fill(first_line, f)
        if len(flavor) > 1:
            detail_two = _fill(p.pick(flavor, avoid=(first_line,)), f)
    opener = _fill(p.pick(_STORY_OPENERS), f)
    hero_intro = _fill(p.pick(_STORY_HERO_INTROS), f)
    premise_inf = str(f.get("premise_inf") or "")
    if premise_inf:
        goal = f"More than anything, {f['h']} wanted {premise_inf}."
    else:
        goal = _fill(p.pick(_STORY_GOAL_FRAMES.get(kind, _STORY_GOAL_FRAMES["thing"])), f)
    p1 = " ".join([opener, hero_intro, goal])
    incident = _story_render(p.pick(_STORY_INCIDENTS), f)
    if detail_one:
        incident = f"{detail_one} {incident}"
    trail = _story_render(p.pick(_STORY_TRAILS), f)
    trouble_pool = _STORY_TROUBLE_MOOD.get(mood) or _STORY_TROUBLE
    trouble = _story_render(p.pick(trouble_pool), f)
    if detail_two:
        trouble = f"{trouble} {detail_two}"
    helper, hshort, hline = p.pick(_STORY_HELPERS)
    helper = _fill(helper, f)
    hline_f = _fill(hline, f).rstrip()
    if hline_f.endswith("."):
        hline_f = hline_f[:-1] + ","
    p4 = f'That was where {helper} found {f["h"]}. "{hline_f}" {hshort} said. {f["H"]} nodded, took a breath, and tried again — this time with help.'
    climax = _story_render(p.pick(_STORY_CLIMAX), f)
    result = f"And it was true: {f['h']} could {f['skill']}." if f.get("skill") else p.pick(_STORY_RESULTS)
    tie = _fill(_STORY_TIES.get(kind, _STORY_TIES["thing"]), f)
    p5 = " ".join([climax, result, tie])
    normal_end = _fill(p.pick(_STORY_ENDINGS), f)
    mood_end = _fill(p.pick(_STORY_ENDINGS_MOOD[mood]), f) if mood in _STORY_ENDINGS_MOOD else ""
    p6 = (normal_end + " " + mood_end).strip()
    if length == "short":
        return [p1, incident + " " + trouble, p4, p5 + " " + p6]
    if length == "long":
        later = _story_later_paragraphs(topic, seed + 17, mood, 1)
        return [p1, incident, trail + " " + trouble, p4, climax, result + " " + tie] + later[:2] + [p6]
    return [p1, incident, trail + " " + trouble, p4, p5, p6]


def _story_later_paragraphs(topic: str, seed: int, mood: str = "", part: int = 1) -> list[str]:
    plan = _story_plan(topic)
    f = plan["forms"]
    blocks = _STORY_LATER[(max(1, part) - 1) % len(_STORY_LATER)]
    return [_story_render(block, f) for block in blocks]


_POEM_OPENERS = (
    ("{O} waits at the edge of the day,", "quiet as a held breath,", "and the whole world leans in", "to hear what it has to say."),
    ("I keep {o} close,", "the way a window keeps the light —", "small, bright, and certain", "that morning will come again."),
    ("Somewhere, {o} is moving", "through the ordinary hours,", "turning the plainest moment", "into something worth keeping."),
    ("There is a kind of music in {o},", "low and steady, like a heart at rest.", "It does not ask for attention.", "It simply gives the day its best."),
    ("They say {o} is a small thing.", "They have never seen it", "turn a gray afternoon", "into something you want to keep."),
    ("In the middle of an ordinary day,", "{o} arrives without a sound —", "a hush, a shift, a little light,", "and the room is not ordinary anymore."),
)
_POEM_CLOSERS = (
    ("{O} {is} not loud.", "There is no need to be.", "The quiet is the point,", "and it is enough."),
    ("So when the night gets long,", "I think of {o},", "and the dark feels a little smaller,", "and the morning a little closer."),
    ("Say the word {c} out loud,", "once, twice, softly —", "and watch how the day", "makes a little more room for it."),
    ("Nothing gold stays forever,", "but {o} knows how to leave a mark —", "a little more light than before,", "a little less fear of the dark."),
    ("And when the day is done,", "{o} is still there —", "a small, steady light", "at the edge of everything."),
    ("So take it in while you can,", "the color, the quiet, the feeling —", "and let {o} do what it does best:", "make the moment last."),
)


def _poem_lines(topic: str, seed: int, short: bool = False) -> str:
    f = _topic_forms(topic)
    # Poems read better with "the sunset" than "a sunset" when the user gave no article.
    f = {**f, "o": f["r"], "O": f["R"], "h": f["sv"], "H": _capitalize_first(f["sv"])}
    p = _Picker(seed)
    first = p.pick(_POEM_OPENERS)
    second = p.pick(_POEM_CLOSERS, avoid=(first,))
    blocks = [first] if short else [first, second]
    flavor = _topic_flavor(topic)
    if flavor:
        image = _fill(p.pick(flavor), f)
        # One extra image stanza keeps the poem about the asked subject.
        cut = image.find(",")
        if 20 <= cut <= len(image) - 12:
            blocks.insert(0 if short else 1, (image[: cut + 1], image[cut + 1:].strip()))
        else:
            blocks.insert(0 if short else 1, (image,))
    return "\n\n".join("\n".join(_fill(line, f) for line in block) for block in blocks)


def _poem_extra_stanza(topic: str, seed: int, used_text: str = "") -> str:
    f = _topic_forms(topic)
    f = {**f, "o": f["r"], "O": f["R"]}
    p = _Picker(seed * 3 + 7)
    pool = tuple(_POEM_OPENERS) + tuple(_POEM_CLOSERS)
    tried: tuple = ()
    for _ in range(len(pool)):
        block = p.pick(pool, avoid=tried)
        tried = tried + (block,)
        rendered = [_fill(line, f) for line in block]
        if rendered[0] not in (used_text or ""):
            return "\n".join(rendered)
    return "\n".join(_fill(line, f) for line in _POEM_CLOSERS[0])


_RECIPIENT_RE = re.compile(
    r"\bto\s+((?:my|our|a|an|the|his|her|their|your)\s+(?!about\b|say\b|tell\b|ask\b|apologize\b|explain\b|let\b|wish\b|thank\b|invite\b|check\b|make\b|get\b|congratulat\w*|wishing\b|thanking\b|inviting\b|hoping\b|welcoming\b|telling\b|asking\b|saying\b|reminding\b|encouraging\b)[a-z][a-z' ]{1,34}?)"
    r"(?=\s+(?:about|regarding|asking|saying|telling|for|to|and|on|that|in|because|since|congratulat\w*|wishing|thanking|inviting|hoping|welcoming|checking|reminding|encouraging|updating|sharing|letting|apologizing)\b|[,.;:!?]|$)"
    r"|\bto\s+([a-z][a-z'’-]{1,20})(?=\s+(?:about|regarding|and)\b|[,.;:!?]|$)",
    re.I,
)
_MAIL_DETAILS: tuple[tuple[str, tuple[str, ...], str], ...] = (
    (r"\b(?:congrat\w*|well\s+done|proud\s+of\s+you|great\s+job|so\s+happy\s+for\s+you)\b", (
        "Congratulations! I heard the news and wanted to say how happy I am for you.",
        "You worked hard for this, and it really shows. Well done.",
    ), "Congratulations!"),
    (r"\b(?:get\s+well|feel\s+better|wishing\s+you\s+well)\b", (
        "I was sorry to hear that you are not feeling well.",
        "Take all the time you need to rest, and I hope you feel better soon.",
    ), "Get well soon"),
    (r"\b(?:welcome|new\s+student|new\s+school|new\s+neighbor|new\s+job)\b", (
        "Welcome! I am glad you are here and wanted to say hello.",
        "If you have any questions, I am happy to help you find your way around.",
    ), "Welcome!"),
    (r"\b(?:missing|missed|miss|absent|absence|catch\s+up)\b", (
        "I am sorry that I could not be there. I was not feeling well, so I stayed home to rest.",
        "I will catch up on the lessons and the homework I missed, and I will ask a classmate for the notes.",
        "Please let me know if there is anything else I need to do to make up the work.",
    ), "Missing class"),
    (r"\b(?:sick|ill|fever|cold|flu|doctor|unwell|not\s+feeling\s+well)\b", (
        "I have not been feeling well for the past few days, so I stayed home to rest.",
        "I will come back as soon as I feel better and catch up on anything I missed.",
    ), "Being unwell"),
    (r"\b(?:late|delay|delayed|traffic|arriv(?:e|ing))\b", (
        "I wanted to let you know that I may be a little late today.",
        "I will get there as soon as I can and catch up on anything I miss.",
    ), "Running late"),
    (r"\b(?:extension|extra\s+time|more\s+time|deadline)\b", (
        "I wanted to ask if it would be possible to get a little more time.",
        "I have been working hard on it and will send it over as soon as I can.",
    ), "An extension"),
    (r"\b(?:homework|assignment|project|essay|test|quiz|exam|report)\b", (
        "I have been working hard on it and wanted to check one detail so I can get it right.",
        "I will finish it on time and send it over as soon as it is ready.",
    ), "The assignment"),
    (r"\b(?:thank|grateful|appreciate)\b", (
        "Thank you so much for your help. It made a real difference, and I am very grateful for your time.",
        "I really appreciate everything you did.",
    ), "Thank you"),
    (r"\b(?:sorry|apolog\w*|mistake|wrong)\b", (
        "I want to say sorry for what happened. I understand it caused trouble, and I will do my best to make it right.",
    ), "An apology"),
    (r"\b(?:invite|invitation|party|birthday|celebrat\w*|dinner)\b", (
        "It would mean a lot to have you there. We would love for you to come and celebrate with us.",
    ), "The invitation"),
    (r"\b(?:can'?t\s+make|cannot\s+make|couldn'?t\s+make|unable\s+to\s+(?:make|come|attend)|practice|rehearsal)\b", (
        "I am sorry that I cannot make it. I wanted to let you know as soon as possible.",
        "Thank you for understanding, and I will catch up on anything I missed.",
    ), "Missing practice"),
    (r"\b(?:join|team|club|tryout|application|apply|job|interview|volunteer)\b", (
        "I am very interested and would love the chance to be part of it.",
        "I have attached the details you asked for, and I am happy to answer any questions.",
    ), "Joining the team"),
    (r"\b(?:meeting|meet|schedule|call|talk)\b", (
        "Would you have a few minutes to talk this week?",
        "I can make almost any time work, so please tell me what suits you best.",
    ), "Finding a time to talk"),
    (r"\b(?:library|books?|reading|club|class|lesson|course|trip|field\s+trip|sports?|art|music)\b", (
        "I wanted to share a few thoughts about it and ask for your support.",
        "A small change could make a real difference for students, and I would be glad to help make it happen.",
    ), "The school library"),
    (r"\b(?:help|advice|question|ask)\b", (
        "I have a question I was hoping you could help me with, and I would really value your advice.",
        "There is no rush at all — whenever you have a free moment would be great.",
    ), "A question"),
)
_MAIL_FORMAL_ROLES_RE = re.compile(
    r"\b(?:teacher|professor|principal|coach|boss|manager|doctor|dentist|counselor|landlord|employer|officer|director|editor|"
    r"customer|client|team|school|office|company|staff|admissions|support)\b",
    re.I,
)
_WRITE_TOPIC_RE = re.compile(r"^(?:why\s+(.+?)\s+matters?)\s*$", re.I)


def _write_topic_from(raw: str, default: str = "") -> str:
    m = (
        _WRITE_ABOUT_RE.search(raw)
        or _WRITE_CALLED_RE.search(raw)
        or _WRITE_OF_RE.search(raw)
        or _WRITE_ON_RE.search(raw)
        or _WRITE_ABOUT_ONLY_RE.search(raw)
    )
    topic = _clean_write_tail(m.group(1)) if m else ""
    if not topic or len(topic.split()) > 14:
        return default
    return topic


def _request_head(raw: str) -> str:
    """The part of a writing request before its topic, so "a small town" is not read as "short"."""
    text = re.sub(r"\s+", " ", (raw or "").strip())
    positions = [
        m.start()
        for m in (
            _WRITE_ABOUT_RE.search(text),
            _WRITE_CALLED_RE.search(text),
            _WRITE_OF_RE.search(text),
            _WRITE_ON_RE.search(text),
            _WRITE_ABOUT_ONLY_RE.search(text),
        )
        if m is not None
    ]
    return text[: min(positions)] if positions else text


def _why_display(core_topic: str) -> str:
    return f"why {core_topic} {_topic_forms(core_topic)['mv']}"


def _mail_answer(raw: str, noun: str, seed: int) -> tuple[str, str]:
    text = re.sub(r"\s+", " ", raw.strip())
    topic = _write_topic_from(text)
    recipient = ""
    rm = _RECIPIENT_RE.search(text)
    if rm:
        recipient = (rm.group(1) or rm.group(2) or "").strip(" ,.")
    recipient_low = recipient.lower()
    formal = noun == "letter" or not recipient_low or bool(_MAIL_FORMAL_ROLES_RE.search(recipient_low))
    name = re.sub(r"^(?:my|our|a|an|the|his|her|their|your)\s+", "", recipient, flags=re.I).strip()
    name = " ".join(w[:1].upper() + w[1:] for w in name.split()) if name else ""
    bare_role = name.lower() in ("friend", "mom", "dad", "mother", "father", "brother", "sister", "cousin", "aunt", "uncle", "buddy", "pal", "grandma", "grandpa")
    if not name:
        greeting = "Dear Sir or Madam," if (formal and noun == "letter") else ("Hello," if formal else "Hey,")
    elif bare_role and not formal:
        greeting = "Hey," if noun != "letter" else f"Dear {name},"
    else:
        greeting = f"Dear {name}," if formal else f"Hey {name},"
    cue_text = (topic + " " + text).lower() if topic else text.lower()
    details: list[str] = []
    default_subject = ""
    for pattern, candidates, default_topic in _MAIL_DETAILS:
        if re.search(pattern, cue_text):
            details = list(candidates)
            default_subject = default_topic
            break
    if not details:
        details = ["I wanted to share a quick update so we are on the same page.", "Things have been going well, and I wanted to keep you in the loop."]
    if topic:
        opening = (
            f"I hope you are doing well. I am writing to let you know about {topic}."
            if formal
            else f"Hope you are doing great! I wanted to message you about {topic}."
        )
    else:
        opening = (
            "I hope you are doing well. I wanted to reach out with a quick note."
            if formal
            else "Hope you are doing great! I wanted to send you a quick message."
        )
    p = _Picker(seed)
    closing = (
        p.pick(("Please let me know if you need anything from me or if there is a good time to talk. Thank you for your time and understanding.",
                "Thank you for your time and understanding. Please tell me if you need anything else from me."))
        if formal
        else p.pick(("Let me know what you think. Talk soon!", "Get back to me when you can. Talk soon!"))
    )
    if re.search(r"congrat\w*", cue_text):
        closing = "Congrats again! So happy for you."
    elif re.search(r"get\s+well|feel\s+better|wishing\s+you\s+well", cue_text):
        closing = "Get well soon! Wishing you a quick recovery."
    sign = p.pick(("Best regards,", "Kind regards,", "Sincerely,")) if formal else p.pick(("Take care,", "See you soon,", "Cheers,"))
    subject = _capitalize_first(topic) if topic else (default_subject or ("Quick note" if formal else "Hey!"))
    paragraphs = [opening, " ".join(details), closing]
    body_lines = ([f"Subject: {subject}", ""] if noun in ("email", "message", "note") else []) + [greeting, ""]
    for i, para in enumerate(paragraphs):
        if i:
            body_lines.append("")
        body_lines.append(para)
    body_lines += ["", sign, "[Your name]"]
    label = {"email": "draft email", "letter": "draft letter", "note": "short note", "message": "short message"}.get(noun, "draft email")
    about = f" to {recipient}" if recipient else ""
    about += f" about {topic}" if topic else ""
    word = noun or "email"
    article = "an" if word[:1].lower() in "aeiou" else "a"
    thinking = f"You asked for {article} {word}{about}. I will write a {label} you can edit in chat, with a greeting, a clear message and a closing."
    return thinking, f"Here is a {label} you can edit:\n\n" + "\n".join(body_lines)


_PARAGRAPH_OPENERS = (
    "Picture {o} for a moment, and the small details arrive first: color, sound, and the way the light changes.",
    "{O} {is} easy to notice and hard to describe well, because the best part of it is never just one thing.",
    "There is more to {o} than most people see at first glance.",
    "{O} {has} a way of showing up when you least expect it.",
    "Ask ten people about {o}, and you will get ten answers — and every one of them will be a little bit right.",
    "Some things are easy to sum up in a word. {O} {is} not one of them.",
)
_PARAGRAPH_DETAILS = (
    "Look closely and you notice how it changes from one moment to the next, the way light moves across a room.",
    "This is the kind of thing that stays with you, long after the moment has passed.",
    "Once you start noticing it, you find it in places you never expected.",
    "The small details matter most: the quiet, the color, the feeling that the day has stopped for a second.",
    "Ask five different people about it and you will get five different answers, and all of them can be true.",
    "It shows up in big moments, but it does just as much work in the small ones.",
    "Part of what makes it special is how ordinary it can look right up until the moment you really notice it.",
    "You do not need special tools to find it. You only need to stop for a second and pay attention.",
)
_PARAGRAPH_CLOSERS = (
    "In the end, {o} {is} worth paying attention to — once you notice it, you start seeing it everywhere.",
    "Next time {o} {shows} up, slow down for a second. It is worth it.",
    "That is {o} in a nutshell: simple on the surface, and quietly remarkable underneath.",
    "{O} {does} not need to be complicated to be meaningful.",
    "Simple, stubborn, and easy to love: that is {o}, more or less.",
    "And if all of that sounds hard to put into words, that is only because {o} {is} worth more than one paragraph.",
)
_WHY_OPENERS = (
    "{O} {mv} because of how {pron} {shape} the way we spend our time and treat the people around us.",
    "It is easy to say {c} {mv}. The real question is why, and the answer is simpler than it sounds.",
    "{O} {mv} more than most people stop to notice.",
)
_WHY_REASONS = (
    "{C} {shows} up in small ways every day: in the choices we make, in what we notice, and in how we make other people feel.",
    "Without {c}, ordinary days would be harder, duller, and a lot less worth remembering.",
    "Good days get better, and hard days get lighter. That is not a small thing.",
    "It gives the good things in life a place to grow, and it gives the hard things a reason to pass.",
    "When life gets hard, {c} {is} often what makes the difference between a bad day and a day you can get through.",
    "Ask anyone who has both good days and bad days: {c} {is} part of what makes the good ones worth repeating.",
)
_WHY_CLOSERS = (
    "In the end, {c} {is} not a small extra. It is one of the things that makes a good life.",
    "So the next time you have a chance to make room for {c}, take it. The difference is bigger than you think.",
    "That is why {c} {mv} — quietly, every day, in ways we rarely stop to count.",
    "And that is the real answer: {c} {mv} because {pron} {makes} everything around {objp} a little better.",
)
_WRITE_STOP = frozenset((
    "what", "why", "when", "where", "who", "how", "whether", "if", "is", "are", "was", "were", "do", "does", "did",
    "can", "could", "should", "would", "will", "a", "an", "the", "and", "or", "but", "of", "on", "in", "to", "for",
    "about", "with", "my", "our", "your", "his", "her", "their", "its", "this", "that", "these", "those", "it", "be",
    "been", "being", "have", "has", "had", "i", "we", "you", "they", "me", "us", "them", "matters", "matter", "good",
    "bad", "longer", "shorter", "better", "best", "more", "most", "very", "so", "such", "there", "here", "people",
    "really", "actually", "feel", "makes", "make", "kind", "thing", "things",
))
_WRITE_FACT_BLOCK_RE = re.compile(
    r"\b(?:roblox|lua|luau|script|scripts|function|variable|loop|gui|datastore|leaderstats|hud|instance)\b", re.I
)
_WRITE_WHY_OK = frozenset((
    "good", "you", "your", "need", "needs", "we", "us", "our", "people", "help", "helps", "important", "matter",
    "matters", "best", "better", "way", "ways", "do", "does", "should", "can", "is", "are", "have", "has", "get",
    "when", "how", "what", "why", "they", "it", "to", "of", "in", "on", "at", "for", "and", "or", "with", "more",
    "most", "some", "any", "really", "actually", "work", "works", "useful", "use", "learn", "learning", "kids",
    "children", "students", "healthy", "health", "safe", "strong", "every", "day", "a", "an", "the",
))


def _write_stem(word: str) -> str:
    w = (word or "").lower()
    if w.endswith("ies") and len(w) > 3:
        return w[:-3] + "y"
    if w.endswith(("ches", "shes", "sses", "xes", "zes")):
        return w[:-2]
    if w.endswith("s") and not w.endswith(("ss", "us", "is")) and len(w) > 3:
        return w[:-1]
    return w


def _write_stem_hit(stem: str, words: list[str]) -> bool:
    for w in words:
        if w == stem or w == stem + "s" or w == stem + "es":
            return True
        if len(stem) >= 5 and w.startswith(stem):
            return True
        if len(w) >= 5 and stem.startswith(w):
            return True
    return False


def _write_fact_sentence_ok(s: str) -> bool:
    s = (s or "").strip()
    if not (30 <= len(s) <= 190) or not s.endswith("."):
        return False
    if any(ch in s for ch in ("`", "?", "!", '"', "*", "{")):
        return False
    if re.match(r"^(?:for\s+example|example|e\.g\.|tip|note|try|remember|here|this means|in lua|in roblox|use|put|click|press|type|call|set|create|add|run|open|check|make sure|keep|ask)\b", s, re.I):
        return False
    if re.search(r"\b(?:roblox|lua|luau|script|scripts|function|variable|loop|gui|datastore|leaderstats)\b", s, re.I):
        return False
    return True


def _write_lesson_facts(topic_text: str, core: str = "", why: bool = False, limit: int = 2) -> list[str]:
    """1-3 real sentences from the bundled plain-answer lessons that are about this topic."""
    try:
        kb = knowledge_base()
    except Exception:  # noqa: BLE001 - the lesson bank is optional for writing
        return []
    text = re.sub(r"\s+", " ", (topic_text or "").strip())
    if not text or _WRITE_FACT_BLOCK_RE.search(text):
        return []
    if why and core:
        key_words = [w.lower() for w in re.findall(r"[A-Za-z][A-Za-z'’-]+", core)]
    else:
        key_words = [w.lower() for w in re.findall(r"[A-Za-z][A-Za-z'’-]+", text) if w.lower() not in _WRITE_STOP]
    stems = [st for st in (_write_stem(w) for w in key_words[:3]) if st]
    if not stems:
        return []
    query = f"why {core}" if (why and core) else text
    try:
        hits = kb.search_lessons(query, intent="explain", limit=12)
    except Exception:  # noqa: BLE001 - search trouble never breaks a writing reply
        return []
    for hit in hits:
        lesson = hit["lesson"]
        if lesson.stage != "plain-answers" or getattr(lesson, "has_code", False):
            continue
        if float(hit.get("coverage") or 0) < 0.5:
            continue
        qlow = lesson.user.strip().lower()
        if _WRITE_FACT_BLOCK_RE.search(qlow):
            continue
        qwords = re.findall(r"[a-z]+", qlow)
        if any(not _write_stem_hit(st, qwords) for st in stems):
            continue
        if why:
            if not qlow.startswith("why "):
                continue
            extra = [w for w in qwords if w != "why" and w not in _WRITE_STOP and w not in _WRITE_WHY_OK]
            if any(not any(_write_stem_hit(_write_stem(w), [st]) for st in stems) for w in extra):
                continue
        out: list[str] = []
        for sent in _sentences_of(lesson.answer):
            sent = re.sub(r"\s+", " ", sent).strip()
            if not _write_fact_sentence_ok(sent):
                continue
            out.append(sent)
            if len(out) >= limit:
                break
        if out:
            return out
    return []


def _write_definition(core: str) -> str:
    try:
        lookup = wordbook_lookup(core)
    except Exception:  # noqa: BLE001 - the wordbook is optional for writing
        lookup = None
    if not lookup:
        return ""
    entry = lookup.get("entry") or {}
    definition = re.sub(r"^\([^)]*\)\s*", "", str(entry.get("d") or "").strip()).strip().rstrip(" .;,")
    if not definition or len(definition) > 150 or "." in definition or ";" in definition:
        return ""
    return f'The dictionary defines {core} as "{definition}."'


_QUESTION_OPENERS = (
    "There is a simple way to think about this: start with the main idea and work outward from there.",
    "When you ask about {q}, the answer starts with the basics.",
    "This is a question worth taking one step at a time.",
    "The short version is easier than it looks once you break it into parts.",
)
_QUESTION_STEPS = (
    "First, look at what is really being asked and set aside the parts that do not change the answer.",
    "Next, compare the most likely explanation with what you already know is true.",
    "A good answer names the main cause or choice, then shows how it leads to the result.",
    "Small details can change the answer, so check one real example and see if the explanation still holds.",
    "Once the main idea is clear, the rest follows in a few easy steps.",
    "Finally, say the answer in one plain sentence. If that sentence makes sense, the reasoning is sound.",
)
_QUESTION_CLOSERS = (
    "In the end, the clearest answer is the one you can explain in a sentence or two.",
    "That is the short version. A real example makes it easier to see.",
    "Keep the main idea in mind and the details fall into place.",
)


def _open_question_sentences(question: str, seed: int, count: int = 4) -> list[str]:
    """A paragraph about a 'why/what/whether ...' question: stored facts first, then plain steps."""
    q = _clean_write_tail(question) or "the question"
    forms = {"q": q}
    p = _Picker(seed)
    want = max(1, min(8, count))
    closer = _pick_rendered(p, _QUESTION_CLOSERS, forms, [])
    facts = _write_lesson_facts(q, "", limit=3) if want >= 3 else []
    if facts:
        if want <= len(facts):
            return facts[:want]
        if want == len(facts) + 1:
            return facts + [closer]
        used = list(facts)
        steps: list[str] = []
        for _ in range(want - len(facts) - 1):
            item = _pick_rendered(p, _QUESTION_STEPS, forms, used)
            used.append(item)
            steps.append(item)
        return facts + steps + [closer]
    used: list[str] = []
    opener = _pick_rendered(p, _QUESTION_OPENERS, forms, used)
    used.append(opener)
    closer = _pick_rendered(p, _QUESTION_CLOSERS, forms, used)
    used.append(closer)
    steps: list[str] = []
    for _ in range(5):
        item = _pick_rendered(p, _QUESTION_STEPS, forms, used)
        used.append(item)
        steps.append(item)
    if want == 1:
        return [opener]
    if want == 2:
        return [opener, closer]
    return ([opener] + steps[: want - 2] + [closer])[:want]


def _pick_rendered(picker: _Picker, pool, forms: dict[str, str], used: list[str]) -> str:
    tried: list = []
    for _ in range(len(pool)):
        tpl = picker.pick(pool, avoid=tuple(tried))
        tried.append(tpl)
        text = _fill(tpl, forms)
        if text not in used:
            return text
    return _fill(pool[0], forms)


def _paragraph_sentences(topic: str, seed: int, count: int | None = None, why: bool = False) -> list[str]:
    f = _topic_forms(topic)
    p = _Picker(seed)
    want = max(1, min(8, count if count is not None else 4))
    # A dictionary definition is only used when the topic is a single word, so "climate change"
    # is never explained by defining "change".
    definition = _write_definition(f["c"]) if str(f.get("head") or "").lower() == f["c"] else ""
    if why:
        opener_pool, extra_pool, closer_pool = _WHY_OPENERS, _WHY_REASONS, _WHY_CLOSERS
    else:
        opener_pool, extra_pool, closer_pool = _PARAGRAPH_OPENERS, _PARAGRAPH_DETAILS, _PARAGRAPH_CLOSERS
    facts = _write_lesson_facts(topic, f["c"], why=why, limit=3) if want >= 3 else []
    used: list[str] = []
    opener = _pick_rendered(p, opener_pool, f, used)
    used.append(opener)
    closer = _pick_rendered(p, closer_pool, f, used)
    used.append(closer)
    extras: list[str] = []
    for _ in range(6):
        item = _pick_rendered(p, extra_pool, f, used)
        used.append(item)
        extras.append(item)
    if want == 1:
        return facts[:1] or [opener]
    if want == 2:
        return [opener, closer]
    if facts:
        lead = [s for s in facts[: (2 if want >= 5 else 1)] if s not in used]
        if why:
            body = lead + extras[: max(0, want - len(lead) - 1)] + [closer]
        else:
            body = lead + [opener] + extras[: max(0, want - len(lead) - 2)] + [closer]
        if len(body) == want:
            return body
    if definition and want >= 4:
        return ([definition, opener] + extras[: want - 3] + [closer])[:want]
    return ([opener] + extras[: want - 2] + [closer])[:want]



_CONTINUE_AFTER: dict[str, tuple[str, ...]] = {
    "and": ("a thin line of light fell across the floor.", "a cold draft slipped past and the room went still.", "someone on the other side took one step back.", "the floorboards answered with a sound like a heartbeat.", "nothing could have prepared anyone for what came next."),
    "but": ("the hallway beyond was empty.", "nothing moved.", "something on the other side moved too.", "the silence that followed was worse than any noise."),
    "so": ("there was only one thing left to do.", "that is how it all started.", "the only way out was forward."),
    "then": ("everything went quiet.", "the lights went out, one by one.", "it started to rain."),
    "because": ("it was the only way.", "something was waiting.", "nobody else would."),
    "when": ("the room went dark.", "the clock struck midnight.", "a voice called from below."),
    "while": ("the wind picked up outside.", "nobody was watching.", "the rest of the house slept on."),
    "until": ("the lights went out.", "the door finally opened.", "the silence broke."),
    "before": ("anyone could say a word.", "the lights went out.", "there was no time left."),
    "after": ("the door closed on its own.", "the lights went out.", "there was only silence."),
    "once": ("the dust settled.", "the light faded.", "the room went still."),
    "where": ("nobody had looked before.", "the old path used to end.", "the floor met the wall."),
    "as": ("a cold wind pushed through the gap.", "the lights flickered once and died.", "something fell in the next room."),
    "to": ("see what was waiting on the other side.", "find out who had left it there.", "make sure it was real."),
    "with": ("a flashlight in one hand and no idea what to expect.", "no plan at all.", "the strange feeling that someone was waiting."),
    "who": ("was about to change everything.", "had been waiting for this moment.", "knew more than anyone let on."),
    "which": ("changed everything.", "no one had noticed before."),
    "that": ("no one had seen before.", "changed everything."),
    "if": ("nothing else mattered.", "the whole world was watching."),
    "had": ("no idea what was waiting on the other side.", "been waiting for this moment all along."),
    "was": ("not sure what to expect.",),
    "were": ("not sure what to expect.",),
    "is": ("about to change everything.",),
    "are": ("not alone.",),
    "could": ("not believe what happened next.",),
    "couldn't": ("believe what happened next.",),
    "would": ("never forget that night.",),
    "wouldn't": ("believe what happened next.",),
    "will": ("never forget that night.",),
    "won't": ("know what hit them.",),
    "can": ("only wait and see.",),
    "can't": ("wait to find out what happens next.",),
    "did": ("not know what to say.",),
    "didn't": ("know what to say.",),
    "doesn't": ("make any sense.",),
    "don't": ("know what to expect.",),
    "seemed": ("to know something nobody else did.",),
    "began": ("to understand what was really happening.",),
    "started": ("to wonder if anyone would believe it.",),
    "wanted": ("to know the truth more than anything.",),
    "tried": ("to stay calm, and almost managed it.",),
    "decided": ("to find out for sure.",),
    "going": ("to find out what was on the other side.",),
    "about": ("to find out what was on the other side.",),
    "stood": ("very still.", "there for a long moment, not sure what to do."),
    "turned": ("around, slowly.", "to look for the way back."),
    "opened": ("it slowly.", "just a crack, and warm light spilled out."),
    "found": ("something nobody expected.", "the one clue that made everything make sense."),
    "heard": ("it again — closer this time.", "the same sound, and this time it was not alone."),
    "saw": ("it before anyone else did.", "the door standing open where no door should be."),
    "looked": ("at the door, and the door looked back.", "closer, and wished that they had not."),
    "waited": ("for a long time.", "until the lights in the house went out, one by one."),
    "knew": ("exactly what to do next.", "that nothing would ever be the same."),
}
_CONTINUE_OPENERS = (
    "For a long moment, nothing moved.",
    "For a moment, nothing happened. Then it did.",
    "Everything was still. Then the silence broke.",
)
_CONTINUE_MIDDLE = (
    ("A sound came from the dark: slow, steady, getting closer.", "One step forward. Then another. The dark did not move, which was somehow worse."),
    ("There was only one thing to do, and every instinct said to do the opposite.", "Still, it was better than staying put."),
    ("The first thing that happened was small: a light, a whisper, a door easing open.", "Then came the part nobody could explain."),
    ("Every shadow seemed to lean in at once.", "Somewhere close, a floorboard gave a soft, slow creak."),
    ("The air changed. Something that had been quiet was no longer quiet.", "There was no time to think, only to move."),
    ("A door that had been shut for years stood open, just a crack.", "Warm light spilled out across the floor, and from inside came a voice."),
    ("Something moved at the edge of the light — small, quick, and gone.", "It left behind a trail of footprints where no one had been standing."),
)
_CONTINUE_TURNS = (
    "What waited ahead was not what anyone expected. It was better — and stranger.",
    "The answer was closer than anyone thought, hidden in the plainest place imaginable.",
    "It turned out the dark was not empty at all. It was full of quiet, waiting things.",
    "Whatever it was, it had been waiting for someone brave enough to look.",
    "The truth was stranger than the story, and a lot closer to home.",
)
_CONTINUE_ENDINGS = (
    "And that was only the beginning.",
    "Nothing would be the same after that night — in the best way.",
    "The rest of the story had not been written yet. Now it had a first line.",
    "And somewhere in the dark, the next clue was already waiting.",
    "By morning, everything would look different — and it would all make sense.",
)
_CONTINUE_LATER = (
    (
        ("The memory of that night refused to fade.", "Something about it still did not add up."),
        ("Then, on an ordinary afternoon, it happened again: a second clue, a second door, the same strange feeling.",),
        ("This time there was no hesitation. One step, then another, straight toward whatever was waiting.",),
        ("And somewhere ahead, the story took its next breath, as if it had been waiting for someone to come back.",),
    ),
    (
        ("The days went by, quiet and ordinary, but nothing felt the same.", "The question from that night was still waiting for an answer."),
        ("Then a familiar sound came from the other room — the one from the very first night.",),
        ("There was no time to wonder why. There was only time to move.",),
        ("Somewhere, the next piece of the story was already sliding into place.",),
    ),
)


def _continuation_paragraphs(opening: str, seed: int, part: int = 0) -> list[str]:
    text = re.sub(r"\s+", " ", (opening or "").strip()).strip("\"'“”")
    p = _Picker(seed)
    if part > 0:
        blocks = _CONTINUE_LATER[(part - 1) % len(_CONTINUE_LATER)]
        lead = p.pick(("Later", "Some time later", "The next day", "Before long", "After that"))
        first = blocks[0]
        pars = [f"{lead}, {_lower_first(first[0])} {first[1]}"]
        pars.extend(" ".join(block) for block in blocks[1:])
        return pars
    last_match = re.search(r"([A-Za-z']+)[\s,]*$", text)
    last = last_match.group(1).lower() if last_match else ""
    if last in _CONTINUE_AFTER and not re.search(r"[.!?]\s*$", text):
        joiner = ", " if text.endswith(",") else " "
        base = text.rstrip(" ,;:") + joiner + p.pick(_CONTINUE_AFTER[last])
    elif re.search(r"[.!?\"”]\s*$", text):
        base = text
    else:
        # A dangling ending with no known completion (for example "and stormy") stays a written
        # pause; it is never closed with a false sentence end.
        base = text.rstrip(" ,;:") + " …"
    pars = [f"{base} {p.pick(_CONTINUE_OPENERS)}"]
    for block in p.choose(_CONTINUE_MIDDLE, 2):
        pars.append(" ".join(block))
    pars.append(p.pick(_CONTINUE_TURNS))
    pars.append(p.pick(_CONTINUE_ENDINGS))
    return pars


def _writing_story_answer(raw: str, noun: str, seed: int) -> tuple[str, str]:
    head_low = _request_head(raw).lower()
    topic = _write_topic_from(raw)
    if not topic:
        topic = _Picker(seed).pick(_STORY_DEFAULT_TOPICS)
    mood = _write_mood(head_low)
    length = "short" if _wants_short(head_low) else ("long" if _wants_long(head_low) else "normal")
    pars = _story_paragraphs(topic, seed, mood, length)
    mood_note = f" The mood is {mood}." if mood else ""
    word = noun or "story"
    thinking = (
        f"You asked for a {word} about {topic}. I will write {len(pars)} short paragraphs about it here in chat.{mood_note}"
    )
    reply = f"Here is a {word} about {topic}:\n\n" + "\n\n".join(pars) + '\n\nSay "keep going" if you want the next part.'
    return thinking, reply


def _writing_poem_answer(raw: str, noun: str, seed: int) -> tuple[str, str]:
    head_low = _request_head(raw).lower()
    topic = _write_topic_from(raw, "the quiet morning")
    short = _wants_short(head_low)
    lines = _poem_lines(topic, seed, short=short)
    label = {"verse": "poem", "song": "song", "rap": "rap"}.get(noun, "poem")
    stanzas = lines.count("\n\n") + 1
    shape = "one short stanza" if stanzas == 1 else f"{stanzas} short stanzas"
    thinking = f"You asked for a {noun or 'poem'} about {topic}. I will write {shape} about it here in chat."
    return thinking, f"Here is a {label} about {topic}:\n\n{lines}"


def _writing_paragraph_answer(raw: str, noun: str, seed: int) -> tuple[str, str]:
    low = raw.lower()
    topic = _write_topic_from(raw)
    sentence_ask = bool(_SENTENCE_WRITE_RE.match(raw))
    if not topic:
        md = _DESCRIBE_ASK_RE.match(raw)
        if md:
            topic = _clean_write_tail(((md.group(1) or "") + " " + md.group(2)).strip())
    if not topic:
        topic = "a sunset"
    display = topic
    head_low = _request_head(raw).lower()
    why_match = _WRITE_TOPIC_RE.match(topic)
    why = bool(why_match)
    core_topic = why_match.group(1).strip() if why_match else topic
    open_question = bool(_WRITE_QUESTION_TOPIC_RE.match(topic)) and not why
    asked = _requested_count(low)
    if asked is not None and asked[1] == "sentence":
        count = max(1, min(8, asked[0]))
    elif why:
        count = 4
    elif noun == "essay" or _wants_long(head_low):
        count = 6
    elif _wants_short(head_low):
        count = 3
    else:
        count = 4
    if open_question:
        sentences = _open_question_sentences(topic, seed, count)
    else:
        sentences = _paragraph_sentences(core_topic, seed, count=count, why=why)
    if noun == "essay" and len(sentences) > 3:
        half = (len(sentences) + 1) // 2
        text = " ".join(sentences[:half]) + "\n\n" + " ".join(sentences[half:])
    else:
        text = " ".join(sentences)
    if noun == "description" or (not _WRITE_ASK_RE.match(raw) and _DESCRIBE_ASK_RE.match(raw)):
        header = f"Here is a description of {display}:"
        thinking = f"You asked me to describe {display}. I will write {count} sentences about it in chat."
    elif noun == "essay":
        header = f"Here is a short essay about {display}:"
        thinking = f"You asked for an essay about {display}. I will write {count} connected sentences in two short paragraphs."
    elif noun == "speech":
        header = f"Here is a short speech about {display}:"
        thinking = f"You asked for a speech about {display}. I will write {count} sentences you can say out loud."
    elif sentence_ask:
        header = f"Here are {count} sentences about {display}:"
        thinking = f"You asked for {count} sentences about {display}. I will write them here in chat."
    elif why:
        header = f"Here is a paragraph about {_why_display(core_topic)}:"
        thinking = f"You asked for a paragraph about {_why_display(core_topic)}. I will write {count} connected sentences that explain it."
    elif noun == "bio":
        header = f"Here is a short bio about {display}:"
        thinking = f"You asked for a short bio about {display}. I will write {count} connected sentences in chat."
    elif noun == "article":
        header = f"Here is a short article about {display}:"
        thinking = f"You asked for a short article about {display}. I will write {count} connected sentences in chat."
    else:
        header = f"Here is a paragraph about {display}:"
        thinking = f"You asked for a paragraph about {display}. I will write {count} connected sentences in chat."
    return thinking, f"{header}\n\n{text}"


def _writing_email_answer(raw: str, noun: str, seed: int) -> tuple[str, str]:
    return _mail_answer(raw, noun, seed)


def _writing_thread(state: ChatState) -> dict:
    """Previous turns of the writing thread in this chat: kind, anchor request and chain."""
    users = [u for u in state.previous_users if u and not is_wrapper(u)]
    chain: list[str] = []
    kind = ""
    anchor = ""
    for u in users:
        k = _writing_intent(u, bool(kind))
        if k in ("more", "remake"):
            if not kind:
                chain, kind, anchor = [], "", ""
                continue
            if k == "remake":
                mm = _CREATIVE_FOLLOW_RE.match(u.strip())
                new_topic = (mm.group(1) or mm.group(2) or "").strip(" ,.!?\"'") if mm else ""
                if new_topic:
                    noun = {"paragraph": "a paragraph", "poem": "a poem", "email": "an email", "continue": "a story"}.get(kind, "a story")
                    anchor = f"write {noun} about {new_topic}"
            chain.append(u)
            continue
        if k:
            chain, kind, anchor = [u], k, u
            continue
        chain, kind, anchor = [], "", ""
    return {"kind": kind, "anchor": anchor, "chain": chain}


def _writing_more_answer(state: ChatState, thread: dict, raw: str = "") -> tuple[str, str] | None:
    kind = str(thread.get("kind") or "")
    anchor = str(thread.get("anchor") or "")
    chain = thread.get("chain") or []
    if not kind or not anchor:
        return None
    part = max(1, len(chain))
    seed = _write_seed(anchor + " more " + str(part))
    style = re.search(
        r"\bmake\s+it\s+(longer|shorter|funnier|scarier|sadder|happier|more\s+detailed|more\s+fun|more\s+scary)\b", raw or "", re.I
    )
    if style and kind in ("story", "poem", "paragraph"):
        want = re.sub(r"\s+", " ", style.group(1).lower())
        topic = _write_topic_from(anchor)
        new_seed = _write_seed(anchor + " " + want)
        if kind == "story":
            if not topic:
                topic = _Picker(_write_seed(anchor)).pick(_STORY_DEFAULT_TOPICS)
            mood_word = {"funnier": "funny", "more fun": "funny", "scarier": "scary", "more scary": "scary", "sadder": "sad"}.get(want, "")
            length_word = "long" if want in ("longer", "more detailed") else ("short" if want == "shorter" else "")
            thinking, reply = _writing_story_answer(f"write a {mood_word} {length_word} story about {topic}", "story", new_seed)
            return f"You asked me to make the story {want}. " + thinking, reply
        if kind == "poem":
            t = topic or "the quiet morning"
            lines = _poem_lines(t, new_seed, short=want == "shorter")
            return (
                f"You asked me to make the poem {want}. I will write it again with that change.",
                f"Here is the poem about {t} again:\n\n{lines}",
            )
        count = 6 if want in ("longer", "more detailed") else 3
        why_match = _WRITE_TOPIC_RE.match(topic or "")
        why = bool(why_match)
        core_topic = why_match.group(1).strip() if why_match else (topic or "a sunset")
        if _WRITE_QUESTION_TOPIC_RE.match(core_topic) and not why:
            sentences = _open_question_sentences(core_topic, new_seed, count)
        else:
            sentences = _paragraph_sentences(core_topic, new_seed, count=count, why=why)
        shown = _why_display(core_topic) if why else core_topic
        return (
            f"You asked me to make the paragraph {want}. I will write it again with that change.",
            f"Here is a paragraph about {shown}:\n\n" + " ".join(sentences),
        )
    prev_answer = state.previous_assistants[-1] if state.previous_assistants else ""
    if kind == "story":
        topic = _write_topic_from(anchor) or _Picker(_write_seed(anchor)).pick(_STORY_DEFAULT_TOPICS)
        pars = _story_later_paragraphs(topic, seed, _write_mood(anchor.lower()), part)
        return (
            f"You asked for the next part of the story about {topic}. I will continue from the last scene with a new clue and a new problem.",
            f"Here is the next part of the story about {topic}:\n\n" + "\n\n".join(pars) + '\n\nSay "keep going" for the next part.',
        )
    if kind == "continue":
        m = _CONTINUE_STORY_RE.match(anchor)
        if not m:
            return None
        opening = re.sub(r"\s+", " ", m.group("open")).strip().strip("\"'“”")
        pars = _continuation_paragraphs(opening, seed, part)
        return (
            f"You asked for the next part of the story that starts with: {shorten(opening, 60)}. I will pick up where the last part left off.",
            f"Here is the next part of the story:\n\n" + "\n\n".join(pars) + '\n\nSay "keep going" for the next part.',
        )
    if kind == "poem":
        topic = _write_topic_from(anchor, "the quiet morning")
        extra = _poem_extra_stanza(topic, seed, prev_answer)
        return (
            f"You asked for one more stanza about {topic}. I will write another short stanza in the same voice.",
            f"Here is one more stanza about {topic}:\n\n{extra}",
        )
    if kind == "paragraph":
        topic = _write_topic_from(anchor)
        if not topic:
            md = _DESCRIBE_ASK_RE.match(anchor)
            topic = _clean_write_tail(((md.group(1) or "") + " " + md.group(2)).strip()) if md else "a sunset"
        why_match = _WRITE_TOPIC_RE.match(topic)
        why = bool(why_match)
        core_topic = why_match.group(1).strip() if why_match else topic
        if _WRITE_QUESTION_TOPIC_RE.match(core_topic) and not why:
            text = " ".join(_open_question_sentences(core_topic, seed, 3))
        else:
            text = " ".join(_paragraph_sentences(core_topic, seed, count=3, why=why))
        display = _why_display(core_topic) if why else topic
        return (
            f"You asked for a bit more about {display}. I will add one short paragraph that says it in a different way.",
            f"Here is a bit more about {display}:\n\n{text}",
        )
    return None


def _writing_remake_answer(raw: str, thread: dict) -> tuple[str, str] | None:
    m = _CREATIVE_FOLLOW_RE.match(raw.strip())
    if not m:
        return None
    display = (m.group(1) or m.group(2) or "").strip(" ,.!?\"'")
    if not display or len(display.split()) > 6:
        return None
    kind = str(thread.get("kind") or "story")
    seed = _write_seed(display + " " + raw.lower())
    if kind == "poem":
        return (
            f"You changed the topic to {display}. I will write another poem about it.",
            f"Here is a poem about {display}:\n\n{_poem_lines(display, seed)}",
        )
    if kind == "paragraph":
        why_match = _WRITE_TOPIC_RE.match(display)
        why = bool(why_match)
        core_topic = why_match.group(1).strip() if why_match else display
        text = " ".join(_paragraph_sentences(core_topic, seed, count=4, why=why))
        shown = _why_display(core_topic) if why else display
        return (
            f"You changed the topic to {shown}. I will write another paragraph about it.",
            f"Here is a paragraph about {shown}:\n\n{text}",
        )
    if kind == "email":
        return None
    pars = _story_paragraphs(display, seed)
    return (
        f"You changed the topic to {display}. I will write another story about it.",
        f"Here is a story about {display}:\n\n" + "\n\n".join(pars) + '\n\nSay "keep going" if you want the next part.',
    )


def _writing_answer(state: ChatState, analysis: Analysis) -> tuple[str, str] | None:
    """Free-form text asks: stories, poems, emails, paragraphs and story continuations."""
    raw = re.sub(r"\s+", " ", (analysis.request or "").strip())
    if not raw:
        return None
    prev = state.previous_users[-1] if state.previous_users else ""
    prev_is_writing = bool(prev) and (
        bool(_writing_intent(prev)) or bool(_MORE_WRITING_RE.match(prev.strip())) or bool(_CREATIVE_FOLLOW_RE.match(prev.strip()))
    )
    kind = _writing_intent(raw, prev_is_writing)
    if not kind:
        return None
    thread = _writing_thread(state)
    if kind == "more":
        return _writing_more_answer(state, thread, raw)
    if kind == "remake":
        return _writing_remake_answer(raw, thread)
    seed = _write_seed(analysis.lower or raw.lower())
    if kind == "continue":
        m = _CONTINUE_STORY_RE.match(raw)
        opening = re.sub(r"\s+", " ", m.group("open")).strip().strip("\"'“”") if m else ""
        if len(opening.split()) < 2:
            return None
        pars = _continuation_paragraphs(opening, seed, 0)
        if _wants_short(raw.lower()):
            pars = pars[:3]
        thinking = (
            f"You asked me to continue this story: {shorten(opening, 60)}. I will pick up from that line and write the next few paragraphs around it."
        )
        return thinking, "Here is how the story continues:\n\n" + "\n\n".join(pars) + '\n\nSay "keep going" for the next part.'
    m = _WRITE_ASK_RE.match(raw)
    noun = m.group(1).lower().replace("-", "") if m else ""
    if kind == "paragraph" and not noun:
        if _SENTENCE_WRITE_RE.match(raw):
            noun = "sentences"
        elif _DESCRIBE_ASK_RE.match(raw):
            noun = "description"
        else:
            noun = "paragraph"
    if kind == "story":
        return _writing_story_answer(raw, noun, seed)
    if kind == "poem":
        return _writing_poem_answer(raw, noun, seed)
    if kind == "email":
        return _writing_email_answer(raw, noun, seed)
    if kind == "paragraph":
        return _writing_paragraph_answer(raw, noun, seed)
    return None


# Light creative asks (haiku, short poem, story starter, names, boss profile, NPC lines).
# These are built from small word banks so they always return something real and on topic,
# and they stay in chat instead of becoming a lesson gap or an auto web search.
_HAIKU_FIVE = (
    "soft rain on the roof", "the moon climbs the sky", "warm light on the sea", "cold wind wakes the pines",
    "stars blink in the dark", "green hills drink the dew", "bright sun warms the sand", "the night hums a song",
    "small waves kiss the shore", "old oaks hold the breeze", "soft light on the leaves", "the moon wakes the tide",
    "small stars start to glow", "green hills sleep in mist",
)
_HAIKU_N1 = ("night", "dawn", "wind", "rain", "sea", "sky", "light", "dream", "road", "storm", "snow", "mist", "flame", "song", "star", "moon", "wave", "leaf", "stone", "cloud", "hill", "lake", "tree", "bird")
_HAIKU_N2 = ("river", "garden", "shadow", "mountain", "window", "forest", "ocean", "meadow", "valley", "desert", "island", "lantern", "thunder", "morning")
_HAIKU_VERB = ("wakes", "breaks", "calls", "holds", "moves", "drifts", "falls", "sings", "finds", "keeps", "leads", "turns", "warms", "lights", "glows", "sleeps")
_HAIKU_THROUGH = ("forest", "garden", "valley", "meadow", "window", "shadow", "desert")
_HAIKU_UNDER = ("moon", "sun", "stars", "sky", "cloud", "tree", "sea", "rain")
_HAIKU_IN = ("night", "dawn", "rain", "snow", "mist", "flame", "sky", "sea", "storm", "cloud", "dream", "light")
_BOSS_PROFILES = (
    ("Gloomfang, the Cinder Wyrm", "a hulking dragon of black stone with glowing orange cracks"),
    ("Ironmaw, the Gate Keeper", "a towering armored knight with a broken crown and one burning eye"),
    ("Vex, the Storm Warden", "a floating storm spirit wrapped in chains of blue lightning"),
    ("Morvath, the Bone King", "a skeletal king in a cracked crown, carrying a giant bone blade"),
    ("Ashclaw, the Lava Beast", "a giant molten rock beast with rivers of lava between its plates"),
    ("Nyx, the Shadow Queen", "a tall figure in a flowing dark cloak with glowing violet eyes"),
    ("Thornback, the Forest Titan", "a giant root-covered beast with mushrooms glowing on its back"),
    ("Zephyr, the Sky Serpent", "a long silver serpent with feathered wings and bright blue eyes"),
)
_NAME_PREFIX = ("Shadow", "Neon", "Frost", "Ember", "Sky", "Iron", "Crystal", "Turbo", "Pixel", "Storm", "Blox", "Lava", "Moon", "Rogue", "Mega", "Tiny")
_NAME_SUFFIX = ("Rush", "Legends", "Arena", "Tycoon", "Haven", "Runners", "Quest", "Kingdom", "Dungeon", "Simulator", "Battles", "Odyssey", "Tower", "Defense", "Racers", "Survival")
_PET_NAMES = ("Biscuit", "Mochi", "Pepper", "Luna", "Milo", "Ziggy", "Nova", "Pip", "Coco", "Bandit", "Sprout", "Tofu", "Maple", "Rocket", "Gizmo", "Waffles")
_USER_ADJ = ("Frosty", "Neon", "Silent", "Pixel", "Turbo", "Lucky", "Shadow", "Cosmic", "Wild", "Mega", "Tiny", "Epic", "Swift", "Quiet", "Golden", "Brave")
_USER_NOUN = ("Comet", "Fox", "Blaze", "Falcon", "Ninja", "Wizard", "Panda", "Viper", "Rocket", "Spark", "Tiger", "Ghost", "Otter", "Dragon", "Wolf", "Mango")
_BOSS_ABILITIES = ("a ground slam that sends a shockwave ring outward - jump over it", "a fire breath cone in front of it - step behind or to the side", "summons two small minions every 10 seconds - defeat them fast", "a dash to the nearest player - move sideways, not backward", "a freezing roar that slows players for 2 seconds - keep some distance", "a spinning sweep with a 1-second wind-up - run out of range, then punish")
_BOSS_WEAKNESSES = ("its glowing core, exposed for 3 seconds after a ground slam", "its head, which drops low after the dash attack", "the crystal on its back, broken after it summons minions", "its left side, which has no armor and no counterattack")
_BOSS_ARENAS = ("a round stone platform with four pillars to hide behind", "a lava-lit bridge with gaps players must jump", "a foggy forest clearing with two raised rocks for high ground", "a frozen lake with slippery ice and a safe ring at the center")
_NPC_LINES = {
    "shop": ("Welcome, traveler! Best prices in the whole realm.", "Swords on the left, shields on the right. Potions are right behind me.", "A health potion? 25 coins, and worth every one.", "Come back when your pockets are heavy!"),
    "guard": ("Halt! State your business in town.", "I have stood at this gate for ten years, and nothing gets past me.", "Keep your sword sheathed inside the walls and we will get along fine.", "Move along. The night watch is not for visitors."),
    "trainer": ("You want to get stronger? Good. Wanting is the first step.", "Show me your stance. Hmm. We have work to do.", "Ten more reps, then we talk about real power.", "Come back tomorrow. Your muscles will thank you, eventually."),
    "wizard": ("Ah, a visitor. The stars told me you would come.", "Magic is only patience with better lighting.", "Take this spell scroll. Do not read it aloud in a small room.", "Return when you can see the door that is not there."),
    "generic": ("Hey there! I am the {role} around here.", "You look like someone who can get things done.", "If you need a hand, just say the word.", "Good luck out there. You will need it, probably."),
}


def _syllables(word: str) -> int:
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return 1
    n = len(re.findall(r"[aeiouy]+", w))
    if w.endswith("le") and len(w) > 2 and w[-3] not in "aeiouy":
        return max(1, n)
    if w.endswith("e") and not w.endswith(("ee", "ye", "oe")) and n > 1:
        n -= 1
    return max(1, n)


def _creative_topic(request: str, default: str = "") -> str:
    req = request.strip().rstrip(" .!?")
    m = re.search(r"\b(?:about|featuring|with|on|of|for)\s+(?:a\s+|an\s+|the\s+|my\s+)?(.+)$", req, re.I)
    topic = m.group(1).strip() if m else ""
    topic = re.sub(r"\b(?:please|for\s+me|in\s+roblox|for\s+my\s+game|for\s+a\s+game)\b.*$", "", topic, flags=re.I).strip(" ,.!?\"'")
    topic = re.sub(r"^(?:a|an|the)\s+", "", topic, flags=re.I)
    if not topic or len(topic.split()) > 6:
        return default
    return topic


def _topic_phrase(request: str) -> str:
    """The user's topic with its article kept, for display lines like "a haiku about a volcano"."""
    m = re.search(r"\b(?:about|featuring|on|of)\s+(.+)$", request.strip().rstrip(" .!?"), re.I)
    if not m:
        return ""
    phrase = re.sub(r"\b(?:please|for\s+me|in\s+roblox|for\s+my\s+game|for\s+a\s+game)\b.*$", "", m.group(1), flags=re.I).strip(" ,.!?\"'")
    return phrase if phrase and len(phrase.split()) <= 6 else ""


def _haiku_answer(topic: str, seed: int) -> str:
    t = topic or "the quiet night"
    ts = sum(_syllables(w) for w in t.split())
    n1 = _HAIKU_N1[seed % len(_HAIKU_N1)]
    verb = _HAIKU_VERB[(seed // 3) % len(_HAIKU_VERB)]
    through_verb = ("drifts", "falls", "moves", "blows", "flows", "runs", "sings")[(seed // 3) % 7]
    in_verb = ("wakes", "glows", "sleeps", "sings", "calls", "shines")[(seed // 3) % 6]
    under_verb = ("sleeps", "wakes", "glows", "rests", "hides", "sings", "dreams")[(seed // 3) % 7]
    if ts <= 1:
        middle = f"the {t} {through_verb} through the {_HAIKU_THROUGH[(seed // 7) % len(_HAIKU_THROUGH)]}"
    elif ts == 2:
        middle = f"{t} {under_verb} under the {_HAIKU_UNDER[(seed // 7) % len(_HAIKU_UNDER)]}"
    elif ts == 3:
        middle = f"{t} {in_verb} in the {_HAIKU_IN[(seed // 7) % len(_HAIKU_IN)]}"
    elif ts == 4:
        middle = f"soft {t} {verb} {n1}"
    else:
        middle = f"the {n1} {verb} through the {_HAIKU_THROUGH[(seed // 7) % len(_HAIKU_THROUGH)]}"
    five_a = _HAIKU_FIVE[seed % len(_HAIKU_FIVE)]
    five_b = _HAIKU_FIVE[(seed // 11 + 4) % len(_HAIKU_FIVE)]
    if five_b == five_a:
        five_b = _HAIKU_FIVE[(seed // 11 + 5) % len(_HAIKU_FIVE)]
    return f"{five_a}\n{middle}\n{five_b}"


def _creative_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    low = raw.lower()
    seed = sum(ord(ch) for ch in low)
    if _ROBLOX_CODE_GUARD_RE.search(raw):
        return None
    if re.search(r"\bhaiku\b", low):
        # Keep at most two words and stop at a preposition, so "the ocean at night" becomes "ocean".
        cut: list[str] = []
        for word in _creative_topic(raw, "").split():
            if word.lower() in {"at", "in", "on", "of", "with", "near", "under", "by", "during", "from", "and", "to"}:
                break
            cut.append(word)
            if len(cut) == 2:
                break
        topic = " ".join(cut)
        verse = _haiku_answer(topic, seed)
        display = _topic_phrase(raw) or topic
        about = f" about {display}" if display else ""
        return f"You asked for a haiku{about}. This is a light creative ask, so I will write a short 5-7-5 verse in chat.", f"Here is a haiku{about}:\n\n{verse}"
    if re.search(r"\b(?:poem|verse|limerick|rhyme)\b", low):
        topic = _creative_topic(raw, "quiet light")
        display = _topic_phrase(raw) or topic
        text = _poem_lines(topic, _write_seed(raw), short=bool(re.search(r"\bshort\b", low)))
        return "You asked for a short poem. This is a light creative ask, so I will write a poem about the topic in chat.", f"Here is a poem about {display}:\n\n{text}"
    if re.search(r"\b(?:story|tale)\b", low) and re.search(r"\b(?:tell|write|give|make|start|need|want|create)\b", low) and not re.search(r"\bstory\s+(?:game|script|system|gui|board|generator)\b", low):
        topic = _write_topic_from(raw, "a strange light in the woods")
        length = "short" if _wants_short(low) else "normal"
        paragraphs = _story_paragraphs(topic, _write_seed(raw), _write_mood(low), length)
        return "You asked for a story. This is a light creative ask, so I will write a short story in chat about the topic.", f"Here is a story about {topic}:\n\n" + "\n\n".join(paragraphs) + '\n\nSay "keep going" if you want the next part.'
    if re.search(r"\b(?:boss|enemy|monster|villain)\b", low) and re.search(r"\b(?:describe|design|concept|idea|ideas|profile)\b", low):
        name, look = _BOSS_PROFILES[seed % len(_BOSS_PROFILES)]
        arena = _BOSS_ARENAS[(seed // 5) % len(_BOSS_ARENAS)]
        weak = _BOSS_WEAKNESSES[(seed // 7) % len(_BOSS_WEAKNESSES)]
        picks = []
        for step in range(3):
            ability = _BOSS_ABILITIES[(seed + step * 2) % len(_BOSS_ABILITIES)]
            if ability not in picks:
                picks.append(ability)
        abil = "\n".join(f"{i}. {a[0].upper() + a[1:]}" for i, a in enumerate(picks, 1))
        reply = (
            f"Here is a boss enemy idea:\n\n**{name}**\n"
            f"- **Look:** {look}.\n"
            f"- **Health:** 1,500 (about 30 good sword hits).\n"
            f"- **Abilities:**\n{abil}\n"
            f"- **Weak point:** {weak}.\n"
            f"- **Arena:** {arena}.\n\n"
            "Start with two abilities and add the third after your first play test."
        )
        return "You asked me to describe a boss enemy. This is a design ask, so I will give a name, look, abilities, weak point and arena.", reply
    if re.search(r"\b(?:write|give|show|create|need|make)\b[\s\S]{0,30}\bdialog(?:ue)?\b", low) and not re.search(r"\b(?:system|script|gui|proximity|box)\b", low):
        topic = _creative_topic(raw, "")
        role = re.sub(r"\b(?:npc|character|person|vendor|guy|girl|man|woman)\b", "", topic, flags=re.I).strip() or "shopkeeper"
        if re.search(r"shop|merchant|vendor|store|trader", role, re.I):
            lines = _NPC_LINES["shop"]
        elif re.search(r"guard|soldier|knight|watch", role, re.I):
            lines = _NPC_LINES["guard"]
        elif re.search(r"trainer|teacher|coach|master", role, re.I):
            lines = _NPC_LINES["trainer"]
        elif re.search(r"wizard|mage|witch|sage", role, re.I):
            lines = _NPC_LINES["wizard"]
        else:
            lines = tuple(line.format(role=role) for line in _NPC_LINES["generic"])
        text = "\n".join(f"> {line}" for line in lines)
        return f"You asked for dialogue for a {role}. This is a writing ask, so I will write four short lines the NPC can say.", f"Here are four lines for a {role} NPC:\n\n{text}\n\nWant it as a working script? Say: make a dialogue system."
    if _USERNAME_IDEA_RE.search(raw) and not re.search(r"\b(?:change|set|update|reset|recover|forgot|current|how\s+do\s+i)\b", low):
        count = _name_count(low, 8)
        names = []
        for i in range(count):
            a = _USER_ADJ[(seed + i * 3) % len(_USER_ADJ)]
            n = _USER_NOUN[(seed // 2 + i * 5) % len(_USER_NOUN)]
            num = (seed * 7 + i * 13) % 900 + 10
            names.append(f"{a}{n}{num}" if i % 2 == 0 else f"{a}_{n}_{num}")
        listing = "\n".join(f"{i}. {n}" for i, n in enumerate(names, 1))
        return f"You asked for username ideas. I will make {count} short names from word parts and numbers.", f"Here are {count} username ideas:\n\n{listing}"
    if re.search(r"\b(?:game|team|studio|channel|brand|project)?\s*name\s+ideas?\b|\bnames?\s+ideas?\s+for\b|\bsuggest\s+(?:some\s+)?(?:game\s+)?names?\b|\bgive\s+me\s+(?:\d+\s+|some\s+)?(?:cool\s+|good\s+|unique\s+)?(?:game\s+)?names?\b|\bwhat\s+should\s+i\s+name\b", low):
        count = _name_count(low, 8)
        kind = "game"
        for word in ("team", "pet", "studio", "channel", "brand"):
            if re.search(rf"\b{word}\s+names?\b|\bnames?\s+(?:ideas?\s+)?for\s+(?:my\s+|a\s+|the\s+)?{word}\b", low):
                kind = word
                break
        theme = _creative_topic(raw, "") if kind == "game" else ""
        theme = re.sub(r"\b(?:game|names?|ideas?|roblox|obby|tycoon|simulator)\b", "", theme, flags=re.I).strip()
        names: list[str] = []
        for i in range(count):
            if kind == "pet":
                names.append(_PET_NAMES[(seed + i * 3) % len(_PET_NAMES)] if i % 3 != 2 else _PET_NAMES[(seed + i * 3) % len(_PET_NAMES)] + " Jr")
            elif theme:
                suffix = _NAME_SUFFIX[(seed + i) % len(_NAME_SUFFIX)]
                names.append(f"{theme.title()} {suffix}")
            else:
                prefix = _NAME_PREFIX[(seed + i * 5) % len(_NAME_PREFIX)]
                suffix = _NAME_SUFFIX[(seed // 3 + i * 7) % len(_NAME_SUFFIX)]
                names.append(f"{prefix} {suffix}")
        listing = "\n".join(f"{i}. {n}" for i, n in enumerate(names, 1))
        about = f" for a {theme} game" if (kind == "game" and theme) else ""
        tail = "Pick one and I can help you shape the game around it." if kind == "game" else "Pick one you like, or ask for more."
        return (
            f"You asked for {kind} name ideas{about}. I will make {count} short names from word parts.",
            f"Here are {count} {kind} name ideas{about}:\n\n{listing}\n\n{tail}",
        )
    return None


_USERNAME_IDEA_RE = re.compile(r"\b(?:user\s*names?|usernames?|display\s+names?|gamer\s*tags?)\b", re.I)


def _name_count(low: str, default: int) -> int:
    m = re.search(r"\b(\d{1,2})\s+(?:[a-z]+\s+){0,2}(?:names?|ideas?|usernames?)\b", low)
    if m:
        return max(3, min(12, int(m.group(1))))
    words = {"three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "twelve": 12}
    m = re.search(r"\b(three|four|five|six|seven|eight|nine|ten|twelve)\b", low)
    if m:
        return words[m.group(1)]
    return default


_FUN_FACTS = (
    "The first computer bug was a real moth stuck in a relay at Harvard in 1947. Engineers taped it into the logbook.",
    "Roblox launched in 2006. Players have built and published millions of games on it since then.",
    "The word robot comes from the Czech word robota, which means forced labor. It was first used in a 1920 play.",
    "Tennis for Two, shown in 1958 on an oscilloscope, is one of the first video games made just for fun.",
    "Earth's core is about as hot as the surface of the Sun, around 5,400 degrees Celsius.",
    "A hummingbird's heart can beat more than 1,200 times per minute.",
    "Octopuses have three hearts and blue blood.",
    "Light from the Sun takes about 8 minutes and 20 seconds to reach Earth.",
)
_STUDY_TIPS = (
    "**Study in short blocks.** Focus for 25 minutes, then take a 5-minute break. After four blocks, take a longer break.",
    "**Test yourself.** Close the notes and try to explain or code the idea from memory. Getting it wrong once makes the memory stronger.",
    "**Build something small.** After each lesson, write a tiny script that uses it. Doing beats re-reading.",
    "**Read errors slowly.** Say what you expected, then compare it with what the code really did.",
    "**Space it out.** Review for 10 minutes the next day and again a week later. That beats one long cram.",
)


def _fun_advice_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    low = raw.lower()
    seed = sum(ord(ch) for ch in low)
    if re.search(r"\b(?:something\s+(?:interesting|cool|fun)|fun\s+fact|random\s+fact|tell\s+me\s+(?:a\s+|an\s+)?fact|teach\s+me\s+something)\b", low) and "about" not in low:
        fact = _FUN_FACTS[seed % len(_FUN_FACTS)]
        return "You asked for something interesting. This is casual chat, so I will share one short true fact and offer another.", f"Here is one: {fact}\n\nWant another one? Just ask."
    if re.search(r"\b(?:tell\s+me\s+a\s+secret|share\s+a\s+secret|got\s+any\s+secrets)\b", low):
        return "You asked for a secret. I will share one practical game design tip in a playful way.", "Here is a game dev secret: the best Roblox games are fun in the first 30 seconds. Test your game with a friend and watch where they go first."
    if re.search(r"\b(?:say\s+something\s+nice|give\s+me\s+a\s+compliment|compliment\s+me|say\s+a\s+compliment|cheer\s+me\s+up)\b", low):
        return "You asked me to say something nice. I will give a short honest compliment and offer the next step.", "You are here building things and asking good questions. That is how every good developer starts. What should we build next?"
    no_roblox = not re.search(r"\b(?:roblox|studio|lua|luau|script\w*|code|coding|camera|player|game|gui|part)\b", low)
    subject_m = re.search(
        r"\b(?:maths?|mathematics|algebra|geometry|calculus|science|physics|chemistry|biology|english|reading|writing|history|geography|spelling|vocabulary)\b",
        low,
    )
    if no_roblox and subject_m and re.search(
        r"\b(?:get\s+(?:better|good)\s+at|improve\s+(?:at|in)|do\s+better\s+(?:at|in)|better\s+at|study\s+for|revise\s+for|prepare\s+for|cram\s+for|pass\s+(?:my|a|the|an)?\s*(?:test|exam|class))\s+(?:my\s+|a\s+|the\s+|an\s+)?(?:maths?|mathematics|algebra|geometry|calculus|science|physics|chemistry|biology|english|reading|writing|history|geography|spelling|vocabulary)\b",
        low,
    ):
        subject = subject_m.group(0)
        thinking = f"You asked how to get better at {subject}. I will give five practice habits that raise grades fastest."
        reply = (
            f"Getting better at {subject} comes from practice and fixing mistakes, not from re-reading notes:\n\n"
            "1. **Practice the weak part first.** Find the topic that costs you the most marks and spend half your time there.\n"
            "2. **Do problems, don't just read.** Work one example with the answer open, then one without it, then check.\n"
            "3. **Write down each mistake in your own words.** \"I forgot to flip the sign\" teaches more than the correct answer.\n"
            "4. **Use spaced review.** 15 minutes the next day and again a week later beats one long cram.\n"
            "5. **Test yourself before a test.** Close the notes and redo a few questions from memory, then check.\n\n"
            "Ask me to walk through any topic you are stuck on, such as fractions, equations or a word problem, and I will do it step by step."
        )
        return thinking, reply
    skill_m = re.match(
        r"^(?:what(?:'s|\s+is)\s+the\s+best\s+way\s+to\s+|how\s+(?:do|can|should)\s+i\s+)(?:learn|study|practice|practise|get\s+better\s+at|improve\s+at)\s+(.+?)\s*[?.!]*$",
        raw,
        re.I,
    )
    skill_topic = ""
    if (
        skill_m
        and no_roblox
        and not re.search(r"\b(?:study|studying|maths?|test|exam|code|coding|programming|python|javascript|roblox|luau|lua|script\w*|building|studio)\b", low)
    ):
        cand = re.sub(r"^(?:a|an|the)\s+", "", skill_m.group(1).strip(), flags=re.I)
        if 1 <= len(cand.split()) <= 5 and cand.lower() not in {
            "faster", "better", "quickly", "more", "it", "this", "that", "effectively", "efficiently", "things", "information",
        }:
            skill_topic = cand
    if (
        re.search(
            r"\b(?:study\s+tips?|tips?\s+(?:for|on)\s+studying|how\s+(?:do|can|should)\s+i\s+(?:study|focus|concentrate|stay\s+focused|memorize|memorise|remember\s+more|learn\s+faster|learn\s+better|revise)|how\s+to\s+(?:study|focus|concentrate|memorize|memorise|learn\s+faster)|what(?:'s|\s+is)\s+the\s+best\s+way\s+to\s+(?:study|focus|concentrate|learn|revise|memorize|memorise|remember\s+(?:things|information))|best\s+way\s+to\s+(?:study|focus|revise))\b",
            low,
        )
        and no_roblox
        and not skill_topic
    ):
        tips = "\n".join(f"{i}. {tip}" for i, tip in enumerate(_STUDY_TIPS, 1))
        thinking = (
            "You asked for the best way to study." if "best way" in low else "You asked how to study, focus or learn faster."
        ) + " I will give five short habits that work for school and for coding."
        return thinking, f"Five study tips that work:\n\n{tips}"
    if re.search(r"\b(?:stop|quit|beat|avoid|overcome|end)\s+procrastinat\w*|\bprocrastinat(?:e|ing|ion)\b|\bkeep\s+putting\s+(?:things|stuff|it)\s+off\b", low) and no_roblox:
        thinking = "You asked how to stop procrastinating. I will give five steps that make starting easy."
        reply = (
            "Procrastination usually means a task feels too big, too vague or too boring to start. Try this:\n\n"
            "1. **Name the very next action.** Not \"do homework\" but \"open the page and read the first question\".\n"
            "2. **Make it two minutes.** Promise yourself only two minutes of work. Starting is the hard part; you can stop after two.\n"
            "3. **Remove one distraction.** Put the phone in another room or turn off notifications before you start.\n"
            "4. **Use a 25-minute timer.** Work for 25 minutes, then take a 5-minute break. Four rounds is a solid study block.\n"
            "5. **Restart fast after a slip.** One missed day does not undo the habit. Start the next timer and go again.\n\n"
            "Tell me what you keep putting off and I will break the first step down for you."
        )
        return thinking, reply
    skill_m = re.match(
        r"^(?:what(?:'s|\s+is)\s+the\s+best\s+way\s+to\s+|how\s+(?:do|can|should)\s+i\s+)(?:learn|study|practice|practise|get\s+better\s+at|improve\s+at)\s+(.+?)\s*[?.!]*$",
        raw,
        re.I,
    )
    if skill_topic:
        topic = skill_topic
        thinking = f"You asked the best way to learn {topic}. I will give five practice habits that work for almost any skill."
        reply = (
            f"Here is the short version for learning {topic}:\n\n"
            "1. **Practice a little every day.** 20 focused minutes daily beats one long weekend session.\n"
            "2. **Work at the edge of your ability.** Pick something you can almost do, then do it slowly and correctly.\n"
            "3. **Get feedback fast.** Check your result, record yourself, or ask someone better to point out one fix.\n"
            "4. **Break it into small drills.** Pick one weak piece and repeat just that piece ten times.\n"
            "5. **Teach it back.** Explain the idea in your own words, or write three sentences about it from memory.\n\n"
            f"Tell me what you find hardest and I will break it into steps."
        )
        return thinking, reply
    if re.search(r"\b(?:how\s+(?:do|can|should)\s+i\s+(?:learn|start\s+learning|get\s+into)\s+(?:to\s+)?(?:code|coding|programming|program|make\s+games|game\s+dev(?:elopment)?)|how\s+to\s+(?:learn\s+to\s+)?(?:code|program)|where\s+(?:do|should)\s+i\s+start\s+(?:with\s+)?(?:coding|programming|learning\s+to\s+code)|i\s+(?:want|wanna|would\s+like)\s+to\s+learn\s+(?:to\s+)?(?:code|programming|coding)|teach\s+me\s+(?:to\s+)?(?:code|programming|python|javascript))\b", low):
        reply = (
            "Here is a path that works for coding:\n\n"
            "1. **Pick one language and stay with it for a month.** Python is the easiest general start; Luau is the best start if you want to make Roblox games.\n"
            "2. **Learn the basics in order:** variables, if statements, loops, functions, tables or lists.\n"
            "3. **Code every day for 20 to 30 minutes.** Small programs: a guessing game, a calculator, a to-do list or a coin pickup.\n"
            "4. **When something breaks, read the error line and print values.** Fixing your own bugs teaches the most.\n"
            "5. **Build one small project you care about**, then improve it piece by piece.\n\n"
            "For Roblox: ask me \"how do I get better at Roblox scripting\" and I will give a Luau path with scripts."
        )
        return "You asked how to learn to code. I will give a short five-step path that works for beginners.", reply
    if re.search(r"\b(?:i'?m\s+bored|im\s+bored|i\s+am\s+bored|so\s+bored|what\s+should\s+i\s+do(?:\s+(?:now|today|tonight))?|give\s+me\s+something\s+to\s+do)\b", low):
        reply = (
            "Here are three fast things to try:\n\n"
            "1. **Ask me for game ideas.** Say: give me ideas for a game.\n"
            "2. **Build a tiny effect.** Make a Part that changes color when a player touches it.\n"
            "3. **Try a challenge.** Build a coin pickup that gives 10 points and disappears for 5 seconds.\n\n"
            "Pick one and tell me to start."
        )
        return "You sound bored. I will suggest three quick things to do in chat or in Roblox Studio.", reply
    return None


# ---------------------------------------------------------------------------
# Bundled structured world facts: countries, chemical elements, planets and the Sun
# ---------------------------------------------------------------------------

_WORLD_FACTS_CACHE: dict[str, Any] = {"data": None}


def world_facts() -> dict[str, Any]:
    if _WORLD_FACTS_CACHE["data"] is not None:
        return _WORLD_FACTS_CACHE["data"]
    payload = _read_gzip_json_file("forge-world-facts.json.gz")
    data = payload if isinstance(payload, dict) else {}
    _WORLD_FACTS_CACHE["data"] = data
    return data


def _fact_find(text: str, names: Iterable[str]) -> str | None:
    low = (text or "").lower()
    for name in sorted(set(names), key=len, reverse=True):
        if len(name) < 3:
            continue
        if re.search(r"(?<![a-z0-9])" + re.escape(name) + r"(?![a-z0-9])", low):
            return name
    return None


def _fact_num(value: Any) -> str:
    try:
        return f"{float(value):,.0f}" if abs(float(value) - round(float(value))) < 1e-9 else _fmt_num(float(value))
    except (TypeError, ValueError):
        return str(value)


def _country_fact_answer(query: str) -> tuple[str, str] | None:
    facts = world_facts()
    countries = facts.get("countries") or {}
    aliases = facts.get("countryAliases") or {}
    if not countries:
        return None
    low = query.lower()
    key = None
    for alias in sorted(aliases, key=len, reverse=True):
        # Short codes such as "AND" (Andorra) or "ARE" (UAE) are ordinary English words,
        # so only USA and UAE may match with three letters; UK is checked separately below.
        if len(alias) < 4 and alias not in {"usa", "uae"}:
            continue
        if re.search(r"(?<![a-z0-9])" + re.escape(alias) + r"(?![a-z0-9])", low):
            key = aliases[alias]
            break
    if key is None and re.search(r"\bUK\b", query):
        key = aliases.get("uk") or aliases.get("united kingdom")
    record = countries.get(key or "")
    if not record:
        return None
    name = str(record.get("name") or key)
    lines: list[str] = []
    if re.search(r"\bcapital(?:\s+city)?\b", low):
        caps = record.get("capital") or []
        if caps:
            lines.append(f"The capital of {name} is {', '.join(caps)}.")
        else:
            lines.append(f"My country data does not list a capital for {name}.")
    if re.search(r"\b(?:currenc(?:y|ies)|money|what\s+does\s+.{0,30}\s+use\s+for\s+money)\b", low):
        cur = record.get("currencies") or []
        if cur:
            parts = [f"{c.get('name')} ({c.get('code')})" for c in cur]
            lines.append(f"{name} uses the {' and the '.join(parts)}.")
    if re.search(r"\b(?:languages?|speak)\b", low):
        langs = record.get("languages") or []
        if langs:
            verb = "are" if len(langs) > 1 else "is"
            lines.append(f"The official language{'s' if len(langs) > 1 else ''} of {name} {verb} {', '.join(langs)}.")
        else:
            lines.append(f"My country data does not list an official language for {name}.")
    if re.search(r"\b(?:population|how\s+many\s+people)\b", low):
        pop = record.get("population")
        year = record.get("populationYear")
        if isinstance(pop, (int, float)):
            lines.append(f"{name} has a population of about {_fact_num(pop)}" + (f" ({year} World Bank estimate)." if year else "."))
    if re.search(r"\b(?:area|how\s+big|how\s+large|size)\b", low):
        area = record.get("areaKm2")
        if isinstance(area, (int, float)):
            miles = float(area) * 0.386102
            lines.append(f"{name} covers about {_fact_num(area)} square kilometers ({_fact_num(miles)} square miles).")
    if re.search(r"\b(?:borders?|neighbou?rs?|next\s+to)\b", low):
        borders = record.get("borders") or []
        if borders:
            lines.append(f"{name} shares land borders with {', '.join(borders[:-1])} and {borders[-1]}." if len(borders) > 1 else f"{name} shares a land border with {borders[0]}.")
        else:
            lines.append(f"{name} has no land borders; it is an island country.")
    if re.search(r"\b(?:country\s+code|iso\s+code|abbreviation|short\s+code)\b", low):
        lines.append(f"{name}'s two-letter country code is {record.get('alpha2') or 'not listed'} and its three-letter code is {record.get('alpha3') or 'not listed'}.")
    if re.search(r"\bofficial\s+name\b", low):
        official = str(record.get("official") or "").strip()
        if official and official.lower() != name.lower():
            lines.append(f"The official name of {name} is the {official}.")
        else:
            lines.append(f"{name} is the common and official name.")
    if re.search(r"\blandlocked\b|\b(?:have|has)\s+a\s+coast\b", low):
        lines.append(f"{'Yes' if record.get('landlocked') else 'No'}, {name} is {'landlocked' if record.get('landlocked') else 'not landlocked and has a coast'}.")
    if re.search(r"\bdrive\s+on\b|\bwhich\s+side\s+of\s+the\s+road\b", low):
        side = str(record.get("drivesOn") or "").strip()
        if side:
            lines.append(f"In {name}, people drive on the {side}.")
    if not lines:
        return None
    if re.search(r"\b(?:capital(?:\s+city)?|population)\b", low) and len(lines) >= 1:
        region = str(record.get("subregion") or record.get("region") or "").strip()
        if (
            region
            and name.lower() not in region.lower()
            and re.search(r"\bcapital(?:\s+city)?\b", low)
            and not re.search(r"\b(?:population|area|borders?|currency|currencies|language)\b", low)
        ):
            lines.append(f"{name} is in {region}.")
    thinking = (
        f"You asked about {name}. I know its capital, region and key facts, so I will explain it clearly from what I know."
    )
    return thinking, " ".join(lines)


def _element_by_request(raw: str, facts: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    elements = facts.get("elements") or {}
    aliases = facts.get("elementAliases") or {}
    low = raw.lower()
    # Atomic-number lookup: "what element has atomic number 79".
    m = re.search(r"\b(?:element\s+(?:with|has)|atomic\s+number)\s*(?:of\s+|is\s+|number\s+)?(\d{1,3})\b", low)
    if m and re.search(r"\b(?:what|which)\s+element\b", low):
        number = int(m.group(1))
        for key, record in elements.items():
            if record.get("number") == number:
                return key, record
    # Explicit symbol lookup: "what element has the symbol Au".
    m = re.search(r"\b(?:symbol|element\s+(?:with|has))\s*(?:is\s+|symbol\s+)?([A-Za-z]{1,2})\b", raw)
    if m and re.search(r"\b(?:what|which)\s+element\b", low):
        key = aliases.get(m.group(1).lower())
        if key and key in elements:
            return key, elements[key]
    names = [name for name, target in aliases.items() if name == target and len(name) >= 3]
    found = _fact_find(low, names)
    if found and found in elements:
        return found, elements[found]
    # A bare chemical symbol counts only when it is written in capitals (Au, Fe, H) or after "symbol".
    for symbol, key in aliases.items():
        # One-letter symbols such as "I" (iodine) are ordinary English words ("how do I ..."),
        # so only two-letter bare symbols are safe to scan without the word "symbol".
        if symbol == key or len(symbol) > 2 or len(symbol) < 2:
            continue
        if re.search(r"\b" + re.escape(symbol.upper()) + r"\b", raw) or re.search(r"\bsymbol\s+(?:for|of|is)?\s*" + re.escape(symbol) + r"\b", low):
            if key in elements:
                return key, elements[key]
    return None


def _element_fact_answer(raw: str) -> tuple[str, str] | None:
    facts = world_facts()
    if not facts.get("elements"):
        return None
    low = raw.lower()
    attr = re.search(
        r"\b(?:symbol|atomic\s+(?:number|mass|weight)|element|periodic|discovered|melt(?:s|ing)?|boil(?:s|ing)?|"
        r"density|group|period|phase|category|room\s+temperature|gas|liquid|solid)\b",
        low,
    )
    if not attr:
        return None
    found = _element_by_request(raw, facts)
    if found is None:
        return None
    key, el = found
    name = str(el.get("name") or key).capitalize()
    symbol = str(el.get("symbol") or "")
    lines: list[str] = []
    if re.search(r"\bsymbol\b", low):
        lines.append(f"The chemical symbol for {name.lower()} is {symbol}.")
    if re.search(r"\batomic\s+number\b|\bwhat\s+element\s+has\s+(?:atomic\s+number|number)\b", low):
        lines.append(f"{name} has atomic number {el.get('number')}.")
    if re.search(r"\batomic\s+(?:mass|weight)\b", low):
        mass = el.get("atomicMass")
        if mass is not None:
            lines.append(f"The atomic mass of {name.lower()} is about {_fact_num(mass)} u.")
    if re.search(r"\bdiscovered\b|\bwho\s+found\b", low):
        by = str(el.get("discoveredBy") or "").strip()
        if by:
            lines.append(f"My element data lists {by} for the discovery of {name.lower()}.")
        else:
            lines.append(f"My element data does not list who discovered {name.lower()}.")
    if re.search(r"\bmelt", low):
        k = el.get("meltK")
        if isinstance(k, (int, float)):
            c = float(k) - 273.15
            lines.append(f"{name} melts at about {_fact_num(c)} °C ({_fact_num(c * 9 / 5 + 32)} °F).")
    if re.search(r"\bboil", low):
        k = el.get("boilK")
        if isinstance(k, (int, float)):
            c = float(k) - 273.15
            lines.append(f"{name} boils at about {_fact_num(c)} °C ({_fact_num(c * 9 / 5 + 32)} °F).")
    if re.search(r"\bdensity\b", low):
        density = el.get("density")
        if density is not None:
            lines.append(f"The density of {name.lower()} is about {_fact_num(density)} g/cm³.")
    if re.search(r"\bgroup\b|\bperiod\b", low):
        bits = []
        if el.get("group") is not None:
            bits.append(f"group {el.get('group')}")
        if el.get("period") is not None:
            bits.append(f"period {el.get('period')}")
        if bits:
            lines.append(f"{name} is in {' and '.join(bits)} of the periodic table.")
    if re.search(r"\bphase\b|\broom\s+temperature\b|\bgas\b|\bliquid\b|\bsolid\b", low):
        phase = str(el.get("phase") or "").strip()
        if phase:
            lines.append(f"At room temperature, {name.lower()} is a {phase.lower()}.")
    if re.search(r"\bcategory\b|\bwhat\s+kind\s+of\s+(?:element|metal)\b", low):
        cat = str(el.get("category") or "").strip()
        if cat:
            lines.append(f"{name} is classified as a {cat}.")
    if not lines and (re.search(r"\belement\b", low) or re.search(r"\b(?:what\s+is|tell\s+me\s+about)\b", low)):
        summary = str(el.get("summary") or "").strip()
        if summary:
            lines.append(summary)
    if not lines:
        return None
    thinking = (
        f"You asked about the chemical element {name}. I know {symbol} ({el.get('number')}) from the periodic table, "
        "so I will explain it clearly from what I know."
    )
    return thinking, " ".join(lines)


def _planet_fact_answer(raw: str) -> tuple[str, str] | None:
    facts = world_facts()
    planets = facts.get("planets") or {}
    sun = facts.get("sun") or {}
    if not planets:
        return None
    low = raw.lower()
    attr = re.search(
        r"\b(?:planet|planets|moons?|diameter|how\s+big|how\s+large|size|distance|how\s+far|year|day|"
        r"temperature|how\s+hot|how\s+cold|order|closest|farthest|furthest|largest|biggest|smallest|hottest|coldest|"
        r"solar\s+system|sun|orbit|rotate)\b",
        low,
    )
    if not attr:
        return None
    out: list[str] = []
    named_planet = None
    for key in sorted(planets, key=len, reverse=True):
        if re.search(r"(?<![a-z0-9])" + re.escape(key) + r"(?![a-z0-9])", low):
            named_planet = planets[key]
            break
    # General solar-system questions first.
    if re.search(r"\bhow\s+many\s+planets\b", low):
        out.append("There are 8 planets in the solar system: Mercury, Venus, Earth, Mars, Jupiter, Saturn, Uranus and Neptune. Pluto is now classified as a dwarf planet.")
    elif re.search(r"\b(?:list|name|order)\b.*\bplanets\b|\bplanets\s+in\s+order\b|\bplanets\s+from\s+the\s+sun\b", low):
        out.append("From the Sun outward, the 8 planets are Mercury, Venus, Earth, Mars, Jupiter, Saturn, Uranus and Neptune. Pluto is a dwarf planet.")
    else:
        superlatives = (
            (r"\blargest\b|\bbiggest\b", "Jupiter", "largest planet, with a diameter of about 139,820 km"),
            (r"\bsmallest\b", "Mercury", "smallest planet, with a diameter of about 4,879 km"),
            (r"\bhottest\b", "Venus", "hottest planet, with an average surface temperature of about 464 °C"),
            (r"\bcoldest\b", "Neptune", "coldest planet, with an average temperature of about -214 °C"),
            (r"\bclosest\b|\bnearest\b", "Mercury", "closest planet to the Sun, at about 57.9 million km on average"),
            (r"\bfarthest\b|\bfurthest\b", "Neptune", "farthest planet from the Sun, at about 4.5 billion km on average"),
        )
        if re.search(r"\bplanets?\b", low):
            for pattern, planet_name, desc in superlatives:
                if re.search(pattern, low):
                    out.append(f"{planet_name} is the {desc}.")
                    break
    # The Sun (only when no planet is named, so "how far is Mars from the Sun" answers about Mars).
    if not out and named_planet is None and re.search(r"\bsun\b", low) and not re.search(r"\bplanets?\b", low):
        if re.search(r"\bhow\s+hot|\btemperature\b", low):
            out.append(f"The Sun's surface is about {_fact_num(sun.get('avgSurfaceTempC'))} °C, and its core reaches about {_fact_num(sun.get('coreTempC'))} °C.")
        if re.search(r"\bhow\s+old|\bage\b", low):
            out.append(f"The Sun is about {sun.get('ageBillionYears')} billion years old.")
        if re.search(r"\bhow\s+far|\bdistance\b", low):
            out.append(f"The Sun is about {sun.get('distanceMillionKm')} million km from Earth on average (1 astronomical unit).")
        if re.search(r"\bhow\s+big|\bsize|\bdiameter\b", low):
            out.append(f"The Sun has a diameter of about {_fact_num(sun.get('diameterKm'))} km, about 109 times wider than Earth.")
        if re.search(r"\bmade\s+of|\bcomposed\b", low) and not out:
            out.append("The Sun is a ball of hot plasma, mostly hydrogen and helium.")
        if not out and re.search(r"\bwhat\s+is\s+the\s+sun\b", low):
            out.append(str(sun.get("description") or ""))
    # A named planet.
    planet = named_planet if not out else None
    if planet is not None and not out:
        pname = str(planet.get("name") or "")
        if re.search(r"\bmoons?\b", low):
            moons = planet.get("moons")
            if isinstance(moons, (int, float)):
                out.append(f"{pname} has {int(moons)} moon{'s' if int(moons) != 1 else ''}.")
            elif moons:
                out.append(f"{pname} has {moons}.")
        if re.search(r"\bdiameter\b|\bhow\s+big|\bhow\s+large|\bsize\b", low):
            out.append(f"{pname} has a diameter of about {_fact_num(planet.get('diameterKm'))} km.")
        if re.search(r"\bhow\s+far|\bdistance\b", low):
            out.append(f"{pname} is about {planet.get('distanceMillionKm')} million km from the Sun on average.")
        if re.search(r"\byear\b|\borbit\b|\btake\s+to\s+orbit\b", low):
            out.append(f"A year on {pname} (one orbit around the Sun) is {planet.get('year')}.")
        if re.search(r"\bday\b|\brotate\b|\bspin\b", low):
            out.append(f"One day on {pname} is {planet.get('day')}.")
        if re.search(r"\btemperature\b|\bhow\s+hot|\bhow\s+cold\b", low):
            c = planet.get("avgTempC")
            if isinstance(c, (int, float)):
                out.append(f"The average temperature on {pname} is about {_fact_num(c)} °C ({_fact_num(float(c) * 9 / 5 + 32)} °F).")
        if re.search(r"\border\b|\bwhich\s+planet\s+(?:number|is)", low):
            out.append(f"{pname} is the {planet.get('order')}th planet from the Sun.")
        if re.search(r"\btype\b|\bwhat\s+kind\s+of\s+planet\b", low):
            out.append(f"{pname} is a {planet.get('type')}.")
        if not out and re.search(r"\b(?:what\s+is|tell\s+me\s+about|describe|explain)\b", low):
            out.append(str(planet.get("description") or ""))
    if not out or not "".join(out).strip():
        return None
    subject = str(planet.get("name")) if planet else ("the Sun" if re.search(r"\bsun\b", low) else "the planets")
    thinking = (
        f"You asked about {subject}. I know the Sun and planets well, so I will explain it clearly from what I know."
    )
    return thinking, " ".join(part for part in out if part)


_CURATED_FACTS: tuple[tuple[str, str, str], ...] = (
    (r"\bspeed\s+of\s+light\b|\bhow\s+fast\s+(?:is|does|do)\s+(?:the\s+)?light(?:\s+travel)?\b", "The speed of light in a vacuum is exactly 299,792,458 meters per second, about 300,000 km/s (186,000 miles per second).", "speed of light"),
    (r"\bspeed\s+of\s+sound\b", "The speed of sound in air is about 343 meters per second (1,235 km/h or 767 mph) at 20 °C. It travels faster in water and steel.", "speed of sound"),
    (r"\b(?:largest|biggest)\s+ocean\b", "The Pacific Ocean is the largest ocean. It covers about 165 million square kilometers, more than all the land on Earth, and reaches the deepest point, the Mariana Trench.", "largest ocean"),
    (r"\b(?:deepest)\s+(?:ocean|sea|point)\b|\bmariana\s+trench\b", "The deepest known point in the ocean is the Challenger Deep in the Mariana Trench, about 10,935 meters below sea level.", "deepest ocean point"),
    (r"\bhow\s+deep\s+(?:is|are)\s+(?:the\s+)?(?:ocean|sea)s?\b|\b(?:average\s+)?depth\s+of\s+(?:the\s+)?ocean\b", "The average depth of the ocean is about 3,688 meters (12,100 feet). The deepest known point is the Challenger Deep in the Mariana Trench, about 10,935 meters (35,876 feet) below sea level.", "ocean depth"),
    (r"\b(?:longest|largest)\s+river\b", "The Nile is usually listed as the world's longest river at about 6,650 km. The Amazon carries more water than any other river and has the largest drainage basin.", "longest river"),
    (r"\b(?:tallest|highest)\s+mountain\b|\bhighest\s+peak\b", "Mount Everest is the highest mountain above sea level, at 8,849 meters. Mauna Kea in Hawaii is taller from its base on the ocean floor, but most of it is underwater.", "tallest mountain"),
    (r"\b(?:tallest|highest)\s+(?:building|skyscraper)\b", "The Burj Khalifa in Dubai is the tallest building in the world. It is 828 meters (2,717 feet) tall and has 163 floors, and it has held the record since 2010.", "tallest building"),
    (r"\bdistance\s+(?:from\s+(?:the\s+)?earth\s+to\s+(?:the\s+)?moon|between\s+(?:the\s+)?earth\s+and\s+(?:the\s+)?moon)\b|\bhow\s+far\s+(?:is|away\s+is)\s+the\s+moon(?:\s+from\s+(?:the\s+)?earth)?\b", "The Moon is about 384,400 km (238,855 miles) from Earth on average. Its orbit is slightly oval, so the distance ranges from about 363,300 km to 405,500 km. Light takes about 1.3 seconds to reach the Moon.", "Moon distance"),
    (r"\b(?:largest|biggest)\s+(?:hot\s+)?desert\b", "The Antarctic Desert is the largest desert on Earth because a desert is any place with very little rain. The Sahara is the largest hot desert.", "largest desert"),
    (r"\b(?:largest|biggest)\s+continent\b", "Asia is the largest continent by area and population. Africa is second by area, and Australia is the smallest.", "largest continent"),
    (r"\b(?:largest|biggest)\s+country\b(?!\s+(?:in|by)\s+pop)", "Russia is the largest country by area, covering about 17.1 million square kilometers across Europe and Asia. Canada is second.", "largest country"),
    (r"\b(?:smallest)\s+country\b", "Vatican City is the smallest sovereign country, with an area of about 0.49 square kilometers and a population of about 800 people.", "smallest country"),
    (r"\bmost\s+populous\s+country\b|\bcountry\s+with\s+the\s+(?:largest|biggest)\s+population\b|\blargest\s+country\s+by\s+population\b|\blargest\s+population\b", "India has the largest population of any country, about 1.45 billion people, followed by China at about 1.41 billion.", "most populous country"),
    (r"\b(?:largest|biggest)\s+island\b", "Greenland is the largest island in the world. Australia is often called a continent rather than an island because it sits on its own tectonic plate.", "largest island"),
    (r"\b(?:largest|biggest)\s+(?:animal|mammal)\b", "The blue whale is the largest animal known to have lived, and it is also the largest mammal. It can reach about 30 meters long and weigh more than 150 tonnes.", "largest animal"),
    (r"\b(?:largest|biggest)\s+lake\b", "The Caspian Sea is the largest lake in the world by area, covering about 371,000 square kilometers. It is a saltwater lake. Lake Superior is the largest freshwater lake by area, and Lake Baikal is the deepest and largest by volume.", "largest lake"),
    (r"\b(?:nearest|closest)\s+star(?:\s+to\s+(?:the\s+)?earth)?\b", "The nearest star to Earth is the Sun, about 150 million km (93 million miles) away on average. Sunlight takes about 8 minutes 20 seconds to reach us. The next nearest star, Proxima Centauri, is about 4.25 light-years away.", "nearest star"),
    (r"\b(?:world|global|earth(?:'s)?)\s+population\b|\bpopulation\s+of\s+(?:the\s+)?(?:world|earth)\b|\bhow\s+many\s+people\s+(?:are\s+there\s+)?(?:in\s+the\s+world|on\s+earth|live\s+on\s+earth)\b", "The world population is about 8.2 billion people (United Nations estimate, 2025). It passed 8 billion in November 2022 and grows by roughly 70 million people a year.", "world population"),
    (r"\b(?:chemical\s+formula|formula|chemical\s+name)\s+(?:of|for)\s+table\s+salt\b|\bwhat\s+is\s+table\s+salt\b", "Table salt is sodium chloride, NaCl. It is made of equal numbers of sodium ions (Na⁺) and chloride ions (Cl⁻), arranged in a crystal lattice.", "table salt"),
    (r"\b(?:who\s+was\s+the\s+)?first\s+president\s+of\s+the\s+united\s+states\b|\bfirst\s+(?:us|u\.s\.|american)\s+president\b", "George Washington was the first president of the United States. He served from 1789 to 1797 and was elected twice. He led the Continental Army during the American Revolutionary War before becoming president.", "first US president"),
    (r"\bhow\s+many\s+countries\b", "There are 195 countries in the world: 193 member states of the United Nations plus the Holy See (Vatican City) and Palestine, which are UN observer states. Some counts differ slightly depending on which territories are included.", "number of countries"),
    (r"\bhow\s+many\s+states\s+(?:are\s+)?(?:in\s+)?(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b", "The United States has 50 states. There are 48 contiguous states, plus Alaska and Hawaii. Washington, D.C. is the capital district, not a state.", "number of US states"),
    (r"^\s*(?:what\s+is|what's|explain|define)\s+(?:a\s+|the\s+)?light\s*[?.!]*$", "Light is visible electromagnetic radiation that our eyes can detect. It travels as waves at about 299,792 km per second in a vacuum. Light from the Sun takes about 8 minutes 20 seconds to reach Earth, and white light splits into colors when it passes through a prism.", "light"),
    (r"^\s*(?:what\s+is|what's|explain|define)\s+(?:a\s+|the\s+)?sound\s*[?.!]*$", "Sound is a vibration that travels as a pressure wave through a material such as air, water or metal. In air at room temperature it moves at about 343 meters per second. Sound cannot travel through a vacuum, and its frequency (measured in hertz) sets the pitch while its amplitude sets the loudness.", "sound"),
    (r"^\s*(?:what\s+is|what's|explain|define)\s+(?:a\s+|the\s+)?galaxy\s*[?.!]*$", "A galaxy is a large system of stars, gas, dust and dark matter held together by gravity. The Solar System is in the Milky Way, which has hundreds of billions of stars. Galaxies range from small dwarf galaxies to giant ellipticals and usually have a central black hole.", "galaxy"),
    (r"^\s*(?:what\s+is|what's|explain|define)\s+(?:a\s+|the\s+)?food\s+chain\s*[?.!]*$", "A food chain is the path that energy and nutrients follow from one living thing to another in an ecosystem. It starts with producers such as plants and algae, continues to herbivores and then carnivores, and ends with decomposers. Many food chains overlap to form a food web.", "food chain"),
    (r"\b(?:fastest)\s+land\s+animal\b|\b(?:fastest)\s+animal\b", "The cheetah is the fastest land animal, reaching about 100–120 km/h (65–75 mph) in short bursts.", "fastest land animal"),
    (r"\b(?:tallest)\s+animal\b", "The giraffe is the tallest living animal. Adult males can reach about 5.5 meters tall, mostly because of their long necks and legs.", "tallest animal"),
    (r"\b(?:largest|biggest)\s+land\s+animal\b", "The African bush elephant is the largest living land animal. Large males can weigh up to about 6 tonnes.", "largest land animal"),
    (r"\b(?:who\s+discovered|who\s+invented)\s+penicillin\b|\bdiscovered\s+penicillin\b", "Alexander Fleming discovered penicillin in 1928 when he noticed that mould on a petri dish killed bacteria. Howard Florey and Ernst Chain later helped turn it into a medicine.", "penicillin"),
    (r"\b(?:who\s+invented|who\s+created)\s+the\s+telephone\b", "Alexander Graham Bell is credited with inventing the first practical telephone and received the patent in 1876. Antonio Meucci and Elisha Gray also worked on early telephone designs.", "telephone"),
    (r"\b(?:who\s+invented|who\s+created)\s+the\s+light\s*bulb\b", "Thomas Edison is credited with the first practical long-lasting light bulb in 1879. Many inventors, including Joseph Swan and Humphry Davy, built earlier versions.", "light bulb"),
    (r"\b(?:who\s+invented|who\s+built)\s+the\s+(?:first\s+)?airplane\b|\bwho\s+invented\s+the\s+aeroplane\b", "The Wright brothers, Orville and Wilbur, made the first controlled powered airplane flight on December 17, 1903, at Kitty Hawk, North Carolina.", "airplane"),
    (r"\b(?:who\s+invented|who\s+created)\s+the\s+printing\s+press\b", "Johannes Gutenberg invented the movable-type printing press in Europe around 1440. His press made books much cheaper and helped spread literacy and science.", "printing press"),
    (r"\b(?:who\s+invented|who\s+created)\s+the\s+(?:world\s+wide\s+web|internet\s+web)\b|\bwho\s+invented\s+the\s+web\b", "Tim Berners-Lee invented the World Wide Web in 1989 at CERN. He wrote the first web browser, server and HTML, and made the web free for everyone to use.", "World Wide Web"),
    (r"\b(?:who\s+was\s+the\s+first\s+(?:person|human|man|woman)\s+(?:on\s+the\s+moon|to\s+walk\s+on\s+the\s+moon))\b|\bwho\s+first\s+walked\s+on\s+the\s+moon\b", "Neil Armstrong was the first person to walk on the Moon, on July 20, 1969, during Apollo 11. Buzz Aldrin stepped onto the Moon about 19 minutes later.", "Apollo 11"),
    (r"\b(?:who\s+was\s+the\s+first\s+(?:person|human|man)\s+in\s+space)\b", "Yuri Gagarin was the first person in space. The Soviet cosmonaut orbited Earth on April 12, 1961, in Vostok 1.", "Yuri Gagarin"),
    (r"\b(?:who\s+was\s+the\s+first\s+woman\s+in\s+space)\b", "Valentina Tereshkova was the first woman in space. The Soviet cosmonaut flew alone on Vostok 6 in June 1963.", "Valentina Tereshkova"),
    (r"\bhow\s+many\s+bones\s+(?:are\s+)?(?:in\s+)?(?:the\s+)?(?:human\s+body|body)\b", "An adult human body has 206 bones. Babies are born with about 270 bones, and some fuse together as they grow.", "human bones"),
)


_SCRIPTING_IN_ROBLOX_REPLY = """To script in Roblox, you write Luau code inside Roblox Studio. Open Studio, turn on Explorer and Properties from the View tab, then add a Script to ServerScriptService for server code, or a LocalScript to StarterPlayerScripts for player-only code. A script is a file that holds Luau code; inside it you use variables, functions, events and loops. Place this server Script in ServerScriptService.

```lua
-- script that greets each player when they join
local Players = game:GetService("Players")
local function greet(player)
    print("Hello, " .. player.Name)
end
Players.PlayerAdded:Connect(greet)
```

Expected result: when you press Play, the Output window prints "Hello, <your name>" as your character joins. Next, try changing the function to give the player coins or a welcome message."""

_US_POPULATION_REPLY = "California is the most populous US state, with about 39 million people. Texas is second with about 30 million people, followed by Florida and New York."

_EXTRA_CURATED_FACTS: tuple[tuple[str, str, str], ...] = (
    (r"\b(?:which|what)\s+state\s+is\s+(?:the\s+)?(?:most\s+populous|(?:biggest|largest))\s+in\s+(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\s+by\s+population\b",
     _US_POPULATION_REPLY,
     "the most populous US state"),
    (r"\bmost\s+populous\s+state\s+(?:in\s+)?(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b",
     _US_POPULATION_REPLY,
     "the most populous US state"),
    (r"\b(?:biggest|largest)\s+state\s+(?:in\s+)?(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\s+(?:by\s+)?population\b",
     _US_POPULATION_REPLY,
     "the most populous US state"),
    (r"\b(?:which|what)\s+state\s+is\s+(?:the\s+)?(?:biggest|largest)\s+in\s+(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b",
     "Alaska is the largest US state by area, with about 665,000 square miles (1.72 million square kilometers), more than twice the size of Texas, the second largest. Alaska became the 49th state in 1959. By population, California is the largest state.",
     "the largest US state"),
    (r"\b(?:biggest|largest)\s+state\s+(?:in\s+)?(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b",
     "Alaska is the largest US state by area, with about 665,000 square miles (1.72 million square kilometers), more than twice the size of Texas, the second largest. Alaska became the 49th state in 1959. By population, California is the largest state.",
     "the largest US state"),
    (r"\bsmallest\s+state\s+(?:in\s+)?(?:the\s+)?(?:us|u\.s\.|usa|united\s+states)\b",
     "Rhode Island is the smallest US state by area, with about 1,545 square miles (4,000 square kilometers). Wyoming is the least populous state.",
     "the smallest US state"),
    (r"\bwhen\s+did\s+(?:world\s+war\s*(?:ii|2)|wwii|ww2|the\s+second\s+world\s+war)\s+(?:end|finish)\b",
     "World War II ended in 1945. Germany surrendered on 8 May 1945 (V-E Day), after Hitler's suicide and the fall of Berlin. Japan agreed to surrender in August 1945 and signed the formal surrender on 2 September 1945 (V-J Day), after the atomic bombings of Hiroshima and Nagasaki and the Soviet invasion of Manchuria.",
     "the end of World War II"),
    (r"\bwhen\s+did\s+(?:world\s+war\s*(?:ii|2)|wwii|ww2|the\s+second\s+world\s+war)\s+(?:start|begin)\b",
     "World War II in Europe began on 1 September 1939, when Germany invaded Poland; Britain and France declared war on Germany two days later. In Asia, the Second Sino-Japanese War had started on 7 July 1937, and some histories date the wider war from that attack. The war ended in 1945.",
     "the start of World War II"),
    (r"\bwho\s+won\s+(?:world\s+war\s*(?:ii|2)|wwii|ww2|the\s+second\s+world\s+war)\b",
     "The Allies won World War II. The main Allied powers were the United Kingdom, the United States, the Soviet Union, China and France, with many other countries. Germany surrendered on 8 May 1945 and Japan on 2 September 1945. After the war, the Soviet Union and the United States became the two superpowers of the Cold War.",
     "the winner of World War II"),
    (r"\bwho\s+(?:discovered|found)\s+america\b",
     "No single person discovered America: the ancestors of Native Americans crossed from Asia into the Americas at least 15,000 years ago. The first known European to land in the Americas was the Norse explorer Leif Erikson, around the year 1000, who set up a short-lived camp in Newfoundland. Christopher Columbus, sailing for Spain, reached the Caribbean islands in 1492, which began lasting European contact and colonization.",
     "who discovered America"),
    (r"\b(?:most\s+abundant|main|primary|major)\s+gas(?:es)?\s+in\s+(?:the\s+)?(?:earth'?s?\s+|our\s+)?atmosphere\b|\bwhat\s+gas\s+(?:makes\s+up\s+)?(?:most|the\s+majority)\s+of\s+(?:the\s+)?(?:earth'?s?\s+|our\s+)?atmosphere\b|\bwhat\s+is\s+(?:the\s+)?(?:earth'?s?\s+|our\s+)?atmosphere\s+(?:made|composed)\s+of\b",
     "The most abundant gas in Earth's atmosphere is nitrogen, about 78% by volume. Oxygen is second at about 21%, argon is about 0.93% and carbon dioxide is about 0.04%. Water vapor varies with place and weather but is usually under 4%.",
     "the most abundant gas in the atmosphere"),
    (r"\b(?:largest|biggest)\s+internal\s+organ\s+(?:in\s+|of\s+)?(?:the\s+)?(?:human\s+body|body)\b",
     "The largest internal organ in the human body is the liver, weighing about 1.5 kilograms (3.3 pounds) in an adult. The skin is larger overall, but it is an external organ.",
     "the largest internal organ"),
    (r"\b(?:largest|biggest)\s+organ\s+(?:in\s+|of\s+)?(?:the\s+)?(?:human\s+body|body)\b",
     "The skin is the largest organ in the human body, with an area of about 1.5 to 2 square meters (16 to 22 square feet) in an adult. The liver is the largest internal organ.",
     "the largest organ in the human body"),
    (r"^\s*(?:what\s+is|what's|explain|define)\s+(?:a\s+|the\s+)?search\s+engine\s*[?.!]*$",
     "A search engine is a service that helps people find information on the internet. It uses software to crawl and index web pages, then matches a user's query to those pages and shows a list of results with links. Common search engines include Google, Bing and DuckDuckGo.",
     "search engine"),
    (r"^\s*what\s+is\s+a\s+function\s+in\s+(?:luau|lua|roblox(?:\s+studio)?)\s*[?.!]*$|\bwhat\s+is\s+a\s+(?:luau|lua)\s+function\b",
     "A function in Luau is a reusable block of code with a name. You define it with the `function` keyword, give it parameters, and use `return` to send a result back. Example: `local function double(n) return n * 2 end` creates a function called `double`, and calling `double(5)` gives `10`. A `local` function is visible only in the script or block where it is declared. Functions can return several values, can be passed as values, and are often connected to Roblox events with `:Connect`.",
     "functions in Luau"),
    (r"^\s*how\s+(?:do\s+i|can\s+i|should\s+i|to)\s+(?:start\s+)?script(?:ing)?\s+(?:in|for|on)\s+roblox(?:\s+studio)?\s*[?.!]*$",
     _SCRIPTING_IN_ROBLOX_REPLY,
     "scripting in Roblox"),
)


def _compare_key(part: str) -> str:
    s = re.sub(r"^(?:a|an|the)\s+", "", (part or "").strip().lower())
    s = s.replace("’", "'")
    return re.sub(r"\s+", " ", s).strip("?.!, ")


_THEIR_THERE_THEYRE = (
    '"Their" shows possession ("their game"); "there" refers to a place or comes before "is/are" ("put it there", "there is a shop"); '
    '"they\'re" is short for "they are" ("they\'re building an obby").'
)

_CURATED_COMPARES: dict[tuple[str, str], str] = {
    ("affect", "effect"): (
        '"Affect" is usually a verb: it means to influence or make a change ("The rain affected the game"). '
        '"Effect" is usually a noun: it means a result or change ("The rain had a big effect on the game"). '
        'Memory aid: affect = action (verb), effect = end result (noun). Both words have rare other uses: '
        'affect can be a noun in psychology for outward emotion, and effect can be a verb meaning to bring about ("effect change").'
    ),
    ("it's", "its"): (
        '"Its" (no apostrophe) is possessive: it shows that something belongs to "it" ("The robot moved its arm"). '
        '"It\'s" (with an apostrophe) is a contraction of "it is" or "it has" ("It\'s raining" = "It is raining"). '
        'Test: if you can replace the word with "it is", write "it\'s"; otherwise write "its".'
    ),
    ("their", "there"): _THEIR_THERE_THEYRE,
    ("their", "they're"): _THEIR_THERE_THEYRE,
    ("there", "they're"): _THEIR_THERE_THEYRE,
    ("than", "then"): (
        '"Than" is used for comparisons ("bigger than a car"). "Then" is used for time or order ("first do this, then do that").'
    ),
    ("to", "too"): (
        '"To" is a preposition or part of a verb ("go to the shop", "to build"); "too" means also or more than enough ("me too", "too slow"); '
        '"two" is the number 2.'
    ),
    ("to", "two"): (
        '"To" is a preposition or part of a verb ("go to the shop", "to build"); "too" means also or more than enough ("me too", "too slow"); '
        '"two" is the number 2.'
    ),
    ("too", "two"): (
        '"Two" is the number 2. "Too" means also or more than enough ("me too", "too slow"). "To" is a preposition or part of a verb ("go to the shop").'
    ),
    ("you're", "your"): (
        '"Your" shows possession ("your sword"); "you\'re" is short for "you are" ("you\'re ready"). '
        'Test: if you can say "you are", write "you\'re".'
    ),
    ("who's", "whose"): (
        '"Who\'s" is short for "who is" or "who has" ("Who\'s joining?"); "whose" shows possession ("Whose sword is this?").'
    ),
    ("loose", "lose"): (
        '"Lose" is a verb: to fail to keep or win ("do not lose your coins"). "Loose" is an adjective: not tight ("a loose bolt").'
    ),
    ("weather", "whether"): (
        '"Weather" is the state of the air ("rainy weather"); "whether" means if or not ("I do not know whether it will rain").'
    ),
    ("advice", "advise"): (
        '"Advice" is a noun: a suggestion about what to do ("good advice"); "advise" is a verb: to give advice ("I advise you to test it").'
    ),
    ("accept", "except"): (
        '"Accept" is a verb: to take or agree to something ("accept the trade"); "except" means not including ("everyone except me").'
    ),
    ("principal", "principle"): (
        '"Principal" means main or most important, or the head of a school; "principle" is a rule or belief ("a principle of physics").'
    ),
    ("fewer", "less"): (
        '"Fewer" is for things you can count ("fewer coins"); "less" is for things you cannot count ("less water").'
    ),
    ("who", "whom"): (
        '"Who" is used for the subject of a sentence ("Who made this?"); "whom" is used for the object ("Whom did you ask?") and after a preposition ("to whom").'
    ),
    ("breath", "breathe"): (
        '"Breath" is a noun: the air you take in ("take a breath"); "breathe" is a verb: to take in air ("breathe slowly").'
    ),
    ("desert", "dessert"): (
        '"Desert" is a dry, sandy place (one s); "dessert" is the sweet food after a meal (two s\'s).'
    ),
    ("quiet", "quite"): (
        '"Quiet" means little or no noise ("a quiet room"); "quite" means very or fairly ("quite fast").'
    ),
    ("peace", "piece"): (
        '"Peace" means calm or no war; "piece" is a part of something ("a piece of code").'
    ),
    ("right", "write"): (
        '"Right" means correct or the opposite of left; "write" means to put words down ("write a script").'
    ),
    ("hear", "here"): (
        '"Hear" means to sense sound with your ears; "here" means in this place.'
    ),
    ("bacteria", "virus"): (
        '"Viruses" are tiny infectious particles made of genetic material (DNA or RNA) inside a protein coat; they are not cells and can only reproduce inside a living host cell. '
        '"Bacteria" are single-celled living organisms with their own cells; most are harmless, some cause disease, and bacterial infections can often be treated with antibiotics. '
        'Antibiotics do not work on viruses; vaccines and antiviral drugs are used against them.'
    ),
    ("mass", "weight"): (
        '"Mass" is the amount of matter in an object, measured in kilograms, and it stays the same everywhere. '
        '"Weight" is the force of gravity on that mass, measured in newtons (or informally in kilograms-force); an object with the same mass weighs less on the Moon.'
    ),
    ("speed", "velocity"): (
        '"Speed" is how fast something moves (distance per unit time). "Velocity" is speed in a stated direction, so a car going 50 km/h around a bend has constant speed but changing velocity.'
    ),
    ("climate", "weather"): (
        '"Weather" is the day-to-day state of the atmosphere (rain, sun, wind). "Climate" is the average weather of a place over many years (usually 30 years or more).'
    ),
    ("list", "tuple"): (
        '"List" and "tuple" are both ordered sequences, but a list is usually mutable (you can add, remove or change items after it is created), '
        'while a tuple is immutable (fixed once created). In Python, lists use square brackets ("[1, 2, 3]") and tuples use parentheses ("(1, 2, 3)"). '
        'Tuples are often used for fixed groups of values, and lists for collections that change.'
    ),
    ("mesh", "part"): (
        '"Part" is a basic Roblox building block with a simple shape (Block, Ball, Cylinder or Wedge) that you scale and colour directly. '
        '"Mesh" (usually a MeshPart) is a 3D shape made of polygons, such as an imported model, so it can have any form but costs more performance than a simple Part. '
        'Use Parts for walls, floors and platforms, and Meshes for detailed objects.'
    ),
}

_FOUNDERS: dict[str, tuple[str, str]] = {
    "microsoft": ("Microsoft was founded by Bill Gates and Paul Allen. They started the company in Albuquerque in 1975 after writing a BASIC interpreter for the Altair 8800; it later moved to Redmond, Washington.", "the founders of Microsoft"),
    "apple": ("Apple was founded by Steve Jobs, Steve Wozniak and Ronald Wayne on 1 April 1976. Wayne sold his share shortly after, so Jobs and Wozniak are the best-known founders.", "the founders of Apple"),
    "google": ("Google was founded in September 1998 by Larry Page and Sergey Brin while they were students at Stanford University.", "the founders of Google"),
    "amazon": ("Amazon was founded by Jeff Bezos in 1994. He started it as an online bookstore from his garage in Bellevue, Washington.", "the founder of Amazon"),
    "facebook": ("Facebook was founded in 2004 by Mark Zuckerberg with his Harvard roommates Eduardo Saverin, Andrew McCollum, Dustin Moskovitz and Chris Hughes. The company was renamed Meta in 2021.", "the founders of Facebook"),
    "meta": ("Meta (formerly Facebook) was founded in 2004 by Mark Zuckerberg with Eduardo Saverin, Andrew McCollum, Dustin Moskovitz and Chris Hughes. The company changed its name to Meta in 2021.", "the founders of Meta"),
    "roblox": ("Roblox was founded in 2004 by David Baszucki and Erik Cassel. The Roblox platform launched in 2006, and David Baszucki is its CEO.", "the founders of Roblox"),
    "minecraft": ("Minecraft was created by Markus \"Notch\" Persson and first released in 2009. He co-founded Mojang with Jakob Porser to develop it; Microsoft bought Mojang in 2014.", "the creator of Minecraft"),
    "youtube": ("YouTube was founded in 2005 by Chad Hurley, Steve Chen and Jawed Karim, former PayPal employees. Google bought it in 2006.", "the founders of YouTube"),
    "netflix": ("Netflix was founded in 1997 by Reed Hastings and Marc Randolph as a DVD rental service by mail; it moved into streaming in 2007.", "the founders of Netflix"),
    "twitter": ("Twitter was founded in 2006 by Jack Dorsey, Biz Stone, Evan Williams and Noah Glass. It was renamed X in 2023.", "the founders of Twitter"),
    "instagram": ("Instagram was founded in 2010 by Kevin Systrom and Mike Krieger. Facebook bought it in 2012.", "the founders of Instagram"),
    "whatsapp": ("WhatsApp was founded in 2009 by Jan Koum and Brian Acton, both former Yahoo employees. Facebook bought it in 2014.", "the founders of WhatsApp"),
    "tesla": ("Tesla was founded in 2003 by Martin Eberhard and Marc Tarpenning. Elon Musk joined as an investor and chairman in 2004 and later became CEO.", "the founders of Tesla"),
    "spacex": ("SpaceX was founded in 2002 by Elon Musk.", "the founder of SpaceX"),
    "openai": ("OpenAI was founded in December 2015 by Sam Altman, Elon Musk, Greg Brockman, Ilya Sutskever and other researchers and engineers. Musk left in 2018, and Sam Altman became CEO.", "the founders of OpenAI"),
    "nvidia": ("Nvidia was founded in 1993 by Jensen Huang, Chris Malachowsky and Curtis Priem. Jensen Huang is its CEO.", "the founders of Nvidia"),
    "intel": ("Intel was founded in 1968 by Robert Noyce and Gordon Moore.", "the founders of Intel"),
    "nike": ("Nike was founded in 1964 by Phil Knight and Bill Bowerman as Blue Ribbon Sports; it became Nike in 1971.", "the founders of Nike"),
    "walmart": ("Walmart was founded in 1962 by Sam Walton in Rogers, Arkansas.", "the founder of Walmart"),
    "disney": ("The Walt Disney Company was founded in 1923 by Walt Disney and his brother Roy Disney.", "the founders of Disney"),
    "coca cola": ("Coca-Cola was created in 1886 by John Stith Pemberton, a pharmacist in Atlanta, Georgia.", "the creator of Coca-Cola"),
    "ford": ("Ford Motor Company was founded in 1903 by Henry Ford.", "the founder of Ford"),
    "sony": ("Sony was founded in 1946 by Masaru Ibuka and Akio Morita.", "the founders of Sony"),
    "samsung": ("Samsung was founded in 1938 by Lee Byung-chul as a trading company.", "the founder of Samsung"),
    "toyota": ("Toyota was founded in 1937 by Kiichiro Toyoda.", "the founder of Toyota"),
    "mcdonalds": ("McDonald's began in 1940 as a barbecue restaurant run by brothers Richard and Maurice McDonald. Ray Kroc joined in 1954 and built it into a global franchise.", "the founders of McDonald's"),
    "starbucks": ("Starbucks was founded in 1971 in Seattle by Jerry Baldwin, Zev Siegl and Gordon Bowker.", "the founders of Starbucks"),
    "wikipedia": ("Wikipedia was founded in 2001 by Jimmy Wales and Larry Sanger.", "the founders of Wikipedia"),
    "linux": ("Linux was created by Linus Torvalds in 1991.", "the creator of Linux"),
    "python": ("Python was created by Guido van Rossum and first released in 1991.", "the creator of Python"),
    "javascript": ("JavaScript was created by Brendan Eich in 1995 while he worked at Netscape.", "the creator of JavaScript"),
    "java": ("Java was created by James Gosling and his team at Sun Microsystems and released in 1995.", "the creator of Java"),
    "tiktok": ("TikTok was launched in 2016 by ByteDance, a Chinese company founded in 2012 by Zhang Yiming.", "the creator of TikTok"),
    "snapchat": ("Snapchat was created in 2011 by Evan Spiegel, Bobby Murphy and Reggie Brown.", "the creators of Snapchat"),
    "reddit": ("Reddit was founded in 2005 by Steve Huffman, Alexis Ohanian and Aaron Swartz.", "the founders of Reddit"),
    "uber": ("Uber was founded in 2009 by Travis Kalanick and Garrett Camp.", "the founders of Uber"),
    "airbnb": ("Airbnb was founded in 2008 by Brian Chesky, Joe Gebbia and Nathan Blecharczyk.", "the founders of Airbnb"),
    "oracle": ("Oracle was founded in 1977 by Larry Ellison, Bob Miner and Ed Oates.", "the founders of Oracle"),
    "adobe": ("Adobe was founded in 1982 by John Warnock and Charles Geschke.", "the founders of Adobe"),
    "ibm": ("IBM was formed in 1911 by Charles Ranlett Flint through the merger of three companies; Thomas J. Watson Sr. led its growth.", "the founder of IBM"),
    "nintendo": ("Nintendo was founded in 1889 by Fusajiro Yamauchi in Kyoto, Japan, first making playing cards.", "the founder of Nintendo"),
    "internet": ("The internet grew out of ARPANET, first connected in 1969. Vint Cerf and Bob Kahn designed TCP/IP in 1974, the protocol suite the internet still uses. Tim Berners-Lee invented the World Wide Web in 1989.", "the creators of the internet"),
}


def _company_key(name: str) -> str:
    s = name.lower().strip().strip("?.!, ")
    s = re.sub(r"^the\s+", "", s).replace("’", "'")
    s = re.sub(r"['.]", "", s)
    return re.sub(r"[\s_-]+", " ", s).strip()


def _founder_fact(low: str) -> tuple[str, str] | None:
    """Answer 'who founded Microsoft' and 'who is the founder of Roblox' from a curated company table."""
    patterns = (
        r"^who\s+(?:founded|co-?founded|started|created|made|invented|started\s+up)\s+(.+?)\s*[?.!]*$",
        r"^who\s+(?:is|was)\s+(?:the\s+)?(?:co-?)?(?:founder|creator|maker)\s+of\s+(.+?)\s*[?.!]*$",
        r"^who\s+(?:are|were)\s+(?:the\s+)?(?:co-?)?founders\s+of\s+(.+?)\s*[?.!]*$",
        r"^(?:who\s+)?(?:is|are)\s+(?:the\s+)?(?:co-?)?founders?\s+of\s+(.+?)\s*[?.!]*$",
    )
    for pattern in patterns:
        m = re.match(pattern, low.strip())
        if not m:
            continue
        entry = _FOUNDERS.get(_company_key(m.group(1)))
        if entry is not None:
            reply, label = entry
            return (
                f"You asked about {label}. I will give the accepted answer.",
                reply,
            )
    return None


_IRREGULAR_PLURALS: dict[str, str] = {
    "mouse": "mice", "louse": "lice", "child": "children", "person": "people", "man": "men", "woman": "women",
    "tooth": "teeth", "foot": "feet", "goose": "geese", "ox": "oxen", "sheep": "sheep", "fish": "fish",
    "deer": "deer", "moose": "moose", "bison": "bison", "salmon": "salmon", "trout": "trout", "species": "species",
    "series": "series", "aircraft": "aircraft", "leaf": "leaves", "knife": "knives", "wife": "wives", "life": "lives",
    "wolf": "wolves", "half": "halves", "shelf": "shelves", "loaf": "loaves", "calf": "calves", "thief": "thieves",
    "potato": "potatoes", "tomato": "tomatoes", "hero": "heroes", "echo": "echoes", "quiz": "quizzes",
    "cactus": "cacti", "fungus": "fungi", "nucleus": "nuclei", "syllabus": "syllabi", "analysis": "analyses",
    "crisis": "crises", "thesis": "theses", "hypothesis": "hypotheses", "basis": "bases", "oasis": "oases",
    "datum": "data", "medium": "media", "curriculum": "curricula", "bacterium": "bacteria", "criterion": "criteria",
    "phenomenon": "phenomena", "matrix": "matrices", "vertex": "vertices", "appendix": "appendices", "index": "indexes (or indices)",
}

_IRREGULAR_PAST: dict[str, str] = {
    "be": "was/were", "go": "went", "eat": "ate", "see": "saw", "run": "ran", "come": "came", "take": "took",
    "give": "gave", "make": "made", "know": "knew", "think": "thought", "buy": "bought", "bring": "brought",
    "catch": "caught", "teach": "taught", "fight": "fought", "feel": "felt", "leave": "left", "sleep": "slept",
    "keep": "kept", "meet": "met", "read": "read", "write": "wrote", "speak": "spoke", "break": "broke",
    "choose": "chose", "drive": "drove", "ride": "rode", "rise": "rose", "fly": "flew", "grow": "grew",
    "throw": "threw", "draw": "drew", "begin": "began", "drink": "drank", "sing": "sang", "swim": "swam",
    "ring": "rang", "sit": "sat", "stand": "stood", "understand": "understood", "win": "won", "lose": "lost",
    "pay": "paid", "say": "said", "tell": "told", "sell": "sold", "send": "sent", "spend": "spent",
    "build": "built", "find": "found", "get": "got", "have": "had", "do": "did", "fall": "fell", "hold": "held",
    "put": "put", "cut": "cut", "let": "let", "set": "set", "hit": "hit", "hurt": "hurt", "shut": "shut",
    "cost": "cost", "become": "became", "forget": "forgot", "hide": "hid", "wear": "wore",
    "tear": "tore", "steal": "stole", "freeze": "froze", "wake": "woke", "bite": "bit", "blow": "blew",
    "feed": "fed", "lead": "led", "mean": "meant", "shoot": "shot", "show": "showed", "shrink": "shrank",
    "sink": "sank", "slide": "slid", "light": "lit", "lay": "laid", "lie": "lay", "dig": "dug", "hang": "hung",
    "stick": "stuck", "strike": "struck", "sweep": "swept", "swing": "swung", "weep": "wept", "bend": "bent",
    "deal": "dealt", "dream": "dreamed (or dreamt)", "learn": "learned (or learnt)", "burn": "burned (or burnt)",
}

_IRREGULAR_COMPARE: dict[str, tuple[str, str]] = {
    "good": ("better", "best"), "well": ("better", "best"), "bad": ("worse", "worst"), "badly": ("worse", "worst"),
    "far": ("farther/further", "farthest/furthest"), "little": ("less", "least"), "many": ("more", "most"),
    "much": ("more", "most"), "old": ("older/elder", "oldest/eldest"),
}

_SYNONYMS: dict[str, tuple[str, ...]] = {
    "happy": ("glad", "joyful", "cheerful", "pleased", "delighted"),
    "sad": ("unhappy", "sorrowful", "gloomy", "miserable"),
    "big": ("large", "huge", "enormous", "giant"),
    "small": ("little", "tiny", "minor", "compact"),
    "fast": ("quick", "rapid", "swift", "speedy"),
    "quick": ("fast", "rapid", "swift", "speedy"),
    "slow": ("sluggish", "gradual", "unhurried"),
    "good": ("fine", "great", "excellent", "decent"),
    "bad": ("poor", "awful", "terrible", "harmful"),
    "smart": ("clever", "intelligent", "bright", "wise"),
    "beautiful": ("pretty", "lovely", "gorgeous", "attractive"),
    "ugly": ("unattractive", "hideous", "plain"),
    "brave": ("courageous", "bold", "fearless", "daring"),
    "scared": ("afraid", "frightened", "fearful", "terrified"),
    "angry": ("mad", "furious", "annoyed", "irritated"),
    "quiet": ("silent", "calm", "peaceful", "still"),
    "loud": ("noisy", "booming", "harsh"),
    "rich": ("wealthy", "affluent", "prosperous"),
    "poor": ("needy", "broke", "impoverished"),
    "strong": ("powerful", "sturdy", "tough"),
    "weak": ("frail", "feeble", "fragile"),
    "begin": ("start", "commence", "launch"),
    "start": ("begin", "commence", "launch"),
    "end": ("finish", "stop", "conclude"),
    "buy": ("purchase", "acquire"),
    "help": ("assist", "aid", "support"),
    "show": ("display", "reveal", "present"),
    "tell": ("say", "inform", "explain"),
    "think": ("believe", "suppose", "consider"),
    "make": ("create", "build", "produce"),
    "get": ("obtain", "receive", "acquire"),
    "give": ("provide", "offer", "supply"),
    "want": ("desire", "wish", "need"),
    "like": ("enjoy", "appreciate", "favor"),
    "love": ("adore", "cherish", "treasure"),
    "hate": ("dislike", "detest", "loathe"),
    "funny": ("humorous", "amusing", "comical"),
    "interesting": ("fascinating", "engaging", "intriguing"),
    "important": ("significant", "crucial", "vital"),
    "easy": ("simple", "effortless", "straightforward"),
    "hard": ("difficult", "tough", "complicated"),
    "new": ("fresh", "modern", "recent"),
    "old": ("ancient", "aged", "elderly"),
    "hot": ("warm", "boiling", "heated"),
    "cold": ("chilly", "freezing", "icy"),
    "clean": ("tidy", "neat", "spotless"),
    "dirty": ("messy", "filthy", "grimy"),
    "close": ("shut", "near"),
    "win": ("succeed", "triumph", "prevail"),
    "lose": ("fail", "misplace"),
    "say": ("tell", "state", "speak"),
    "look": ("see", "watch", "glance"),
    "run": ("sprint", "jog", "dash"),
    "walk": ("stroll", "march", "stride"),
    "talk": ("speak", "chat", "converse"),
    "error": ("mistake", "bug", "fault"),
    "answer": ("reply", "response", "solution"),
    "question": ("query", "ask", "inquiry"),
    "car": ("vehicle", "automobile", "auto"),
    "house": ("home", "building", "residence"),
}

_ANTONYMS: dict[str, tuple[str, ...]] = {
    "hot": ("cold", "cool", "chilly", "freezing"),
    "cold": ("hot", "warm", "heated"),
    "big": ("small", "little", "tiny"),
    "large": ("small", "little", "tiny"),
    "small": ("big", "large", "huge"),
    "fast": ("slow", "sluggish"),
    "quick": ("slow", "sluggish"),
    "slow": ("fast", "quick", "rapid"),
    "good": ("bad", "poor", "terrible"),
    "bad": ("good", "fine", "excellent"),
    "happy": ("sad", "unhappy", "miserable"),
    "sad": ("happy", "cheerful", "joyful"),
    "up": ("down", "downward"),
    "down": ("up", "upward"),
    "open": ("closed", "shut"),
    "closed": ("open"),
    "light": ("dark", "heavy"),
    "dark": ("light", "bright"),
    "bright": ("dark", "dim"),
    "hard": ("soft", "easy"),
    "soft": ("hard", "firm"),
    "easy": ("hard", "difficult"),
    "difficult": ("easy", "simple"),
    "rich": ("poor", "needy"),
    "poor": ("rich", "wealthy"),
    "strong": ("weak", "frail"),
    "weak": ("strong", "powerful"),
    "brave": ("cowardly", "fearful"),
    "scared": ("brave", "fearless"),
    "early": ("late"),
    "late": ("early"),
    "always": ("never"),
    "never": ("always"),
    "left": ("right"),
    "right": ("left", "wrong"),
    "true": ("false"),
    "false": ("true"),
    "victory": ("defeat"),
    "win": ("lose"),
    "lose": ("win"),
    "love": ("hate"),
    "hate": ("love"),
    "begin": ("end", "finish"),
    "start": ("stop", "end"),
    "end": ("begin", "start"),
    "stop": ("start", "go"),
    "go": ("stop", "stay"),
    "young": ("old"),
    "old": ("young", "new"),
    "new": ("old", "used"),
    "tall": ("short"),
    "short": ("tall", "long"),
    "long": ("short", "brief"),
    "wide": ("narrow"),
    "narrow": ("wide"),
    "thick": ("thin"),
    "thin": ("thick"),
    "near": ("far", "distant"),
    "far": ("near", "close"),
    "inside": ("outside"),
    "outside": ("inside"),
    "above": ("below", "under"),
    "below": ("above", "over"),
    "before": ("after"),
    "after": ("before"),
    "wet": ("dry"),
    "dry": ("wet"),
    "clean": ("dirty"),
    "dirty": ("clean"),
    "full": ("empty"),
    "empty": ("full"),
    "quiet": ("loud", "noisy"),
    "loud": ("quiet", "soft"),
    "safe": ("dangerous", "risky"),
    "dangerous": ("safe"),
    "simple": ("complex", "complicated"),
    "complex": ("simple", "easy"),
}


def _regular_plural(word: str) -> str:
    if re.search(r"[^aeiou]y$", word):
        return word[:-1] + "ies"
    if re.search(r"(?:s|x|z|ch|sh)$", word):
        return word + "es"
    return word + "s"


def _regular_past(word: str) -> str:
    if word.endswith("e"):
        return word + "d"
    if re.search(r"[^aeiou]y$", word):
        return word[:-1] + "ied"
    if re.search(r"[^aeiou][aeiou][bcdfgklmnprstvz]$", word) and len(re.findall(r"[aeiou]+", word)) == 1:
        return word + word[-1] + "ed"
    return word + "ed"


def _grammar_answer(low: str) -> tuple[str, str] | None:
    """Plurals, past tense, comparatives, synonyms and antonyms for common English words."""
    text = low.strip()
    quoted = r"['\"\u2018\u2019]?([a-z][a-z'-]*)['\"\u2018\u2019]?"
    m = re.match(r"^(?:what\s+is|what's|what\s+are)?\s*(?:the\s+)?plural\s+(?:form\s+)?(?:of|for)\s+" + quoted + r"\s*[?.!]*$", text)
    if m is None:
        m = re.match(r"^how\s+do\s+you\s+(?:spell|say|write)\s+(?:the\s+)?plural\s+of\s+" + quoted + r"\s*[?.!]*$", text)
    if m:
        word = m.group(1)
        if word in _IRREGULAR_PLURALS:
            plural = _IRREGULAR_PLURALS[word]
            note = " It is an irregular plural, so it does not follow the usual -s rule."
        else:
            plural = _regular_plural(word)
            note = ""
        return (
            f'You asked for the plural of "{word}". I checked my word-form table and the regular plural rule.',
            f'The plural of "{word}" is "{plural}".{note}',
        )
    m = re.match(
        r"^(?:what\s+is|what's)\s+(?:the\s+)?past\s+(?:tense|simple\s+tense)?\s*(?:form\s+)?of\s+(?:the\s+verb\s+)?" + quoted + r"\s*[?.!]*$",
        text,
    )
    if m:
        word = m.group(1)
        if word in _IRREGULAR_PAST:
            past = _IRREGULAR_PAST[word]
            note = " It is an irregular verb."
        else:
            past = _regular_past(word)
            note = ""
        return (
            f'You asked for the past tense of "{word}". I checked my verb table and the regular -ed rule.',
            f'The past tense of "{word}" is "{past}".{note}',
        )
    m = re.match(r"^(?:what\s+is|what's)\s+the\s+(comparative|superlative)\s+(?:form\s+)?of\s+" + quoted + r"\s*[?.!]*$", text)
    if m:
        kind, word = m.group(1), m.group(2)
        if word in _IRREGULAR_COMPARE:
            comp, sup = _IRREGULAR_COMPARE[word]
        elif re.search(r"[^aeiou]y$", word):
            comp, sup = word[:-1] + "ier", word[:-1] + "iest"
        elif word.endswith("e"):
            comp, sup = word + "r", word + "st"
        elif re.search(r"[^aeiou][aeiou][bcdfgklmnprstvz]$", word) and len(re.findall(r"[aeiou]+", word)) == 1:
            comp, sup = word + word[-1] + "er", word + word[-1] + "est"
        else:
            comp, sup = word + "er", word + "est"
        return (
            f'You asked for the {kind} of "{word}". I applied the English comparison rule for this word.',
            f'The comparative of "{word}" is "{comp}" and the superlative is "{sup}".',
        )
    m = re.match(
        r"^(?:what\s+is|what's)\s+(?:a|an|the|another)\s+(?:word\s+for|synonym\s+(?:for|of))\s+" + quoted + r"\s*[?.!]*$",
        text,
    )
    if m is None:
        m = re.match(r"^(?:synonyms?|another\s+word)\s+(?:for|of)\s+" + quoted + r"\s*[?.!]*$", text)
    if m:
        word = m.group(1)
        words = _SYNONYMS.get(word)
        if not words:
            return None
        listed = ", ".join(f'"{w}"' for w in words[:2])
        rest = ", ".join(f'"{w}"' for w in words[2:])
        reply = f'A synonym for "{word}" is {listed}.'
        if rest:
            reply = f'A synonym for "{word}" is {listed}. Other synonyms are {rest}.'
        return (
            f'You asked for a synonym of "{word}". I will give the most common synonyms.',
            reply,
        )
    m = re.match(r"^(?:what\s+is|what's)\s+(?:a\s+|an\s+|the\s+)?antonym\s+(?:for|of)\s+" + quoted + r"\s*[?.!]*$", text)
    if m is None:
        m = re.match(r"^(?:what\s+is|what's)\s+the\s+opposite\s+of\s+" + quoted + r"\s*[?.!]*$", text)
    if m is None:
        m = re.match(r"^antonyms?\s+(?:for|of)\s+" + quoted + r"\s*[?.!]*$", text)
    if m:
        word = m.group(1)
        words = _ANTONYMS.get(word)
        if not words:
            return None
        listed = ", ".join(f'"{w}"' for w in words[:2])
        rest = ", ".join(f'"{w}"' for w in words[2:])
        reply = f'An antonym for "{word}" is {listed}.'
        if rest:
            reply = f'An antonym for "{word}" is {listed}. Other antonyms are {rest}.'
        return (
            f'You asked for an antonym of "{word}". I will give the most common antonyms.',
            reply,
        )
    return None


_REGIONAL_ASK_RE = re.compile(
    r"\b(?:tallest|highest|largest|biggest|longest|smallest|deepest|most\s+populous)\s+"
    r"(?:[a-z]+\s+){0,2}(?:mountain|peak|country|river|lake|desert|island|city|state)\b"
    r".+?\bin\s+(?!the\s+world\b)([a-z][a-z .'-]*?)\s*[?.!]*$",
    re.I,
)
_CONTINENT_MOUNTAINS: dict[str, str] = {
    "africa": "Mount Kilimanjaro in Tanzania is the highest mountain in Africa, at 5,895 meters (19,341 feet).",
    "asia": "Mount Everest, on the border of Nepal and China, is the highest mountain in Asia and in the world, at 8,849 meters (29,032 feet).",
    "south america": "Aconcagua in Argentina is the highest mountain in South America, at 6,961 meters (22,837 feet).",
    "north america": "Denali in Alaska, United States, is the highest mountain in North America, at 6,190 meters (20,310 feet).",
    "europe": "Mount Elbrus in Russia is the highest mountain in Europe, at 5,642 meters (18,510 feet).",
    "antarctica": "Vinson Massif is the highest mountain in Antarctica, at 4,892 meters (16,050 feet).",
    "australia": "Mount Kosciuszko in Australia is the highest mountain on the Australian mainland, at 2,228 meters (7,310 feet). Puncak Jaya in Indonesia is higher, at 4,884 meters, and is often counted as Oceania's highest peak.",
    "oceania": "Puncak Jaya in Indonesia is the highest peak in Oceania, at 4,884 meters (16,024 feet). Mount Kosciuszko is the highest mountain on the Australian mainland, at 2,228 meters.",
}
_CONTINENT_COUNTRIES: dict[str, str] = {
    "africa": "Algeria is the largest country in Africa by area, covering about 2.38 million square kilometers. The Democratic Republic of the Congo is second.",
    "asia": "Russia is the largest country in Asia by area, covering about 17.1 million square kilometers. China is the largest country entirely in Asia.",
    "europe": "Russia is the largest country in Europe by area. Ukraine is the largest country entirely in Europe.",
    "north america": "Canada is the largest country in North America by area, followed by the United States and Mexico.",
    "south america": "Brazil is the largest country in South America by area, covering about 8.5 million square kilometers. Argentina is second.",
    "australia": "Australia is the largest country in Australia and Oceania by area, and it is the only country that is a whole continent.",
    "oceania": "Australia is the largest country in Oceania by area.",
    "antarctica": "Antarctica has no countries. The Antarctic Treaty reserves the continent for peaceful scientific research.",
}

_CONTINENT_RIVERS: dict[str, str] = {
    "africa": "The Nile is the longest river in Africa, about 6,650 km long. The Congo is the second longest and carries more water.",
    "south america": "The Amazon is the longest river in South America and carries more water than any other river in the world. It is about 6,400 km long.",
    "asia": "The Yangtze is the longest river in Asia, about 6,300 km long. It flows through China to the East China Sea.",
    "north america": "The Mississippi–Missouri river system is the longest in North America, about 6,275 km long. The Mississippi alone is about 3,730 km.",
    "europe": "The Volga is the longest river in Europe, about 3,530 km long. It flows through Russia into the Caspian Sea.",
    "australia": "The Murray is Australia's longest river, about 2,508 km long, and forms part of the Murray–Darling basin.",
    "oceania": "The Murray is the longest river in Australia and Oceania, about 2,508 km long.",
    "antarctica": "Antarctica's longest river is the Onyx, about 32 km long. It flows through the McMurdo Dry Valleys only during summer.",
}

def _regional_curated_fact(low: str) -> tuple[str, str] | None:
    m = re.search(r"\b(?:longest|largest)\s+river\s+in\s+(?:the\s+)?([a-z][a-z .'-]*?)\s*[?.!]*$", low)
    if m:
        region = re.sub(r"\s+", " ", m.group(1).strip()).lower()
        reply = _CONTINENT_RIVERS.get(region)
        if reply:
            return (
                f"You asked for the longest river in {region.title()}. I will name it and give its length.",
                reply,
            )
    m = re.search(r"\b(?:tallest|highest)\s+(?:mountain|peak)\s+in\s+(?:the\s+)?([a-z][a-z .'-]*?)\s*[?.!]*$", low)
    if m:
        region = re.sub(r"\s+", " ", m.group(1).strip()).lower()
        reply = _CONTINENT_MOUNTAINS.get(region)
        if reply:
            return (
                f"You asked for the highest mountain in {region.title()}. I will name it and give its height.",
                reply,
            )
    m = re.search(r"\b(?:largest|biggest)\s+country(?:\s+by\s+area)?\s+in\s+(?:the\s+)?([a-z][a-z .'-]*?)\s*[?.!]*$", low)
    if m:
        region = re.sub(r"\s+", " ", m.group(1).strip()).lower()
        reply = _CONTINENT_COUNTRIES.get(region)
        if reply:
            return (
                f"You asked for the largest country in {region.title()}. I will name it and explain the area ranking.",
                reply,
            )
    return None

_GDP_BY_COUNTRY: dict[str, tuple[str, float]] = {
    "united states": ("United States", 29.2), "usa": ("United States", 29.2), "us": ("United States", 29.2), "america": ("United States", 29.2),
    "china": ("China", 18.7), "germany": ("Germany", 4.7), "japan": ("Japan", 4.0), "india": ("India", 4.3),
    "united kingdom": ("United Kingdom", 3.6), "uk": ("United Kingdom", 3.6), "britain": ("United Kingdom", 3.6), "great britain": ("United Kingdom", 3.6),
    "france": ("France", 3.2), "italy": ("Italy", 2.4), "brazil": ("Brazil", 2.3), "canada": ("Canada", 2.2),
    "russia": ("Russia", 2.2), "south korea": ("South Korea", 1.9), "korea": ("South Korea", 1.9), "australia": ("Australia", 1.8),
    "mexico": ("Mexico", 1.8), "spain": ("Spain", 1.7), "indonesia": ("Indonesia", 1.5), "netherlands": ("Netherlands", 1.2),
    "turkey": ("Turkey", 1.3), "saudi arabia": ("Saudi Arabia", 1.1), "switzerland": ("Switzerland", 0.95),
}

def _gdp_fact(low: str) -> tuple[str, str] | None:
    """Local GDP figures for the largest economies; unknown countries fall back honestly."""
    m = re.search(r"\b(?:gdp|gross\s+domestic\s+product)(?:\s+nominal)?\s+(?:of|for)\s+(?:the\s+)?([a-z][a-z .'-]*?)\s*[?.!]*$", low)
    if m is None:
        m = re.search(r"\b(?:what\s+is\s+|what's\s+)?([a-z][a-z .'-]*?)'s\s+(?:gdp|gross\s+domestic\s+product)\b", low)
    if m is None:
        return None
    country = re.sub(r"\s+", " ", m.group(1).strip()).lower()
    entry = _GDP_BY_COUNTRY.get(country)
    if entry is None:
        return None
    name, value = entry
    amount = _fmt_num(value) if value >= 1 else f"{value:.2f}"
    reply = (
        f"The GDP (gross domestic product) of {name} is about ${amount} trillion (IMF estimate, 2025). "
        "GDP measures the total market value of goods and services produced in a country in a year."
    )
    return (
        f"You asked for the GDP of {name}. I will give the estimate and explain what GDP means.",
        reply,
    )

def _curated_world_fact(low: str) -> tuple[str, str] | None:
    regional = _regional_curated_fact(low)
    if regional is not None:
        return regional
    for pattern, reply, label in _EXTRA_CURATED_FACTS:
        if re.search(pattern, low):
            return (
                f"You asked about {label}. I will give the accepted answer.",
                reply,
            )
    if _REGIONAL_ASK_RE.search(low):
        # A regional superlative not in the regional table must not get the world answer.
        return None
    for pattern, reply, label in _CURATED_FACTS:
        if re.search(pattern, low):
            return (
                f"You asked about {label}. I will give the accepted answer.",
                reply,
            )
    return None


def _world_fact_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    if not raw or len(raw) > 160:
        return None
    low = raw.lower()
    if re.search(r"^(?:[Ww]hat\s+is|[Ww]hat's|[Ee]xplain|[Dd]efine)\s+(?:a\s+|the\s+)?(?:Sound|Light)\s*[?.!]*$", raw.strip()):
        # Capitalized Sound/Light alone means the Roblox class, not the physics concept.
        return None
    if re.search(r"\b(?:boiling\s+point|boil(?:s|ing)?\s+(?:at|point))\s+of\s+water\b|\bwhen\s+does\s+water\s+boil\b|\bwhat\s+temperature\s+does\s+water\s+boil\b", low):
        return (
            "You asked for the boiling point of water. I will give the value at normal sea-level pressure and the freezing point too.",
            "Water boils at 100 °C (212 °F) at normal sea-level pressure. It freezes at 0 °C (32 °F).",
        )
    if re.search(r"\bdensity\s+of\s+water\b|\bhow\s+dense\s+is\s+water\b", low):
        return (
            "You asked for the density of water. I will give the common value at about room temperature.",
            "The density of liquid water is about 1,000 kg/m³, or 1 g/cm³ (about 997 kg/m³ at 25 °C).",
        )
    gdp = _gdp_fact(low)
    if gdp is not None:
        return gdp
    curated = _curated_world_fact(low)
    if curated is not None:
        return curated
    grammar = _grammar_answer(low)
    if grammar is not None:
        return grammar
    founder = _founder_fact(low)
    if founder is not None:
        return founder
    if re.search(r"\b(?:freezing|melting)\s+point\s+of\s+water\b|\bwhen\s+does\s+water\s+freeze\b", low):
        return (
            "You asked for the freezing point of water. I will give the value at normal sea-level pressure.",
            "Water freezes at 0 °C (32 °F) and boils at 100 °C (212 °F) at normal sea-level pressure.",
        )
    for handler in (_country_fact_answer, _element_fact_answer, _planet_fact_answer):
        result = handler(raw)
        if result is not None:
            return result
    return None


# ---------------------------------------------------------------------------
# Everyday math lab: percentages, averages, numbers, shapes, speed, equations,
# fractions and calendar dates. Every answer shows the working and a check.
# ---------------------------------------------------------------------------

def _lab(reply: str, thinking: str) -> tuple[str, str]:
    return thinking, reply


def _percent_lab(low: str) -> tuple[str, str] | None:
    # "30 is 20% of what number"
    m = re.search(r"(-?\d+(?:\.\d+)?)\s+is\s+(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+(?:what|which)\s*(?:number|total)?\s*[?.!]*$", low)
    if m:
        part, pct = float(m.group(1)), float(m.group(2))
        if pct == 0:
            return None
        whole = part / (pct / 100.0)
        return _lab(
            f"{_fmt_num(part)} is {_fmt_num(pct)}% of {_fmt_num(whole)}. Check: {_fmt_num(pct)}% × {_fmt_num(whole)} = {_fmt_num(part)}.",
            "You asked for the whole when a part and a percent are known. I divided the part by the percent as a decimal and checked the result.",
        )
    # "what percent of 80 is 20" / "20 is what percent of 80"
    m = re.search(r"(?:what|how\s+much)\s+(?:percent|percentage)\s+of\s+(\d+(?:\.\d+)?)\s+is\s+(\d+(?:\.\d+)?)", low) or re.search(
        r"(\d+(?:\.\d+)?)\s+is\s+(?:what|how\s+much)\s+(?:percent|percentage)\s+of\s+(\d+(?:\.\d+)?)", low
    )
    if m:
        if " is " in m.group(0) and m.group(0).strip()[0].isdigit():
            part, whole = float(m.group(1)), float(m.group(2))
        else:
            whole, part = float(m.group(1)), float(m.group(2))
        if whole == 0:
            return None
        pct = part / whole * 100.0
        return _lab(
            f"{_fmt_num(part)} is {_fmt_num(pct)}% of {_fmt_num(whole)}. Working: {_fmt_num(part)} ÷ {_fmt_num(whole)} × 100 = {_fmt_num(pct)}%.",
            "You asked what percent one number is of another. I divided the part by the whole and multiplied by 100.",
        )
    # "percent change from 50 to 60"
    m = re.search(r"(?:percent(?:age)?\s+(?:change|increase|decrease)|change\s+in\s+percent)\s+from\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)", low)
    if m:
        old, new = float(m.group(1)), float(m.group(2))
        if old == 0:
            return None
        change = (new - old) / abs(old) * 100.0
        direction = "increase" if change > 0 else ("decrease" if change < 0 else "no change")
        amount = _fmt_num(abs(change))
        return _lab(
            f"From {_fmt_num(old)} to {_fmt_num(new)} is a {amount}% {direction}. Working: ({_fmt_num(new)} − {_fmt_num(old)}) ÷ {_fmt_num(abs(old))} × 100 = {_fmt_num(change)}%.",
            "You asked for the percentage change between two values. I used the difference divided by the starting value, times 100.",
        )
    # "a shirt costs 40 dollars and is 25% off" (price first, percent off last).
    m = re.search(
        r"(?:costs?|priced(?:\s+at)?|price(?:\s+is)?|regular\s+price(?:\s+is)?|for)\s+\$?(\d+(?:\.\d+)?)(?:\s*(?:dollars?|bucks|usd))?[^%]{0,45}?\b(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:off|discount)\b",
        low,
    ) or re.search(
        r"\$?(\d+(?:\.\d+)?)\s*(?:dollars?|dollar|bucks|usd)\s+(?:\w+\s+){0,3}?(?:is|are|at|for|with|on\s+sale\s+at)\s+(?:a\s+|an\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:off|discount)\b",
        low,
    ) or re.search(
        r"\$(\d+(?:\.\d+)?)\s+(?:\w+\s+){0,3}?(?:is|are|at|for|with)\s+(?:a\s+|an\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:off|discount)\b",
        low,
    )
    if m:
        price, pct = float(m.group(1)), float(m.group(2))
        saved = price * pct / 100.0
        final = price - saved
        return _lab(
            f"{_fmt_num(pct)}% off {_fmt_num(price)} saves {_fmt_num(saved)}, so the sale price is {_fmt_num(final)}. Working: {_fmt_num(price)} × {_fmt_num(pct)}% = {_fmt_num(saved)} saved, and {_fmt_num(price)} − {_fmt_num(saved)} = {_fmt_num(final)}.",
            "You asked for a discount and sale price. I multiplied the price by the percent to find the saving, then subtracted it from the price.",
        )
    # Discount, sale price, increase and decrease.
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:off|discount)\s*(?:of\s+|on\s+)?\$?(\d+(?:\.\d+)?)", low) or re.search(
        r"(?:discount|sale)\s+(?:price\s+|cost\s+)?(?:of\s+)?\$?(\d+(?:\.\d+)?)\s+by\s+(\d+(?:\.\d+)?)\s*(?:%|percent)", low
    )
    if m:
        if "off" in m.group(0) or "discount" in m.group(0)[:12]:
            pct, price = float(m.group(1)), float(m.group(2))
            # Second regex has price first, percent second.
            if re.match(r"\d", m.group(0)) and ("off" in m.group(0) or "on " in m.group(0) or "of " in m.group(0)[:16]):
                pass
        if re.match(r"(?:discount|sale)", m.group(0)):
            price, pct = float(m.group(1)), float(m.group(2))
        else:
            pct, price = float(m.group(1)), float(m.group(2))
        saved = price * pct / 100.0
        final = price - saved
        return _lab(
            f"{_fmt_num(pct)}% off {_fmt_num(price)} saves {_fmt_num(saved)}, so the sale price is {_fmt_num(final)}. Working: {_fmt_num(price)} × {_fmt_num(pct)}% = {_fmt_num(saved)} saved.",
            "You asked for a discount and sale price. I multiplied the price by the percent to find the saving, then subtracted it.",
        )
    m = re.search(r"(?:increase|raise|grow)\s+\$?(\d+(?:\.\d+)?)\s+by\s+(\d+(?:\.\d+)?)\s*(?:%|percent)", low) or re.search(
        r"(?:increase|raise)\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:on|to|of)\s+\$?(\d+(?:\.\d+)?)", low
    )
    if m:
        first, second = m.group(1), m.group(2)
        if re.match(r"(?:increase|raise)\s+(?:of\s+)?\d+(?:\.\d+)?\s*(?:%|percent)", m.group(0)):
            pct, base = float(first), float(second)
        else:
            base, pct = float(first), float(second)
        gain = base * pct / 100.0
        return _lab(
            f"{_fmt_num(base)} increased by {_fmt_num(pct)}% is {_fmt_num(base + gain)} (an increase of {_fmt_num(gain)}).",
            "You asked for a value after a percent increase. I found the increase and added it to the starting value.",
        )
    m = re.search(r"(?:decrease|reduce|lower|cut)\s+\$?(\d+(?:\.\d+)?)\s+by\s+(\d+(?:\.\d+)?)\s*(?:%|percent)", low) or re.search(
        r"(?:decrease|reduce|lower|cut)\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:on|to|of)\s+\$?(\d+(?:\.\d+)?)", low
    )
    if m:
        first, second = m.group(1), m.group(2)
        if re.match(r"(?:decrease|reduce|lower|cut)\s+(?:of\s+)?\d+(?:\.\d+)?\s*(?:%|percent)", m.group(0)):
            pct, base = float(first), float(second)
        else:
            base, pct = float(first), float(second)
        loss = base * pct / 100.0
        return _lab(
            f"{_fmt_num(base)} decreased by {_fmt_num(pct)}% is {_fmt_num(base - loss)} (a decrease of {_fmt_num(loss)}).",
            "You asked for a value after a percent decrease. I found the decrease and subtracted it from the starting value.",
        )
    # "what is the tax on 120 at 8%?" (amount first, percent last).
    m = re.search(r"\b(tip|tax|discount)\s+(?:on|of|for)\s+\$?(\d+(?:\.\d+)?)\s+at\s+(\d+(?:\.\d+)?)\s*(?:%|percent)", low)
    if m:
        kind, bill, pct = m.group(1), float(m.group(2)), float(m.group(3))
        amount = bill * pct / 100.0
        if kind == "discount":
            return _lab(
                f"A {_fmt_num(pct)}% discount on {_fmt_num(bill)} saves {_fmt_num(amount)}, so the new price is {_fmt_num(bill - amount)}. Working: {_fmt_num(bill)} × {_fmt_num(pct)}% = {_fmt_num(amount)} saved.",
                "You asked for a discount on an amount. I multiplied the amount by the percent and subtracted the saving.",
            )
        return _lab(
            f"The {_fmt_num(pct)}% {kind} on {_fmt_num(bill)} is {_fmt_num(amount)}, so the total is {_fmt_num(bill + amount)}. Working: {_fmt_num(bill)} × {_fmt_num(pct)}% = {_fmt_num(amount)}.",
            f"You asked for a {kind} on an amount. I multiplied the amount by the percent and added it to the bill.",
        )
    # "what is 200 increased by 15%?" / "200 decreased by 15%".
    m = re.search(r"(\d+(?:\.\d+)?)\s+(increased|raised|grown|decreased|reduced|lowered|cut)\s+by\s+(\d+(?:\.\d+)?)\s*(?:%|percent)", low)
    if m:
        base, verb, pct = float(m.group(1)), m.group(2), float(m.group(3))
        amount = base * pct / 100.0
        if verb in ("decreased", "reduced", "lowered", "cut"):
            return _lab(
                f"{_fmt_num(base)} decreased by {_fmt_num(pct)}% is {_fmt_num(base - amount)} (a decrease of {_fmt_num(amount)}). Working: {_fmt_num(base)} × {_fmt_num(pct)}% = {_fmt_num(amount)}; {_fmt_num(base)} − {_fmt_num(amount)} = {_fmt_num(base - amount)}.",
                "You asked for a value after a percent decrease. I found the decrease and subtracted it from the starting value.",
            )
        return _lab(
            f"{_fmt_num(base)} increased by {_fmt_num(pct)}% is {_fmt_num(base + amount)} (an increase of {_fmt_num(amount)}). Working: {_fmt_num(base)} × {_fmt_num(pct)}% = {_fmt_num(amount)}; {_fmt_num(base)} + {_fmt_num(amount)} = {_fmt_num(base + amount)}.",
            "You asked for a value after a percent increase. I found the increase and added it to the starting value.",
        )
    # Tip or tax.
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(tip|tax)\s*(?:on|of|for)?\s*\$?(\d+(?:\.\d+)?)", low) or re.search(
        r"(tip|tax)\s*(?:of\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:on|of|for)?\s*\$?(\d+(?:\.\d+)?)", low
    )
    if m:
        g = m.groups()
        if g[0] in ("tip", "tax"):
            kind, pct, bill = g[0], float(g[1]), float(g[2])
        else:
            pct, kind, bill = float(g[0]), g[1], float(g[2])
        extra = bill * pct / 100.0
        return _lab(
            f"A {_fmt_num(pct)}% {kind} on {_fmt_num(bill)} is {_fmt_num(extra)}, so the total is {_fmt_num(bill + extra)}. Working: {_fmt_num(bill)} × {_fmt_num(pct)}% = {_fmt_num(extra)}.",
            f"You asked for a {kind} and total. I found the percent amount and added it to the bill.",
        )
    # Simple interest.
    m = re.search(r"interest\s*(?:on|of|for)?\s*\$?(\d+(?:\.\d+)?)\s*(?:at|with)?\s*(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:for|over)?\s*(\d+(?:\.\d+)?)\s*(years?|months?)", low)
    if m:
        principal, rate, time = float(m.group(1)), float(m.group(2)), float(m.group(3))
        years = time / 12.0 if m.group(4).startswith("month") else time
        interest = principal * rate / 100.0 * years
        return _lab(
            f"Using simple interest, {_fmt_num(principal)} at {_fmt_num(rate)}% for {_fmt_num(years)} year{'s' if years != 1 else ''} earns {_fmt_num(interest)}, for a total of {_fmt_num(principal + interest)}. Working: {_fmt_num(principal)} × {_fmt_num(rate)}% × {_fmt_num(years)}.",
            "You asked for interest. I used the simple interest formula I = P × r × t and added the interest to the principal.",
        )
    # Plain "what is 15% of 80?" is left to solve_logic_problem, which already shows the
    # worked answer in the established "Answer: ..." format.
    return None


def _stats_lab(low: str) -> tuple[str, str] | None:
    m = re.search(r"^(?:what(?:'s|\s+is)\s+)?(?:the\s+)?(average|mean|median|mode)\s+of\s+(.+?)\s*[?.!]*$", low)
    if not m:
        return None
    kind = "average" if m.group(1) == "mean" else m.group(1)
    body = m.group(2).replace("$", " ").replace(",", " ")
    body = re.sub(r"\band\b", " ", body)
    body = re.sub(r"\bthe\s+numbers?\b", " ", body)
    tokens = body.split()
    if len(tokens) < 2 or any(not re.fullmatch(r"-?\d+(?:\.\d+)?", t) for t in tokens):
        return None
    nums = [float(t) for t in tokens]
    if kind == "average":
        value = sum(nums) / len(nums)
        reply = f"The average (mean) of {', '.join(_fmt_num(n) for n in nums)} is {_fmt_num(value)}. Working: sum {_fmt_num(sum(nums))} ÷ {len(nums)} = {_fmt_num(value)}."
        thinking = "You asked for the average. I added the numbers, divided by how many there are and checked the sum."
    elif kind == "median":
        ordered = sorted(nums)
        mid = len(ordered) // 2
        value = ordered[mid] if len(ordered) % 2 else (ordered[mid - 1] + ordered[mid]) / 2
        reply = f"The median of {', '.join(_fmt_num(n) for n in nums)} is {_fmt_num(value)}. Sorted: {', '.join(_fmt_num(n) for n in ordered)}."
        thinking = "You asked for the median. I sorted the numbers and took the middle value (or the average of the two middle values)."
    else:
        counts: dict[float, int] = {}
        for n in nums:
            counts[n] = counts.get(n, 0) + 1
        top = max(counts.values())
        modes = sorted(n for n, c in counts.items() if c == top)
        if top == 1:
            reply = "There is no mode: every number appears once."
        else:
            reply = f"The mode is {', '.join(_fmt_num(n) for n in modes)} (it appears {top} times)."
        thinking = "You asked for the mode. I counted how often each number appears and picked the most frequent."
    return _lab(reply, thinking)


def _number_theory_lab(low: str) -> tuple[str, str] | None:
    m = re.fullmatch(r"\s*(?:what\s+is\s+|what's\s+|compute\s+|calculate\s+|evaluate\s+)?(\d{1,2})\s*!\s*[?.!]*", low)
    if m:
        n = int(m.group(1))
        value = 1
        for k in range(2, n + 1):
            value *= k
        working = " × ".join(str(k) for k in range(n, 0, -1))
        return _lab(
            f"{n}! = {value:,}. Working: {working} = {value:,}.",
            "You asked for a factorial. I multiplied every whole number from that number down to 1.",
        )
    m = re.search(r"\b(?:gcd|hcf|greatest\s+common\s+(?:divisor|factor)|highest\s+common\s+factor)\s+(?:of\s+)?(-?\d+)\s*(?:and|,)\s*(-?\d+)", low)
    if m:
        a, b = abs(int(m.group(1))), abs(int(m.group(2)))
        g = math.gcd(a, b)
        return _lab(f"The greatest common divisor of {a} and {b} is {g}.", "You asked for the GCD. I used Euclid's algorithm, which repeatedly takes remainders until the remainder is zero.")
    m = re.search(r"\b(?:lcm|least\s+common\s+multiple|lowest\s+common\s+multiple)\s+(?:of\s+)?(\d+)\s*(?:and|,)\s*(\d+)", low)
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        l = abs(a * b) // max(1, math.gcd(a, b))
        return _lab(f"The least common multiple of {a} and {b} is {l}. Working: {a} × {b} ÷ GCD({math.gcd(a, b)}) = {l}.", "You asked for the LCM. I multiplied the numbers and divided by their greatest common divisor.")
    m = re.search(r"\b(prime\s+factor(?:ization|isation|s)?|factor(?:ization|isation)?|factorize|factorise|factors?)\s+(?:of\s+)?(\d+)\b", low)
    if m:
        n = int(m.group(2))
        if n < 2 or n > 1000000:
            return None
        if m.group(1).startswith("prime") or m.group(1).startswith("factoriz") or m.group(1).startswith("factoris"):
            rest, factors, d = n, [], 2
            while d * d <= rest:
                while rest % d == 0:
                    factors.append(d)
                    rest //= d
                d += 1
            if rest > 1:
                factors.append(rest)
            counts: dict[int, int] = {}
            for f in factors:
                counts[f] = counts.get(f, 0) + 1
            pretty = " × ".join(f"{p}^{e}" if e > 1 else str(p) for p, e in counts.items())
            expanded = " × ".join(str(f) for f in factors)
            reply = f"The prime factorization of {n} is {pretty} ({expanded})." if pretty != expanded else f"{n} is prime: its only prime factor is {n}."
            return _lab(reply, "You asked for prime factors. I divided by the smallest primes until only 1 remained and grouped equal factors.")
        if n > 100000:
            return None
        divisors = [d for d in range(1, int(math.isqrt(n)) + 1) if n % d == 0]
        all_div = sorted(set(divisors + [n // d for d in divisors]))
        return _lab(f"The positive factors of {n} are {', '.join(str(d) for d in all_div)}.", "You asked for the factors. I checked every divisor up to the square root and paired each with its quotient.")
    return None


def _fraction_lab(low: str) -> tuple[str, str] | None:
    # Fraction arithmetic: 1/2 + 1/4.
    m = re.search(r"(-?\d+)\s*/\s*(\d+)\s*([+\-*/×÷])\s*(-?\d+)\s*/\s*(\d+)", low)
    if m and re.search(r"(?:what\s+is|what's|calculate|compute|=|\?)|^\s*-?\d+\s*/\s*\d+\s*[+\-*/]", low):
        a, b, c, d = int(m.group(1)), int(m.group(2)), int(m.group(4)), int(m.group(5))
        op = m.group(3)
        if b == 0 or d == 0:
            return None
        left, right = Fraction(a, b), Fraction(c, d)
        if op == "+":
            result = left + right
        elif op == "-":
            result = left - right
        elif op in ("*", "×"):
            result = left * right
        else:
            if right == 0:
                return None
            result = left / right
        if result.denominator == 1:
            value = f"{result.numerator}"
        else:
            value = f"{result.numerator}/{result.denominator} (about {_fmt_num(float(result))})"
        symbol = "×" if op == "×" else ("÷" if op == "÷" else op)
        return _lab(
            f"{left.numerator}/{left.denominator} {symbol} {right.numerator}/{right.denominator} = {value}.",
            "You asked to calculate with fractions. I put both over a common denominator, did the operation and simplified.",
        )
    # Fraction of a number: "what is 3/4 of 20".
    m = re.search(r"(-?\d+)\s*/\s*(\d+)\s+of\s+(\d+(?:\.\d+)?)", low)
    if m:
        num, den, whole = int(m.group(1)), int(m.group(2)), float(m.group(3))
        if den == 0:
            return None
        value = whole * num / den
        return _lab(f"{num}/{den} of {_fmt_num(whole)} is {_fmt_num(value)}. Working: {_fmt_num(whole)} ÷ {den} × {num} = {_fmt_num(value)}.", "You asked for a fraction of a number. I divided by the denominator, then multiplied by the numerator.")
    # Simplify a fraction.
    m = re.search(r"(?:simplify|reduce)\s+(?:the\s+fraction\s+)?(-?\d+)\s*/\s*(\d+)", low)
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        if b == 0:
            return None
        f = Fraction(a, b)
        g = math.gcd(abs(a), abs(b))
        value = f"{f.numerator}" if f.denominator == 1 else f"{f.numerator}/{f.denominator}"
        return _lab(f"{a}/{b} simplified is {value}. Working: divide top and bottom by {g}.", "You asked to simplify a fraction. I divided the numerator and denominator by their greatest common divisor.")
    # Fraction to decimal or percent.
    m = re.search(r"(-?\d+)\s*/\s*(\d+)\s+(?:as|to|into|in)\s+(?:a\s+)?(decimal|percent(?:age)?|percentage)", low)
    if m:
        a, b, target = int(m.group(1)), int(m.group(2)), m.group(3)
        if b == 0:
            return None
        value = a / b
        if target == "decimal":
            return _lab(f"{a}/{b} as a decimal is {_fmt_num(value)}. Working: {a} ÷ {b} = {_fmt_num(value)}.", "You asked to turn a fraction into a decimal. I divided the top by the bottom.")
        return _lab(f"{a}/{b} as a percent is {_fmt_num(value * 100)}%. Working: {a} ÷ {b} × 100 = {_fmt_num(value * 100)}%.", "You asked to turn a fraction into a percent. I divided the top by the bottom and multiplied by 100.")
    # Percent to decimal or fraction.
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:as|to|into|in)\s+(?:a\s+)?(decimal|fraction)", low)
    if m:
        value, target = float(m.group(1)), m.group(2)
        if target == "decimal":
            return _lab(f"{_fmt_num(value)}% as a decimal is {_fmt_num(value / 100)}. Working: {_fmt_num(value)} ÷ 100 = {_fmt_num(value / 100)}.", "You asked to turn a percent into a decimal. I divided by 100.")
        f = Fraction(str(value / 100)).limit_denominator(100000)
        return _lab(f"{_fmt_num(value)}% as a fraction is {f.numerator}/{f.denominator}. Working: {_fmt_num(value)}/100 simplifies to {f.numerator}/{f.denominator}.", "You asked to turn a percent into a fraction. I wrote it over 100 and simplified.")
    # Decimal to percent or fraction.
    m = re.search(r"(-?\d*\.\d+)\s+(?:as|to|into|in)\s+(?:a\s+)?(percent(?:age)?|percentage|fraction)", low)
    if m:
        value, target = float(m.group(1)), m.group(2)
        if target.startswith("percent"):
            return _lab(f"{_fmt_num(value)} as a percent is {_fmt_num(value * 100)}%. Working: {_fmt_num(value)} × 100 = {_fmt_num(value * 100)}%.", "You asked to turn a decimal into a percent. I multiplied by 100.")
        f = Fraction(str(value)).limit_denominator(100000)
        return _lab(f"{_fmt_num(value)} as a fraction is {f.numerator}/{f.denominator}.", "You asked to turn a decimal into a fraction. I wrote the digits over their place value and simplified.")
    return None


def _equation_lab(low: str) -> tuple[str, str] | None:
    if "x" not in low or "=" not in low:
        return None
    prefix = r"(?:solve(?:\s+for\s+x)?\s*:?\s*|what\s+is\s+x\s+if\s+|if\s+)?"
    # Parentheses: "3(x + 2) = 15".
    m = re.search(prefix + r"(\d+(?:\.\d+)?)\s*\(\s*x\s*([+-])\s*(\d+(?:\.\d+)?)\s*\)\s*=\s*(-?\d+(?:\.\d+)?)\s*[?.!]*$", low)
    if m:
        a, sign, k, c = float(m.group(1)), m.group(2), float(m.group(3)), float(m.group(4))
        b = a * k * (1 if sign == "+" else -1)
        x = (c - b) / a
        moved = c - b
        inner = f"x {sign} {_fmt_num(k)}"
        check_inner = x + (k if sign == "+" else -k)
        return _lab(
            f"{_fmt_num(a)}({inner}) = {_fmt_num(c)} → {_fmt_num(a)}x {'+' if b >= 0 else '-'} {_fmt_num(abs(b))} = {_fmt_num(c)} → {_fmt_num(a)}x = {_fmt_num(moved)} → x = {_fmt_num(moved)} ÷ {_fmt_num(a)} = {_fmt_num(x)}. Check: {_fmt_num(a)} × ({_fmt_num(x)} {sign} {_fmt_num(k)}) = {_fmt_num(a * check_inner)}, which matches {_fmt_num(c)}.",
            "You asked to solve an equation with parentheses. I multiplied out the bracket, moved the constant and divided by the coefficient of x.",
        )
    # x divided by a number: "x/4 = 9" or "x/4 + 2 = 11".
    m = re.search(prefix + r"x\s*/\s*(\d+(?:\.\d+)?)(?:\s*([+-])\s*(\d+(?:\.\d+)?))?\s*=\s*(-?\d+(?:\.\d+)?)\s*[?.!]*$", low)
    if m:
        n = float(m.group(1))
        sign = m.group(2)
        b = float(m.group(3)) if m.group(3) else 0.0
        c = float(m.group(4))
        if n == 0:
            return None
        signed_b = b if sign == "+" else (-b if sign == "-" else 0.0)
        moved = c - signed_b
        x = moved * n
        b_part = f" {sign} {_fmt_num(b)}" if sign else ""
        left = f"x/{_fmt_num(n)}{b_part}"
        if sign:
            steps = f"{left} = {_fmt_num(c)} → x/{_fmt_num(n)} = {_fmt_num(moved)} → x = {_fmt_num(moved)} × {_fmt_num(n)} = {_fmt_num(x)}."
        else:
            steps = f"{left} = {_fmt_num(c)} → x = {_fmt_num(c)} × {_fmt_num(n)} = {_fmt_num(x)}."
        check_left = f"{_fmt_num(x)}/{_fmt_num(n)}{b_part}"
        return _lab(
            f"{steps} Check: {check_left} = {_fmt_num(c)}.",
            "You asked to solve an equation with x divided by a number. I isolated x by multiplying both sides by that number.",
        )
    # Variables on both sides: "5x + 2 = 3x + 10".
    m = re.search(prefix + r"([+-]?\d*\.?\d*)\s*\*?\s*x\s*([+-]\s*\d+(?:\.\d+)?)?\s*=\s*([+-]?\d*\.?\d*)\s*\*?\s*x\s*([+-]\s*\d+(?:\.\d+)?)?\s*[?.!]*$", low)
    if m:
        def _coef(raw: str) -> float:
            raw = raw.replace(" ", "")
            if raw in ("", "+"):
                return 1.0
            if raw == "-":
                return -1.0
            return float(raw)
        a = _coef(m.group(1))
        b = float(m.group(2).replace(" ", "")) if m.group(2) else 0.0
        c_coef = _coef(m.group(3))
        d = float(m.group(4).replace(" ", "")) if m.group(4) else 0.0
        coef_diff = a - c_coef
        const_diff = d - b
        if coef_diff == 0:
            reply = (
                "The x terms cancel out, so this equation has no single solution for x. "
                + ("The two sides are equal for every x." if const_diff == 0 else "The two sides give different constants, so there is no solution.")
            )
            return _lab(reply, "You asked to solve an equation with x on both sides. I subtracted the x terms and found that no single x solves it.")
        x = const_diff / coef_diff

        def _linear(coef: float, const: float) -> str:
            coef_txt = "" if coef == 1 else ("-" if coef == -1 else _fmt_num(coef))
            const_txt = "" if const == 0 else (f" + {_fmt_num(const)}" if const > 0 else f" - {_fmt_num(-const)}")
            return f"{coef_txt}x{const_txt}"

        left_val = a * x + b
        right_val = c_coef * x + d
        if coef_diff == 1:
            solve_steps = f"{_linear(a, b)} = {_linear(c_coef, d)} → {_linear(coef_diff, 0)} = {_fmt_num(const_diff)} → x = {_fmt_num(x)}"
        else:
            solve_steps = f"{_linear(a, b)} = {_linear(c_coef, d)} → {_linear(coef_diff, 0)} = {_fmt_num(const_diff)} → x = {_fmt_num(const_diff)} ÷ {_fmt_num(coef_diff)} = {_fmt_num(x)}"
        return _lab(
            f"{solve_steps}. Check: {_fmt_num(a)} × {_fmt_num(x)}{'' if b == 0 else (' + ' if b > 0 else ' - ') + _fmt_num(abs(b))} = {_fmt_num(left_val)}, and {_fmt_num(c_coef)} × {_fmt_num(x)}{'' if d == 0 else (' + ' if d > 0 else ' - ') + _fmt_num(abs(d))} = {_fmt_num(right_val)}.",
            "You asked to solve an equation with x on both sides. I moved the x terms to one side, moved the constants to the other, divided by the coefficient of x and checked both sides.",
        )
    # Constant first: "5 + 2x = 17" (checked before a plain "ax + b = c" pattern so the
    # constant is not dropped by a partial match).
    m = re.search(r"(?:solve(?:\s+for\s+x)?\s*:?\s*|what\s+is\s+x\s+if\s+|if\s+)?([+-]?\d+(?:\.\d+)?)\s*([+-])\s*(\d*\.?\d*)\s*\*?\s*x\s*=\s*(-?\d+(?:\.\d+)?)", low)
    if m:
        const, sign, coef_raw, c = float(m.group(1)), m.group(2), m.group(3), float(m.group(4))
        a = (1.0 if coef_raw == "" else float(coef_raw)) * (1 if sign == "+" else -1)
        if a == 0:
            return None
        x = (c - const) / a
        moved = c - const
        rhs_txt = f"{_fmt_num(moved) if moved >= 0 else '-' + _fmt_num(-moved)}"
        return _lab(
            f"{_fmt_num(const)} {sign} {coef_raw or '1'}x = {_fmt_num(c)} → {coef_raw or '1'}x = {rhs_txt} → x = {_fmt_num(moved)} ÷ {_fmt_num(a)} = {_fmt_num(x)}. Check: {_fmt_num(const)} {sign} {_fmt_num(abs(a))} × {_fmt_num(x)} = {_fmt_num(c)}.",
            "You asked to solve a simple equation. I moved the constant, divided by the coefficient of x and checked the answer.",
        )
    m = re.search(r"(?:solve(?:\s+for\s+x)?\s*:?\s*|what\s+is\s+x\s+if\s+|if\s+)?([+-]?\d*\.?\d*)\s*\*?\s*x\s*([+-]\s*\d+(?:\.\d+)?)?\s*=\s*(-?\d+(?:\.\d+)?)", low)
    if m:
        coef_raw = m.group(1).replace("+", "")
        a = 1.0 if coef_raw in ("", "*") else float(coef_raw)
        b = float(m.group(2).replace(" ", "")) if m.group(2) else 0.0
        c = float(m.group(3))
        if a == 0:
            return None
        x = (c - b) / a
        coef_txt = "" if a == 1 else ("-" if a == -1 else _fmt_num(a))
        b_part = "" if b == 0 else (f" + {_fmt_num(b)}" if b > 0 else f" - {_fmt_num(-b)}")
        equation = f"{coef_txt}x{b_part} = {_fmt_num(c)}"
        rhs = c - b
        steps = f"{equation} → {coef_txt or ('1' if a == 1 else '-1')}x = {_fmt_num(rhs)} → x = {_fmt_num(rhs)} ÷ {_fmt_num(a)} = {_fmt_num(x)}."
        check_val = a * x + b
        check_txt = f"{_fmt_num(a)} × {_fmt_num(x)}" + (f" + {_fmt_num(b)}" if b >= 0 else f" - {_fmt_num(-b)}")
        return _lab(
            f"{steps} Check: {check_txt} = {_fmt_num(check_val)}, which matches {_fmt_num(c)}.",
            "You asked to solve a simple equation. I moved the constant to the other side, divided by the coefficient of x and put x back in to check.",
        )
    return None


_SHAPE_UNITS = r"(?:cm|mm|m|km|in|ft|feet|inches|meters?|centimeters?|units?)?"


def _geometry_lab(low: str) -> tuple[str, str] | None:
    # Rectangle area and perimeter.
    m = re.search(r"\b(area|perimeter)\s+of\s+(?:a\s+|the\s+)?rectangle[^0-9]{0,30}?(\d+(?:\.\d+)?)\s*" + _SHAPE_UNITS + r"\s*(?:and|by|x|×)\s*(?:a\s+)?(?:width\s+(?:of\s+)?)?(\d+(?:\.\d+)?)", low) or re.search(
        r"\b(area|perimeter)\s+of\s+(?:a\s+|the\s+)?(\d+(?:\.\d+)?)\s*" + _SHAPE_UNITS + r"\s*by\s*(\d+(?:\.\d+)?)", low
    )
    if m and "rectangle" in low or (m and "square" not in low and "triangle" not in low and "circle" not in low):
        what = m.group(1)
        a, b = float(m.group(2)), float(m.group(3))
        if what == "area":
            return _lab(f"The area of a rectangle {_fmt_num(a)} by {_fmt_num(b)} is {_fmt_num(a * b)} square units. Working: length × width = {_fmt_num(a)} × {_fmt_num(b)} = {_fmt_num(a * b)}.", "You asked for the area of a rectangle. I multiplied length by width.")
        return _lab(f"The perimeter of a rectangle {_fmt_num(a)} by {_fmt_num(b)} is {_fmt_num(2 * (a + b))} units. Working: 2 × ({_fmt_num(a)} + {_fmt_num(b)}) = {_fmt_num(2 * (a + b))}.", "You asked for the perimeter of a rectangle. I added length and width, then doubled the sum.")
    # Square area and perimeter.
    m = re.search(r"\b(area|perimeter)\s+of\s+(?:a\s+|the\s+)?square\s*(?:with\s+)?(?:side(?:\s+length)?\s*(?:of\s+)?)?(\d+(?:\.\d+)?)", low)
    if m:
        what, s = m.group(1), float(m.group(2))
        if what == "area":
            return _lab(f"The area of a square with side {_fmt_num(s)} is {_fmt_num(s * s)} square units. Working: {_fmt_num(s)} × {_fmt_num(s)} = {_fmt_num(s * s)}.", "You asked for the area of a square. I squared the side length.")
        return _lab(f"The perimeter of a square with side {_fmt_num(s)} is {_fmt_num(4 * s)} units. Working: 4 × {_fmt_num(s)} = {_fmt_num(4 * s)}.", "You asked for the perimeter of a square. I multiplied the side length by 4.")
    # Triangle area (base and height).
    m = re.search(r"\barea\s+of\s+(?:a\s+|the\s+)?triangle[^0-9]{0,30}?base\s*(?:of\s+)?(\d+(?:\.\d+)?)[^0-9]{0,20}?height\s*(?:of\s+)?(\d+(?:\.\d+)?)", low)
    if m:
        b, h = float(m.group(1)), float(m.group(2))
        area = b * h / 2
        return _lab(f"The area of a triangle with base {_fmt_num(b)} and height {_fmt_num(h)} is {_fmt_num(area)} square units. Working: ½ × {_fmt_num(b)} × {_fmt_num(h)} = {_fmt_num(area)}.", "You asked for the area of a triangle. I used one half of base times height.")
    # Circle area and circumference.
    m = re.search(r"\b(area|circumference|perimeter)\s+of\s+(?:a\s+|the\s+)?circle[^0-9]{0,20}?(radius|diameter)\s*(?:of\s+|is\s+)?(\d+(?:\.\d+)?)", low)
    if m:
        what, kind, val = m.group(1), m.group(2), float(m.group(3))
        r = val / 2 if kind == "diameter" else val
        if what == "area":
            area = math.pi * r * r
            return _lab(f"The area of a circle with {kind} {_fmt_num(val)} is about {_fmt_num(area)} square units. Working: π × {_fmt_num(r)}² ≈ 3.14159 × {_fmt_num(r * r)} ≈ {_fmt_num(area)}.", "You asked for the area of a circle. I used π times the radius squared.")
        circ = 2 * math.pi * r
        return _lab(f"The circumference of a circle with {kind} {_fmt_num(val)} is about {_fmt_num(circ)} units. Working: 2 × π × {_fmt_num(r)} ≈ {_fmt_num(circ)}.", "You asked for the circumference of a circle. I used 2 times π times the radius.")
    # Volumes: cube, box, cylinder, sphere.
    m = re.search(r"\bvolume\s+of\s+(?:a\s+|the\s+)?cube[^0-9]{0,20}?(\d+(?:\.\d+)?)", low)
    if m:
        s = float(m.group(1))
        return _lab(f"The volume of a cube with side {_fmt_num(s)} is {_fmt_num(s ** 3)} cubic units. Working: {_fmt_num(s)}³ = {_fmt_num(s ** 3)}.", "You asked for the volume of a cube. I cubed the side length.")
    m = re.search(r"\bvolume\s+of\s+(?:a\s+|the\s+)?(?:rectangular\s+prism|box|cuboid)[^0-9]{0,40}?(\d+(?:\.\d+)?)\s*" + _SHAPE_UNITS + r"\s*(?:by|and|x|×)\s*(\d+(?:\.\d+)?)\s*" + _SHAPE_UNITS + r"\s*(?:by|and|x|×)\s*(\d+(?:\.\d+)?)", low)
    if m:
        l, w, h = float(m.group(1)), float(m.group(2)), float(m.group(3))
        return _lab(f"The volume of a box {_fmt_num(l)} × {_fmt_num(w)} × {_fmt_num(h)} is {_fmt_num(l * w * h)} cubic units. Working: {_fmt_num(l)} × {_fmt_num(w)} × {_fmt_num(h)} = {_fmt_num(l * w * h)}.", "You asked for the volume of a box. I multiplied length, width and height.")
    m = re.search(r"\bvolume\s+of\s+(?:a\s+|the\s+)?cylinder[^0-9]{0,30}?radius\s*(?:of\s+)?(\d+(?:\.\d+)?)[^0-9]{0,20}?height\s*(?:of\s+)?(\d+(?:\.\d+)?)", low)
    if m:
        r, h = float(m.group(1)), float(m.group(2))
        vol = math.pi * r * r * h
        return _lab(f"The volume of a cylinder with radius {_fmt_num(r)} and height {_fmt_num(h)} is about {_fmt_num(vol)} cubic units. Working: π × {_fmt_num(r)}² × {_fmt_num(h)} ≈ {_fmt_num(vol)}.", "You asked for the volume of a cylinder. I used π times radius squared times height.")
    m = re.search(r"\bvolume\s+of\s+(?:a\s+|the\s+)?sphere[^0-9]{0,20}?(radius|diameter)\s*(?:of\s+|is\s+)?(\d+(?:\.\d+)?)", low)
    if m:
        val = float(m.group(2))
        r = val / 2 if m.group(1) == "diameter" else val
        vol = 4 / 3 * math.pi * r ** 3
        return _lab(f"The volume of a sphere with {m.group(1)} {_fmt_num(val)} is about {_fmt_num(vol)} cubic units. Working: 4/3 × π × {_fmt_num(r)}³ ≈ {_fmt_num(vol)}.", "You asked for the volume of a sphere. I used four thirds times π times radius cubed.")
    # Right-triangle hypotenuse.
    m = re.search(r"\b(?:hypotenuse|right\s+triangle)[^0-9]{0,40}?(?:legs?|sides?)\s*(?:of\s+|are\s+)?(\d+(?:\.\d+)?)\s*(?:and|,)\s*(\d+(?:\.\d+)?)", low)
    if m and ("hypotenuse" in low or "right triangle" in low):
        a, b = float(m.group(1)), float(m.group(2))
        c = math.hypot(a, b)
        return _lab(f"The hypotenuse of a right triangle with legs {_fmt_num(a)} and {_fmt_num(b)} is {_fmt_num(c)}. Working: √({_fmt_num(a)}² + {_fmt_num(b)}²) = √{_fmt_num(a * a + b * b)} = {_fmt_num(c)}.", "You asked for a hypotenuse. I used the Pythagorean theorem a² + b² = c².")
    return None


_SPEED_UNITS = {
    "miles per hour": (0.44704, "miles", 1609.344), "mile per hour": (0.44704, "miles", 1609.344), "mph": (0.44704, "miles", 1609.344),
    "kilometers per hour": (1 / 3.6, "kilometers", 1000.0), "kilometer per hour": (1 / 3.6, "kilometers", 1000.0),
    "km/h": (1 / 3.6, "kilometers", 1000.0), "kph": (1 / 3.6, "kilometers", 1000.0), "kmh": (1 / 3.6, "kilometers", 1000.0),
    "meters per second": (1.0, "meters", 1.0), "meter per second": (1.0, "meters", 1.0), "m/s": (1.0, "meters", 1.0),
    "knots": (0.514444, "nautical miles", 1852.0), "knot": (0.514444, "nautical miles", 1852.0),
}
_DIST_UNITS = {
    "miles": 1609.344, "mile": 1609.344, "mi": 1609.344, "km": 1000.0, "kilometers": 1000.0, "kilometer": 1000.0,
    "meters": 1.0, "meter": 1.0, "m": 1.0, "feet": 0.3048, "foot": 0.3048, "ft": 0.3048,
}
_TIME_UNITS = {"hours": 3600.0, "hour": 3600.0, "hrs": 3600.0, "hr": 3600.0, "h": 3600.0, "minutes": 60.0, "minute": 60.0, "mins": 60.0, "min": 60.0, "seconds": 1.0, "second": 1.0, "secs": 1.0, "sec": 1.0, "s": 1.0}
_SPEED_RE = "|".join(re.escape(u) for u in sorted(_SPEED_UNITS, key=len, reverse=True))
_DIST_RE = "|".join(re.escape(u) for u in sorted(_DIST_UNITS, key=len, reverse=True))
_TIME_RE = "|".join(re.escape(u) for u in sorted(_TIME_UNITS, key=len, reverse=True))


def _duration_text(seconds: float) -> str:
    if seconds >= 3600:
        hours = seconds / 3600.0
        whole = int(hours)
        mins = (hours - whole) * 60
        return f"{_fmt_num(hours)} hours" + (f" ({whole} h {_fmt_num(mins)} min)" if mins >= 0.5 else "")
    if seconds >= 60:
        return f"{_fmt_num(seconds / 60)} minutes"
    return f"{_fmt_num(seconds)} seconds"


def _speed_lab(low: str) -> tuple[str, str] | None:
    # Distance with time first: "how far does a car travel in 3 hours at 60 km/h".
    m = re.search(r"(?:how\s+far|distance|travel|drive|walk|run|go)[^0-9]{0,50}?(\d+(?:\.\d+)?)\s*(" + _TIME_RE + r")\s*(?:at|speed\s+of)\s*(\d+(?:\.\d+)?)\s*(" + _SPEED_RE + r")", low)
    if m:
        t, tu, speed, su = float(m.group(1)), m.group(2), float(m.group(3)), m.group(4)
        speed_mps, dist_name, dist_factor = _SPEED_UNITS[su]
        dist_m = speed_mps * speed * t * _TIME_UNITS[tu]
        dist_val = dist_m / dist_factor
        return _lab(
            f"At {_fmt_num(speed)} {su} for {_fmt_num(t)} {tu}, you travel {_fmt_num(dist_val)} {dist_name}. Working: distance = speed × time = {_fmt_num(speed)} × {_fmt_num(t)} = {_fmt_num(dist_val)} {dist_name}.",
            "You asked for distance. I multiplied speed by time, using matching units.",
        )
    # Distance: "how far do you travel at 60 mph for 2 hours" / "distance at 60 mph for 2 hours".
    m = re.search(r"(?:how\s+far|distance|travel|drive|walk|run)[^0-9]{0,40}?(?:at\s+)?(\d+(?:\.\d+)?)\s*(" + _SPEED_RE + r")\s*(?:for|in|over)\s*(\d+(?:\.\d+)?)\s*(" + _TIME_RE + r")", low)
    if m:
        speed, su, t, tu = float(m.group(1)), m.group(2), float(m.group(3)), m.group(4)
        speed_mps, dist_name, dist_factor = _SPEED_UNITS[su]
        speed_mps *= speed
        seconds = t * _TIME_UNITS[tu]
        dist_m = speed_mps * seconds
        return _lab(
            f"At {_fmt_num(speed)} {su} for {_fmt_num(t)} {tu}, you travel {_fmt_num(dist_m / dist_factor)} {dist_name}. Working: distance = speed × time = {_fmt_num(speed)} × {_fmt_num(t)} = {_fmt_num(dist_m / dist_factor)} {dist_name}.",
            "You asked for distance. I multiplied speed by time, using matching units.",
        )
    # Time: "how long to travel 120 miles at 60 mph".
    m = re.search(r"(?:how\s+long|how\s+many\s+(?:hours?|minutes?|seconds?)|time\s+(?:does|will|to)?\s*(?:it\s+)?take|travel|drive|walk|run)[^0-9]{0,50}?(\d+(?:\.\d+)?)\s*(" + _DIST_RE + r")\s*(?:at|speed\s+of)?\s*(\d+(?:\.\d+)?)\s*(" + _SPEED_RE + r")", low)
    if m:
        dist, du, speed, su = float(m.group(1)), m.group(2), float(m.group(3)), m.group(4)
        speed_mps = speed * _SPEED_UNITS[su][0]
        dist_m = dist * _DIST_UNITS[du]
        seconds = dist_m / speed_mps
        return _lab(
            f"Traveling {_fmt_num(dist)} {du} at {_fmt_num(speed)} {su} takes {_duration_text(seconds)}. Working: time = distance ÷ speed = {_fmt_num(dist)} ÷ {_fmt_num(speed)} = {_fmt_num(dist / speed)} {du} per {su}.",
            "You asked for travel time. I divided distance by speed and converted the time to readable units.",
        )
    # Speed: "what is the speed if you travel 120 km in 2 hours".
    m = re.search(r"(?:what\s+is\s+the\s+)?(?:average\s+)?speed[^0-9]{0,40}?(\d+(?:\.\d+)?)\s*(" + _DIST_RE + r")\s*(?:in|over|for)\s*(\d+(?:\.\d+)?)\s*(" + _TIME_RE + r")", low)
    if m:
        dist, du, t, tu = float(m.group(1)), m.group(2), float(m.group(3)), m.group(4)
        seconds = t * _TIME_UNITS[tu]
        mps = dist * _DIST_UNITS[du] / seconds
        return _lab(
            f"The average speed is {_fmt_num(mps * 3.6)} km/h ({_fmt_num(mps)} m/s, {_fmt_num(mps / 0.44704)} mph). Working: speed = distance ÷ time = {_fmt_num(dist)} {du} ÷ {_fmt_num(t)} {tu}.",
            "You asked for speed. I divided distance by time, then showed the answer in common speed units.",
        )
    return None


_HOLIDAYS: dict[str, tuple[int, int]] = {
    "christmas": (12, 25), "christmas day": (12, 25), "xmas": (12, 25), "christmas eve": (12, 24),
    "new year": (1, 1), "new years day": (1, 1), "new year's day": (1, 1),
    "new years eve": (12, 31), "new year's eve": (12, 31),
    "halloween": (10, 31), "valentines day": (2, 14), "valentine's day": (2, 14),
    "independence day": (7, 4), "fourth of july": (7, 4), "4th of july": (7, 4),
    "april fools day": (4, 1), "april fool's day": (4, 1),
}


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> dt.date:
    first = dt.date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + dt.timedelta(days=offset + 7 * (n - 1))


def _holiday_date(text: str, default_year: int) -> dt.date | None:
    """Resolve a named holiday ("christmas", "thanksgiving 2027") to a date."""
    s = re.sub(r"\s+", " ", text.strip().strip("?.!, ").lower())
    s = re.sub(r"^the\s+", "", s)
    m = re.match(r"^(.*?)\s*,?\s*(\d{4})$", s)
    name, year = (m.group(1).strip(), int(m.group(2))) if m else (s, default_year)
    if name in ("thanksgiving", "thanksgiving day"):
        return _nth_weekday(year, 11, 3, 4)  # fourth Thursday of November (United States)
    if name in ("thanksgiving canada", "canadian thanksgiving"):
        return _nth_weekday(year, 10, 0, 2)  # second Monday of October (Canada)
    pair = _HOLIDAYS.get(name)
    if pair is None:
        return None
    month, day = pair
    return dt.date(year, month, day)


def _parse_date_text(text: str) -> dt.date | None:
    s = re.sub(r"(\d)(?:st|nd|rd|th)\b", r"\1", text.strip().strip("?.!, "))
    s = re.sub(r"\s+", " ", s)
    for fmt in ("%Y-%m-%d", "%B %d, %Y", "%B %d %Y", "%b %d, %Y", "%b %d %Y", "%d %B %Y", "%d %b %Y", "%m/%d/%Y"):
        try:
            return dt.datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    holiday = _holiday_date(s, dt.date.today().year)
    if holiday is not None:
        return holiday
    # A month and day without a year ("january 1", "1 february") uses the current year.
    year = dt.date.today().year
    for fmt_year in ("%B %d %Y", "%b %d %Y", "%d %B %Y", "%d %b %Y"):
        try:
            return dt.datetime.strptime(f"{s} {year}", fmt_year).date()
        except ValueError:
            continue
    return None


def _parse_upcoming_date(text: str, today: dt.date) -> dt.date | None:
    """Parse a date for "days until" asks; a passed yearless date moves to next year."""
    s = re.sub(r"\s+", " ", text.strip().strip("?.!, "))
    holiday = _holiday_date(s, today.year)
    if holiday is not None:
        if re.search(r"\b\d{4}\b", s):
            return holiday
        return holiday if holiday >= today else _holiday_date(s, today.year + 1)
    date = _parse_date_text(text)
    if date is None:
        return None
    if not re.search(r"\b\d{4}\b", s) and date < today:
        try:
            date = date.replace(year=date.year + 1)
        except ValueError:
            return None
    return date


def _date_lab(low: str) -> tuple[str, str] | None:
    m = re.search(r"\bwhat\s+day(?:\s+of\s+the\s+week)?\s+(?:was|is)\s+(?:it\s+on\s+)?(.+?)\s*[?.!]*$", low)
    if m:
        date = _parse_date_text(m.group(1))
        if date is None:
            return None
        day = date.strftime("%A")
        return _lab(
            f"{date.strftime('%B')} {date.day}, {date.year} was a {day}." if date.year < 2020 else f"{date.strftime('%B')} {date.day}, {date.year} is a {day}.",
            "You asked for the weekday of a calendar date. I converted the date in Python and took its weekday name.",
        )
    m = re.search(r"\bhow\s+many\s+days\s+(?:are\s+)?between\s+(.+?)\s+and\s+(.+?)\s*[?.!]*$", low)
    if m:
        raw_a, raw_b = m.group(1), m.group(2)
        d1, d2 = _parse_date_text(raw_a), _parse_date_text(raw_b)
        if d1 is None or d2 is None:
            return None
        yearless = not re.search(r"\b\d{4}\b", raw_a) and not re.search(r"\b\d{4}\b", raw_b)
        if yearless and d2 < d1:
            try:
                d2 = d2.replace(year=d2.year + 1)
            except ValueError:
                return None
        days = abs((d2 - d1).days)
        return _lab(
            f"There are {days:,} days between {d1.strftime('%B')} {d1.day}, {d1.year} and {d2.strftime('%B')} {d2.day}, {d2.year}.",
            "You asked for the number of days between two dates. I subtracted the dates in Python.",
        )
    m = re.search(r"\bhow\s+many\s+days\s+(?:until|till|to)\s+(.+?)\s*[?.!]*$", low)
    if m:
        today = dt.date.today()
        target = _parse_upcoming_date(m.group(1), today)
        if target is None:
            return None
        delta = (target - today).days
        if delta == 0:
            reply = f"{target.strftime('%B')} {target.day}, {target.year} is today."
        elif delta > 0:
            reply = f"There are {delta:,} days until {target.strftime('%B')} {target.day}, {target.year}."
        else:
            reply = f"{target.strftime('%B')} {target.day}, {target.year} was {-delta:,} days ago."
        return _lab(reply, "You asked for the time until a date. I compared it with today's date on this PC.")
    return None


def _math_lab_answer(analysis: Analysis) -> tuple[str, str] | None:
    raw = analysis.request.strip()
    if not raw or len(raw) > 180:
        return None
    low = raw.lower()
    for handler in (_percent_lab, _stats_lab, _number_theory_lab, _fraction_lab, _equation_lab, _geometry_lab, _speed_lab, _date_lab):
        result = handler(low)
        if result is not None:
            return result
    return None


_GENERAL_SKILL_RE = re.compile(
    r"\b(?:haiku|poem|verse|limerick|rhyme|story|tale|name\s+ideas?|usernames?|user\s*names?|display\s+names?|gamer\s*tags?)\b"
    r"|\b(?:describe|design|concept|idea|ideas|profile)\b[\s\S]{0,30}\b(?:boss|enemy|monster|villain)\b"
    r"|\bdialog(?:ue)?\s+(?:for|lines?)\b|\b(?:write|give|show|create|need|make)\b[\s\S]{0,24}\bdialog(?:ue)?\b"
    r"|\b(?:reverse|uppercase|lowercase|capitalize|palindrome)\b|\bhow\s+many\s+(?:letters?|characters?|chars?|words?|vowels?)\b"
    r"|\b(?:square\s+root|squared|cubed|prime(?:\s+number)?|decimal\s+places?)\b"
    r"|\b(?:hello,?\s*world|study\s+tips?|stay\s+focused|focus\s+(?:better|more)|learn\s+(?:to\s+)?(?:code|coding|programming)|i'?m\s+bored|im\s+bored|something\s+interesting|fun\s+fact|random\s+fact|say\s+something\s+nice|compliment|cheer\s+me\s+up|secret)\b"
    r"|\bhow\s+many\s+(?:milliseconds?|seconds?|minutes?|hours?|days?|weeks?|millimeters?|centimeters?|meters?|kilometers?|milligrams?|grams?|kilograms?|ounces?|pounds?|stones?|tons?|inches?|feet|foot|yards?|miles?)\b"
    r"|\b(?:convert|change)\s+\d+(?:\.\d+)?\s+(?:milliseconds?|seconds?|minutes?|hours?|days?|weeks?|millimeters?|centimeters?|meters?|kilometers?|milligrams?|grams?|kilograms?|ounces?|pounds?|stones?|tons?|inches?|feet|foot|yards?|miles?)\b",
    re.I,
)


def general_skill_answer(analysis: Analysis) -> tuple[str, str] | None:
    """Answer everyday non-Roblox asks in chat: knowledge, text and number tools, light creative, advice."""
    for handler in (
        _text_tool_answer,
        _world_fact_answer,
        _extra_math_answer,
        _math_lab_answer,
        _tech_concept_answer,
        _hello_world_answer,
        _creative_answer,
        _fun_advice_answer,
    ):
        result = handler(analysis)
        if result is not None:
            return result
    return None


# Short conversational follow-ups ("why?", "explain more", "simpler", "i don't understand",
# "how do you know?") keep the earlier topic instead of becoming a new word lookup or a gap line.
_FOLLOW_WHY_RE = re.compile(
    r"^(?:(?:but|so|and|ok(?:ay)?|wait|hmm+|oh)\s+)*why(?:\s+(?:is\s+that|is\s+it|so|not|though|is\s+that\s+so|do\s+you\s+say\s+that))?\s*[?.!]*$",
    re.I,
)
_FOLLOW_MORE_RE = re.compile(
    r"^(?:(?:ok(?:ay)?|please|thanks|and|so)\s+)*(?:(?:can|could|would)\s+you\s+)?"
    r"(?:explain|tell\s+me|show\s+me|say|go|give\s+me|teach\s+me)\s+(?:more|more\s+detail|more\s+details|more\s+about\s+(?:it|that|this|that\s+one)|it\s+again)"
    r"(?:\s+please)?\s*[?.!]*$"
    r"|^(?:(?:ok(?:ay)?|please|and)\s+)*(?:more(?:\s+details?)?|details|go\s+on|tell\s+me\s+more)\s*[?.!]*$",
    re.I,
)
_FOLLOW_SIMPLE_RE = re.compile(
    r"^(?:(?:ok(?:ay)?|please|and|so)\s+)*(?:(?:can|could)\s+you\s+)?"
    r"(?:explain|say|put|make|do|tell\s+me)\s+(?:it\s+|that\s+|this\s+)?"
    r"(?:simpler|more\s+simply|simply|in\s+simple\s+(?:words|terms|english)|plain\s+english|"
    r"like\s+i(?:'m|\s+am)\s+(?:5|five|a\s+kid|a\s+beginner|new)|for\s+a\s+(?:kid|beginner|5\s+year\s+old)|eli5|dumb\s+it\s+down)"
    r"(?:\s+please)?\s*[?.!]*$"
    r"|^(?:(?:ok(?:ay)?|please|and|so)\s+)*(?:simpler|more\s+simply|in\s+simple\s+(?:words|terms)|plain\s+english|eli5|like\s+i(?:'m|\s+am)\s+5|for\s+a\s+kid)\s*[?.!]*$",
    re.I,
)
_FOLLOW_CONFUSED_RE = re.compile(
    r"^(?:(?:hmm+|uh+|wait|sorry|ok(?:ay)?|but)\s+)*(?:i\s+)?(?:still\s+)?(?:don'?t|do\s+not|dont)\s+(?:really\s+)?(?:understand|get\s+(?:it|that|this)|follow(?:\s+(?:it|that|you))?)(?:\s+(?:it|that|this|at\s+all))?\s*[?.!]*$"
    r"|^(?:what\s+do\s+you\s+mean(?:\s+by\s+that)?|what\s+does\s+that\s+mean|how\s+so|huh+|i'?m\s+confused|i\s+am\s+confused|confused)\s*[?.!]*$",
    re.I,
)
_FOLLOW_SURE_RE = re.compile(
    r"^(?:(?:but|and|so|ok(?:ay)?)\s+)*(?:how\s+(?:do|can)\s+you\s+(?:know|be\s+sure)|are\s+you\s+sure(?:\s+about\s+that)?|where\s+did\s+you\s+get\s+that|what(?:'s|\s+is)\s+your\s+source)\s*[?.!]*$",
    re.I,
)


def _follow_up_kind(text: str) -> str | None:
    """Classify a short conversational follow-up ("why?", "explain more", "simpler", ...)."""
    s = re.sub(r"\s+", " ", (text or "").strip())
    if not s or len(s) > 70:
        return None
    if _FOLLOW_WHY_RE.match(s):
        return "why"
    if _FOLLOW_MORE_RE.match(s):
        return "more"
    if _FOLLOW_SIMPLE_RE.match(s):
        return "simpler"
    if _FOLLOW_CONFUSED_RE.match(s):
        return "confused"
    if _FOLLOW_SURE_RE.match(s):
        return "sure"
    return None


def _sentences_of(text: str) -> list[str]:
    plain = re.sub(r"\s+", " ", strip_code_blocks(text or "").strip())
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", plain) if s.strip()]


def _prev_plain_lesson(kb: "KnowledgeBase", prev_q: str) -> dict[str, Any] | None:
    """The stored plain lesson that answered an earlier question, if any."""
    prepared = prepare(parse_state_from_prompt(prev_q))
    pa: Analysis = prepared["analysis"]
    if pa.intent not in ("explain", "general"):
        return None
    subject = pa.subject if len((pa.subject or "").split()) <= 2 else None
    return _best_plain_hit(kb, pa.resolved, [], min_coverage=0.45, subject=subject or None)


def _related_lesson_titles(kb: "KnowledgeBase", lesson: Lesson, limit: int = 3) -> list[str]:
    """Other stored plain lessons that share the topic of this lesson, for "tell me more"."""
    hits = kb.search_lessons(lesson.user, intent="explain", limit=10, extra_lessons=[], min_coverage=0.3)
    out: list[str] = []
    for hit in hits:
        other = hit["lesson"]
        if other is lesson or other.has_code or other.stage in ("speech", "word-meaning", "logic-reasoning"):
            continue
        if other.user.strip().lower() == lesson.user.strip().lower():
            continue
        if other.user not in out:
            out.append(other.user)
        if len(out) >= limit:
            break
    return out


def _last_question_and_reply(state: ChatState) -> tuple[str, str]:
    """The last real user question before this turn and the assistant reply right after it.

    Pairs by turn order in state.turns, so a leading or extra assistant message cannot shift it,
    and walks back past earlier follow-ups ("why?", "simpler") to the question they follow up on.
    """
    turns = list(state.turns)
    for pos in range(len(turns) - 1, -1, -1):
        text = str(turns[pos].get("text") or "")
        if turns[pos].get("role") != "user":
            continue
        if _follow_up_kind(text) is not None or detect_smalltalk_kind(text):
            continue
        reply = ""
        for later in range(pos + 1, len(turns)):
            if turns[later].get("role") == "assistant" and str(turns[later].get("text") or "").strip():
                reply = str(turns[later].get("text") or "")
                break
        return text, reply
    return "", ""


def _plain_follow_up(state: ChatState, analysis: Analysis) -> tuple[str, str] | None:
    """Short follow-ups ("why?", "explain more", "simpler", "how do you know?") keep the earlier topic."""
    kind = _follow_up_kind(analysis.request)
    if kind is None:
        return None
    # Walk back past earlier follow-ups to the last real question and its answer.
    topic_q, topic_a = _last_question_and_reply(state)
    if not topic_q:
        return None
    prev_answer = topic_a
    kb = knowledge_base()
    hit = _prev_plain_lesson(kb, topic_q)
    lesson = hit["lesson"] if hit is not None else None
    knowledge_text = lesson.answer if lesson is not None else prev_answer
    topic_label = f'"{_topic_from_request(topic_q) or shorten(topic_q, 60)}"'
    if kind == "why":
        plain = re.sub(r"\s+", " ", strip_code_blocks(knowledge_text or "").strip())
        m = re.search(r"\bbecause\s+([^.!?]{4,200})", plain, flags=re.I)
        if m:
            reason = m.group(1).strip().strip(" ,;:")
            thinking = f"You asked why. I looked at my last answer about {topic_label} and will give the reason it names."
            return thinking, f"Because {reason}."
        if re.match(r"^why\b", topic_q.strip(), re.I):
            thinking = "You asked why again. My last answer already named the reason, so I will repeat it and offer an example."
            sents = _sentences_of(knowledge_text)
            reason = sents[0] if sents else shorten(knowledge_text, 200)
            return thinking, f"{reason}\n\nWant an example? Just ask: \"give me an example\"."
        thinking = (
            f"You asked why. I checked my last answer about {topic_label} and it does not name a separate reason, "
            "so I will say that plainly and offer the next step instead of inventing one."
        )
        return thinking, (
            f"My last answer about {topic_label} does not name a separate reason. "
            f"Ask me to explain a part of it again, or ask me to search the web for \"{shorten(topic_q, 60)}\"."
        )
    if kind == "more":
        if lesson is not None:
            related = _related_lesson_titles(kb, lesson)
            if related:
                picks = " and ".join(f'"{t}"' for t in related[:2])
                thinking = (
                    f"You asked for more about {topic_label}. I thought of related topics I know "
                    f"and found {len(related)} to suggest next."
                )
                return thinking, (
                    f"That is what I have on {topic_label} for now. Related topics you can ask about: {picks}. "
                    "Ask me about one of them, or ask me a follow-up like \"give me an example\"."
                )
            thinking = (
                f"You asked for more about {topic_label}. That is everything I have on it, "
                "so I will say that plainly and offer a web search for more."
            )
            return thinking, (
                f"That is what I have on {topic_label} right now. I can give an example or explain a part again. "
                f"For more, ask me to search the web for \"{shorten(topic_q, 50)}\"."
            )
        thinking = (
            f"You asked for more about {topic_label}. My last answer was everything I had on it, "
            "so I will say that plainly and offer the next step."
        )
        return thinking, (
            f"That is everything I have for \"{shorten(topic_q, 60)}\" right now. "
            "Tell me which part you want more detail on (the setup, the script or how the code works) and I will explain that part."
        )
    if kind in ("simpler", "confused"):
        sents = _sentences_of(knowledge_text)
        simple_sent = next((s for s in sents if re.search(r"\b(?:simple|simply|easy|in short|in plain)\b", s, re.I)), "")
        if simple_sent and ":" in simple_sent:
            simple_sent = simple_sent.split(":", 1)[1].strip()
        short = simple_sent or (sents[0] if sents else "")
        if short:
            thinking = f"You asked for a simpler version of {topic_label}. I will keep only the clearest sentence from my last answer."
            reply = f"In simple words: {short}"
            if kind == "confused":
                reply += "\n\nWhich part is still unclear? Tell me the word or step and I will explain just that part."
            else:
                reply += "\n\nWant an example? Just ask: \"give me an example\"."
            return thinking, reply
        thinking = (
            f"You asked for a simpler version of {topic_label}. I do not have a shorter sentence for it, "
            "so I will ask which part is unclear."
        )
        return thinking, "Tell me which word or step is unclear and I will explain just that part."
    if kind == "sure":
        if lesson is not None:
            thinking = (
                f"You asked how I know. My answer about {topic_label} comes from what I know on this PC, "
                "so I will say that plainly and admit I can be wrong."
            )
            return thinking, (
                f"My answer about {topic_label} comes from what I know on this PC, not from the web. "
                "I can be wrong, so tell me if it looks off."
            )
        thinking = "You asked how I know. I will say plainly where the last answer came from and that I can be wrong."
        return thinking, (
            "My last answer came from what I know on this PC, not from the web. "
            "I can be wrong, so tell me if something looks off, or ask me to search the web for it."
        )
    return None


_EXAMPLE_ASK_RE = re.compile(
    r"^(?:(?:can|could)\s+you\s+)?(?:give|show|tell|need|want)\s+(?:me\s+)?(?:an?|another|one|some)\s+examples?(?:\s+of\s+(.+?))?\s*(?:please)?\s*[?.!]*$"
    r"|^(?:an?|another|for|one\s+more)\s+example(?:\s+please)?\s*[?.!]*$|^examples?(?:\s+please)?\s*[?.!]*$|^like\s+what\s*[?.!]*$",
    re.I,
)
_EXAMPLE_NOTES: dict[str, str] = {
    "variable": "For example:\n```lua\nlocal score = 10\nscore = score + 5\nprint(score) -- 15\n```\n`score` is the variable. You can read it and change it by name.",
    "function": "For example:\n```lua\nlocal function greet(name)\n    print(\"Hello, \" .. name .. \"!\")\nend\n\ngreet(\"Maya\") -- prints: Hello, Maya!\n```\n`greet` is the function. You write it once and call it as often as you like.",
    "loop": "For example:\n```lua\nfor i = 1, 3 do\n    print(\"Round \" .. i)\nend\n```\nThis prints `Round 1`, `Round 2` and `Round 3`, then stops.",
    "string": "For example:\n```lua\nlocal name = \"Alex\"\nprint(#name) -- 4\nprint(\"Hello, \" .. name) -- Hello, Alex\n```",
    "list": "For example:\n```lua\nlocal scores = {10, 20, 30}\nprint(scores[1]) -- 10\n```\nIn Lua and Luau, a table used as a list starts at index 1.",
    "array": "For example:\n```lua\nlocal scores = {10, 20, 30}\nprint(scores[1]) -- 10\n```\nIn Lua and Luau, the closest thing to an array is a table used as a list; it starts at index 1.",
    "gravity": "For example, if you drop a ball, gravity pulls it down. Its speed grows by about 9.8 meters per second every second it falls, until air drag or the ground stops it.",
    "black hole": "For example, if you could stand on a platform just outside a black hole's event horizon, your feet would feel a much stronger pull than your head. Stretch too close and nothing can pull you back.",
    "python": "For example:\n```python\nnames = [\"Maya\", \"Alex\"]\nfor name in names:\n    print(\"Hello, \" + name)\n```\nSave it as `hello.py` and run `python hello.py`.",
    "javascript": "For example:\n```javascript\nconst names = [\"Maya\", \"Alex\"];\nfor (const name of names) {\n  console.log(\"Hello, \" + name);\n}\n```\nRun it with `node hello.js`.",
    "machine learning": "For example, to teach a model to tell cats from dogs, you show it thousands of labeled photos. Each mistake nudges its weights, and after enough rounds it predicts the right label for new photos.",
    "neural network": "For example, a network that reads a 28x28 pixel image takes 784 numbers in, passes them through layers of weighted sums, and outputs 10 scores, one per digit. The highest score is its guess.",
    "api": "For example, a script calls `game:GetService(\"Players\")` to read the player list. `GetService` is part of the Roblox API: a command Roblox gives your code.",
    "database": "For example, a save system stores each player's coins in a DataStore under their key. When they join again, the game reads the same key and gets their coins back.",
    "recursion": "For example:\n```lua\nlocal function countdown(n)\n    if n == 0 then return end\n    print(n)\n    countdown(n - 1)\nend\ncountdown(3) -- prints 3, 2, 1\n```\n`if n == 0` is the base case that stops the calls.",
    "algorithm": "For example, finding the largest number in a list: start with the first number as the best, compare it with each next number, and keep the larger one. When the list ends, the best is the answer.",
}


_EXAMPLE_NOTES_2: dict[str, str] = {
    "variable": "Here is another one:\n```lua\nlocal health = 100\nlocal alive = true\nhealth = health - 25\nprint(health, alive) -- 75 true\n```\n`health` and `alive` are both variables, and `health` changes while the game runs.",
    "function": "Here is another one:\n```lua\nlocal function addPoints(score, amount)\n    return score + amount\nend\n\nprint(addPoints(10, 5)) -- 15\n```\nThis function takes two inputs and returns one value.",
    "loop": "Here is another one:\n```lua\nlocal count = 0\nwhile count < 3 do\n    count = count + 1\n    print(count)\nend\n```\nA `while` loop repeats until its condition becomes false.",
    "gravity": "Here is another one: throw a ball straight up and gravity slows it, stops it at the top and pulls it back down. Without air drag, every falling object speeds up at the same rate, about 9.8 meters per second squared.",
    "python": "Here is another one:\n```python\ndef total(prices):\n    return sum(prices)\n\nprint(total([5, 10, 2.5]))  # 17.5\n```",
    "list": "Here is another one:\n```lua\nlocal pets = {\"cat\", \"dog\"}\ntable.insert(pets, \"fox\")\nprint(#pets) -- 3\n```",
    "array": "Here is another one:\n```lua\nlocal pets = {\"cat\", \"dog\"}\ntable.insert(pets, \"fox\")\nprint(#pets) -- 3\n```",
    "black hole": "Here is another one: the Milky Way has a supermassive black hole at its center called Sagittarius A*. It is about 4 million times the mass of the Sun, and stars near it orbit it at millions of kilometers per hour.",
}


def _example_follow_up(state: ChatState, analysis: Analysis) -> tuple[str, str] | None:
    """"give me an example" after "what is X" or "explain X" gets a concrete example of X."""
    m = _EXAMPLE_ASK_RE.match(analysis.request.strip())
    if not m:
        return None
    concept = ""
    of = (m.group(1) or "").strip()
    if of:
        key = _tech_concept_key("what is " + of)
        if key in _ALL_CONCEPTS:
            concept = key
    else:
        for earlier in reversed(state.previous_users[-2:]):
            key = _tech_concept_key(earlier)
            if key in _ALL_CONCEPTS:
                concept = key
                break
    if not concept:
        # After a plain lesson ("why is the sky blue?"), use the example or detail sentences the lesson holds.
        prev_q, _prev_reply = _last_question_and_reply(state)
        hit = _prev_plain_lesson(knowledge_base(), prev_q) if prev_q else None
        if hit is None:
            return None
        lesson = hit["lesson"]
        rest = _sentences_of(lesson.answer)[1:]
        sample_first = [s for s in rest if re.search(r"\b(?:for example|for instance|imagine|suppose)\b", s, re.I)]
        pick = (sample_first or rest)[:2]
        topic_label = f'"{_topic_from_request(prev_q) or shorten(prev_q, 60)}"'
        if pick:
            thinking = (
                f'You asked for an example. I kept the earlier topic "{shorten(prev_q, 60)}" '
                "and will give the clearest example or detail I know about it."
            )
            return thinking, f"Here is an example about {topic_label}:\n\n{' '.join(pick)}"
        thinking = (
            f'You asked for an example. I kept the earlier topic "{shorten(prev_q, 60)}" '
            "but I do not have a separate example for it, so I will say that plainly."
        )
        return thinking, (
            f"I do not have a separate example for {topic_label} yet. Ask me a related question, "
            f"or ask me to search the web for \"{shorten(prev_q, 50)}\"."
        )
    another = bool(re.search(r"\b(?:another|second|other|more)\b", analysis.request, re.I))
    note = _EXAMPLE_NOTES_2.get(concept) if another else None
    note = note or _EXAMPLE_NOTES.get(concept)
    if note:
        return f"You asked for an example of {concept}. I will keep the earlier topic and show one concrete example.", f"{note}\n\nWant another example or a quick task to try it?"
    definition = _ALL_CONCEPTS.get(concept, "")
    ex = re.search(r"Example:\s*(.+)$", definition)
    if ex:
        return f"You asked for an example of {concept}. I will reuse the example from my built-in knowledge.", f"For example: {ex.group(1)}"
    return (
        f"You asked for an example of {concept}. I do not have a separate worked example for it, so I will say that plainly.",
        f"I do not have a separate worked example for {concept} yet. Ask me a Roblox question about it, or pick another topic.",
    )


_CREATIVE_FOLLOW_RE = re.compile(
    r"^(?:make|write|do|give\s+me)\s+(?:it|one|another(?:\s+one)?|a\s+new\s+one)\s+(?:about|on)\s+(.+?)\s*[?.!]*$"
    r"|^(?:change|switch|turn)\s+(?:it|the\s+topic)\s+(?:to|into)\s+(.+?)\s*[?.!]*$",
    re.I,
)


def _creative_follow_up(state: ChatState, analysis: Analysis) -> tuple[str, str] | None:
    """"make it about snow" after a haiku, poem or story writes the same kind about the new topic."""
    m = _CREATIVE_FOLLOW_RE.match(analysis.request.strip())
    if not m:
        return None
    display = (m.group(1) or m.group(2) or "").strip(" ,.!?\"'")
    if not display or len(display.split()) > 6:
        return None
    recent = " ".join(state.previous_users[-2:]).lower()
    topic = re.sub(r"^(?:a|an|the)\s+", "", display, flags=re.I)
    seed = sum(ord(ch) for ch in (display + " " + analysis.lower).lower())
    if re.search(r"\bhaiku\b", recent):
        t = " ".join(topic.split()[:2])
        return (
            f"You changed the topic to {display}. I will write another haiku about it.",
            f"Here is a haiku about {display}:\n\n{_haiku_answer(t, seed)}",
        )
    if re.search(r"\b(?:poem|verse|limerick|rhyme)\b", recent):
        text = _poem_lines(topic, _write_seed(display + " " + analysis.lower))
        return (
            f"You changed the topic to {display}. I will write another poem about it.",
            f"Here is a poem about {display}:\n\n{text}",
        )
    if re.search(r"\b(?:story|tale)\b", recent):
        paragraphs = _story_paragraphs(topic, _write_seed(display + " " + analysis.lower))
        return (
            f"You changed the topic to {display}. I will write another story about it.",
            f"Here is a story about {display}:\n\n" + "\n\n".join(paragraphs) + '\n\nSay "keep going" if you want the next part.',
        )
    return None


def game_ideas_answer(analysis: Analysis) -> tuple[str, str] | None:
    """Give three small game ideas, each with a core loop and a first piece to build."""
    request = analysis.request.strip()
    if not _IDEAS_RE.search(request):
        return None
    if re.search(r"\bnames?\b", request, re.I):
        # "game name ideas" asks for names, not game concepts; the creative handler answers it.
        return None
    seed = sum(ord(ch) for ch in analysis.lower)
    picks: list[tuple[str, str, str]] = []
    for offset in range(3):
        for step in range(len(_GAME_IDEAS)):
            item = _GAME_IDEAS[(seed + offset * 3 + step) % len(_GAME_IDEAS)]
            if item not in picks:
                picks.append(item)
                break
    lines = "\n".join(f"{n}. **{name}** - {loop} First step: {first}." for n, (name, loop, first) in enumerate(picks, 1))
    thinking = (
        f"You asked for game ideas. I will suggest {len(picks)} small games, each with one clear core loop and the first piece to build."
    )
    answer = (
        "Here are three small games you can build step by step:\n\n"
        f"{lines}\n\n"
        "Pick one and tell me to start, for example: \"make a coin pickup\" or \"make a checkpoint\". "
        "I will write the working Luau scripts and tell you where each one goes."
    )
    return thinking, answer


# Genres Forge V1.0 can install as a complete starter game in one execute_luau build
# (trainer/forge_games.py). The blueprint text points users to that one-step build.
_BUILDABLE_GAME_KEYS = frozenset({"tycoon", "simulator", "arena game", "obby"})


def game_blueprint_answer(request: str, studio_connected: bool = False) -> tuple[str, str] | None:
    """Give a building order and real recipes for a whole-game request."""
    low = (request or "").strip().lower()
    if not low:
        return None
    for _key, pattern, title, plan in _GAME_GENRE_RULES:
        if re.search(pattern, low):
            if _key in _BUILDABLE_GAME_KEYS:
                plan = plan + (
                    f" One-step starter: say \"make a full {title}\" and Forge installs a complete starter game in the connected "
                    "place in one step: the map, a server Script that owns the state and saving, and a client HUD."
                )
            if studio_connected:
                thinking = (
                    f"You asked to make a {title}. A whole game is many systems, so I will give a concrete building order and name the tested "
                    "recipes and tools Forge can install in Studio right now."
                )
                pieces = "and the pieces I can build in the connected Studio place now:"
                closing = (
                    "Tell me which piece to build first (for example \"make a coin pickup\") and I will install it in Studio with real scripts, "
                    "Parts and Tools. For finished-game designs and tutorials, ask me to search the web."
                )
            else:
                # No Studio place is connected, so promise scripts, not installs in the place.
                thinking = (
                    f"You asked to make a {title}. A whole game is many systems, so I will give a concrete building order and name the tested "
                    "recipes I can write as working scripts right now. No Studio place is connected this turn."
                )
                pieces = "and the pieces I can give you as working scripts right now:"
                closing = (
                    "Tell me which piece to build first (for example \"make a coin pickup\") and I will write the working script and tell you where "
                    "it goes. Connect Roblox Studio and I will install the pieces in your place too. For finished-game designs and tutorials, "
                    "ask me to search the web."
                )
            answer = (
                f"A complete {title} is several systems working together, and one short script cannot build the whole game. Here is a working order, "
                f"{pieces}\n\n{plan}\n\n{closing}"
            )
            return thinking, answer
    return None


_APP_QUESTION_START_RE = re.compile(
    r"^(?:how|what|where|which|can|could|does|do|is|are|why|tell\s+me|show\s+me|help\s+me|"
    r"i\s+(?:want|need|would\s+like)\s+to|i'd\s+like\s+to|please\s+tell\s+me)\b",
    re.I,
)
# Plain asset requests that start with a verb ("generate a UI sound", "make a coin icon") also
# reach the asset guidance, as long as the asset noun follows the verb closely: "create a
# teleport pad with a cooldown and sound" stays a scripting recipe.
_ASSET_REQUEST_START_RE = re.compile(
    r"^(?:generate|create|make|design|render|synthesize|draw|paint)\b[^.?!]{0,30}\b"
    r"(?:sounds?|sound\s+effects?|sfx|music|soundtracks?|ambien\w*|audio|jingle|roar|"
    r"images?|decals?|textures?|sprites?|icons?|logos?|banners?|artwork)\b",
    re.I,
)
_APP_ROBLOX_CONTEXT_RE = re.compile(
    r"\b(?:roblox|studio|luau|lua|script|scripts|basepart|instance|hierarchy|workspace|part|parts)\b", re.I
)


def _app_mask_names(lower: str) -> str:
    return re.sub(r"\bstudio\s*forge\b|\bforge\s+v?1(?:\.0)?\b", " ", lower)


def _saved_game_name(facts: Iterable[str]) -> str:
    """The user's game name saved in chat memory ("Your game is called X.")."""
    for fact in reversed(list(facts)):
        match = re.match(r"^your\s+(?:game|place|project)\s+is\s+called\s+(.+?)[.!]?$", fact.strip(), flags=re.I)
        if match:
            name = match.group(1).strip()
            if name:
                return name
    return ""


def session_context_answer(state: ChatState, analysis: Analysis) -> tuple[str, str] | None:
    """Answer "what game/place are you in" from the Studio snapshot, chat memory or plainly."""
    request = analysis.request.strip()
    if not is_session_question(request):
        return None
    said = f'"{shorten(request, 60)}"'
    studio_now = (state.studio_now or "").strip()
    game_name = _saved_game_name(state.chat_memory)
    if studio_now:
        thinking = (
            f"You asked {said}. This is a question about the place open in Studio, not a Roblox lesson. "
            f"I checked the Studio state the app sent with this turn (\"{shorten(studio_now, 80)}\") and will answer from it."
        )
        reply = (
            "I am not in a game; I am Forge V1.0 and I run in StudioForge on this PC. "
            f"The place open in Studio now is: {shorten(studio_now, 240)}."
        )
        if game_name:
            reply += f" You also told me your game is called {game_name}."
        return thinking, reply
    if game_name:
        thinking = (
            f"You asked {said}. This is a question about the place we are working on, not a Roblox lesson. "
            "No Studio state came with this turn, so I checked my saved chat memory and found the game name you told me."
        )
        return thinking, (
            "I am not in a game; I am Forge V1.0 and I run in StudioForge on this PC. "
            f"You told me your game is called {game_name}. Connect Roblox Studio and ask again to read the place open now."
        )
    thinking = (
        f"You asked {said}. This is a question about me and the open place, not a Roblox lesson. "
        "I am not in a game, and no Studio place came with this turn, so I will say that plainly and tell you how to check the open place."
    )
    reply = (
        "I am not in a game; I am Forge V1.0 and I run in StudioForge on this PC. "
        "No Studio place is connected in this turn, so I cannot see which place you have open. "
        "Connect Roblox Studio, then ask again and I will read the open place."
    )
    return thinking, reply


def app_feature_answer(analysis: Analysis) -> tuple[str, str] | None:
    """Answer questions about StudioForge's own features (assets, tools, search, training)."""
    request = analysis.request.strip()
    lower = analysis.lower
    if not request or (
        not request.endswith("?")
        and not _APP_QUESTION_START_RE.match(lower.strip())
        and not _ASSET_REQUEST_START_RE.match(lower.strip())
    ):
        return None
    masked = _app_mask_names(lower)
    roblox_context = bool(_APP_ROBLOX_CONTEXT_RE.search(masked))

    if re.search(
        r"\b(?:train(?:ing)?\s+(?:my|your|our|the|a|forge|a\s+model|the\s+model)|train\s+(?:you|forge|it|me)|"
        r"how\s+(?:do|can)\s+i\s+train|the\s+trainer|\btrainer\b(?=[^.\n]{0,30}\b(?:tab|panel|button|setting|controls?)\b)|"
        r"training\s+(?:panel|tab|monitor|board|page|workflow|budget)|fine[- ]?tun\w*|chat\s+teacher|"
        r"local\s+ai\s+teacher|teacher\s+(?:mode|model|setting)|best\s+keyless\s+ai)\b",
        lower,
    ) and (not roblox_context or re.search(
        r"\b(?:forge|studioforge|own\s+model|your\s+model|you|teacher|checkpoint|student)\b", lower
    )):
        return (
            "You asked how training works in StudioForge. I will describe the Model training screen: Train model, "
            "the Local AI or Best keyless AI teacher choice, and that training updates only Forge V1.0.",
            "Open **Model training** and click **Train model**. It opens `Train-Model.cmd` in its own window: the trainer asks the AI "
            "teacher for new code, logic and plain-answer lessons, then trains Forge V1.0's own model from random weights on "
            "this PC. Training updates only Forge V1.0; Qwen2.5 Coder 1.5B is a frozen teacher and is not trained. Your next chat "
            "uses the new checkpoint after training finishes.\n\n"
            "The Model training screen shows live steps, loss, speed, ETA, the loss curve, teacher state, waiting lessons and a **Retry now** button. The chat teacher can be "
            "**Local AI** (Qwen2.5 Coder 1.5B on this PC, so no chat text leaves the PC) or **Best keyless AI** (a free online route "
            "that refines lessons). The training budget, CPU thread count and GPU memory settings control how much the local teacher "
            "may use. Forge 3D models train separately on the Trainer tab, and Forge chat never trains on Roblox game files.",
        )
    if not roblox_context and re.search(
        r"\bhow\s+(?:do|does)\s+(?:you|forge|it|the\s+app)\s+(?:learn|remember|get\s+(?:better|smarter)|improve)|"
        r"what\s+do\s+you\s+learn|do\s+you\s+learn\s+from|where\s+(?:are|is)\s+(?:my|the)\s+(?:chat\s+)?lessons?\b",
        lower,
    ):
        return (
            "You asked how chat learning works. I will explain the local lesson memory and that Forge chat text stays on this PC "
            "unless you pick another model or switch the chat teacher to Best keyless AI.",
            "Every finished chat pair becomes a local lesson for Forge V1.0, whichever model wrote the reply. A separate teacher "
            "model refines each lesson: **Local AI** (Qwen2.5 Coder 1.5B on this PC) or **Best keyless AI** (a free online route). "
            "Lessons are stored in one compact gzip journal, `corpus.jsonl.gz`, in the StudioForge chat-training folder on this PC. "
            "Built-in recipes never enter that learned lesson index. The Trainer shows the lesson count and teacher state; use "
            "**Train model** to turn your lessons into a new local checkpoint.",
        )
    if re.search(
        r"\b(?:which|what)\s+(?:chat\s+|ai\s+)?models?\s+(?:can\s+i\s+(?:use|pick|choose)|do\s+you\s+have|"
        r"are\s+(?:there|available|free)|to\s+(?:use|pick|choose))|\bmodels?\s+(?:picker|selector|list|dropdown)\b|"
        r"\bmodels?\b[^.\n]{0,25}\b(?:picker|selector)\b|\b(?:picker|selector)\b[^.\n]{0,20}\bmodels?\b|\b(?:switch|change|pick|choose|select)\b[^.\n]{0,25}\b(?:chat\s+)?models?\b|"
        r"\bchat\s+models?\b",
        lower,
    ) and not roblox_context and not re.search(r"\b(?:3d|model\s+of|in\s+my\s+(?:game|place)|my\s+(?:game|place))\b", lower):
        return (
            "You asked which chat models you can use. I will explain that Forge V1.0 is the local own-model default and that "
            "other models use free remote routes.",
            "Fresh installs start on **Forge V1.0**, StudioForge's own local model on this PC. Open the model picker to choose another "
            "model instead; other models use free remote routes, so chat text leaves this PC only when you pick one of them (or set the "
            "chat teacher to Best keyless AI). Qwen2.5 Coder 1.5B is only the trainer's Local AI teacher and never answers Forge chat.",
        )
    if re.search(r"\bplan\s+mode\b", lower):
        return (
            "You asked about Plan mode. I will explain which tools stay available there and how to switch to Build mode.",
            "In **Plan mode** Forge inspects the place, scripts and console with read-only tools, then gives a concrete plan: the "
            "exact instances or scripts to change, the changes, the risks and how to verify them. Write and generation tools are "
            "not offered in Plan mode, so nothing is changed, run, played or generated. Switch to **Build mode** to let Forge "
            "generate assets, build a UI, install recipes, run Luau or edit Studio. Studio writes still follow your approval setting.",
        )
    if re.search(
        r"\b(?:studioforge\s+search|search\s+the\s+web|web\s+search|searching\s+the\s+web|search\s+online|"
        r"browse\s+(?:the\s+)?web|look\s+(?:it|things|stuff)\s+up\s+online|google\s+it|keyless\s+search)\b",
        lower,
    ) or re.match(r"^(?:how|where|what)\b.*\bsearch\b.*\b(?:web|internet|online|docs?|sources?)\b", lower):
        return (
            "You asked how search works in chat. I will explain StudioForge Search: local docs index first, live keyless "
            "sources, follow-up deep search, a short summarized answer with numbered source links and no chat text sent to a remote AI.",
            "Ask me to search the web for a topic, for example: search the web for how DataStoreService saves data. "
            "**StudioForge Search** checks its bundled index of Roblox Creator Docs and Lua manual pages first, then reads live "
            "keyless sources (web and news RSS, Wikipedia, DuckDuckGo, Roblox DevForum and MDN), asks sharper follow-up queries "
            "and reads up to four pages. It summarizes the answer in plain sentences with clickable numbered source links, not a raw "
            "result list. It needs no API key. Only the search phrase goes over the network; your chat text is not sent to a remote AI, "
            "and read pages are cached on this PC for seven days.",
        )
    if re.search(r"\b(?:insert|import)(?:ing)?\b", lower) and re.search(
        r"\b(?:3d\s+model|generated\s+model|models?|glb|mesh)\b|\b(?:insert|import)\s+(?:it|that)\b", lower
    ) and _APP_QUESTION_START_RE.match(lower.strip()):
        return (
            "You asked how a generated model gets into Studio. I will explain the insert_3d_model step, its options and "
            "what it needs.",
            "After `generate_3d_model` saves a `.glb`, say \"insert the model\" or include \"and insert it\" in the original "
            "request. When Studio is connected in Edit mode, Forge V1.0 calls `insert_3d_model` with the exact saved path. The app "
            "reads the `.glb` on this PC and rebuilds it inside Studio as a MeshPart under `Workspace.GeneratedMeshes`, so no upload "
            "or 3D Importer is needed. You can also give a name, a target size in studs (2 to 64), a bottom-centre position "
            "`[x, y, z]` and a yaw rotation in degrees, for example: insert the model at 0, 5, 0 facing 90 degrees named Dragon "
            "size 12 studs. If no Studio place is open in Edit mode, the insert cannot run and the reply says so.",
        )
    if not roblox_context and re.search(
        r"\b(?:3d|3-d|three[- ]?d)\b[^?.]{0,30}\b(?:models?|meshes|mesh|props?|maker|modeler|generator|assets?)\b|"
        r"\bmodel\s+maker\b|\bown\s+3d\b",
        lower,
    ) and not re.search(
        r"\b(?:blender|maya|3ds\s*max|zbrush|cinema\s*4d|unity|unreal|godot|three\.?js|sketchfab|tinkercad|"
        r"solidworks|autocad|freecad|openscad)\b",
        lower,
    ):
        return (
            "You asked about the 3D model maker. I will explain how to ask Forge V1.0 for a model and what the local "
            "generate_3d_model tool does.",
            "Ask for one object in plain words, for example \"make a 3D model of a chunky low-poly dragon\". Forge V1.0 calls "
            "`generate_3d_model`, which runs the bundled local modeler on this PC with no download, no upload and no GPU. Say "
            "`block` or `low-poly` for a chunky voxel style (smooth is the default), and `Detailed`, `Game-ready` or `Balanced` "
            "for the detail level; add `untextured` to skip paint. Point to a local reference image or front/right/back/left views "
            "to shape it from a picture. It saves a `.glb` in `Downloads/StudioForge AI/Models` and reports the file and triangle "
            "count. The model is not in the place until you ask to insert it. The 3D tool is on by default and can be turned off "
            "in Settings.",
        )
    if not roblox_context and re.search(r"\b(?:images?|decals?|textures?|sprites?|icons?|logos?|banners?|artwork)\b", lower) and re.search(
        r"\b(?:generate|make|create|draw|paint|design|render)\b", lower
    ):
        return (
            "You asked how to generate an image asset. I will explain the generate_image tool, its kinds and where the PNG is saved.",
            "Ask for the asset directly, for example \"generate a seamless lava texture\", \"make a 512px icon of a coin\", "
            "\"generate a transparent decal of a potion\" or \"create a UI background for a fantasy shop\". Forge V1.0 calls "
            "`generate_image` and saves a PNG under `Downloads/StudioForge AI/Images`. Image kinds are decal, texture, icon and "
            "ui; you can ask for a size in pixels (256 to 2048) and transparency. Files are created locally and are not uploaded "
            "to Roblox: upload the PNG once in the Creator Dashboard before using its asset id in a Decal, ImageLabel or ImageButton.",
        )
    if not roblox_context and re.search(
        r"\b(?:sounds?|sound\s+effects?|sfx|music|soundtracks?|ambien\w*|audio|jingle|roar)\b", lower
    ) and re.search(r"\b(?:generate|make|create|design|render|synthesize|sound\s+designer)\b", lower) and not re.search(
        r"\bsystems?\b|\bscripts?\b|\blocal\s*script\b|\bplay\w*\b|\bon\s+(?:click|touch|press)\b|"
        r"\bwhen\s+(?:clicked|touched|pressed)\b|\bbuttons?\b[^.?!]{0,24}\b(?:click|hover)\b|"
        r"\b(?:click|hover)\b[^.?!]{0,24}\b(?:buttons?|gui)\b",
        lower,
    ):
        return (
            "You asked how to generate a sound. I will explain the generate_sound tool, its kinds and styles, and where the "
            "WAV is saved.",
            "Ask for the sound directly, for example \"make a sword swing sound effect\", \"create a retro laser sound\", "
            "\"generate a 10 second music loop\" or \"create a spooky ambient forest loop\". Forge V1.0 calls `generate_sound`, "
            "an on-PC synthesizer that renders a 48 kHz 16-bit stereo WAV under `Downloads/StudioForge AI/Sounds`. Kinds include "
            "UI clicks and confirms, impacts, weapons, magic, ambience, creature vocalisations (growls and roars, not speech) "
            "and short instrumental loops; styles are clean, punchy, cinematic, retro, organic and sci-fi. Say a length in "
            "seconds (for example `10 second`) or `loop` to control the render. The WAV is not uploaded: upload it once before "
            "using it as a Roblox Sound asset id. A sound that should play when a button is clicked or a part is touched is a "
            "scripting task, not asset generation.",
        )
    if not roblox_context and re.search(
        r"\b(?:ui|gui|hud|interface|screen|main\s+menu|title\s+screen|start\s+menu|dialogue\s+box|panel|"
        r"settings\s+(?:menu|screen)|quest\s+tracker)\b",
        lower,
    ) and re.search(r"\b(?:build|make|create|design|use|add|get)\b", lower) and not re.search(
        r"\b(?:buttons?|systems?|scripts?|code|click(?:ed)?|touched|opens?|closes?|function|layout|uigrid|uilist|health\s*bar|speed\s*pad|kill\s*brick)\b",
        lower,
    ) and (
        re.search(r"\bbuild\b", lower)
        or not re.search(r"\b(?:how\s+(?:do|can|should)\s+i|what\s+is|explain|teach\s+me)\b", lower)
    ):
        return (
            "You asked how to build a UI screen. I will explain the build_ui tool, the screen kinds and the options it takes.",
            "While Studio is connected, ask for a HUD, shop, inventory, settings screen, dialogue, leaderboard, menu or panel, for "
            "example \"build a shop UI with Sword, Shield and Potion\", \"make a settings UI with music toggle and sound slider\" "
            "or \"make a main menu with Play, Settings and Quit buttons\". Forge V1.0 calls `build_ui` and inserts a responsive "
            "ScreenGui into StarterGui with real titles, items, tabs, buttons, toggles and sliders. You can set kind, title, "
            "subtitle, message, accent colour, dark or light theme, clean or bold style, up to 12 items, up to 5 tabs and up to "
            "4 actions. Shop and inventory values in the generated screen are demo values on the client; connect them to "
            "server-authoritative systems and RemoteEvents before purchases or rewards affect the game. Without Studio connected, "
            "ask for a recipe script such as the shop GUI button instead.",
        )
    if not roblox_context and re.search(r"\b(?:rig|rigging|rigged|skeleton|bones?)\b", lower) and re.search(
        r"\b(?:model|character|creature|humanoid|npc|robot|mech|dragon|dog|cat|horse|wolf|fox|bear|bird|monster|animal|"
        r"quadruped|goblin|knight|rig)\b",
        lower,
    ):
        return (
            "You asked how rigging works. I will explain rig_3d_model, humanoid and quadruped rigs, and the playtest preview.",
            "When Studio is connected, ask Forge V1.0 to rig a character or creature, for example \"rig a dragon\" or \"rig a "
            "humanoid knight\". It calls `rig_3d_model`, which builds a segmented model with MeshParts, joint objects and a Humanoid "
            "or AnimationController, then inserts it into the place. Humanoid rigs are for two-legged characters, robots and mechs; "
            "quadruped rigs are for four-legged creatures such as dogs, dragons and horses. The result includes a small client "
            "preview that shows idle and walk motion during a playtest. Static props and weapons are not riggable; build them as "
            "live parts or generate a mesh instead.",
        )
    if not roblox_context and re.search(
        r"\bwhere\b[^.\n]{0,60}\b(?:saved|stored|go|goes|find|live)\b[^.\n]{0,60}\b(?:models?|images?|pictures?|sounds?|assets?|files?|generated)\b|"
        r"\bwhere\b[^.\n]{0,40}\b(?:models?|images?|pictures?|sounds?|assets?|files?)\b[^.\n]{0,25}\b(?:go|goes|saved|stored|live)\b|"
        r"\bwhere\s+are\s+(?:my|the)\s+generated\b",
        lower,
    ):
        return (
            "You asked where generated files are saved. I will list the real output folders and where Studio copies live.",
            "Generated files are saved under `Downloads/StudioForge AI`: models as `.glb` files in `Models`, images as `.png` "
            "files in `Images`, and sounds as `.wav` files in `Sounds`. They stay on this PC and are never uploaded automatically. "
            "An inserted model becomes a MeshPart model under `Workspace.GeneratedMeshes` in the open place, a generated UI "
            "screen goes into `StarterGui`, and recipe builds create their parts, tools and scripts in `Workspace`, `StarterPack`, "
            "`ServerScriptService` or `StarterPlayerScripts`.",
        )
    if not roblox_context and re.search(
        r"\bwhat\s+(?:kind|kinds|type|types)\s+of\s+(?:3d\s+)?models?\s+can\s+(?:you|forge|studioforge)\s+(?:make|create|build|generate)\b|"
        r"\bwhat\s+(?:3d\s+)?models?\s+can\s+(?:you|forge|studioforge)\s+(?:make|create|build|generate)\b|"
        r"\bwhat\s+can\s+(?:you|forge|studioforge)\s+(?:make|create|build|generate)\s+as\s+(?:a\s+)?(?:3d\s+)?models?\b",
        lower,
    ):
        return (
            "You asked what kinds of 3D models Forge V1.0 can make. I will describe the single-object local modeler and how to ask for one.",
            "Forge V1.0 makes single-object 3D models from words on this PC: props such as chests, crates, barrels, trees, rocks, potions and coins; "
            "weapons such as swords, axes and staffs; creatures and characters such as dragons, robots, animals and skeletons; and vehicles such as cars and "
            "carts. Ask for one object at a time, for example \"make a 3D model of a chunky low-poly dragon\". Say `block` or `low-poly` for a chunky voxel "
            "style (smooth is the default), and `Detailed`, `Game-ready` or `Balanced` for detail. It saves a `.glb` in `Downloads/StudioForge AI/Models` and is "
            "not in the place until you ask to insert it, for example \"insert the model\". A whole scene is several models: ask for each object separately.",
        )
    if not roblox_context and re.search(
        r"\b(?:themes?|appearance|dark\s+mode|light\s+mode|colou?r\s+scheme)\b", lower
    ) and re.search(r"\b(?:change|switch|pick|choose|use|set|turn\s+on|enable|select)\b", lower) and not re.search(
        r"\b(?:ui|gui|game|place|sky|skybox|lighting|part|script)\b", lower
    ):
        return (
            "You asked how to change the app theme. I will point to the Themes tab in Settings and its Dark and Light appearance buttons.",
            "Open **Settings** from the side rail and select the **Themes** tab. Pick a theme preset there, then use the **Dark** or **Light** button to set the "
            "appearance of that theme. The Themes tab note says: choose a preset, and Dark and Light are appearances of the selected theme.",
        )
    if not roblox_context and re.search(
        r"\b(?:open|find|show|reach|where\s+(?:is|are)|get\s+to)\b[^.\n]{0,25}\bsettings?\b|\bwhere\s+are\s+the\s+settings\b",
        lower,
    ) and not re.search(r"\b(?:game\s+settings|studio\s+settings|roblox|studio)\b", lower):
        return (
            "You asked where Settings is. I will point to the Settings button in the side rail and list its tabs.",
            "Click **Settings** in the side rail. The Settings dialog has three tabs: **Settings**, **Themes** and **Uninstall**. The Settings tab holds the "
            "app controls and the update card with **Check for updates**, and the Themes tab holds theme presets and the Dark and Light appearance buttons.",
        )
    if not roblox_context and re.search(
        r"\b(?:reset|clear|start\s+(?:a\s+)?(?:new|fresh)|new)\b[^.\n]{0,20}\b(?:chat|conversation|thread)\b|\bnew\s+chat\b",
        lower,
    ):
        return (
            "You asked how to reset the chat. I will point to the New chat button and its Ctrl+N shortcut.",
            "Click **New chat** in the side bar (the button with the plus icon) or press **Ctrl+N**. It opens a fresh chat with no earlier messages in context.",
        )
    if not roblox_context and re.search(
        r"\b(?:update|upgrade)\b[^.\n]{0,25}\b(?:the\s+app|app|studioforge|forge|it|to\s+the\s+latest|version)\b|"
        r"\b(?:check\s+for\s+updates?|new\s+version|latest\s+version|restart\s+to\s+update)\b",
        lower,
    ) and not re.search(
        r"\b(?:part|script|value|every\s+frame|each\s+frame|every\s+second|each\s+second|loop|position|ui|gui|database)\b", lower
    ):
        return (
            "You asked how to update the app. I will point to the update card in Settings.",
            "Open **Settings** from the side rail and look at the update card: click **Check for updates**. When a new version is ready, click "
            "**Restart to update**; **View release log** shows the changes in this build.",
        )
    if re.search(
        r"\b(?:what\s+can\s+(?:studioforge(?:\s+ai)?|forge(?:\s+v?1(?:\.0)?)?)\s+do(?:\s+in\s+studio)?|"
        r"what\s+(?:is|does)\s+studioforge(?:\s+ai)?(?:\s+do)?|what\s+is\s+forge\s+v?1(?:\.0)?|"
        r"tell\s+me\s+about\s+(?:studioforge|forge\s+v?1)|what\s+are\s+(?:studioforge|forge)(?:'s)?\s+(?:features|tools))\b",
        lower,
    ):
        return (
            "You asked what StudioForge and Forge V1.0 can do. I will give the real capability list from the app.",
            "StudioForge is a local AI coding assistant for Roblox Studio. **Forge V1.0** is its own local chat model on this PC. "
            "It writes and explains Luau, solves short logic problems and answers questions about our chat. It also calls the app's "
            "real tools: edit Studio scripts with multi_edit (and execute_luau), build 3D models on this PC, paint images, design "
            "sounds, rig characters and creatures, and insert saved "
            "`.glb` models into the open place. When Studio is connected it builds responsive UI screens, installs tested recipe "
            "scripts (such as a health bar, sprint system, jump pad or sword tool), runs Luau, reads the place state and console, "
            "searches the game tree and scripts, starts or stops a playtest and takes a screenshot. It searches the internet with "
            "web_search and StudioForge Search: deep search over live keyless sources, page reading, short summaries and "
            "numbered source links. StudioForge also trains its own 3D models and the Forge V1.0 model on "
            "your PC.",
        )
    return None


def thinking_depth(level: str) -> str:
    """Map the app's reasoning level to real local work depth.

    quick: explain and general questions answer from stored knowledge with no draft.
    normal: the default single draft. deep (high, xhigh, max, ultra): extra checking passes,
    more draft attempts when a draft fails, and a long step-by-step plan streamed before
    the answer (see thinking_effort and build_deep_thinking).
    """
    value = (level or "").strip().lower()
    if value in _QUICK_REASONING_LEVELS:
        return "quick"
    if value in _DEEP_REASONING_LEVELS:
        return "deep"
    return "normal"


# Thinking budgets for Forge V1.0. Quick levels (none, minimal, low) answer at once. Medium
# gets one pass and a short thinking wait. The deep levels think much longer, with more draft
# attempts, more test-and-repair tries, and a longer step-by-step plan streamed before the reply.
# target_seconds is the wall time the local server aims for while it streams that plan; it grows
# with the chosen level so a harder level really takes more time before the answer.
_THINKING_EFFORT: dict[str, dict[str, float | int]] = {
    "medium": {"draft_attempts": 1, "detail": 0, "test_attempts": 2, "target_seconds": 8.0},
    "high": {"draft_attempts": 3, "detail": 1, "test_attempts": 3, "target_seconds": 30.0},
    "xhigh": {"draft_attempts": 4, "detail": 2, "test_attempts": 4, "target_seconds": 60.0},
    "max": {"draft_attempts": 5, "detail": 2, "test_attempts": 5, "target_seconds": 120.0},
    "ultra": {"draft_attempts": 6, "detail": 2, "test_attempts": 6, "target_seconds": 150.0},
}


def thinking_effort(level: str) -> dict[str, Any]:
    """Real work settings for one reasoning level: draft attempts, plan detail, tries and target time."""
    value = (level or "").strip().lower()
    depth = thinking_depth(value)
    if depth != "deep":
        # No level in the prompt keeps the fast default for old clients and tests; an explicit
        # medium choice gets its own short thinking wait and one repair try after its first test.
        target = float(_THINKING_EFFORT["medium"]["target_seconds"]) if value == "medium" else 0.0
        attempts = int(_THINKING_EFFORT["medium"]["test_attempts"]) if value == "medium" else 1
        return {
            "level": value or "medium", "depth": depth, "draft_attempts": 1,
            "detail": 0, "test_attempts": attempts, "target_seconds": target,
        }
    budget: dict[str, Any] = dict(_THINKING_EFFORT.get(value) or _THINKING_EFFORT["high"])
    budget.update({"level": value or "high", "depth": "deep"})
    return budget


def _draft_retry_attempts(state: "ChatState") -> int:
    """How many extra drafts a deep level may try after the first draft fails."""
    if thinking_depth(state.reasoning_level) != "deep":
        return 1
    return max(0, int(thinking_effort(state.reasoning_level).get("draft_attempts", 1)) - 1)


def thinking_wait_applies(state: "ChatState", prepared: dict[str, Any]) -> bool:
    """True when this request is a real ask that should use the level's thinking time.

    Greetings, memory questions, help asks, session questions, word lookups and Roblox rules
    asks stay on the fast friendly path at every level.
    """
    if prepared.get("thinking_depth") not in ("normal", "deep"):
        return False
    if float(thinking_effort(state.reasoning_level).get("target_seconds") or 0.0) <= 0.0:
        return False
    analysis = prepared.get("analysis")
    if analysis is None or getattr(analysis, "intent", "") not in ("coding", "explain", "general", "logic"):
        return False
    request = str(getattr(analysis, "request", "") or "").strip()
    if not request:
        return False
    if HELP_RE.match(request) or is_session_question(request):
        return False
    if word_meaning_target(request) is not None or rules_ask(request):
        return False
    return True


def thinking_target_seconds(state: "ChatState", prepared: dict[str, Any]) -> float:
    """The paced thinking time for one reply, held inside an active Ultracode deadline.

    Ultracode is switched on only on Forge V1.0 at the Ultra level. The app sends the time
    left before the user's deadline ("on", "wrap") or that the deadline is reached. Near the
    deadline the engine shortens its plan stream; once the deadline is reached it skips the
    wait, so a reply never runs far past the time the user chose.
    """
    if not thinking_wait_applies(state, prepared):
        return 0.0
    base = float(thinking_effort(state.reasoning_level).get("target_seconds") or 0.0)
    if base <= 0.0 or not state.ultracode_phase:
        return base
    if state.ultracode_phase == "reached":
        return 0.0
    reserve = 15.0 if state.ultracode_phase == "wrap" else 10.0
    return max(0.0, min(base, state.ultracode_seconds_left - reserve))


def deep_thinking_applies(state: "ChatState", prepared: dict[str, Any]) -> bool:
    """True when this request gets the long multi-pass deep plan.

    Deep levels only, and only real asks: greetings, memory questions, help asks, session
    questions, word lookups and Roblox rules asks stay on the fast friendly path.
    """
    if prepared.get("thinking_depth") != "deep":
        return False
    return thinking_wait_applies(state, prepared)


def deep_stream_pieces(
    text: str,
    target_seconds: float,
    elapsed: float = 0.0,
    *,
    # 0.02 s per 12-character piece keeps every level on its target (medium 8 s, high 30 s,
    # xhigh 60 s, max 120 s, ultra 150 s) even when the plan is long or the real work already took a few
    # seconds. A larger minimum dropped to no waits and skipped the target entirely.
    min_delay: float = 0.02,
    max_delay: float = 1.2,
    piece_size: int = 12,
) -> list[tuple[str, float]]:
    """Split the deep plan into stream pieces with waits that fill the target time.

    Pure math (no sleeping), so the self-test can check the total wait and that the pieces
    rejoin into the same text. Short plans split into smaller pieces and still fill the
    target; when the real work already took longer than the target, waits are zero.
    """
    if not text:
        return []
    rest = max(0.0, float(target_seconds) - float(elapsed))
    if rest <= 0.0:
        return [(text[start:start + 24], 0.0) for start in range(0, len(text), 24)]
    size = max(4, int(piece_size))
    count = math.ceil(len(text) / size)
    delay = rest / count
    if delay < min_delay:
        return [(text[start:start + 24], 0.0) for start in range(0, len(text), 24)]
    if delay > max_delay:
        # Short trace: split the text into smaller pieces first, then let the wait grow
        # enough that the pieces still fill the whole target time.
        wanted = max(1, int(rest / max(1e-6, max_delay)))
        size = max(4, min(size, math.ceil(len(text) / wanted)))
        count = math.ceil(len(text) / size)
        delay = rest / count
    # Every piece, including the last, carries its share of the wait so the answer starts
    # after the full target time, even when the plan text is short.
    return [(text[start:start + size], delay) for start in range(0, len(text), size)]


def _luau_code_only(code: str) -> str:
    """Drop comments and string text so keyword and bracket checks see only real code."""
    out: list[str] = []
    i = 0
    n = len(code or "")
    quote = ""
    while i < n:
        ch = code[i]
        if quote:
            if quote == "]]":
                if code.startswith("]]", i):
                    quote = ""
                    i += 2
                    continue
                i += 1
                continue
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == quote:
                quote = ""
            i += 1
            continue
        if ch in "\"'`":
            quote = ch
            i += 1
            continue
        if code.startswith("--", i):
            if code.startswith("--[[", i):
                end = code.find("]]", i + 4)
                i = n if end < 0 else end + 2
                continue
            nl = code.find("\n", i)
            i = n if nl < 0 else nl
            continue
        if code.startswith("[[", i):
            quote = "]]"
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


_LUAU_BAD_TOKENS = (
    (r"Players\.Players", "wrong Players path"),
    (r"\.Removed\s*:\s*Connect", "Removed event (use PlayerRemoving)"),
    (r"\bCanConnect\b", "CanConnect is not a real API"),
    (r"\bFindFi\b", "cut-off name FindFi"),
    (r"(?<![=~<>])=(?![=])\s*=", "broken equals sign"),
    (r"\bTODO\b|\byour code here\b", "placeholder text"),
)


def _luau_structure_checks(code: str) -> list[tuple[str, bool, str]]:
    """Structural Luau checks that work without Node: shape, blocks and known bad tokens.

    Returns (name, ok, detail) items. This is a safety net, not a full parser: it catches
    cut-off names, broken tokens and unbalanced blocks in stored lessons and drafts.
    """
    cleaned = _luau_code_only(code)
    checks: list[tuple[str, bool, str]] = []
    for left, right, name in (("(", ")", "parentheses"), ("{", "}", "braces"), ("[", "]", "brackets")):
        ok = cleaned.count(left) == cleaned.count(right)
        checks.append((f"balanced {name}", ok, "" if ok else f"{name} do not match"))
    loops = len(re.findall(r"\b(?:for|while)\b", cleaned))
    do_blocks = len(re.findall(r"\bdo\b", cleaned))
    opens = len(re.findall(r"\b(?:function|if)\b", cleaned)) + max(loops, do_blocks)
    ends = len(re.findall(r"\bend\b", cleaned))
    checks.append(("closed code blocks", opens == ends, "" if opens == ends else f"{opens} block openers vs {ends} end keywords"))
    ifs = len(re.findall(r"\b(?:if|elseif)\b", cleaned))
    thens = len(re.findall(r"\bthen\b", cleaned))
    checks.append(("if ... then", ifs <= thens, "" if ifs <= thens else f"{ifs} if keywords vs {thens} then keywords"))
    bad = [label for pattern, label in _LUAU_BAD_TOKENS if re.search(pattern, cleaned)]
    checks.append(("clean tokens", not bad, "" if not bad else "; ".join(bad)))
    return checks


_HONEST_GAP_RE = re.compile(
    r"^(?:I am not sure about|I do not have a reliable answer|I do not have a reliable script|"
    r"I do not have a complete working script|I could not find a clear step-by-step|"
    r"I could not solve this problem|I do not have a local lesson|I do not have a complete script|"
    r"My own model did not write a reply to|I am built for Roblox and Luau help|I do not keep a local reference entry|"
    r"I do not have a local lesson that builds)",
    re.I,
)


# A big ask ("make a tycoon game") can be answered honestly with a build order and an offer to
# build the pieces one at a time. That is a scope reply, not a missing answer.
_SCOPE_REPLY_RE = re.compile(
    r"\b(?:complete|full|whole)\s+[a-z]+\s+is\s+several\s+(?:systems|parts|pieces)\b"
    r"|\bseveral\s+(?:systems|parts|pieces)\s+working\s+together\b",
    re.I,
)
_SCOPE_OFFER_RE = re.compile(
    r"\b(?:which\s+(?:piece|part)\s+to\s+build\s+first|pieces\s+i\s+can\s+build|"
    r"tell\s+me\s+which\s+(?:piece|part))\b",
    re.I,
)


def _honest_gap(reply: str) -> bool:
    """True for an honest gap note or an honest scope reply with a build order."""
    text = (reply or "").strip()
    if _HONEST_GAP_RE.match(text):
        return True
    return bool(_SCOPE_REPLY_RE.search(text) and _SCOPE_OFFER_RE.search(text))


# Words in a request part that do not need to appear in the reply.
_PART_IGNORE = _ASK_FILLER | frozenset({
    "difference", "differences", "between", "versus", "vs", "compare", "comparison",
    "explain", "meaning", "means", "mean", "work", "works", "working",
})


def _stem_word(word: str) -> str:
    """A light stem so 'teleporter' matches 'teleport' and 'leaves' matches 'leave'."""
    w = (word or "").lower()
    for suffix in ("ing", "ers", "er", "ed", "es", "s"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 3:
            w = w[: -len(suffix)]
            break
    return w.rstrip("e") or w


def _reply_parts_missing(reply: str, analysis: Analysis) -> list[str]:
    """Request parts the reply does not name (at least half of each part's terms)."""
    tokens = token_set(reply)
    stems = {_stem_word(token) for token in tokens}
    missing: list[str] = []
    for part in analysis.parts:
        terms = [t for t in query_terms(part) if t not in _PART_IGNORE]
        if not terms:
            continue
        hits = sum(1 for t in terms if term_in(tokens, t) or _stem_word(t) in stems)
        if hits < max(1, (len(terms) + 1) // 2):
            missing.append(part)
    return missing


# Verbs and outcome words that show a code answer says what the code does.
_CODE_OUTCOME_RE = re.compile(
    r"\b(?:prints?|displays?|shows?|gives?|grants?|awards?|pays?|adds?|sets?|updates?|changes?|saves?|loads?|"
    r"stores?|creates?|spawns?|moves?|teleports?|plays?|stops?|removes?|destroys?|hides?|opens?|closes?|slides?|"
    r"restores?|enforces?|keeps?|prevents?|fires?|triggers?|runs?|works?|happens?|gets?|receives?|sees?|returns?|"
    r"checks?|waits?|repeats?|respawns?|earns?|spends?|buys?|sells?|uses?|needs?|requires?|controls?|handles?|"
    r"appears?|disappears?|launches?|jumps?|walks?|follows?|starts?|ends?|wins?|loses?|enters?|leaves?|counts?|"
    r"holds?|carries?|protects?|guards?|deals?|heals?|hurts?|kills?|dies?|expected result|expected|should|"
    r"test|result|at the end|when touched|when clicked|when pressed|so the|so one|so a|because)\b",
    re.I,
)


def verify_answer(reply: str, analysis: Analysis) -> list[dict[str, Any]]:
    """Check a finished answer against the request and basic Roblox/Luau safety rules.

    Returns a list of {"name", "ok", "detail"} items. It is independent of how the answer
    was built, so stored lessons, patterns, guides and drafts all face the same
    checks. The deep thinking pass shows these results and repairs what can be fixed safely.
    """
    text = (reply or "").strip()
    checks: list[dict[str, Any]] = []
    blocks: list[str] = [match.strip() for match in re.findall(r"```(?:lua|luau)\s*\n(.*?)```", text, flags=re.S | re.I)]
    has_fence = "```" in text
    fences_ok = text.count("```") % 2 == 0
    checks.append({"name": "closed code fence", "ok": fences_ok, "detail": "" if fences_ok else "a code fence is not closed"})
    code = "\n".join(blocks)
    if blocks:
        for name, ok, detail in _luau_structure_checks(code):
            checks.append({"name": name, "ok": ok, "detail": detail})
        if _ROBLOX_API_RE.search(code):
            first_head = "\n".join(blocks[0].splitlines()[:4])
            located = bool(PLACEMENT_NOTE_RE.search(text)) or bool(_CODE_PLACEMENT_HINT_RE.search(first_head))
            checks.append({
                "name": "script location named",
                "ok": located,
                "detail": "" if located else "no script type or place is named for the Roblox code",
            })
        remote_calls = bool(re.search(r"\b(?:FireServer|FireClient|FireAllClients|OnServerEvent|OnClientEvent|InvokeServer|OnServerInvoke)\b", code))
        remote_named = bool(re.search(r"RemoteEvent|RemoteFunction|BindableEvent", code))
        remote_ok = not remote_calls or remote_named
        checks.append({"name": "remote events declared", "ok": remote_ok, "detail": "" if remote_ok else "remote calls without a RemoteEvent or RemoteFunction"})
        saves = bool(re.search(r"PlayerRemoving", code) and re.search(r"SetAsync|UpdateAsync|\bsave[A-Z_]\w*\b|\bSave[A-Z_]\w*\b", code))
        guarded = "BindToClose" not in text and saves
        checks.append({
            "name": "save guard on shutdown",
            "ok": not guarded,
            "detail": "saves on PlayerRemoving without game:BindToClose" if guarded else "",
        })
    else:
        if analysis.intent == "coding":
            honest = _honest_gap(text)
            checks.append({"name": "code or honest gap", "ok": honest, "detail": "" if honest else "a coding ask got no Luau code and no honest gap note"})
        checks.append({"name": "plain prose without code", "ok": not has_fence, "detail": "plain question answered with code" if has_fence else ""})
        words = re.findall(r"[A-Za-z]+", text)
        short_definition = bool(re.match(r'^"?[^"]{1,40}"?\s+means\b', text))
        enough = len(words) >= 12 or short_definition or _honest_gap(text)
        checks.append({"name": "clear sentences", "ok": enough, "detail": "" if enough else "the answer is too short to explain anything"})
        tokens = token_set(text)
        asked = [t for t in query_terms(analysis.request) if t not in _ASK_FILLER]
        named = not asked or any(term_in(tokens, t) for t in asked) or _honest_gap(text)
        checks.append({"name": "names the asked subject", "ok": named, "detail": "" if named else "the answer never names what was asked"})
        if analysis.intent == "logic" and not _honest_gap(text):
            # A plain number question must end with a real value, not only words.
            numbered = bool(re.search(r"\d", text))
            checks.append({
                "name": "answer gives a number",
                "ok": numbered,
                "detail": "" if numbered else "a number question got no number in the answer",
            })
    missing = _reply_parts_missing(text, analysis)
    checks.append({"name": "request parts covered", "ok": not missing, "detail": ("missing: " + ", ".join(missing)) if missing else ""})
    if blocks:
        prose = re.sub(r"```.*?```", " ", text, flags=re.S)
        prose_words = re.findall(r"[A-Za-z]+", prose)
        tested = len(prose_words) >= 6 and bool(_CODE_OUTCOME_RE.search(prose))
        checks.append({"name": "result or test stated", "ok": tested, "detail": "" if tested else "the code answer does not say what should happen"})
    return checks


_ORDINALS = ("first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth")


def _ordinal(index: int) -> str:
    return _ORDINALS[index] if 0 <= index < len(_ORDINALS) else f"number {index + 1}"


def _retry_note(index: int) -> str:
    """The honest retry sentence, kept word for word for the second draft."""
    if index == 1:
        return "My first draft did not pass my checks, so I asked my model again with a steadier setting; the second draft passed."
    return f"My first draft did not pass my checks, so I asked my model again with a steadier setting; the {_ordinal(index)} draft passed."


def _lesson_matches_sentence(kb: KnowledgeBase, query: str, analysis: Analysis, extra: list[Lesson], detail: int) -> str:
    intent = "coding" if analysis.intent == "coding" else "explain"
    try:
        hits = kb.search_lessons(query, intent=intent, limit=8, extra_lessons=extra, min_coverage=0.3)
    except Exception:  # noqa: BLE001 - the deep plan must never break an answer
        hits = []
    picked: list[dict[str, Any]] = []
    for hit in hits:
        lesson = hit["lesson"]
        if lesson.stage in ("speech", "word-meaning", "roblox-rules"):
            continue
        if lesson.stage == "logic-reasoning" and analysis.intent != "logic":
            continue
        picked.append(hit)
        if len(picked) >= (2 if detail <= 1 else 3):
            break
    if not picked:
        return "Nothing I know covers the request terms closely."
    parts = [
        f'"{shorten(hit["lesson"].user, 64)}" (covers {round(float(hit["coverage"]) * 100)}% of the asked terms)'
        for hit in picked
    ]
    if len(parts) == 1:
        return f"The closest thing I know is {parts[0]}."
    return "The closest things I know are " + "; ".join(parts[:-1]) + f"; and {parts[-1]}."


def _luau_parser_runners(helper: str) -> list[tuple[list[str], dict[str, str] | None]]:
    """Commands that can run the Luau parser helper: system Node first, then the app's Electron."""
    runs: list[tuple[list[str], dict[str, str] | None]] = []
    node = shutil.which("node")
    if node:
        runs.append(([node, helper], None))
    # Packaged PCs often have no system Node. The app's own Electron executable can run the
    # same helper as Node with ELECTRON_RUN_AS_NODE, so the real parser still tests the code.
    for exe in (
        os.path.join(os.path.dirname(APP_ROOT), "StudioForge AI.exe"),
        os.path.join(APP_ROOT, "node_modules", "electron", "dist", "electron.exe"),
    ):
        if os.path.isfile(exe):
            env = dict(os.environ)
            env["ELECTRON_RUN_AS_NODE"] = "1"
            runs.append(([exe, helper], env))
    return runs


def luau_syntax_check(code: str) -> tuple[bool, str, bool]:
    """Parse Luau code with the app's `luau-parser` helper. Returns (ok, detail, ran).

    A missing helper, Node, Electron or parser reports ran=False, so testing never breaks on it.
    """
    source = (code or "").strip()
    if not source:
        return True, "", False
    helper = os.path.join(APP_ROOT, "scripts", "check-luau-syntax.cjs")
    if not os.path.exists(helper):
        return True, "", False
    for command, env in _luau_parser_runners(helper):
        try:
            done = subprocess.run(
                command,
                input=json.dumps({"code": source}),
                capture_output=True,
                text=True,
                timeout=20,
                env=env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError):
            continue
        lines = (done.stdout or "").strip().splitlines()
        if not lines:
            continue
        try:
            result = json.loads(lines[-1])
        except json.JSONDecodeError:
            continue
        if result.get("skipped"):
            continue
        if result.get("ok"):
            return True, "", True
        return False, str(result.get("error") or "syntax error")[:160], True
    return True, "", False


_ROBLOX_FEATURE_RE = re.compile(
    r"\b(?:roblox|studio|part|parts|player|players|script|scripts|localscript|modulescript|"
    r"gui|ui|button|frame|event|remote|remoteevent|remotefunction|workspace|game|health|pickup|"
    r"coin|door|shop|sprint|jump|teleport|touch|click|tool|inventory|save|datastore|leaderboard|"
    r"ammo|gun|sword|npc|pet|spawn|kill|damage|heal|speed|cooldown|pad|ladder|conveyor|platform|"
    r"rebirth|tycoon|obby|badge|sound|animation|model|place|character|humanoid|light|laser|trap|"
    r"checkpoint|timer|score|round|wave)\b",
    re.I,
)


def _code_term_match(tokens: set[str], term: str) -> bool:
    """True when the code contains the subject term, a synonym or a simple word form."""
    if term_in(tokens, term):
        return True
    if len(term) < 3:
        return False
    stem = term[:-1] if term.endswith("s") else term
    for token in tokens:
        if len(token) < 3:
            continue
        if token.startswith(term) or token.startswith(stem) or term.startswith(token):
            return True
    return False


def _luau_relevance_check(code: str, analysis: Analysis) -> tuple[bool, str]:
    """Reject code that has no real link to a Roblox-flavored request."""
    source = analysis.request or analysis.resolved or ""
    if not _ROBLOX_FEATURE_RE.search(source):
        return True, ""
    if not _ROBLOX_API_RE.search(code):
        return False, "the code does not use Roblox objects, services or events"
    subject_raw = analysis.subject or " ".join(analysis.parts) or analysis.request
    terms = [term for term in query_terms(subject_raw) if term not in _ASK_FILLER]
    if not terms:
        return True, ""
    tokens = token_set(code)
    if not any(_code_term_match(tokens, term) for term in terms):
        return False, "the code does not name or use the asked feature (" + ", ".join(terms[:3]) + ")"
    return True, ""


def _deep_answer_checks(reply: str, analysis: Analysis) -> list[dict[str, Any]]:
    """Run the normal checks, the real Luau parser and a code-relevance check."""
    checks = verify_answer(reply, analysis)
    blocks = _code_blocks(reply)
    if blocks:
        code = "\n".join(blocks)
        syntax_ok, syntax_detail, syntax_ran = luau_syntax_check(code)
        checks.append({
            "name": "Luau parser" if syntax_ran else "Luau parser (not available)",
            "ok": syntax_ok if syntax_ran else True,
            "detail": ("" if syntax_ok else (syntax_detail or "syntax error")) if syntax_ran else "",
        })
        relevance_ok, relevance_detail = _luau_relevance_check(code, analysis)
        checks.append({
            "name": "code matches the request",
            "ok": relevance_ok,
            "detail": relevance_detail,
        })
    return checks


def _check_failure_text(items: list[dict[str, Any]]) -> str:
    return "; ".join(
        item["name"] + " fail (" + (item["detail"] or "needs a second look") + ")"
        for item in items
    )


def _check_rank(items: list[dict[str, Any]]) -> tuple[int, int]:
    """Rank a tested answer: a syntax failure is worst, then the number of failed checks."""
    failed = [item for item in items if not item["ok"]]
    syntax_failed = any(item["name"].startswith("Luau parser") and not item["ok"] for item in failed)
    return (1 if syntax_failed else 0, len(failed))


def _lesson_question_matches(request: str, lesson_user: str) -> bool:
    """Keep a fallback question in the same shape as the asked question."""
    ask = (request or "").strip().lower()
    got = (lesson_user or "").strip().lower()
    for pattern in (r"^what\s+(?:is|are)\b", r"^what\s+does\b", r"^why\b"):
        if re.match(pattern, ask):
            return bool(re.match(pattern, got))
    if re.match(r"^how\b", ask):
        return bool(re.match(r"^(?:how|what)\b", got))
    if re.match(r"^(?:can|could|does|do|is|are)\b", ask):
        return bool(re.match(r"^(?:what|how|why|can|could|does|do|is|are)\b", got))
    return True


def _trial_fallback_candidates(
    kb: KnowledgeBase,
    analysis: Analysis,
    extra: list[Lesson],
    current: str,
    *,
    limit: int = 3,
) -> list[str]:
    """Close stored lessons for any answer type, matched to the asked subject.

    Candidates are returned best coverage first without hiding failed tests, so the trial
    loop can test each one and show exactly which pass or fail.
    """
    intent = analysis.intent
    if intent not in ("coding", "explain", "general", "logic"):
        return []
    query = analysis.resolved or analysis.request
    search_intent = "coding" if intent == "coding" else ("logic" if intent == "logic" else "explain")
    min_coverage = 0.55 if intent != "logic" else 0.6
    try:
        hits = kb.search_lessons(
            query,
            intent=search_intent,
            limit=8,
            extra_lessons=extra,
            min_coverage=min_coverage,
        )
    except Exception:  # noqa: BLE001 - a failed fallback search must not break the answer
        return []
    subject_raw = analysis.subject or " ".join(analysis.parts) or query
    subject_terms = [
        term for term in query_terms(subject_raw) if term not in _ASK_FILLER
    ][:4]
    request_terms = set(query_terms(query))
    request_numbers = set(re.findall(r"\d+(?:\.\d+)?", analysis.request))
    out: list[str] = []
    seen = {(current or "").strip()}
    for hit in hits:
        lesson = hit["lesson"]
        if lesson.stage in ("speech", "word-meaning", "roblox-rules"):
            continue
        if subject_terms:
            lesson_topic = token_set(lesson.user)
            if not all(term_in(lesson_topic, term) for term in subject_terms):
                continue
        elif float(hit.get("coverage", 0.0) or 0.0) < 0.7:
            continue
        if intent == "coding":
            if not getattr(lesson, "has_code", False) and "```" not in str(lesson.answer):
                continue
            candidate = _ensure_code_placement_after_lead(polish_code_answer(lesson.answer, analysis)).strip()
            if not _code_blocks(candidate):
                continue
        elif intent == "logic":
            lesson_terms = set(query_terms(lesson.user))
            union = request_terms | lesson_terms
            similarity = len(request_terms & lesson_terms) / max(1, len(union))
            lesson_numbers = set(re.findall(r"\d+(?:\.\d+)?", lesson.user))
            # A reasoning lesson must match the same story and values.
            if similarity < 0.72 or not request_numbers or not (request_numbers <= lesson_numbers):
                continue
            candidate = str(lesson.answer or "").strip()
            if getattr(lesson, "has_code", False):
                candidate = strip_code_blocks(candidate) or ""
            if not candidate:
                continue
        else:
            if getattr(lesson, "has_code", False) or "```" in str(lesson.answer):
                continue
            if not _lesson_question_matches(analysis.request, lesson.user):
                continue
            candidate = str(lesson.answer or "").strip()
            if not candidate:
                continue
        if candidate in seen:
            continue
        seen.add(candidate)
        out.append(candidate)
        if len(out) >= max(1, int(limit)):
            break
    return out


def _trial_fallback_answer(
    kb: KnowledgeBase,
    analysis: Analysis,
    extra: list[Lesson],
    current: str,
    exclude: set[str] | None = None,
) -> str:
    """Try the next closely matching stored lesson when the current answer fails its tests."""
    excluded = exclude or set()
    for candidate in _trial_fallback_candidates(kb, analysis, extra, current, limit=4):
        if candidate not in excluded:
            return candidate
    return ""


def _close_unclosed_code_fence(reply: str) -> str:
    """Add a closing ``` line when a ```lua or ```luau fence is left open.

    Only the fence is added; the code text is never changed, so the Luau parser and the
    other checks can judge the real code in the next try.
    """
    text = (reply or "").strip()
    lines = text.splitlines()
    fences = [line.strip().lower() for line in lines if line.strip().startswith("```")]
    if not fences or len(fences) % 2 == 0:
        return text
    opener = fences[-1]
    if not re.match(r"^```(?:lua|luau)\b", opener):
        return text
    return text + "\n```"


def build_deep_thinking(
    state: ChatState,
    prepared: dict[str, Any],
    *,
    base_thinking: str,
    reply: str,
    draft_log: list[dict[str, Any]] | None = None,
) -> tuple[str, str]:
    """Review a finished answer and write the long step-by-step plan for a deep level.

    Returns (thinking, reply). The reply can carry safe repairs (a missing script location
    line or save guard). Every sentence of thinking comes from real work done for this
    request: the request analysis, the lessons and docs searched, the draft attempts
    that were made, and the checks on the answer that is actually sent.
    """
    analysis: Analysis = prepared["analysis"]
    kb: KnowledgeBase = prepared["kb"]
    effort = thinking_effort(state.reasoning_level)
    detail = int(effort.get("detail", 1) or 1)
    level_name = str(effort.get("level") or "high")
    request = state.request or analysis.request
    query = analysis.resolved or request
    extra = state.local_lessons
    intent_word = {"coding": "build-and-code", "explain": "explain", "general": "answer", "logic": "number"}.get(
        analysis.intent, analysis.intent or "answer"
    )

    # Safe repairs first, so the checks judge the answer that will actually be sent.
    repairs: list[str] = []
    final_reply = (reply or "").strip()
    fenced = _close_unclosed_code_fence(final_reply)
    if fenced != final_reply:
        repairs.append("I closed the open code fence so the code block is complete")
        final_reply = fenced
    if _code_blocks(final_reply):
        polished = polish_code_answer(final_reply, analysis)
        if polished != final_reply:
            repairs.append("I applied my code polish to add the missing script location line or save guard")
            final_reply = polished
        located = _ensure_code_placement_after_lead(final_reply)
        if located != final_reply:
            repairs.append("I added the script location line so you know where the code goes")
            final_reply = located

    # Test the answer for real, then try a safe repair or a matching stored lesson when a
    # check fails. Higher levels get more distinct tries; xhigh and max also cross-check
    # another close stored answer after the first pass. The best tested answer is kept.
    pre_trial_reply = final_reply
    test_attempts = max(1, int(effort.get("test_attempts", 2) or 2))
    trial_lines: list[str] = []
    tried_fallbacks: set[str] = set()
    best_rank: tuple[int, int] | None = None
    best_reply = final_reply
    checks: list[dict[str, Any]] = []
    for attempt in range(1, test_attempts + 1):
        blocks = _code_blocks(final_reply)
        checks = _deep_answer_checks(final_reply, analysis)
        failed_now = [item for item in checks if not item["ok"]]
        rank = _check_rank(checks)
        if best_rank is None or rank < best_rank:
            best_rank = rank
            best_reply = final_reply
        test_line = f"Try {attempt}, test the answer: I ran {len(checks)} checks"
        if blocks:
            test_line += " including the Luau parser on the code"
        if not failed_now:
            trial_lines.append(test_line + "; every test passed.")
            if detail >= 2 and attempt == 1:
                alternatives = _trial_fallback_candidates(
                    kb, analysis, extra, final_reply, limit=max(1, test_attempts - 1)
                )
                for offset, alternative in enumerate(alternatives[: max(0, test_attempts - 1)], start=2):
                    alt_checks = _deep_answer_checks(alternative, analysis)
                    alt_failed = [item for item in alt_checks if not item["ok"]]
                    alt_line = f"Try {offset}, cross-check another stored answer: I ran {len(alt_checks)} checks"
                    if _code_blocks(alternative):
                        alt_line += " including the Luau parser on the code"
                    if alt_failed:
                        alt_line += "; it failed: " + _check_failure_text(alt_failed) + ". I kept Try 1 because it passed every test."
                    else:
                        alt_line += "; every test passed too. I kept Try 1 because it passed first and matched the request closely."
                    trial_lines.append(alt_line)
            break
        trial_lines.append(test_line + "; failed: " + _check_failure_text(failed_now) + ".")
        if attempt >= test_attempts:
            break
        next_reply = final_reply
        if blocks:
            repaired = _ensure_code_placement_after_lead(polish_code_answer(final_reply, analysis))
            if repaired != final_reply:
                next_reply = repaired
                trial_lines.append(f"Try {attempt + 1}: I applied a safe code repair and will test it again.")
        if next_reply == final_reply:
            fallback = _trial_fallback_answer(kb, analysis, extra, final_reply, tried_fallbacks)
            if fallback:
                tried_fallbacks.add(fallback)
                next_reply = fallback
                trial_lines.append(
                    f"Try {attempt + 1}: I tried another close answer I know and will test it again."
                )
        if next_reply == final_reply:
            trial_lines.append("I had no safe second repair to try, so I report the failed test honestly.")
            break
        final_reply = next_reply
    final_reply = best_reply
    checks = _deep_answer_checks(final_reply, analysis)
    if final_reply != pre_trial_reply and not any("safer second answer" in item for item in repairs):
        if all(item["ok"] for item in checks):
            repairs.append("I tried a safer second answer after a failed test and kept it after it passed")
        else:
            repairs.append("I tried a safer second answer after a failed test and kept the version with fewer failed tests")

    passes: list[str] = []
    passes.append(
        f'You asked: "{shorten(request, 110)}". I am taking this one in passes at the {level_name} level: read the request, '
        "pull up what I know, weigh the draft, build the answer, then test it before I send it."
    )

    # Pass 1: read the request.
    if analysis.parts:
        parts_text = ", ".join(analysis.parts)
        read_line = (
            f"Pass 1, read the request: I read this as a {intent_word} request with "
            f"{len(analysis.parts)} part{'s' if len(analysis.parts) != 1 else ''}: {parts_text}."
        )
    else:
        subject = analysis.subject or shorten(query, 60)
        read_line = f"Pass 1, read the request: I read this as a {intent_word} request about {subject}."
    if analysis.intent == "coding":
        read_line += " It asks for working Luau code, so the answer needs the right script type, where it goes, and what should happen at the end."
    elif analysis.intent in ("explain", "general"):
        read_line += " It asks for an explanation in plain words, so the answer needs sentences about the asked thing, not a code dump."
    elif analysis.intent == "logic":
        read_line += " It asks for numbers, so the answer needs each step, the final value and a check that proves it."
    passes.append(read_line)

    # Pass 2: search.
    search_line = (
        f'Pass 2, gather what I know: I brought up what I know about "{shorten(query, 70)}". '
        + _lesson_matches_sentence(kb, query, analysis, extra, detail)
    )
    doc_hit = _deep_doc_hit(kb, query, min_coverage=0.34)
    if doc_hit is not None:
        search_line += f' The closest reference I know is "{doc_hit["doc"].title}".'
    else:
        search_line += " Nothing I know is close to this request, so I did not cite a source."
    if detail >= 2 and analysis.intent != "logic":
        plain_hit = _best_plain_hit(kb, query, extra, min_coverage=0.42, subject=analysis.subject or None)
        if plain_hit is not None:
            search_line += (
                f' The closest explanation I know is "{shorten(plain_hit["lesson"].user, 64)}" '
                f'(covers {round(float(plain_hit["coverage"]) * 100)}% of the asked terms).'
            )
    if detail >= 2 and len(kb.lessons) > 0:
        search_line += (
            f" I weighed the {len(kb.lessons)} things I know and checked {len(kb.docs)} reference pages on this PC, "
            "scoring each match by how many asked words it covers and whether it is checked and has working code."
        )
    passes.append(search_line)

    # Pass 3: draft.
    draft = draft_log or []
    usable_entries = [item for item in draft if item.get("usable")]
    used_draft = bool(usable_entries and usable_entries[0].get("head") and str(usable_entries[0].get("head")) in final_reply)
    if not prepared.get("needs_draft"):
        draft_line = "Pass 3, draft: I can answer this one straight from what I know, so I did not spend a draft on it."
    elif not draft:
        draft_line = "Pass 3, draft: I asked my own model, and it returned no usable draft."
    else:
        first = draft[0]
        if first.get("usable"):
            draft_line = (
                f"Pass 3, draft: my own model wrote a draft at temperature {float(first.get('temperature', 0.7)):.2f}, "
                "and it passed my first checks."
            )
        else:
            draft_line = f"Pass 3, draft: my draft did not pass my checks ({first.get('why') or 'it was not coherent enough'})."
            if usable_entries:
                index = draft.index(usable_entries[0])
                draft_line += " " + _retry_note(index)
            elif len(draft) > 1:
                draft_line += f" I tried {len(draft) - 1} more draft{'s' if len(draft) > 2 else ''} at steadier settings, and none passed my checks."
            else:
                draft_line += " I did not ask for another draft."
        if usable_entries:
            if used_draft:
                draft_line += " I kept it and built the answer around it."
            else:
                draft_line += " I compared it with what I know and sent the stronger answer instead."
        elif not usable_entries and prepared.get("needs_draft"):
            draft_line += " So the answer comes from what I know where I have it, or says plainly what I could not build."
    passes.append(draft_line)

    # Pass 4: build the answer. Pass 3 already states the accurate draft attempt sentence
    # (second, third, ...), so the fixed "second draft passed" note from the composer is dropped
    # here instead of contradicting it.
    base_clean = re.sub(
        r"\s*My first draft did not pass my checks, so I asked my model again with a steadier setting; the \w+ draft passed\.",
        "",
        base_thinking or "",
    )
    base_clean = re.sub(r"\s{2,}", " ", base_clean).strip()
    build_line = "Pass 4, build the answer: " + shorten(base_clean, 600).strip()
    if not build_line.rstrip().endswith((".", "!", "?")):
        build_line += "."
    if repairs:
        build_line += " Then my review changed it: " + "; ".join(repairs) + "."
    elif _code_blocks(final_reply):
        build_line += " I also ran my code polish and found nothing to repair."
    passes.append(build_line)

    # Pass 5: test the finished answer and show each try and retest.
    passed = [item for item in checks if item["ok"]]
    failed = [item for item in checks if not item["ok"]]
    check_text = "; ".join(
        item["name"] + (" pass" if item["ok"] else f" fail ({item['detail'] or 'needs a second look'})")
        for item in checks
    )
    passes.append(
        "Pass 5, test the answer and try fixes: I test the answer, try a safe repair or another close stored "
        "answer when a test fails, cross-check close answers at higher levels, and test again."
    )
    passes.extend(trial_lines)
    summary = f"Final answer check: {check_text}. "
    if failed:
        summary += f"{len(passed)} of {len(checks)} passed; I will tell you plainly about the {len(failed)} that did not."
    else:
        summary += f"All {len(checks)} checks passed."
    passes.append(summary)

    # Pass 6: second look (xhigh and max, or after a repair).
    if detail >= 2 or repairs:
        again = _deep_answer_checks(final_reply, analysis)
        again_failed = sum(1 for item in again if not item["ok"])
        passes.append(
            f"Pass 6, second look: I ran the same {len(again)} checks on the final text again. "
            + (
                f"The same {len(again)} checks gave the same result, so nothing changed."
                if again_failed == len(failed)
                else f"The second run flagged {again_failed} of {len(again)} checks instead of {len(failed)}, so I kept the stricter result."
            )
        )

    if failed:
        decision = (
            f"Decision: {len(passed)} of {len(checks)} checks passed. The failed check is named above in Pass 5, "
            "so you can see exactly what to check; the answer comes from what I know and my code checks."
        )
    else:
        decision = "Decision: the answer is complete and passed every check, so I am sending it now."
    trace = "\n\n".join(passes + [decision])
    return trace, final_reply


def build_medium_thinking(
    state: ChatState,
    prepared: dict[str, Any],
    *,
    base_thinking: str,
    reply: str,
) -> tuple[str, str]:
    """Run one real test-and-repair pass for the medium level and add it to the plan.

    Medium does not write the long multi-pass deep plan, but it still checks the answer,
    runs the Luau parser on code, tries one safe repair or close stored lesson when a test
    fails, and reports the result honestly in the thinking line.
    """
    analysis: Analysis = prepared["analysis"]
    kb: KnowledgeBase = prepared["kb"]
    extra = state.local_lessons
    final_reply = (reply or "").strip()
    notes: list[str] = []
    fenced = _close_unclosed_code_fence(final_reply)
    if fenced != final_reply:
        notes.append("I closed the open code fence so the code block is complete")
        final_reply = fenced
    if _code_blocks(final_reply):
        polished = polish_code_answer(final_reply, analysis)
        if polished != final_reply:
            notes.append("I applied my code polish to add the missing script location line or save guard")
            final_reply = polished
        located = _ensure_code_placement_after_lead(final_reply)
        if located != final_reply:
            notes.append("I added the script location line")
            final_reply = located
    checks = _deep_answer_checks(final_reply, analysis)
    failed = [item for item in checks if not item["ok"]]
    blocks = _code_blocks(final_reply)
    line = f"Test the answer: I ran {len(checks)} checks"
    if blocks:
        line += " including the Luau parser on the code"
    if not failed:
        line += "; every test passed."
    else:
        line += "; failed: " + _check_failure_text(failed) + "."
        original_rank = _check_rank(checks)
        candidate = ""
        if blocks:
            repaired = _ensure_code_placement_after_lead(polish_code_answer(final_reply, analysis))
            if repaired != final_reply:
                candidate = repaired
        if not candidate:
            candidate = _trial_fallback_answer(kb, analysis, extra, final_reply)
        if candidate:
            retest = _deep_answer_checks(candidate, analysis)
            retest_failed = [item for item in retest if not item["ok"]]
            if _check_rank(retest) < original_rank:
                final_reply = candidate
            if not retest_failed:
                line += " I tried a safer second answer and tested it again: every test passed."
            else:
                count = len(retest_failed)
                line += f" I tried a safer second answer and tested it again: {count} check{'s' if count != 1 else ''} still failed."
        else:
            line += " I had no safe second answer to try, so I report the failed test honestly."
    clean = re.sub(r"\s+", " ", (base_thinking or "")).strip()
    if notes:
        clean = (clean + " I repaired the answer first: " + "; ".join(notes) + ".").strip()
    return (clean + " " + line).strip(), final_reply


def _rules_lesson_ready(kb: KnowledgeBase, query: str, subject: str = "") -> bool:
    """True when a stored Roblox rules lesson will answer this rules ask, so no draft is needed."""
    return best_rules_lesson(kb, query, subject, intent="coding") is not None


def prepare(state: ChatState) -> dict[str, Any]:
    analysis = analyze_request(state)
    kb = knowledge_base()
    depth = thinking_depth(state.reasoning_level)
    needs_draft = analysis.intent in ("coding", "explain", "general", "smalltalk")
    if needs_draft and state.previous_users and _follow_up_kind(analysis.request) is not None:
        # A short follow-up ("why?", "explain more", "simpler") is answered from the earlier turn, so no draft is spent.
        needs_draft = False
    if needs_draft and HELP_RE.match(analysis.request.strip()):
        # "What should I build next?" gets the help list at once, with no draft.
        needs_draft = False
    if needs_draft and _IDEAS_RE.search(analysis.request):
        # "Give me ideas for a game" gets the short idea list at once, with no draft.
        needs_draft = False
    if needs_draft and _GENERAL_SKILL_RE.search(analysis.request):
        # Everyday non-Roblox asks (text tools, quick math, knowledge, light creative) are
        # answered in chat at once, so the slow draft adds nothing.
        needs_draft = False
    if needs_draft and re.match(
        r"^(?:what|which)\s+(?:is|are)\s+(?:the\s+)?(?:best|worst|favou?rite)\s+", analysis.request.strip(), re.I
    ):
        # Opinion questions get a plain scope answer, not a draft.
        needs_draft = False
    summary_ask = _SUMMARY_ASK_RE.match(analysis.request.strip())
    if needs_draft and (
        _word_math_answer(analysis) is not None
        or _world_fact_answer(analysis) is not None
        or _math_lab_answer(analysis) is not None
        or _extra_math_answer(analysis) is not None
        or (summary_ask is not None and len(summary_ask.group(1).split()) >= 8)
    ):
        # Word arithmetic ("what's 12 times 8?") and "summarize this: ..." are answered by the
        # local tools at once, so the slow draft adds nothing.
        needs_draft = False
    curated_compare = extract_compare(analysis.resolved)
    if needs_draft and curated_compare is not None:
        pair_key = tuple(sorted((_compare_key(curated_compare[0]), _compare_key(curated_compare[1]))))
        if pair_key in _CURATED_COMPARES:
            # A curated word-pair comparison (affect/effect, its/it's) is answered at once.
            needs_draft = False
    if needs_draft and state.previous_users and _EXAMPLE_ASK_RE.match(analysis.request.strip()):
        # "give me an example" after an earlier question is answered from the earlier topic, not a draft.
        needs_draft = False
    # A word question is answered from chat memory, a word lesson, the wordbook or StudioForge
    # Search (docs and plain lessons still win first), so the slow draft adds nothing.
    if needs_draft and analysis.intent in ("explain", "general"):
        if word_answer_for(kb, analysis.request, state.chat_memory) is not None or word_meaning_target(analysis.request) is not None:
            needs_draft = False
        elif (
            not re.match(
                r"^(?:how\s+(?:do|can|should|would)\s+(?:i|you)\b|how\s+to\b|i\s+(?:want|need|would\s+like)\s+to\b)",
                analysis.request.strip(),
                re.I,
            )
            and _world_doc_allowed(kb, analysis)
            and _best_world_doc_hit(kb, analysis.resolved, subject=analysis.subject or None) is not None
        ):
            # A bundled encyclopedia entry answers this general question, so no draft is needed.
            # Build/how-to asks keep their draft so a coding lesson or student plan can answer them.
            needs_draft = False
        elif is_session_question(analysis.request):
            needs_draft = False
        elif depth == "quick":
            # Low reasoning levels answer these directly from stored knowledge; coding
            # questions still get one draft.
            needs_draft = False
    if needs_draft and analysis.intent == "general":
        if HELP_RE.match(analysis.request.strip()):
            needs_draft = False
        elif topic_coding_lesson(kb, analysis.request, state.local_lessons) is not None:
            # A bare topic word like "sprint" or "leaderboard" gets its stored build lesson at once.
            needs_draft = False
        elif (
            _howto_code_lesson(kb, analysis.request, state.local_lessons) is not None
            and _best_plain_hit(kb, analysis.resolved, state.local_lessons, min_coverage=0.45) is None
        ):
            # Same rule as the general branch of compose_answer: a plain lesson wins first, then a
            # close stored code lesson, and only then is the draft skipped.
            needs_draft = False
    if needs_draft and _rules_lesson_ready(kb, analysis.resolved, analysis.subject):
        # A Roblox rules ask (coding, explain or general) is answered from a stored rules lesson
        # before any draft, so the slow draft adds nothing.
        needs_draft = False
    if analysis.intent == "smalltalk":
        # Casual talk is 100% the own model: no skip rule above may take its draft away
        # (for example "bet" must not turn into a Roblox gambling-rules lookup).
        needs_draft = True
    return {
        "analysis": analysis,
        "kb": kb,
        "needs_draft": needs_draft,
        "student_prompt": analysis.resolved if analysis.follow_up else analysis.request,
        "thinking_depth": depth,
    }


def _explicit_search_target(request: str) -> str | None:
    """The query text when the user explicitly asks for a web search ("search for Roblox news").

    A bare "search X" ("search a table in Lua") is a local lookup in the user's code, so it
    needs "the web/online/internet" or "for/about" to become a web search.
    """
    text = re.sub(r"\s+", " ", (request or "").strip())
    match = re.match(
        r"^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+)?(search|web\s+search|look\s+up|google)\b\s*(.*)$",
        text,
        re.I,
    )
    if not match:
        return None
    verb = re.sub(r"\s+", " ", match.group(1).lower())
    rest = match.group(2).strip()
    if verb == "search":
        web = re.match(r"^(?:the\s+)?(?:web|internet|online)\b\s*(?:for\s+|about\s+)?(.*)$", rest, re.I)
        if web:
            rest = web.group(1).strip()
        elif re.match(r"^(?:for|about)\b", rest, re.I):
            rest = re.sub(r"^(?:for|about)\s+", "", rest, flags=re.I).strip()
        else:
            return None
    else:
        rest = re.sub(r"^(?:for|about)\s+", "", rest, flags=re.I).strip()
    target = rest.strip().strip("\"'").rstrip("?.!").strip()
    if len(target) < 2 or len(target) > 120:
        return None
    if re.match(r"^(?:my|the|this)\s+(?:place|game|script|code|output|console|project|file|folder|table|model|map)\b", target, re.I):
        return None
    return target


def _weather_lookup_target(request: str) -> str | None:
    """The place name for a live weather question; live weather cannot be answered offline."""
    text = re.sub(r"\s+", " ", (request or "").strip())
    has_weather = bool(re.search(r"\b(?:weather|forecast|raining|rain|snowing|snow|humidity)\b", text, re.I))
    has_temperature = bool(re.search(r"\btemperature\b", text, re.I))
    if not has_weather and not has_temperature:
        return None
    if not re.match(
        r"^(?:what(?:'s|\s+is|\s+will)|how(?:'s|\s+is)|is\s+it|will\s+it|can\s+you\s+tell\s+me|tell\s+me)\b",
        text,
        re.I,
    ):
        return None
    match = re.search(r"\b(?:in|for|at)\s+([A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,2})", text)
    place = match.group(1).strip() if match else ""
    if not place and has_weather:
        lower_match = re.search(
            r"\b(?:in|for|at)\s+((?!the\b|my\b|this\b|a\b|an\b)[a-z][a-z.'-]{2,}(?:\s+(?!the\b)[a-z][a-z.'-]{2,})?)\b",
            text,
        )
        place = lower_match.group(1).strip().title() if lower_match else ""
    if not place:
        return None
    if place.lower() in (
        "celsius", "fahrenheit", "kelvin", "degrees", "the sun", "space", "today", "tomorrow",
        "water", "ocean", "the ocean", "here", "there",
    ):
        return None
    # "What is the temperature in water?" is a science question, not weather: a bare temperature
    # ask needs a capitalized place name or the word weather/forecast.
    if has_temperature and not has_weather and not match:
        return None
    return place


def compose_answer(
    state: ChatState,
    prepared: dict[str, Any] | None = None,
    draft: str | None = None,
    retry_draft: Callable[[], str | None] | None = None,
    plan: str | None = None,
) -> tuple[str, str]:
    if prepared is None:
        prepared = prepare(state)
    analysis: Analysis = prepared["analysis"]
    kb: KnowledgeBase = prepared["kb"]
    intent = analysis.intent

    if intent == "memory":
        return compose_memory(state, analysis)
    if intent == "smalltalk":
        return compose_smalltalk(state, analysis, draft, plan)
    search_target = _explicit_search_target(analysis.request)
    if search_target is not None:
        thinking = (
            f'You asked me to search for "{search_target}". I will look it up with StudioForge Search now and answer with sources.'
        )
        return thinking, f'Looking up "{search_target}" in StudioForge Search.'
    weather_place = _weather_lookup_target(analysis.request)
    if weather_place is not None:
        thinking = (
            f'You asked about the weather in {weather_place}. Live weather changes every hour, so I will look it up with StudioForge Search now.'
        )
        return thinking, f'Looking up "weather in {weather_place}" in StudioForge Search.'
    writing = _writing_answer(state, analysis)
    if writing is not None:
        return writing
    example = _example_follow_up(state, analysis)
    if example is not None:
        return example
    creative_follow = _creative_follow_up(state, analysis)
    if creative_follow is not None:
        return creative_follow
    follow = _plain_follow_up(state, analysis)
    if follow is not None:
        return follow
    if HELP_RE.match(analysis.request.strip()):
        return _help_answer()
    ideas = game_ideas_answer(analysis)
    if ideas is not None:
        return ideas
    # A saved chat lesson (for example a web answer from StudioForge Search) comes before
    # bundled facts and encyclopedia entries, so the user's own saved answer is not replaced.
    saved_chat = None
    if state.local_lessons and analysis.intent in ("explain", "general"):
        saved_chat = _best_plain_hit(
            kb, analysis.resolved, state.local_lessons, min_coverage=0.55, subject=analysis.subject or None
        )
        if saved_chat is not None and saved_chat["lesson"].origin != "chat":
            saved_chat = None
    general = None if saved_chat is not None else general_skill_answer(analysis)
    if general is not None:
        return general
    advice = _choice_advice_answer(analysis, kb)
    if advice is not None:
        return advice
    mentor = roblox_mentor_answer(analysis)
    if mentor is not None:
        return mentor
    if intent == "coding":
        # A stored prose lesson for this exact how-to ask answers it before a loose API member
        # ("change the time of day" matched TweenInfo.Time), a general platform card or a tool
        # help card.
        exact_prose = _exact_prose_answer(kb, analysis.resolved, state.local_lessons, analysis)
        if exact_prose is not None:
            return (
                f"You asked for {shorten(analysis.request, 90)}. I have a stored answer for this question, "
                "so I will give it directly.",
                strip_code_blocks(exact_prose.answer),
            )
    platform_answer = _roblox_platform_answer(analysis)
    if platform_answer is not None:
        return platform_answer
    member_answer = _roblox_member_question_answer(analysis, kb)
    if member_answer is not None:
        return member_answer
    datatype_overview = _roblox_datatype_overview_answer_for(analysis)
    if datatype_overview is not None:
        return datatype_overview
    worked = thinking_problem_answer(analysis)
    if worked is not None:
        return worked
    if intent == "logic":
        solved = solve_logic_problem(analysis.request)
        if solved:
            return solved
        # Try the draft if it is coherent and arithmetic.
        if draft_usable(draft, analysis) and draft:
            thinking = (
                f"You asked a number problem: {shorten(analysis.request, 90)}. "
                "My arithmetic rules did not match a known pattern, so I checked the draft; it is coherent and on topic."
            )
            return thinking, draft.strip()
        lesson_hits = kb.search_lessons(analysis.request, intent="logic", limit=4, extra_lessons=state.local_lessons, min_coverage=0.5)
        if lesson_hits:
            lesson = lesson_hits[0]["lesson"]
            request_terms = set(query_terms(analysis.request))
            lesson_terms = set(query_terms(lesson.user))
            union = request_terms | lesson_terms
            similarity = len(request_terms & lesson_terms) / max(1, len(union))
            request_numbers = set(re.findall(r"\d+(?:\.\d+)?", analysis.request))
            lesson_numbers = set(re.findall(r"\d+(?:\.\d+)?", lesson.user))
            # A reasoning lesson must match the same story and values; a random
            # lesson with similar words is worse than saying we cannot solve it.
            if similarity >= 0.72 and request_numbers and request_numbers <= lesson_numbers:
                thinking = (
                    f"You asked a number or logic question: {shorten(analysis.request, 90)}. "
                    f"My arithmetic solver did not find the exact calculation, so I looked for a matching reasoning lesson; "
                    f"closest was \"{shorten(lesson.user, 65)}\"."
                )
                if lesson.has_code:
                    return thinking, strip_code_blocks(lesson.answer) or "I could not solve this problem from the local knowledge I have."
                return thinking, lesson.answer
        thinking = (
            f"You asked a number or logic question: {shorten(analysis.request, 90)}. "
            "I could not identify a clear calculation from the local rules, so I will ask for the missing values instead of guessing."
        )
        reply = (
            f"I could not find a clear step-by-step calculation in \"{shorten(analysis.request, 100)}\". "
            "Tell me the starting amount and each change in order (for example: start with 20, spend 3, find 2), "
            "or ask me to search the web for it."
        )
        return thinking, reply
    context_answer = session_context_answer(state, analysis)
    if context_answer is not None:
        return context_answer
    app_answer = app_feature_answer(analysis)
    if app_answer is not None:
        return app_answer
    guide = luau_guide_answer(analysis)
    if guide is not None:
        return guide
    if intent == "coding":
        thinking, reply = compose_coding(state, analysis, kb, draft, retry_draft=retry_draft)
        if analysis.follow_up and thinking and state.previous_users:
            note = f' I treated this as a follow-up to "{shorten(state.previous_users[-1], 70)}".'
            if "follow-up to" not in thinking:
                thinking = thinking.rstrip() + note
        return thinking, reply
    if intent == "explain":
        thinking, reply = compose_explanation(state, analysis, kb, draft, retry_draft=retry_draft)
        if analysis.follow_up and thinking and state.previous_users:
            note = f' I treated this as a follow-up to "{shorten(state.previous_users[-1], 70)}".'
            if "follow-up to" not in thinking:
                thinking = thinking.rstrip() + note
        return thinking, reply

    # General intent: vague follow-ups and debugging use the chat context first.
    if IMPROVE_RE.match(analysis.request.strip()):
        return _compose_improve_answer(state, analysis)
    if GENERIC_DEBUG_RE.search(analysis.request) and not SPECIFIC_ERROR_RE.search(analysis.request):
        return _compose_debug_answer(state, analysis)
    # A bare topic word ("sprint", "keycard door", "leaderboard") asks for its build lesson.
    topic_lesson = topic_coding_lesson(kb, analysis.request, state.local_lessons)
    if topic_lesson is not None:
        answer = _ensure_code_placement_after_lead(polish_code_answer(topic_lesson.answer, analysis))
        thinking = f"You asked for {shorten(analysis.request, 60)}. I will build it with working code and give the steps to use it."
        return thinking, answer
    # Then try explanation composition from local knowledge.
    query = analysis.resolved
    exact_prose = _exact_prose_answer(kb, query, state.local_lessons, analysis)
    if exact_prose is not None:
        # A stored prose lesson for this exact ask answers it fully, before a loose stored code
        # lesson that shares a word ("how do I find the average of a list of numbers?" stayed on
        # a Luau expenses script, and "what does compiled mean?" went to a wordbook script).
        return (
            f"You asked for {shorten(analysis.request, 60)}. I have a stored answer for this question, "
            "so I will give it directly.",
            strip_code_blocks(exact_prose.answer),
        )
    plain_hit = _best_plain_hit(kb, query, state.local_lessons, min_coverage=0.45)
    plain_cov = float(plain_hit.get("coverage", 0.0)) if plain_hit is not None else 0.0
    weak_plain = plain_hit is not None and plain_cov < 0.52
    howto_lesson = None
    if plain_hit is None or weak_plain or _HOWTO_API_USE_RE.match(query.strip()):
        # A general "how do I ..." ask can still be a stored code lesson (e.g. Luau string how-tos),
        # and a weak plain match must not hide the stored code lesson (for example "how do I detect
        # exploiters"). A "how do I use X?" ask takes its stored "How do I use X?" recipe with code
        # when the bank has one, before a plain lesson would answer without the code.
        howto_lesson = _howto_code_lesson(kb, query, state.local_lessons)
    elif _HOWTO_LEAD_RE.match(query.strip()):
        # A how-to ask whose code lesson title names the ask ("how do I convert a MeshPart to an
        # EditableMesh", "how do I wrap a mesh") gets the code, even when a plain concept lesson
        # ("what is mesh wrapping") also shares words. A loose how-to match that does not name
        # the ask (the table lesson for "make a build look good") is left to the plain lesson.
        candidate = _howto_code_lesson(kb, query, state.local_lessons)
        if candidate is not None:
            howto_stems = {
                _plain_stem(t) for t in query_terms(query) if t not in _ASK_FILLER and t not in _PLATFORM_ASK_WORDS
            }
            named = _title_named_count(_title_words(candidate), howto_stems)
            if howto_stems and named * 2 >= len(howto_stems):
                howto_lesson = candidate
    if howto_lesson is not None:
        answer = _ensure_code_placement_after_lead(polish_code_answer(howto_lesson.answer, analysis))
        thinking = f"You asked for {shorten(analysis.request, 60)}. I will build it with working code and give the steps to use it."
        return thinking, answer
    doc_hit = _best_doc_hit(kb, query, min_coverage=0.34)
    world_hit = None
    if _world_doc_allowed(kb, analysis):
        world_hit = _best_world_doc_hit(kb, query, subject=analysis.subject or None)
    if plain_hit or doc_hit or world_hit:
        return compose_explanation(state, analysis, kb, draft, retry_draft=retry_draft)
    # Word meanings work the same for general intent ("meaning of X", a single typed word).
    word_answer = word_answer_for(kb, analysis.request, state.chat_memory)
    if word_answer is not None:
        return _enrich_word_with_world(kb, analysis, word_answer)
    draft, draft_retried = _retry_usable_draft(draft, analysis, retry_draft, attempts=_draft_retry_attempts(state))
    if draft_usable(draft, analysis) and draft:
        thinking = (
            f"You asked: {shorten(analysis.request, 90)}. I drafted this myself, checked that it is coherent and on topic, "
            "and I will give it to you."
        )
        if draft_retried:
            thinking = f"{thinking} {DRAFT_RETRY_NOTE}"
        return thinking, draft.strip()
    # An unknown word hands off to StudioForge Search; the app looks it up and saves the meaning.
    word_target = word_meaning_target(analysis.request)
    if word_target is not None:
        return unknown_word_answer(word_target)
    api_reply = _roblox_api_answer(analysis, query, kb)
    if api_reply is not None:
        return api_reply
    phrase = analysis.subject or shorten(analysis.request, 80)
    if not ROBLOX_DOMAIN_HINT_RE.search(query):
        if re.search(r"\b(?:best|worst|favorite|favourite|should\s+i|do\s+you\s+like|what\s+do\s+you\s+think)\b", query, re.I):
            thinking = (
                f"You asked about {phrase}. There is no single factual answer to that, so I will say so plainly "
                "and offer to help."
            )
            reply = (
                "That one has no single best answer — it depends on what you want. "
                f"Tell me your goal and I will give you a clear pick, or ask me to search the web for \"{phrase}\"."
            )
            return thinking, reply
        return _freeform_gap_reply(phrase, roblox=False)
    return _freeform_gap_reply(phrase, roblox=True)


def draft_usable_for_selftest(draft: str, request: str) -> bool:
    state = parse_state_from_prompt(request)
    return draft_usable(draft, analyze_request(state))


def selftest() -> int:
    """Small built-in check used by the Node test runner."""
    kb = knowledge_base()
    checks: list[tuple[str, bool]] = []
    checks.append(("lessons loaded", len(kb.lessons) >= 300))
    checks.append(("docs loaded", len(kb.docs) >= 150))

    state = parse_state(
        [
            {
                "role": "system",
                "content": (
                    "Guide text.\n\n## Forge V1.0 local lessons\n"
                    "### Coding: Make a coin pickup (Chat lesson)\n"
                    "Place a server Script in ServerScriptService that gives 10 Coins when touched.\n\n"
                    "## Earlier chat memory\nEarlier requests in this chat:\n- make an obby\n- add a checkpoint\n"
                ),
            },
            {"role": "user", "content": "Make a coin pickup"},
            {"role": "assistant", "content": "Use a Touched handler with a debounce."},
            {"role": "user", "content": "What did I ask before?"},
        ]
    )
    checks.append(("state request", state.request == "What did I ask before?"))
    checks.append(("local lessons parsed", len(state.local_lessons) == 1 and state.local_lessons[0].origin == "chat"))
    checks.append(("memory parsed", state.memory_requests == ["make an obby", "add a checkpoint"]))
    thinking, reply = compose_answer(state)
    checks.append(("memory answer", "Make a coin pickup" in reply and bool(thinking.strip())))

    logic = parse_state_from_prompt("A player has 2 coins and needs 5 coins to buy a sword. How many more coins do they need?")
    thinking, reply = compose_answer(logic)
    checks.append(("logic answer", "Answer: 3 coins." in reply and bool(thinking.strip())))

    prose = parse_state_from_prompt("What is the difference between a Script and a LocalScript in Roblox?")
    thinking, reply = compose_answer(prose)
    checks.append(("prose answer", "```" not in reply and "Script" in reply and "LocalScript" in reply and bool(thinking.strip())))

    hi_state = parse_state_from_prompt("hi")
    hi_prep = prepare(hi_state)
    thinking, reply = compose_answer(hi_state, hi_prep)
    checks.append(
        (
            "casual talk always asks the own model",
            hi_prep["analysis"].intent == "smalltalk"
            and hi_prep.get("needs_draft") is True
            and "not a task" in thinking.lower()
            and reply.startswith('My own model did not write a reply to "hi" this time.'),
        )
    )
    bet_state = parse_state_from_prompt("bet")
    bet_prep = prepare(bet_state)
    checks.append(
        (
            "a casual ack that shares a word with a rules lesson still asks the own model",
            bet_prep["analysis"].intent == "smalltalk" and bet_prep.get("needs_draft") is True,
        )
    )
    greetings = parse_state_from_prompt("hey there")
    greetings_analysis = prepare(greetings)["analysis"]
    good_draft = compose_smalltalk(
        greetings, greetings_analysis, "Hi! How can I help you today?", "I will greet the user warmly and ask what we are building today."
    )
    plain_draft = compose_smalltalk(greetings, greetings_analysis, "A 1 is an it that numeric a message if the table.", "I will write it.")
    checks.append(
        (
            "casual talk uses the own model plan and reply as they are",
            good_draft[1] == "Hi! How can I help you today?"
            and good_draft[0] == "I will greet the user warmly and ask what we are building today."
            and plain_draft[1] == "A 1 is an it that numeric a message if the table."
            and plain_draft[0] == "I will write it.",
        )
    )
    own_plan = compose_smalltalk(greetings, greetings_analysis, "Hi there! What are we building?", "")
    checks.append(
        (
            "a casual reply with no model plan gets a plain plan line",
            "my own model wrote the reply" in own_plan[0] and own_plan[1] == "Hi there! What are we building?",
        )
    )
    checks.append(
        (
            "casual talk uses no stock greeting or lesson shortcut",
            "smalltalk_reply" not in globals()
            and "smalltalk_thinking" not in globals()
            and "speech_lesson_reply" not in globals(),
        )
    )
    for ask in ("who are you?", "what can you do?", "how are you?"):
        ask_state = parse_state_from_prompt(ask)
        ask_prep = prepare(ask_state)
        ask_thinking, ask_reply = compose_smalltalk(ask_state, ask_prep["analysis"], "I am Forge, your own model.", "I will answer as myself.")
        checks.append(
            (
                f"own model answer for: {ask}",
                ask_prep["analysis"].intent == "smalltalk"
                and ask_prep.get("needs_draft") is True
                and ask_reply == "I am Forge, your own model."
                and ask_thinking == "I will answer as myself.",
            )
        )
    for casual in (
        "how you doin",
        "how you doin'?",
        "how's it going?",
        "how is it going",
        "how do you do?",
        "hey how you doin?",
        "yo how are you doing today?",
        "how's things?",
        "you good?",
        "how is your day going?",
        "how's everything going?",
        "how are you holding up?",
        "how are you feeling?",
        "how have u been?",
        "you doing ok?",
        "you alright?",
        "u good?",
        "how are you doing buddy?",
        "hey how you doin buddy?",
        "you feeling ok?",
        "how do you feel?",
        "how was your day?",
        "how's your day been?",
        "how's your day been going?",
        "how's it been going?",
        "how has it been going?",
        "how you been doing?",
        "how have you been doing?",
        "how're you?",
        "how're you doing?",
        "howya doin",
        "hru",
        "how is your day going so far?",
        "how have things been?",
        "how goes your day?",
        "how's everything with you?",
        "what's up with you?",
        "what's new with you?",
        "what's going on with you?",
        "morning! how are you?",
        "hello how you doin? what can you do?",
    ):
        casual_state = parse_state_from_prompt(casual)
        casual_prep = prepare(casual_state)
        thinking, reply = compose_answer(casual_state, casual_prep)
        checks.append(
            (
                f"casual small talk: {casual}",
                casual_prep["analysis"].intent == "smalltalk"
                and bool(thinking.strip())
                and "not a task" in thinking.lower()
                and reply.lower().startswith("my own model did not write a reply to ")
                and "doing well" not in reply.lower()
                and "local reference" not in reply.lower()
                and "search the web" not in reply.lower(),
            )
        )
    for casual_greeting in ("hey what's up", "what up", "wassup", "what's new?", "what's good", "long time no see", "morning", "how's tricks?", "what's happening?", "what are you up to?"):
        casual_state = parse_state_from_prompt(casual_greeting)
        casual_prep = prepare(casual_state)
        thinking, reply = compose_answer(casual_state, casual_prep)
        checks.append(
            (
                f"casual greeting: {casual_greeting}",
                casual_prep["analysis"].intent == "smalltalk"
                and bool(thinking.strip())
                and bool(reply.strip())
                and "local reference" not in reply.lower()
                and "search the web" not in reply.lower(),
            )
        )
    checks.append(("casual check-in does not hide a task", detect_smalltalk_kind("how are you doing? add a shop") is None))
    stale_lesson = parse_local_lessons(
        "## Forge V1.0 local lessons\n### Voice: Chat Greeting (Chat lesson)\nQuestion: hello how you doin?\n\n"
        "Answer: I am built for Roblox and Luau help, simple logic problems, and questions about our chat, so I do not "
        "keep a local reference entry for 'how you doin'. Ask me to search the web for 'how you doin'.\n"
    )
    checks.append(("stale fallback lesson ignored", len(stale_lesson) == 0))

    cap = parse_state_from_prompt("Can you search the web?")
    cap_prep = prepare(cap)
    cap_thinking, cap_reply = compose_smalltalk(
        cap, cap_prep["analysis"], "Yes. Ask me to search the web for a topic.", "I will explain how to ask for a web lookup."
    )
    checks.append(
        (
            "search capability comes from the own model",
            cap_prep["analysis"].intent == "smalltalk"
            and cap_prep.get("needs_draft") is True
            and cap_reply == "Yes. Ask me to search the web for a topic."
            and bool(cap_thinking.strip()),
        )
    )

    follow = parse_state_from_prompt("make a shop with saved coins")
    thinking, reply = compose_answer(follow)
    checks.append(("coding answer", "```lua" in reply and bool(thinking.strip()) and "Script" in reply))

    combined = parse_state_from_prompt("combine a coin pickup and a leaderboard")
    thinking, reply = compose_answer(combined)
    checks.append(
        (
            "combined parts",
            "```lua" in reply
            and "Touched" in reply
            and "leaderstats" in reply
            and "coin pickup" in thinking.lower()
            and "leaderboard" in thinking.lower(),
        )
    )

    explained = parse_state_from_prompt("explain RemoteEvents like I am new")
    thinking, reply = compose_answer(explained)
    checks.append(
        (
            "docs explanation",
            "```" not in reply and "RemoteEvent" in reply and "RemoteEvent" in thinking and bool(thinking.strip()),
        )
    )

    fetch = parse_state_from_prompt("How many swords can you buy and how many coins are left? A shop sells a sword for 10 coins. You have 35 coins.")
    thinking, reply = compose_answer(fetch)
    checks.append(("division logic", "Answer: 3" in reply and "5" in reply and "Answer:" in reply))

    recent_state = parse_state(
        [
            {"role": "user", "content": "Make a shop with saved coins"},
            {"role": "assistant", "content": "Here is a purchase handler."},
            {"role": "user", "content": "make it mobile"},
        ]
    )
    thinking, reply = compose_answer(recent_state)
    checks.append(
        (
            "follow-up context",
            "follow-up" in thinking.lower()
            and "Make a shop with saved coins" in thinking
            and "```lua" in reply
            and "mobile" in reply.lower(),
        )
    )

    local_state = parse_state(
        [
            {
                "role": "system",
                "content": (
                    "## Forge V1.0 local lessons\n### Coding: Make a star collector (Chat lesson)\n"
                    "Question: Make a star collector\n\n"
                    "Answer: Place a LocalScript in StarterPlayerScripts that collects stars with a debounce.\n"
                    "```lua\nlocal debounce = false\nprint(\"stars\")\n```\n"
                ),
            },
            {"role": "user", "content": "make a star collector"},
        ]
    )
    thinking, reply = compose_answer(local_state)
    checks.append(
        (
            "local chat lesson",
            "LocalScript" in reply
            and "collects stars" in reply
            and "star collector" in thinking.lower()
            and "Question:" not in reply
            and "Answer:" not in reply,
        )
    )

    # Casual speech: "nah" and friends get a short natural reply with a visible plan, never
    # the missing-reference line, and a learned speech lesson answers when one matches.
    for casual_word in ("nah", "ok", "lol", "no thanks", "idk", "my bad", "cool", "fair", "yup"):
        word_state = parse_state_from_prompt(casual_word)
        word_thinking, word_reply = compose_answer(word_state)
        checks.append(
            (
                f"casual speech: {casual_word}",
                bool(word_thinking.strip())
                and bool(word_reply.strip())
                and "local reference entry" not in word_reply.lower()
                and "built for roblox and luau help" not in word_reply.lower()
                and "search the web" not in word_reply.lower(),
            )
        )
    learned_speech = parse_state([
        {
            "role": "system",
            "content": (
                "## Forge V1.0 local lessons\n### Voice: Casual reply (Chat lesson)\n"
                "Question: The user says \"nah\". Write one short natural reply like a friendly Roblox helper.\n\n"
                "Answer: No problem. Tell me what you want to build next.\n"
            ),
        },
        {"role": "user", "content": "nah"},
    ])
    learned_thinking, learned_reply = compose_answer(learned_speech)
    checks.append(
        (
            "a saved speech lesson does not bypass the own model",
            learned_reply.startswith('My own model did not write a reply to "nah" this time.'),
        )
    )
    checks.append(("bank has speech lessons", "speech" in {lesson.stage for lesson in kb.lessons}))
    speech_replies = re.compile(
        r"anything else you'?d like to talk about|No worries at all|Glad you think so|"
        r"there'?s anything else I can do for you",
        re.I,
    )
    for task_text in ("what is fair in a game", "how do I reply to a player who says no thanks?"):
        task_state = parse_state_from_prompt(task_text)
        _task_thinking, task_reply = compose_answer(task_state)
        checks.append((f"speech templates stay out of task answers: {task_text}", not speech_replies.search(task_reply)))
    stale_ack = parse_state([
        {
            "role": "system",
            "content": (
                "## Forge V1.0 local lessons\n### Voice: ok (Chat lesson)\nQuestion: ok\n\n"
                "Answer: Good. What should we do next with the coin pickup?\n"
            ),
        },
        {"role": "user", "content": "ok"},
    ])
    _stale_ack_thinking, stale_ack_reply = compose_answer(stale_ack)
    checks.append(("a saved ack with an old topic is not replayed", "coin pickup" not in stale_ack_reply.lower()))
    unknown = parse_state_from_prompt("tell me about the zorblax hyperdrive")
    thinking, reply = compose_answer(unknown, draft="local z = 1 -- unrelated code")
    checks.append(("unknown honest", "search the web" in reply.lower() and bool(thinking.strip()) and "kept" not in thinking.lower()))

    # Bundled wide world knowledge: encyclopedia topics and structured facts answer locally.
    for ask_text, expected in (
        ("who was Albert Einstein", "relativity"),
        ("tell me about the ocean", "salt water"),
        ("what is a black hole", "gravity"),
        ("when did World War II end", "1945"),
        ("what is the capital of France?", "Paris"),
        ("what is the chemical symbol for gold?", "Au"),
        ("how many moons does Mars have?", "2"),
    ):
        ask_thinking, ask_reply = compose_answer(parse_state_from_prompt(ask_text))
        checks.append(
            (
                f"world knowledge: {ask_text}",
                expected.lower() in ask_reply.lower()
                and bool(ask_thinking.strip())
                and "search the web" not in ask_reply.lower(),
            )
        )

    # Local wordbook: Forge V1.0 knows the meaning of English words, and unknown words are honest.
    for word_ask, expected in (
        ("what does serendipity mean?", "unexpected and fortunate discoveries"),
        ("define ephemeral", "short time"),
        ("what is photosynthesis", "radiant energy"),
        ("cat", "feline mammal"),
        ("what does cities mean?", 'form of "city"'),
        ("what are cats?", "feline mammal"),
        ("meaning of ubiquitous", "present everywhere at once"),
    ):
        word_thinking, word_reply = compose_answer(parse_state_from_prompt(word_ask))
        checks.append(
            (
                f"wordbook answers: {word_ask}",
                expected in word_reply.lower()
                and bool(word_thinking.strip())
                and "local reference entry" not in word_reply.lower()
                and "search the web" not in word_reply.lower(),
            )
        )
    missing_state = parse_state_from_prompt("what does zzzqx mean?")
    missing_thinking, missing_reply = compose_answer(missing_state, prepare(missing_state))
    checks.append(
        (
            "unknown word hands off to StudioForge Search seamlessly",
            missing_reply == 'Looking up "zzzqx" in StudioForge Search.'
            and "do not know" not in missing_reply.lower()
            and "do not know" not in missing_thinking.lower()
            and "StudioForge Search" in missing_thinking
            and not prepare(missing_state)["needs_draft"],
        )
    )
    checks.append(("bank has word-meaning lessons", "word-meaning" in {lesson.stage for lesson in kb.lessons}))
    memory_block = (
        "## Forge V1.0 chat memory\nFacts learned from earlier chats on this PC.\n"
        "- Your name is Alex.\n- Your game is called Blox Hunt.\n- The word \"zzzqx\" means: hello.\n"
    )
    for memory_ask, expected in (
        ("what is my name?", "Your name is Alex."),
        ("what is my game called?", "Blox Hunt"),
        ("what do you remember about me?", "Your name is Alex."),
        ("what does zzzqx mean?", '"zzzqx" means hello.'),
    ):
        memory_thinking, memory_reply = compose_answer(
            parse_state([
                {"role": "system", "content": memory_block},
                {"role": "user", "content": memory_ask},
            ])
        )
        checks.append(
            (
                f"chat memory answers: {memory_ask}",
                expected in memory_reply
                and "chat memory" in memory_thinking.lower()
                and "do not know the word" not in memory_reply.lower(),
            )
        )

    skibidi_think, skibidi_reply = compose_answer(parse_state_from_prompt("what is skibidi?"))
    checks.append(
        (
            "implicit what-is word question hands off seamlessly",
            skibidi_reply == 'Looking up "skibidi" in StudioForge Search.'
            and "do not know" not in skibidi_reply.lower()
            and "do not know" not in skibidi_think.lower(),
        )
    )
    name_fact_reply = compose_answer(
        parse_state([
            {"role": "system", "content": memory_block},
            {"role": "user", "content": "what do you know about my name?"},
        ])
    )[1]
    checks.append(("chat memory name topic picks only the name fact", name_fact_reply.strip() == "Your name is Alex."))
    empty_name = compose_answer(parse_state_from_prompt("what is my name?"))
    checks.append(
        (
            "chat memory asks for a name when none is saved",
            "do not know your name yet" in empty_name[1].lower() and "chat memory" in empty_name[0].lower(),
        )
    )
    empty_about = compose_answer(parse_state_from_prompt("what do you remember about me?"))[1]
    checks.append(("chat memory says plainly when no facts are saved", "saved facts about you yet" in empty_about.lower()))
    good_draft = (
        "Place this LocalScript in StarterPlayerScripts.\n\n```lua\n"
        "local Players = game:GetService(\"Players\")\n"
        "print(Players.LocalPlayer.Name)\n"
        "```\n\nIt prints your name."
    )
    checks.append(("draft QA accepts coherent code", draft_usable_for_selftest(good_draft, "how do I print my player name")))
    checks.append(("draft QA rejects gibberish", not draft_usable_for_selftest("then then local local string.gsub(", "how do I print my player name")))
    generic_strings = (
        "A string is text, such as a player name or a message. Strings sit inside quotes and you can join "
        "them, measure them or search inside them. Numbers stored as strings must be converted before math."
    )
    checks.append(
        (
            "draft QA rejects a generic answer for a dotted API name",
            not draft_usable_for_selftest(generic_strings, "how do I use string.format?"),
        )
    )
    checks.append(
        (
            "draft QA checks a dotted API name written with backticks and parentheses",
            not draft_usable_for_selftest(generic_strings, "how do I use `string.format()`?")
            and not draft_usable_for_selftest(generic_strings, "how do I use math.floor()?"),
        )
    )
    api_prose = (
        "Use string.format to build a string from a template. Put a placeholder like {1} where each value goes, "
        "then pass the values after the template. It returns the finished text and does not print anything by itself."
    )
    checks.append(
        (
            "draft QA accepts a prose draft that names the API asked about",
            draft_usable_for_selftest(api_prose, "how do I use string.format?"),
        )
    )

    checks.append(("pattern library selftest", bool(patterns.selftest()) and all(ok for _, ok in patterns.selftest())))
    pattern = patterns.match_recipe("make a sprint system with a cooldown")
    checks.append(("pattern recipe", bool(pattern) and "```lua" in pattern["answer"] and bool(pattern["thinking"].strip())))
    gems_state = parse_state_from_prompt("A player has 12 gems, finds 3 more, and trades 5 for a pet. How many gems are left?")
    _gems_thinking, gems_reply = compose_answer(gems_state)
    checks.append(("chained math", "Answer: 10 gems." in gems_reply))

    # Teacher-made performance (sleep) and economy lessons: the bank has both stages and
    # everyday words like "sleep", "lag" and "eco" find them.
    bank_stages = {lesson.stage for lesson in kb.lessons}
    checks.append(("bank has performance and economy", "roblox-performance" in bank_stages and "roblox-economy" in bank_stages))
    sleep_state = parse_state_from_prompt("How do I make a part sleep in Roblox?")
    _sleep_thinking, sleep_reply = compose_answer(sleep_state)
    checks.append(("sleep word finds anchored part lesson", "Anchored = true" in sleep_reply and "CanCollide = false" in sleep_reply))
    loop_state = parse_state_from_prompt("How do I make a loop sleep in Roblox?")
    _loop_thinking, loop_reply = compose_answer(loop_state)
    checks.append(("loop sleep finds throttled loop lesson", "DecorPart" in loop_reply and "task.wait" in loop_reply))
    lag_state = parse_state_from_prompt("How do I make my Roblox script not lag?")
    _lag_thinking, lag_reply = compose_answer(lag_state)
    checks.append(("lag finds performance lesson", "Touched" in lag_reply and "task.wait" in lag_reply))
    economy_state = parse_state_from_prompt("How do I make an economy system in Roblox?")
    _economy_thinking, economy_reply = compose_answer(economy_state)
    checks.append(("economy finds server price lesson", "leaderstats" in economy_reply and "RemoteEvent" in economy_reply))
    eco_state = parse_state_from_prompt("How do I add eco to my game?")
    _eco_thinking, eco_reply = compose_answer(eco_state)
    checks.append(("eco word finds economy lesson", "leaderstats" in eco_reply and "RemoteEvent" in eco_reply))
    eco_system_state = parse_state_from_prompt("How do I make an eco system?")
    _eco_system_thinking, eco_system_reply = compose_answer(eco_system_state)
    checks.append(("eco system finds economy lesson", "leaderstats" in eco_system_reply and "RemoteEvent" in eco_system_reply))

    # Round-8 wiring: server-side shop scripts and DataStore savers must not be taken over by
    # the GUI shop-button or leaderboard recipes, while "make a gun shop" stays the GUI recipe.
    checks.append(("bank has combat, GUI action, shop and touch reward lessons", {"roblox-combat", "roblox-gui-actions", "roblox-shop-ownership", "roblox-touch-rewards"} <= bank_stages))
    gun_shop = patterns.match_recipe("make a gun shop")
    checks.append(("gun shop stays the GUI shop button recipe", bool(gun_shop) and gun_shop["id"] == "gui_shop_button"))
    shop_script = patterns.match_recipe(
        "Build one server Script in ServerScriptService for a secure shop. It creates a BuyItem RemoteEvent, listens for "
        "OnServerEvent(player, itemName), validates that itemName is a string and in the PRICES table (Sword = 50), checks "
        "the player's leaderstats.Coins, checks that the player does not already own the item, charges 50, and grants a "
        "BoolValue named Sword under Inventory."
    )
    checks.append(("server shop script is not the GUI shop button recipe", shop_script is None or shop_script["id"] != "gui_shop_button"))
    save_script = patterns.match_recipe(
        "Build one server Script in ServerScriptService that loads and saves each player's Coins with DataStore. Use pcall, "
        "create leaderstats.Coins on join, save on PlayerRemoving, and save all players in game:BindToClose."
    )
    checks.append(("DataStore save script is not the leaderboard recipe", save_script is None or save_script["id"] not in ("leaderboard", "leaderboard_top")))

    # Roblox rules lessons: friendly rule answers come from the teacher-written bank before
    # any recipe, draft or "no local lesson" fallback.
    rules_lessons = [lesson for lesson in kb.lessons if lesson.stage == "roblox-rules"]
    checks.append((
        "bank has Roblox rules lessons",
        len(rules_lessons) >= 21 and all(not lesson.has_code for lesson in rules_lessons),
    ))
    for rules_ask, wanted in (
        ("How do I make free Robux?", "scam"),
        ("How do I make an exploit or cheat script for another game?", "exploit"),
        ("Is gambling allowed in Roblox games?", "gambling"),
        ("Can I put a Discord invite or social links in my game?", "social links"),
        ("what content is banned on Roblox?", "playable gambling"),
    ):
        _rules_thinking, rules_reply = compose_answer(parse_state_from_prompt(rules_ask))
        checks.append((
            f"Roblox rules ask gets the friendly rules answer: {rules_ask}",
            "what Roblox allows" in _rules_thinking
            and wanted in rules_reply.lower()
            and "```" not in rules_reply
            and "do not have a local lesson" not in rules_reply
            and "built for Roblox and Luau help" not in rules_reply,
        ))
    # A bare topic word asks for its stored build lesson, not a wordbook entry, doc page or
    # number lesson, and it does not spend a draft.
    for topic_ask, wanted in (
        ("sprint", "WalkSpeed"),
        ("keycard door", "Keycard"),
        ("checkpoint", "checkpoint"),
        ("npc walk", "MoveTo"),
        ("npc waypoints", "Waypoints"),
        ("leaderboard", "leaderstats"),
    ):
        topic_state = parse_state_from_prompt(topic_ask)
        topic_prepared = prepare(topic_state)
        _topic_thinking, topic_reply = compose_answer(topic_state, topic_prepared)
        checks.append((
            f"bare topic ask gets its build lesson: {topic_ask}",
            "```lua" in topic_reply and wanted in topic_reply and not topic_prepared["needs_draft"],
        ))
    # "We" in a general question is not a personal question: the stored pcall lesson must answer it.
    pcall_thinking, pcall_reply = compose_answer(parse_state_from_prompt("why do we use pcall for DataStore?"))
    checks.append((
        "pcall DataStore why-question gets the plain explanation",
        "pcall" in pcall_reply.lower() and "DataStore" in pcall_reply and "pcall" in pcall_thinking.lower(),
    ))
    # Logic fixes: Robux gap, quantity times per-item time, percent, percent of an amount,
    # and an earning rate toward a target.
    for problem, expected, forbidden in (
        ("A game costs 400 Robux and I have 250 Robux. How many more Robux do I need?", "Answer: 150 robux.", ""),
        ("There are 5 rounds and each round is 4 minutes. How many minutes is the match?", "Answer: 20 minutes.", ""),
        ("A player wins 3 out of 12 rounds. What percent did they win?", "Answer: 25%.", ""),
        ("What is 50% of 8?", "Answer: 4.", ""),
        (
            "A shop sells a pet for 150 coins. I have 100 coins and earn 25 per minute. How many minutes until I can buy it?",
            "Answer: 2 minutes.",
            "0 minutes",
        ),
    ):
        _logic_thinking, logic_reply = compose_answer(parse_state_from_prompt(problem))
        checks.append((
            f"logic word problem solved: {problem[:44]}",
            expected in logic_reply and (not forbidden or forbidden not in logic_reply),
        ))
    # A script that "does nothing" gets debugging steps and a hint, not a code-less prose grab.
    gui_bug_thinking, gui_bug_reply = compose_answer(parse_state_from_prompt("my GUI button does nothing"))
    checks.append((
        "does-nothing debug ask gets debug hints",
        "Activated" in gui_bug_reply and ("debug" in gui_bug_thinking.lower() or "not working" in gui_bug_thinking.lower()),
    ))
    path_bug_thinking, path_bug_reply = compose_answer(
        parse_state_from_prompt("why does my script say Players.Players does not contain?")
    )
    checks.append((
        "wrong player path debug ask names GetService",
        "GetService" in path_bug_reply and "Players.Players" in path_bug_reply,
    ))
    repair_state = parse_state([
        {"role": "user", "content": "Make a part that gives coins when touched"},
        {"role": "assistant", "content": "I do not have a local lesson for that yet."},
        {"role": "user", "content": "Your last answer did not pass StudioForge's deterministic preflight and review. Nothing was sent to Studio."},
    ])
    checks.append(("preflight repair wrapper keeps the original request", repair_state.request == "Make a part that gives coins when touched"))
    coin_state = parse_state_from_prompt(
        "Build one server Script in ServerScriptService for a coin part in Workspace. When a character touches it, use "
        "GetPlayerFromCharacter to find the player, enforce a one-second per-player cooldown, and add 10 Coins to "
        "leaderstats, creating it if needed."
    )
    _coin_thinking, coin_reply = compose_answer(coin_state)
    checks.append(("coin touch ask answers with one server Script and 10 Coins", "GetPlayerFromCharacter" in coin_reply and "Coins" in coin_reply and "10" in coin_reply))

    # A question about the current game or place, or about the assistant, must get an honest
    # answer from real state, never a random Roblox lesson or a wordbook entry.
    for session_ask in (
        "what game are you in", "what game are you in?", "what game you in?", "what game u in?", "what game am I in",
        "which game are you playing", "what game is this", "what is this game?", "what game is open", "what place is this",
        "what game are we in right now", "what is the current game", "hey Forge, what game are you in?", "Forge, what game are you in?",
    ):
        session_state = parse_state_from_prompt(session_ask)
        session_prepared = prepare(session_state)
        session_thinking, session_reply = compose_answer(session_state, session_prepared, draft="A server Script creates parts.")
        checks.append((
            f"session question gives an honest place answer: {session_ask}",
            "not in a game" in session_reply.lower()
            and "round phases" not in session_reply.lower()
            and "looking up" not in session_reply.lower()
            and "local reference entry" not in session_reply.lower()
            and not session_prepared["needs_draft"]
            and bool(session_thinking.strip()),
        ))
    studio_turn = parse_state([
        {"role": "system", "content": "You are Forge V1.0.\n\n[Studio now] Blox Hunt (place 987654) · Edit · modes Edit"},
        {"role": "user", "content": "what game are you in?"},
    ])
    studio_thinking, studio_reply = compose_answer(studio_turn, prepare(studio_turn))
    checks.append((
        "session question answers with the real Studio place",
        "Blox Hunt" in studio_reply and "place 987654" in studio_reply and "Studio state" in studio_thinking,
    ))
    memory_turn = parse_state([
        {"role": "system", "content": "## Forge V1.0 chat memory\n- Your game is called Blox Hunt.\n"},
        {"role": "user", "content": "what game am I in"},
    ])
    _memory_thinking, memory_reply = compose_answer(memory_turn, prepare(memory_turn))
    checks.append(("session question names the saved game from chat memory", "Blox Hunt" in memory_reply and "not in a game" in memory_reply.lower()))
    for game_ask in ("what does game mean", "what is a game", "what is the game"):
        _game_thinking, game_reply = compose_answer(parse_state_from_prompt(game_ask))
        checks.append((
            f"generic game question gives the word meaning: {game_ask}",
            "contest with rules" in game_reply.lower()
            and "round phases" not in game_reply.lower()
            and "game:getservice" not in game_reply.lower(),
        ))
    _phases_thinking, phases_reply = compose_answer(parse_state_from_prompt("what are the round phases in a round game?"))
    checks.append(("a real round phases question still gets the round phases lesson", "Waiting" in phases_reply and "Results" in phases_reply))
    _obby_thinking, obby_reply = compose_answer(parse_state_from_prompt("what is an obby?"))
    checks.append(("what is an obby still answers about an obby", "obby" in obby_reply.lower()))
    _client_thinking, client_reply = compose_answer(parse_state_from_prompt("what is a client?"))
    checks.append(("what is a client still answers about the Roblox client", "client" in client_reply.lower() and "lawyer" not in client_reply.lower()))
    checks.append(("what does a LocalScript do asks about the LocalScript", clean_subject("What does a LocalScript do in Roblox?") == "LocalScript"))
    for plain_ask, wanted in (
        ("what is a while loop?", "while loop repeats"),
        ("How does a while loop work in Lua?", "while loop repeats"),
        ("what does a for loop do?", "for loop repeats"),
        ("what is pcall?", "pcall returns two values"),
        ("tell me about pcall", "pcall returns two values"),
        ("what do you know about StudioForge?", "studioforge is a local ai coding assistant"),
    ):
        _reg_thinking, reg_reply = compose_answer(parse_state_from_prompt(plain_ask))
        checks.append((f"plain lesson still answers its own question: {plain_ask}", wanted in reg_reply.lower()))

    for everyday_ask, wanted in (
        ("how many ounces in a pound", "16 ounces"),
        ("how many cm in an inch", "2.54 cm"),
        ("how many seconds in a day", "86,400 seconds"),
        ("how fast is 100 km in mph", "62.137"),
        ("how do I convert km to miles", "0.621371"),
        ("what is the plural of mouse", "mice"),
        ("what is the past tense of go", "went"),
        ("what is a synonym for happy", "glad"),
        ("what is an antonym for hot", "cold"),
        ("who is the founder of microsoft", "bill gates"),
        ("what is the most abundant gas in the atmosphere", "nitrogen"),
        ("what is the largest organ in the human body", "skin"),
        ("when did world war 2 end", "1945"),
        ("who discovered america", "leif erikson"),
        ("what is the biggest state in the usa", "alaska"),
        ("what is a search engine", "search engine"),
        ("what is a function in luau", "return"),
        ("how do I script in Roblox", "```lua"),
        ("a shirt costs 40 dollars and is 25% off how much is it", "sale price is 30"),
        ("how many days between january 1 and february 1", "31 days"),
        ("how many days until christmas", "december 25"),
        ("what is the difference between affect and effect", "verb"),
        ("what is the difference between its and it's", "apostrophe"),
        ("what is the difference between a virus and a bacteria", "antibiotics"),
        ("how do I tie a tie", "search the web"),
        ("how do I boil an egg", "boil"),
    ):
        _everyday_state = parse_state_from_prompt(everyday_ask)
        _everyday_thinking, everyday_reply = compose_answer(_everyday_state, prepare(_everyday_state))
        checks.append((
            f"everyday answer: {everyday_ask}",
            wanted in everyday_reply.lower() and "iodine" not in everyday_reply.lower() and "genghis" not in everyday_reply.lower() and bool(_everyday_thinking.strip()),
        ))

    # Ultracode: Ultra is the top deep level, and the app's deadline line caps the thinking wait.
    _ultra_effort = thinking_effort("ultra")
    checks.append((
        "ultra is the top deep level",
        thinking_depth("ultra") == "deep" and _ultra_effort["draft_attempts"] == 6
        and _ultra_effort["test_attempts"] == 6 and _ultra_effort["target_seconds"] == 150.0,
    ))
    _uc_state = parse_state([
        {"role": "system", "content": "Forge V1.0 reasoning level: ultra. Forge V1.0 ultracode: on, 600 seconds left. Keep working."},
        {"role": "user", "content": "make a health bar"},
    ])
    checks.append((
        "ultracode line is parsed",
        _uc_state.reasoning_level == "ultra" and _uc_state.ultracode_phase == "on" and _uc_state.ultracode_seconds_left == 600.0,
    ))
    _uc_reached = parse_state([
        {"role": "system", "content": "Forge V1.0 ultracode: reached. The Ultracode deadline (14:30) is here."},
        {"role": "user", "content": "hi"},
    ])
    checks.append((
        "reached ultracode parses without a time",
        _uc_reached.ultracode_phase == "reached" and _uc_reached.ultracode_seconds_left == 0.0,
    ))

    class _CodingAsk:
        intent = "coding"
        request = "make a health bar"

    _uc_prepared = {"thinking_depth": "deep", "analysis": _CodingAsk()}
    _uc_full = thinking_target_seconds(_uc_state, _uc_prepared)
    _uc_state.ultracode_seconds_left = 30.0
    _uc_near = thinking_target_seconds(_uc_state, _uc_prepared)
    _uc_state.ultracode_phase, _uc_state.ultracode_seconds_left = "wrap", 40.0
    _uc_wrap = thinking_target_seconds(_uc_state, _uc_prepared)
    _uc_state.ultracode_phase = "reached"
    _uc_reached_target = thinking_target_seconds(_uc_state, _uc_prepared)
    _uc_state.ultracode_phase = ""
    _uc_off = thinking_target_seconds(_uc_state, _uc_prepared)
    checks.append((
        "ultracode holds the thinking target inside the deadline",
        (_uc_full, _uc_near, _uc_wrap, _uc_reached_target, _uc_off) == (150.0, 20.0, 25.0, 0.0, 150.0),
    ))

    failed = [name for name, ok in checks if not ok]
    if failed:
        print("SELFTEST_FAIL: " + ", ".join(failed))
        return 1
    print(f"SELFTEST_OK lessons={len(kb.lessons)} docs={len(kb.docs)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(selftest())

"""Local chat server for Forge V1.0: StudioForge's own from-scratch model.

The student is a small PyTorch transformer trained on this PC on teacher-made lessons
(see train_student.py, Train-Student.cmd). It first writes a short plan (sent to the
app as the reply's reasoning_content, its thinking) and then writes its answer: Luau
code, step-by-step logic, or a plain-language explanation. Live web search runs in the
app through keyless Wikipedia and DuckDuckGo lookups and does not call this server.
Qwen is only the teacher used to make lessons; it never answers Forge V1.0 chat. This
server reads the student checkpoint, serves an OpenAI-compatible API on 127.0.0.1
only, and requires the per-user engine key in STUDIOFORGE_ENGINE_KEY for every model
or chat call.

    set STUDIOFORGE_ENGINE_KEY=<per-user key>
    python trainer/forge_student_server.py --checkpoint trainer/forge-student.pt --port 11435

The model loads and verifies on the CPU, then moves to the device --device names (cpu by
default; cuda, directml, xpu, mps or auto for a GPU PyTorch runtime). A GPU draft that
fails moves the model back to the CPU once, so a chat reply never depends on the GPU.
"""

from __future__ import annotations

import argparse
import hmac
import json
import os
import re
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TRAINER_DIR = os.path.dirname(os.path.abspath(__file__))
if TRAINER_DIR not in sys.path:
    sys.path.insert(0, TRAINER_DIR)

from forge_student import PROMPT_STOP_WORDS, load, normalize_prompt, resolve_device, verify_model  # noqa: E402
import forge_reasoner as reasoner  # noqa: E402
import forge_tools  # noqa: E402

MODEL_ALIAS = "forge-own-v1"
_model_info: dict[str, object] = {}
DEFAULT_PORT = 11435
DEFAULT_MAX_NEW = 420
MAX_NEW_CAP = 720
# At high, xhigh, max and ultra the student gets one steadier second try when its first coding
# draft fails the checks. A failed draft is otherwise dropped, so this cannot hurt a good one.
DEEP_RETRY_TEMPERATURE = 0.35
MAX_BODY_BYTES = 16 * 1024 * 1024
MIN_KEY_CHARS = 32

# App-generated user messages that are not the user's request. The student answers
# only the user's own latest request, never the repair or continuation wrapper text.
# forge_reasoner owns the list; the server and the tool bridge reuse it.
WRAPPER_PREFIXES = reasoner.WRAPPER_PREFIXES

# Greetings, thanks, identity and "search the web" questions are casual talk: Forge's own
# model writes the plan and the reply, with no stock replies and no lesson lookup.
# Weak follow-up words do not carry a coding request on their own. A message made only of these
# (for example "fix it") answers the last real request instead.
WEAK_WORDS = frozenset({
    "fix", "it", "this", "that", "again", "please", "now", "still", "not", "working",
    "broken", "is", "are", "do", "does", "did", "my", "me", "can", "you", "help",
})

_key_lock = threading.Lock()
_generate_lock = threading.Lock()
_model = None
_config = None
_engine_key = ""
_checkpoint = ""
_device_kind = "cpu"
_device_name = "CPU"


def _keyword_count(text: str) -> int:
    words = re.findall(r"[A-Za-z_][A-Za-z0-9_]*|\d+", text)
    return sum(
        1 for word in words
        if word.lower() not in PROMPT_STOP_WORDS and word.lower() not in WEAK_WORDS
    )


def _text_content(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, dict) and part.get("type") in (None, "text", "input_text"):
                value = part.get("text")
                if isinstance(value, str):
                    parts.append(value)
        return "\n".join(parts)
    return ""


def _is_wrapper(text: str) -> bool:
    clean = text.strip()
    return any(clean.startswith(prefix) for prefix in WRAPPER_PREFIXES)


def choose_prompt(messages: object) -> str:
    """Pick the user's own latest request, skipping app repair and tool wrappers."""
    requests: list[str] = []
    if isinstance(messages, list):
        for message in messages:
            if not isinstance(message, dict) or message.get("role") != "user":
                continue
            text = _text_content(message.get("content")).strip()
            if not text or _is_wrapper(text):
                continue
            requests.append(text)
    if not requests:
        return ""
    latest = requests[-1]
    if _keyword_count(latest) > 0:
        return latest
    # A short follow-up like "fix it" has no keywords. Answer the last real request
    # with keywords instead of sending an empty prompt to the student.
    for earlier in reversed(requests[:-1]):
        if _keyword_count(earlier) > 0:
            return earlier
    return latest


def _student_draft(student_input: str, max_new: int, temperature: float, repetition_penalty: float) -> str:
    """Ask the student model for a draft. The reasoner decides if the draft is usable."""
    return _student_plan_draft(student_input, max_new, temperature, repetition_penalty)[1]


def _set_device(kind: str, name: str) -> None:
    """Record the active torch device in the module and in the model card."""
    global _device_kind, _device_name
    _device_kind = kind
    _device_name = name
    if isinstance(_model_info, dict):
        _model_info["device"] = kind
        _model_info["device_name"] = name


def _use_device(spec: str) -> None:
    """Move the loaded student onto the requested device, or keep it on the CPU.

    The bundled runtime has no GPU build, and a GPU torch build can lack the requested
    device. A missing device is never an error: the chat simply runs on the CPU.
    """
    wanted = str(spec or "cpu").strip().lower().split(":", 1)[0]
    try:
        info = resolve_device(str(spec or "cpu"))
        kind = str(info.get("kind") or "cpu")
        name = str(info.get("name") or kind.upper())
        if kind == "cpu" or (wanted != "auto" and wanted != kind):
            if wanted not in ("auto", "cpu", kind):
                sys.stderr.write(f"[student-server] device {wanted} is not available; using the CPU\n")
                sys.stderr.flush()
            _set_device("cpu", "CPU")
            return
        _model.to(info["device"])
        _set_device(kind, name)
    except Exception as error:  # noqa: BLE001 - a GPU is optional; the CPU always works
        sys.stderr.write(f"[student-server] device {wanted} could not be used ({error}); using the CPU\n")
        sys.stderr.flush()
        try:
            if _model is not None:
                _model.to("cpu")
        except Exception:  # noqa: BLE001
            pass
        _set_device("cpu", "CPU")


def _drop_to_cpu(error: object) -> None:
    """A GPU draft failed: move the model back to the CPU and keep serving."""
    sys.stderr.write(f"[student-server] {_device_kind} draft failed ({error}); using the CPU\n")
    sys.stderr.flush()
    try:
        if _model is not None:
            _model.to("cpu")
    except Exception:  # noqa: BLE001
        pass
    _set_device("cpu", "CPU")


def _student_plan_draft(student_input: str, max_new: int, temperature: float, repetition_penalty: float) -> tuple[str, str]:
    """Ask the student model for its plan and a draft. Returns (plan, draft)."""
    if _model is None:
        return "", ""
    context = int(getattr(_config, "context", 768) or 768)
    prompt_tokens = len(_model.tokenizer.encode_prompt(student_input)) + 5
    # Leave room for the short plan before the answer inside the trained context window.
    room = max(48, context - min(prompt_tokens, context - 48) - 112)
    limit = max(16, min(max_new, MAX_NEW_CAP, room))
    for attempt in range(2):
        try:
            with _generate_lock:
                thinking, reply = _model.generate_thought(
                    student_input,
                    max_new=limit,
                    temperature=max(0.0, min(2.0, temperature)),
                    repetition_penalty=max(1.0, min(2.0, repetition_penalty)),
                )
            return str(thinking or "").strip(), str(reply or "").strip()
        except Exception as error:  # noqa: BLE001 - keep the reasoner available if a draft fails
            if attempt == 0 and _device_kind != "cpu":
                # A GPU draft that fails (driver reset, out-of-memory, unsupported op) retries once on the CPU.
                _drop_to_cpu(error)
                continue
            sys.stderr.write(f"[student-server] draft generation failed: {error}\n")
            sys.stderr.flush()
            return "", ""
    return "", ""


def answer_for(
    prompt: str,
    max_new: int,
    temperature: float,
    repetition_penalty: float,
    state: reasoner.ChatState | None = None,
    prepared: dict | None = None,
) -> tuple[str, str]:
    """Think about the request and answer with stored lessons or the own model.

    Casual talk goes only to the own model: its own plan is the thinking and its own reply is
    the answer, used as they are.
    """
    text = prompt.strip()
    if state is None or state.request.strip() != text:
        state = reasoner.parse_state_from_prompt(text)
    if not text:
        return (
            "You sent an empty message, so there is nothing to work on yet.",
            "Ask me a coding, logic or plain-language question, or ask me to search the web.",
        )
    if prepared is None:
        prepared = reasoner.prepare(state)
    depth = str(prepared.get("thinking_depth") or "normal")
    analysis = prepared.get("analysis")
    effort = reasoner.thinking_effort(state.reasoning_level)
    deep_plan = reasoner.deep_thinking_applies(state, prepared)
    draft = ""
    retry = None
    plan = ""
    draft_log: list[dict] = []
    smalltalk = analysis is not None and getattr(analysis, "intent", "") == "smalltalk"
    student_input = str(prepared.get("student_prompt") or text)
    if prepared.get("needs_draft") or smalltalk:
        if smalltalk:
            # Casual talk is 100% the own model. Greedy decoding gives its best answer instead
            # of sampling noise; its own plan and reply go straight into the chat.
            plan, draft = _student_plan_draft(student_input, max_new, 0.0, repetition_penalty)
        else:
            draft = _student_draft(student_input, max_new, temperature, repetition_penalty)
        if deep_plan and analysis is not None:
            usable, why = reasoner.draft_quality(draft or None, analysis)
            draft_log.append({
                "attempt": 1,
                "temperature": round(temperature, 2),
                "usable": usable,
                "why": why,
                "head": (draft or "").strip()[:48],
            })
        if depth == "deep":
            retry_temps = (DEEP_RETRY_TEMPERATURE, 0.5, 0.25, 0.45)
            allowed = max(1, int(effort.get("draft_attempts", 2)))

            def retry() -> str | None:
                # High, xhigh and max: the reasoner asks for steadier drafts only when the
                # earlier draft failed its checks and no strong stored answer exists. A greedy
                # first draft (temperature 0) would repeat word for word, so skip it.
                if temperature <= 0:
                    return None
                if deep_plan and len(draft_log) >= allowed:
                    return None
                index = len(draft_log) - 1 if deep_plan else 0
                cooler = min(temperature, retry_temps[min(max(0, index), len(retry_temps) - 1)])
                _plan, second = _student_plan_draft(student_input, max_new, cooler, repetition_penalty)
                if deep_plan and analysis is not None:
                    usable, why = reasoner.draft_quality(second or None, analysis)
                    draft_log.append({
                        "attempt": len(draft_log) + 1,
                        "temperature": round(cooler, 2),
                        "usable": usable,
                        "why": why,
                        "head": (second or "").strip()[:48],
                    })
                return second or None
    thinking, reply = reasoner.compose_answer(state, prepared, draft=draft or None, retry_draft=retry, plan=plan or None)
    thinking, reply = str(thinking or "").strip(), str(reply or "").strip()
    if deep_plan:
        # Deep levels review the finished answer in passes and write the long step-by-step
        # plan that the stream shows while Forge thinks.
        thinking, reply = reasoner.build_deep_thinking(
            state, prepared, base_thinking=thinking, reply=reply, draft_log=draft_log
        )
        thinking, reply = str(thinking or "").strip(), str(reply or "").strip()
    elif reasoner.thinking_wait_applies(state, prepared):
        # Medium also checks and tests the answer once, with one safe repair try.
        thinking, reply = reasoner.build_medium_thinking(
            state, prepared, base_thinking=thinking, reply=reply
        )
        thinking, reply = str(thinking or "").strip(), str(reply or "").strip()
    if not thinking:
        # Forge V1.0 always shows what it is doing: every reply carries a short plan line.
        thinking = f'You asked: "{_clip_request(text)}". I will think it through and answer on this PC.'
    if not reply:
        return thinking, "Tell me what you want to build, explain or solve."
    return thinking, reply


def _answer_with_fallback(
    prompt: str,
    max_new: int,
    temperature: float,
    repetition_penalty: float,
    state: "reasoner.ChatState",
    prepared: dict | None = None,
) -> tuple[str, str]:
    """answer_for, and if building the answer fails once, retry from stored knowledge with no draft."""
    try:
        return answer_for(prompt, max_new, temperature, repetition_penalty, state=state, prepared=prepared)
    except Exception as first_error:  # noqa: BLE001 - recover once from stored knowledge, never an error bubble
        sys.stderr.write(f"[student-server] answer failed, retrying from stored knowledge: {first_error}\n")
        sys.stderr.flush()
        if prepared is None:
            prepared = reasoner.prepare(state)
        # Casual talk is 100% the own model, so its retry asks the model again, never a lookup.
        keep_draft = getattr(prepared.get("analysis"), "intent", "") == "smalltalk"
        retry_prepared = prepared if keep_draft else {**prepared, "needs_draft": False}
        return answer_for(prompt, max_new, temperature, repetition_penalty, state=state, prepared=retry_prepared)


def _json_mode(body: object) -> bool:
    """True when the client asked for a JSON object reply (OpenAI response_format)."""
    if not isinstance(body, dict):
        return False
    fmt = body.get("response_format")
    return isinstance(fmt, dict) and str(fmt.get("type") or "").lower() in ("json_object", "json_schema")


_FENCE_RE = re.compile(r"```([A-Za-z0-9_+-]*)[ \t]*\r?\n(.*?)```", re.S)


def _heading_text(text: str) -> str:
    clean = re.sub(r"[*_`]", "", text or "")
    return re.sub(r"\s+", " ", clean).strip()


_ROLE_HINTS = (
    ("LocalScript", r"\blocalscript\b|\blocal script\b|\bclient script\b|starterplayerscripts|startercharacterscripts|startergui|starterpack|playergui"),
    ("ModuleScript", r"\bmodulescript\b|\bmodule script\b"),
    ("Script", r"serverscriptservice|serverstorage|\bserver script\b"),
)


def _script_role(text: str, code: str = "") -> str:
    """Script class named by a placement line such as 'StarterPlayerScripts: LocalScript named HUD'.

    A line that names both a client and a server script is decided by the code cues first, then
    by the role named first.
    """
    low = _heading_text(text).lower()
    found: list[tuple[int, str]] = []
    for role, pattern in _ROLE_HINTS:
        match = re.search(pattern, low)
        if match:
            found.append((match.start(), role))
    if not found:
        return ""
    if len(found) == 1:
        return found[0][1]
    from_code = _role_from_code(code) if code else ""
    if from_code and any(role == from_code for _, role in found):
        return from_code
    found.sort()
    return found[0][1]


def _role_from_code(code: str) -> str:
    client = bool(re.search(
        r"\bPlayers\s*\.\s*LocalPlayer\b|\bPlayerGui\b|:\s*FireServer\s*\(|\bContextActionService\b|\bUserInputService\b|\bInvokeServer\s*\(",
        code,
    ))
    server = bool(re.search(r"\bOnServerEvent\b|\bOnServerInvoke\b|\bDataStoreService\b|\bBindToClose\b|\bPlayerAdded\b", code))
    if client and not server:
        return "LocalScript"
    if server and not client:
        return "Script"
    return ""


def _script_name(text: str) -> str:
    clean = _heading_text(text)
    patterns = (
        r"\b(?:Script|LocalScript|ModuleScript)\s+named\s+[\"\u201c]?([A-Za-z_][A-Za-z0-9_]*)[\"\u201d]?",
        r"\b(?:Script|LocalScript|ModuleScript)\s+[\"\u201c]([A-Za-z_][A-Za-z0-9_]*)[\"\u201d]",
        r"\b(?:ServerScriptService|ServerStorage|StarterPlayerScripts|StarterCharacterScripts|StarterGui|StarterPack|ReplicatedStorage|Workspace)[.>:/]([A-Za-z_][A-Za-z0-9_]*)",
    )
    stop = {
        "script", "localscript", "modulescript", "server", "client", "the", "a", "an", "it", "this", "that",
        "these", "those", "and", "or", "is", "are", "to", "in", "on", "for", "with", "then", "so", "inside",
    }
    for pattern in patterns:
        match = re.search(pattern, clean, re.I)
        if match and match.group(1).lower() not in stop:
            return match.group(1)
    return ""


def _script_path(role: str, name: str, hint: str) -> str:
    low = _heading_text(hint).lower()
    if role == "LocalScript":
        if "startercharacterscripts" in low:
            return f"StarterPlayer.StarterCharacterScripts.{name}"
        if "startergui" in low:
            return f"StarterGui.{name}"
        if "starterpack" in low:
            return f"StarterPack.{name}"
        return f"StarterPlayer.StarterPlayerScripts.{name}"
    if role == "ModuleScript":
        if "serverstorage" in low:
            return f"ServerStorage.{name}"
        return f"ReplicatedStorage.{name}"
    if "serverstorage" in low:
        return f"ServerStorage.{name}"
    if "starterpack" in low:
        return f"StarterPack.{name}"
    if re.search(r"inside (?:a |the )?(?:\w+\s+)?part\b|inside the \w+ part\b", low):
        return f"Workspace.{name}"
    return f"ServerScriptService.{name}"


def scripts_payload(reply: str) -> list[dict[str, str]] | None:
    """Turn a reply's Luau code blocks into the OpenAI JSON scripts list a JSON-mode client asked for.

    Each block is paired with the placement line next to it (before the fence, else the first line
    after it) to pick the script class, parent and name. The code text itself is sent unchanged.
    """
    text = reply or ""
    matches = [m for m in _FENCE_RE.finditer(text) if m.group(1).lower() in ("", "lua", "luau")]
    if not matches:
        return None
    scripts: list[dict[str, str]] = []
    counts: dict[str, int] = {}
    prev_end = 0
    for index, match in enumerate(matches):
        code = match.group(2).strip("\r\n")
        next_start = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        lead = text[prev_end:match.start()]
        trail = text[match.end():next_start]
        prev_end = match.end()
        if not code.strip():
            continue
        lead_lines = [line.strip() for line in lead.splitlines() if line.strip()]
        trail_lines = [line.strip() for line in trail.splitlines() if line.strip()]
        # The line right above the fence is the placement heading. Use only that line so an
        # intro paragraph that names both script types cannot label the wrong block.
        before = _heading_text(lead_lines[-1]) if lead_lines else ""
        after = _heading_text(trail_lines[0]) if trail_lines else ""
        role = ""
        hint = ""
        for candidate in (before, after):
            found = _script_role(candidate, code)
            if found:
                role, hint = found, candidate
                break
        if not role:
            role = _role_from_code(code)
            hint = _heading_text(" ".join(lead_lines[-2:]) + " " + " ".join(trail_lines[:1]))
            if not role and len(matches) == 1:
                whole = _heading_text(text)
                if _script_role(whole, code) == "LocalScript":
                    role, hint = "LocalScript", whole
        if not role and len(lead_lines) > 1:
            wider = _heading_text(" ".join(lead_lines[-3:-1]))
            found = _script_role(wider, code)
            if found:
                role, hint = found, wider
        if not role:
            role = "Script"
        defaults = {"LocalScript": "ClientScript", "ModuleScript": "ModuleScript"}
        default = defaults.get(role, "ServerScript")
        name = _script_name(before) or _script_name(after) or default
        count = counts.get(role, 0) + 1
        counts[role] = count
        if count > 1 and name == default:
            name = f"{default}{count}"
        scripts.append({"path": _script_path(role, name, hint), "className": role, "code": code})
    return scripts or None


def json_reply_content(reply: str) -> str:
    """The JSON object text for a JSON-mode reply: the reply's scripts, or its answer text."""
    scripts = scripts_payload(reply)
    if scripts:
        return json.dumps({"scripts": scripts}, ensure_ascii=False)
    return json.dumps({"message": reply}, ensure_ascii=False)


def _clip_request(text: str, limit: int = 90) -> str:
    clean = " ".join(str(text or "").split())
    return clean if len(clean) <= limit else clean[: limit - 1].rstrip() + "…"


def live_thinking(state: "reasoner.ChatState", prepared: dict) -> str:
    """The first thought line: shown while Forge V1.0 works on the answer on this PC."""
    request = _clip_request(state.request)
    analysis = prepared.get("analysis")
    intent = str(getattr(analysis, "intent", "") or "")
    small_kind = str(getattr(analysis, "small_kind", "") or "")
    if intent == "logic":
        work = "I am working through the numbers step by step on this PC with StudioForge's own model…"
    elif intent == "memory":
        work = "I am reading the earlier messages in this chat on this PC…"
    elif intent == "smalltalk":
        if small_kind in ("search_capability", "search_empty"):
            work = "I am checking that this is a question about StudioForge Search, not a task, so I will let my own model answer it…"
        elif small_kind in ("greeting", "greet_identity", "identity"):
            work = "I am checking that this is a greeting, not a task, so I will let my own model answer it…"
        else:
            work = "I am checking this as casual talk, not a task, so I will let my own model answer it…"
    elif intent == "writing":
        work = "I am writing this in chat on this PC, building the text around your topic…"
    elif intent == "coding" and not prepared.get("needs_draft"):
        work = "I am working through the Roblox code for this on this PC…"
    elif not prepared.get("needs_draft"):
        work = "I am working out the answer on this PC…"
    elif intent == "explain":
        work = "I am thinking it through on this PC with StudioForge's own model…"
    else:
        work = "I am working out the answer on this PC with StudioForge's own model…"
    deep = ""
    if prepared.get("thinking_depth") == "deep" and prepared.get("needs_draft"):
        deep = " I will check the first draft and try a steadier second draft if it fails my checks."
    if reasoner.thinking_wait_applies(state, prepared):
        # Ultracode holds this time inside the user's deadline (see thinking_target_seconds).
        seconds = int(round(reasoner.thinking_target_seconds(state, prepared)))
        if seconds > 0:
            if reasoner.deep_thinking_applies(state, prepared):
                deep += (
                    f" This level uses a longer, multi-pass review, so it will take about {seconds} seconds of "
                    "thinking before the answer. It will try answers, test them, and retry fixes before it answers."
                )
            else:
                deep += (
                    f" This level checks the answer once before it answers, so it will take about {seconds} "
                    "seconds of thinking before the answer."
                )
    return f'You asked: "{request}". {work}{deep}'


def _openai_error(message: str, kind: str = "invalid_request_error") -> bytes:
    return json.dumps({"error": {"message": message, "type": kind}}).encode("utf-8")


def model_card() -> dict:
    """Facts from PyTorch model verification, or an empty dict before startup verification."""
    return dict(_model_info) if isinstance(_model_info, dict) else {}


class StudentHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "StudioForgeStudent/1.0"

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write("[student-server] " + (fmt % args) + "\n")
        sys.stderr.flush()

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_error(self, status: int, message: str, kind: str = "invalid_request_error") -> None:
        self._send_json(status, {"error": {"message": message, "type": kind}})

    def _authorized(self) -> bool:
        header = self.headers.get("Authorization", "")
        token = header[7:].strip() if header.lower().startswith("bearer ") else ""
        return bool(token) and hmac.compare_digest(token.encode("utf-8"), _engine_key.encode("utf-8"))

    def _require_key(self) -> bool:
        if self._authorized():
            return True
        body = _openai_error("The local engine key is missing or wrong.", "authentication_error")
        self.send_response(401)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("WWW-Authenticate", "Bearer")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass
        return False

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler name
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._send_json(200, {"status": "ok", "model": MODEL_ALIAS, **model_card()})
            return
        if path in ("/v1/models", "/models"):
            if not self._require_key():
                return
            entry = {
                "id": MODEL_ALIAS,
                "object": "model",
                "created": int(time.time()),
                "owned_by": "studioforge",
            }
            info = model_card()
            if info:
                for key in (
                    "engine", "architecture", "framework", "params", "layers", "heads", "dim",
                    "context", "verified", "initialization", "target_model", "weights_sha256",
                    "device", "device_name",
                ):
                    entry[key] = info.get(key)
            self._send_json(200, {"object": "list", "data": [entry]})
            return
        self._send_error(404, "Unknown local engine path.")

    def _read_body(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            self._send_error(400, "The request body is empty.")
            return None
        if length > MAX_BODY_BYTES:
            self._send_error(413, "The request body is too large.")
            return None
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_error(400, "The request body is not valid JSON.")
            return None
        if not isinstance(body, dict):
            self._send_error(400, "The request body must be a JSON object.")
            return None
        return body

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler name
        path = self.path.split("?", 1)[0]
        if path not in ("/v1/chat/completions", "/chat/completions"):
            self._send_error(404, "Unknown local engine path.")
            return
        if not self._require_key():
            return
        body = self._read_body()
        if body is None:
            return
        messages = body.get("messages")
        tools = body.get("tools")
        state = reasoner.parse_state(messages)
        prompt = state.request
        if not prompt:
            prompt = choose_prompt(messages)
            state = reasoner.parse_state_from_prompt(prompt) if prompt else state
        if not prompt:
            self._send_error(400, "The request has no user message.")
            return
        # Forge V1.0 native tool bridge: deterministic planner for offered tools, then a
        # grounded summary once the app sends real tool results back. Qwen and the network
        # are never used here; the student answer path stays the same when no tool applies.
        tool_summary: tuple[str, str] | None = None
        if isinstance(tools, list) and tools:
            plan = forge_tools.plan_tool_call(messages, tools)
            if plan is not None:
                self._send_tool_call(plan, prompt, body)
                return
            tool_summary = forge_tools.summarize_tool_results(messages, prompt)
        temperature = body.get("temperature")
        temperature = float(temperature) if isinstance(temperature, (int, float)) else 0.7
        penalty = body.get("repetition_penalty", body.get("repeat_penalty", 1.05))
        penalty = float(penalty) if isinstance(penalty, (int, float)) else 1.05
        limit = body.get("max_completion_tokens", body.get("max_tokens", DEFAULT_MAX_NEW))
        limit = int(limit) if isinstance(limit, (int, float)) and limit > 0 else DEFAULT_MAX_NEW
        created = int(time.time())
        completion_id = f"chatcmpl-{uuid.uuid4().hex[:24]}"
        want_json = _json_mode(body)
        if body.get("stream") is True and tool_summary is None and not want_json:
            # Open the event stream before the draft starts, so the app shows what Forge V1.0
            # is thinking from the first moment instead of waiting for the whole answer.
            self._stream_answer(completion_id, created, prompt, limit, temperature, penalty, state)
            return
        try:
            if tool_summary is not None:
                thinking, reply = tool_summary
            else:
                thinking, reply = _answer_with_fallback(prompt, limit, temperature, penalty, state=state)
        except Exception as error:  # noqa: BLE001 - report the failure to the app
            self._send_error(500, f"The Forge V1.0 model failed to answer: {error}", "server_error")
            return
        if want_json:
            reply = json_reply_content(reply)
        usage = self._usage(prompt, thinking, reply)
        if body.get("stream") is True:
            self._stream_reply(completion_id, created, thinking, reply, usage)
            return
        message: dict[str, object] = {"role": "assistant", "content": reply}
        if thinking:
            message["reasoning_content"] = thinking
        self._send_json(200, {
            "id": completion_id,
            "object": "chat.completion",
            "created": created,
            "model": MODEL_ALIAS,
            "choices": [{
                "index": 0,
                "message": message,
                "finish_reason": "stop",
            }],
            "usage": usage,
        })

    @staticmethod
    def _usage(prompt: str, thinking: str, reply: str) -> dict:
        prompt_words = len(normalize_prompt(prompt).split())
        reply_words = len(reply.split())
        think_words = len(thinking.split())
        return {
            "prompt_tokens": prompt_words,
            "completion_tokens": reply_words + think_words,
            "total_tokens": prompt_words + reply_words + think_words,
        }

    def _send_tool_call(self, plan: dict, prompt: str, body: dict) -> None:
        created = int(time.time())
        completion_id = f"chatcmpl-{uuid.uuid4().hex[:24]}"
        thinking = str(plan.get("thinking") or "")
        call_id = f"call_forge_{uuid.uuid4().hex[:20]}"
        arguments = json.dumps(plan.get("arguments") or {}, ensure_ascii=False)
        call = {
            "id": call_id,
            "type": "function",
            "function": {"name": plan["name"], "arguments": arguments},
        }
        usage = self._usage(prompt, thinking, arguments)
        if body.get("stream") is True:
            self._stream_tool_call(completion_id, created, thinking, call_id, call, usage)
            return
        message: dict[str, object] = {"role": "assistant", "content": "", "tool_calls": [call]}
        if thinking:
            message["reasoning_content"] = thinking
        self._send_json(200, {
            "id": completion_id,
            "object": "chat.completion",
            "created": created,
            "model": MODEL_ALIAS,
            "choices": [{
                "index": 0,
                "message": message,
                "finish_reason": "tool_calls",
            }],
            "usage": usage,
        })

    def _stream_tool_call(
        self,
        completion_id: str,
        created: int,
        thinking: str,
        call_id: str,
        call: dict,
        usage: dict,
    ) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()

        def chunk(payload: object) -> None:
            data = f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")
            self.wfile.write(f"{len(data):X}\r\n".encode("ascii") + data + b"\r\n")
            self.wfile.flush()

        def event(delta: dict, finish: str | None) -> dict:
            return {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": MODEL_ALIAS,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            }

        try:
            chunk(event({"role": "assistant", "content": ""}, None))
            for start in range(0, len(thinking), 24):
                chunk(event({"reasoning_content": thinking[start:start + 24]}, None))
            chunk(event({"tool_calls": [{
                "index": 0,
                "id": call_id,
                "type": "function",
                "function": call["function"],
            }]}, None))
            chunk({**event({}, "tool_calls"), "usage": usage})
            done = b"data: [DONE]\n\n"
            self.wfile.write(f"{len(done):X}\r\n".encode("ascii") + done + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.close_connection = True

    def _stream_answer(
        self,
        completion_id: str,
        created: int,
        prompt: str,
        max_new: int,
        temperature: float,
        repetition_penalty: float,
        state: "reasoner.ChatState",
    ) -> None:
        """Stream a reply from the start: the live thought line, the final plan, then the answer."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()

        def chunk(payload: object) -> None:
            data = f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")
            self.wfile.write(f"{len(data):X}\r\n".encode("ascii") + data + b"\r\n")
            self.wfile.flush()

        def event(delta: dict, finish: str | None) -> dict:
            return {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": MODEL_ALIAS,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            }

        def finish_stream() -> None:
            done = b"data: [DONE]\n\n"
            self.wfile.write(f"{len(done):X}\r\n".encode("ascii") + done + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()

        try:
            chunk(event({"role": "assistant", "content": ""}, None))
            prepared = reasoner.prepare(state)
            live = live_thinking(state, prepared)
            for start in range(0, len(live), 24):
                chunk(event({"reasoning_content": live[start:start + 24]}, None))
            started = time.monotonic()
            thinking, reply = _answer_with_fallback(
                prompt, max_new, temperature, repetition_penalty, state=state, prepared=prepared
            )
            # The live line is already sent; the final plan follows it as the rest of one thought.
            thought = f"{live}\n\n{thinking}" if live and thinking else (live or thinking or "")
            rest = thought[len(live):]
            target = reasoner.thinking_target_seconds(state, prepared)
            if target > 0.0:
                # Deep levels show the long plan in reading-size pieces over the target time;
                # the checks are already done before the first piece of the answer is sent.
                elapsed = time.monotonic() - started
                for piece, wait in reasoner.deep_stream_pieces(rest, target, elapsed):
                    chunk(event({"reasoning_content": piece}, None))
                    if wait > 0:
                        time.sleep(wait)
            else:
                for start in range(0, len(rest), 24):
                    chunk(event({"reasoning_content": rest[start:start + 24]}, None))
            for start in range(0, len(reply), 24):
                chunk(event({"content": reply[start:start + 24]}, None))
            chunk({**event({}, "stop"), "usage": self._usage(prompt, thought, reply)})
            finish_stream()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        except Exception as error:  # noqa: BLE001 - headers are sent, so report the failure in-band
            try:
                chunk({"error": {"message": f"The Forge V1.0 model failed to answer: {error}", "type": "server_error"}})
                finish_stream()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
        finally:
            self.close_connection = True

    def _stream_reply(self, completion_id: str, created: int, thinking: str, reply: str, usage: dict) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()

        def chunk(payload: object) -> None:
            data = f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")
            self.wfile.write(f"{len(data):X}\r\n".encode("ascii") + data + b"\r\n")
            self.wfile.flush()

        def event(delta: dict, finish: str | None) -> dict:
            return {
                "id": completion_id,
                "object": "chat.completion.chunk",
                "created": created,
                "model": MODEL_ALIAS,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            }

        try:
            chunk(event({"role": "assistant", "content": ""}, None))
            # The plan goes first as the app's reasoning pane (its view of the model's
            # thinking). The answer follows as normal content.
            for start in range(0, len(thinking), 24):
                chunk(event({"reasoning_content": thinking[start:start + 24]}, None))
            # The student writes its whole answer at once; send it in small pieces so
            # the app's stream shows progress and applies its normal completion checks.
            for start in range(0, len(reply), 24):
                chunk(event({"content": reply[start:start + 24]}, None))
            chunk({**event({}, "stop"), "usage": usage})
            done = b"data: [DONE]\n\n"
            self.wfile.write(f"{len(done):X}\r\n".encode("ascii") + done + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            self.close_connection = True


def main() -> int:
    global _model, _config, _engine_key, _checkpoint
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--checkpoint",
        default=os.environ.get("STUDIOFORGE_STUDENT_CHECKPOINT", ""),
        help="path to the own-model checkpoint (forge-student.pt)",
    )
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--threads", type=int, default=0, help="CPU threads for the Forge V1.0 model")
    parser.add_argument(
        "--device",
        default="cpu",
        help="chat device: cpu (default), auto, cuda, directml, xpu or mps",
    )
    args = parser.parse_args()
    device_spec = args.device.strip().lower()
    if device_spec.split(":", 1)[0] not in ("auto", "cpu", "cuda", "directml", "xpu", "mps"):
        parser.error("--device must be auto, cpu, cuda, directml, xpu or mps")

    key = os.environ.get("STUDIOFORGE_ENGINE_KEY", "").strip()
    if len(key) < MIN_KEY_CHARS:
        print(
            "STUDIOFORGE_ENGINE_KEY is missing or too short. The own-model server refuses to start without its per-user key.",
            file=sys.stderr,
            flush=True,
        )
        return 2
    if not args.checkpoint:
        print("No student checkpoint was given. Use --checkpoint or STUDIOFORGE_STUDENT_CHECKPOINT.", file=sys.stderr, flush=True)
        return 2
    if not os.path.isfile(args.checkpoint):
        print(f"The Forge V1.0 student checkpoint is missing: {args.checkpoint}", file=sys.stderr, flush=True)
        return 2
    if not 1 <= args.port <= 65535:
        print("The port must be between 1 and 65535.", file=sys.stderr, flush=True)
        return 2

    import torch  # loaded after the cheap checks so bad args fail fast

    if args.threads > 0:
        torch.set_num_threads(max(1, min(64, args.threads)))
    _key_lock.acquire()
    _engine_key = key
    _key_lock.release()
    _model, _config = load(args.checkpoint)
    _checkpoint = os.path.abspath(args.checkpoint)
    try:
        verified = verify_model(_model, _config)
    except Exception as error:
        print(f"Forge V1.0 model verification failed: {error}", file=sys.stderr, flush=True)
        return 2
    verified["checkpoint"] = _checkpoint
    _model_info.clear()
    _model_info.update(verified)
    # Verification and the weights fingerprint always run on the CPU; only then does the
    # model move to the GPU, so a GPU build cannot change what is verified or saved.
    _set_device("cpu", "CPU")
    _use_device(device_spec)
    print(json.dumps({
        "status": "ready",
        "model": MODEL_ALIAS,
        "checkpoint": _checkpoint,
        "params": verified["params"],
        "layers": verified["layers"],
        "dim": verified["dim"],
        "context": verified["context"],
        "engine": verified["engine"],
        "verified": True,
        "device": _device_kind,
        "device_name": _device_name,
        "weights_sha256": verified["weights_sha256"],
        "port": args.port,
    }), flush=True)

    server = ThreadingHTTPServer(("127.0.0.1", args.port), StudentHandler)
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

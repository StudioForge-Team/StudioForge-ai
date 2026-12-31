"""Native tool bridge for Forge V1.0.

The own student model is small and does not emit reliable native tool calls. This module
gives Forge V1.0 real actions in the app without letting the student invent calls:

* local asset tools: generate_3d_model, edit_3d_model, generate_image, generate_sound,
  rig_3d_model, insert_3d_model
* Studio tools: execute_luau, build_ui and the safe read/playtest/screenshot commands
* Studio builds from the tested local recipe library, installed as real Script,
  LocalScript, Part and Tool instances with one execute_luau call
* complete starter games (obby, tycoon, simulator, round-based arena), installed as one
  execute_luau build with map setup, a server Script and a client HUD

Planning is deterministic and only uses tools the app offered for this turn. The server
returns a normal OpenAI `tool_calls` message; the app executes the call and sends the real
tool result back. `summarize_tool_results` then reports only what the tool returned and
never claims a change that did not happen.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any

import forge_games
import forge_patterns as patterns
import forge_reasoner as reasoner

MAX_TOOL_STEPS = 4
# Ultracode (Forge V1.0 at Ultra) keeps more steps in one turn: after a change that finished it
# chains read-only checks of the change (script read-back, console, place state, viewport) and
# may then fix what those checks find, still inside the user's deadline.
ULTRACODE_MAX_TOOL_STEPS = 8
_ULTRACODE_RE = re.compile(r"Forge\s+V1\.0\s+ultracode:\s*(on|wrap|reached)\b", re.I)
_CHANGE_TOOLS = frozenset({
    "multi_edit", "execute_luau", "build_ui", "insert_3d_model", "insert_asset", "rig_3d_model",
    "edit_3d_model",
})
_ULTRACODE_CHECKS = ("script_read", "get_console_output", "get_studio_state", "screen_capture")
_UNFINISHED_CHANGE_RE = re.compile(
    r"\b(?:did not finish|did not complete|did not succeed|not connected|was not (?:changed|imported|applied))\b", re.I
)

# The repair, tool-result and preflight wrapper texts are owned by forge_reasoner.
_WRAPPER_PREFIXES = reasoner.WRAPPER_PREFIXES

_HOWTO_START_RE = re.compile(
    r"^\s*(?:how\s+(?:do|can|would|should|does)\b|how\s+to\b|what(?:'s|\s+is|\s+are|\s+does)\b|why\b|"
    r"explain\b|describe\b|show\s+me\s+how\b|teach\b|tell\s+me\s+(?:how|about|what)\b|"
    r"where\b|when\b|which\b|does\b|do\s+i\b|can\s+i\b|is\s+it\b|are\s+there\b|"
    r"steps?\b|tutorial\b|example\b|guide\b)",
    re.I,
)
_NO_BUILD_RE = re.compile(
    r"\b(?:how\s+to|how\s+do\s+i|how\s+can\s+i|tutorial|step[- ]by[- ]step|plan\s+only|"
    r"just\s+(?:give|show|tell)\s+me|don'?t\s+(?:build|make|create|change|run|write|use\s+studio)|"
    r"do\s+not\s+(?:build|make|create|change|run|write|use\s+studio)|"
    r"without\s+(?:studio|building|changing)|not\s+in\s+studio)\b",
    re.I,
)
_GENERIC_CODE_WORDS = re.compile(
    r"\b(?:script|code|luau|lua|function|module|system|api|datastore|remote\s*event|handler|"
    r"event|plugin|class|property|method)\b",
    re.I,
)
_REFERENCE_PATH_RE = re.compile(r"saved at ([^\]\n]+?)(?:\.\s|\.\]|\]|$)", re.I)
_GLB_PATH_RE = re.compile(r"([A-Za-z]:\\[^\n\"']+?\.glb|/[^\s\"'<>]+?\.glb)", re.I)
_EDIT_COLOUR_RE = re.compile(
    r"\b(?:red|crimson|maroon|blue|navy|sky|green|lime|yellow|gold|golden|orange|purple|violet|pink|magenta|"
    r"brown|tan|beige|bronze|gr[ae]y|silver|white|black|cyan|teal|turquoise)\b",
    re.I,
)
_EDIT_CHANGE_RE = re.compile(
    r"\b(?:edit|change|modify|adjust|turn\s+(?:it|the\s+model|the\s+mesh|left|right|around|upside\s+down|\d+\s*(?:degrees?|deg))|"
    r"rotate|spin|mirror|flip|paint|colou?r|smooth|polish|shrink|enlarge|resize|stretch|"
    r"make\s+(?:it|the\s+model|the\s+mesh|this)|big|bigger|large|larger|huge|giant|small|smaller|tiny|tall|taller|short|shorter|"
    r"wide|wider|narrow|narrower|thin|thinner|slim|slimmer|fat|fatter|thick|thicker|long|longer|flat|flatter|"
    r"darker|lighter|brighter|ground|grounded|floor|double|triple|quadruple|half|twice|times|height|width|length|"
    r"squash(?:ed)?|widen|flatten|lengthen|raise|lower)\b",
    re.I,
)
_FENCE_RE = re.compile(r"```(?:lua|luau)\b[ \t]*\r?\n?(.*?)```", re.S | re.I)


def _clean(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def message_text(content: Any) -> str:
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
    return any(clean.startswith(prefix) for prefix in _WRAPPER_PREFIXES)


def _offered_tools(tools: Any) -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    if not isinstance(tools, list):
        return found
    for entry in tools:
        if not isinstance(entry, dict):
            continue
        fn = entry.get("function")
        if isinstance(fn, dict) and isinstance(fn.get("name"), str):
            found[fn["name"].strip()] = fn
        elif isinstance(entry.get("name"), str):
            found[entry["name"].strip()] = entry
    return found


def _message_list(messages: Any) -> list[dict[str, Any]]:
    if not isinstance(messages, list):
        return []
    return [message for message in messages if isinstance(message, dict)]


def _ultracode_mode(messages: list[dict[str, Any]]) -> str:
    """The app's Ultracode phase from the system prompt: "on", "wrap", "reached" or ""."""
    for message in messages:
        if message.get("role") != "system":
            continue
        match = _ULTRACODE_RE.search(message_text(message.get("content")))
        if match:
            return match.group(1).lower()
    return ""


def _latest_user_index(messages: list[dict[str, Any]]) -> int:
    for index in range(len(messages) - 1, -1, -1):
        if messages[index].get("role") == "user":
            return index
    return -1


def _latest_real_user_index(messages: list[dict[str, Any]]) -> int:
    for index in range(len(messages) - 1, -1, -1):
        message = messages[index]
        if message.get("role") != "user":
            continue
        text = message_text(message.get("content")).strip()
        if text and not _is_wrapper(text):
            return index
    return -1


def _calls_and_results(messages: list[dict[str, Any]], after_index: int) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    calls: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    for message in messages[after_index + 1 :]:
        if message.get("role") == "assistant" and isinstance(message.get("tool_calls"), list):
            for raw in message["tool_calls"]:
                if not isinstance(raw, dict):
                    continue
                fn = raw.get("function") if isinstance(raw.get("function"), dict) else {}
                name = str(fn.get("name") or "").strip()
                args_text = fn.get("arguments")
                try:
                    args = json.loads(args_text) if isinstance(args_text, str) else (args_text if isinstance(args_text, dict) else {})
                except (json.JSONDecodeError, TypeError):
                    args = {}
                call = {
                    "id": str(raw.get("id") or ""),
                    "name": name,
                    "arguments": args if isinstance(args, dict) else {},
                }
                calls.append(call)
                if call["id"]:
                    by_id[call["id"]] = call
    results: list[dict[str, Any]] = []
    for message in messages[after_index + 1 :]:
        if message.get("role") != "tool":
            continue
        tool_id = str(message.get("tool_call_id") or "")
        call = by_id.get(tool_id)
        if call is None:
            continue
        results.append({
            "id": tool_id,
            "name": call["name"],
            "arguments": call["arguments"],
            "content": message_text(message.get("content")),
        })
    return calls, results


def _strip_polite_prefix(text: str) -> str:
    return re.sub(
        r"^(?:(?:hey|hi|hello|ok|okay|please|pls|now|so)\b[ ,]*|"
        r"(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+|pls\s+)?)*",
        "",
        text.strip(),
        flags=re.I,
    ).strip()


def _is_command(text: str) -> bool:
    raw = _clean(text)
    if not raw:
        return False
    stripped = _strip_polite_prefix(raw)
    if not stripped:
        return False
    read_question = re.match(
        r"^\s*(?:what(?:'s|\s+is|\s+are)\s+(?:(?:in|open\s+in|currently\s+open\s+in)\s+(?:my|the)\s+(?:place|game|studio|scene|workspace)|(?:currently\s+)?open\s+in\s+(?:studio|roblox))\b|"
        r"what\s+does\s+(?:the\s+)?(?:viewport|game|screen)\s+look\s+like\b|"
        r"what\s+(?:are|is)\s+(?:the\s+)?(?:children|properties|details)\s+of\s+(?:the\s+)?(?:instance\s+)?"
        r"(?:game\.[A-Za-z0-9_.]+|[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\b)",
        raw,
        re.I,
    )
    if _HOWTO_START_RE.search(stripped) or _HOWTO_START_RE.search(raw):
        if not re.match(r"^(?:can|could|would|will)\s+(?:you|u)\b", raw, re.I) and not read_question:
            return False
    if _NO_BUILD_RE.search(raw):
        return False
    if re.search(r"\b(?:what|why|how)\b.*\?$", raw, re.I) and not re.match(
        r"^(?:can|could|would|will)\s+(?:you|u)\b", raw, re.I
    ) and not read_question:
        return False
    return True


def _strip_follow_clauses(text: str) -> str:
    cleaned = re.sub(r"\s+(?:and\s+)?(?:then\s+)?(?:insert|import|put|place)\s+(?:it|the\s+model|this\s+model|them)\b.*$", "", text, flags=re.I)
    cleaned = re.sub(r"\s+and\s+(?:use|put|place|make|turn)\s+(?:it|that|this)\b.*$", "", cleaned, flags=re.I)
    return cleaned.strip(" .,:;-")


def _extract_subject(text: str, noun_pattern: str) -> str:
    stripped = _strip_follow_clauses(_clean(text))
    match = re.search(r"\b(?:of|for)\s+(.+)$", stripped, re.I)
    if match:
        phrase = match.group(1)
    else:
        phrase = re.sub(
            r"^(?:please\s+)?(?:(?:can|could|would|will)\s+(?:you|u)\s+)?"
            r"(?:make|build|create|generate|sculpt|design|paint|draw|render|rig|animate|give\s+me|i\s+want|i\s+need)\s+"
            r"(?:me\s+)?(?:a\s+|an\s+|the\s+|some\s+|new\s+|one\s+)?",
            "",
            stripped,
            flags=re.I,
        )
    candidate = re.sub(noun_pattern, " ", phrase, flags=re.I)
    candidate = re.sub(r"\b(?:3d|3-d|three[- ]?d|roblox|game|local|new|please)\b", " ", candidate, flags=re.I)
    # When the noun itself was the whole subject ("make a game icon", "make a
    # background image"), keep the object phrase only if it says more than the
    # asset noun: a bare "make an image" or "make a 3D model" stays empty.
    if not re.sub(r"[\s.,:;!?-]+", "", candidate):
        leftover = re.sub(r"[\s.,:;!?-]+", "", re.sub(noun_pattern, " ", phrase, flags=re.I))
        if len(phrase.split()) >= 2 and (
            leftover
            or re.match(
                r"^(?:a\s+|an\s+|the\s+)?(?:background|backdrop|menu|title|loading|splash|hud|ui)\s+"
                r"(?:image|art|picture|background)$",
                phrase,
                re.I,
            )
        ):
            candidate = phrase
    candidate = re.sub(r"\s+(?:in|into)\s+(?:roblox\s+)?studio\s*$", "", candidate, flags=re.I)
    candidate = re.sub(r"\s+please\s*$", "", candidate, flags=re.I)
    candidate = re.sub(r"\s+", " ", candidate).strip(" .,:;!?-")
    return candidate[:700]


def _reference_image(text: str) -> str:
    match = _REFERENCE_PATH_RE.search(text or "")
    if not match:
        return ""
    candidate = match.group(1).strip().rstrip(".")
    if not re.search(r"\.(?:png|jpe?g|webp|gif)$", candidate, re.I):
        return ""
    try:
        return candidate if os.path.isfile(candidate) else ""
    except OSError:
        return ""


def _last_glb_path(messages: list[dict[str, Any]], latest_index: int) -> str:
    texts: list[str] = []
    for message in reversed(messages[: latest_index + 1]):
        content = message_text(message.get("content"))
        if content:
            texts.append(content)
        if message.get("role") == "tool":
            continue
    for text in texts:
        match = _GLB_PATH_RE.search(text)
        if match:
            path = match.group(1).strip().rstrip(".,;")
            try:
                if os.path.isfile(path):
                    return path
            except OSError:
                continue
    return ""


def _plan_3d_model(request: str, raw_user_text: str) -> dict[str, Any] | None:
    if not _is_command(request) or _GENERIC_CODE_WORDS.search(request):
        return None
    has_3d = re.search(r"\b(?:3d|3-d|three[- ]?d)\s+(?:model|mesh|prop|asset)\b", request, re.I)
    make_mesh = re.search(
        r"\b(?:generate|build|make|create|sculpt)\b[^.\n]{0,70}\b(?:mesh|model)\b", request, re.I
    )
    if not has_3d and not make_mesh and not re.search(r"\bsculpt\b", request, re.I):
        return None
    if re.search(r"\b(?:data\s*model|model\s+of\s+the\s+game|business\s+model)\b", request, re.I):
        return None
    subject = _extract_subject(request, r"\b(?:3d|3-d|three[- ]?d|model|mesh|prop|asset)\b")
    if not subject:
        return None
    # A name or target size belongs to the insert step, not to the shape prompt.
    subject = re.sub(
        r"\s+(?:named|called)\s+[A-Za-z0-9_'-]+(?:\s+size\s+\d+(?:\.\d+)?\s*studs?)?\s*$", "", subject, flags=re.I
    ).strip()
    subject = re.sub(r"\s+\bsize\s+\d+(?:\.\d+)?\s*studs?\b.*$", "", subject, flags=re.I).strip()
    if not subject:
        return None
    args: dict[str, Any] = {"prompt": subject}
    if re.search(r"\b(?:block|blocky|brick|stud|low[- ]?poly|voxel)\b", request, re.I):
        args["style"] = "block"
    if re.search(r"\b(?:detailed|high[- ]?detail|more detail)\b", request, re.I):
        args["detail"] = "Detailed"
    elif re.search(r"\b(?:fast|game[- ]?ready|low detail)\b", request, re.I):
        args["detail"] = "Game-ready"
    if re.search(r"\b(?:no texture|without texture|plain|untextured|no paint|without paint)\b", request, re.I):
        args["texture"] = False
    reference = _reference_image(raw_user_text)
    if reference:
        args["referenceImage"] = reference
    return {"name": "generate_3d_model", "arguments": args, "thinking": (
        f"You asked me to build a 3D model ({subject}). I will call generate_3d_model to build it on this PC "
        "with the app's own modeler, then report the saved file and geometry it returns."
    )}


def _plan_rig(request: str) -> dict[str, Any] | None:
    if not _is_command(request) or _GENERIC_CODE_WORDS.search(request):
        return None
    if not re.search(r"\b(?:rig|rigged|skeleton|bones?|animate|animatable)\b", request, re.I):
        return None
    if not re.search(r"\b(?:model|character|creature|humanoid|npc|robot|mech|dragon|dog|cat|horse|wolf|fox|bear|bird|monster|animal|quadruped)\b", request, re.I):
        return None
    subject = _extract_subject(request, r"\b(?:rig|rigging|rigged|skeleton|bones?|animate|animated|animatable|character|creature|model)\b")
    if not subject:
        return None
    subject = re.sub(r"^(?:my|our|the|a|an)\s+", "", subject, flags=re.I).strip()
    if (
        not subject
        or re.search(r"\b(?:this|the|that|attached|my)\s+(?:image|picture|photo)\b", subject, re.I)
        or re.search(r"\b(?:just|last|previous|new)\s+(?:made|created|built|generated)\b", subject, re.I)
        or subject.lower() in {"it", "this", "that", "model", "my", "this one", "that one", "one", "same"}
    ):
        subject = "a stylized character"
    elif not re.match(r"^(?:a|an|the)\b", subject, re.I):
        subject = f"a {subject}"
    kind = "quadruped" if re.search(r"\b(?:quadruped|four[- ]?leg|4[- ]?leg|dog|cat|wolf|fox|horse|dragon|bear|lion|tiger|cow|pig|deer|elephant)\b", request, re.I) else "humanoid"
    return {
        "name": "rig_3d_model",
        "arguments": {"prompt": subject, "kind": kind, "detail": "Balanced"},
        "thinking": (
            f"You asked to rig a {kind} model ({subject}). I will call rig_3d_model to build and insert the "
            "segmented rig in Studio, then report its real parts and joints."
        ),
    }


def _plan_3d_edit(request: str, raw_user_text: str, messages: list[dict[str, Any]], latest_index: int) -> dict[str, Any] | None:
    """A whole-model change to an existing saved .glb ("make it taller and paint it gold")."""
    if not _is_command(request) or _GENERIC_CODE_WORDS.search(request):
        return None
    if re.search(r"\b(?:gui|hud|screen|shop|script|data\s*model|business\s*model|model\s+of\s+the\s+game)\b", request, re.I):
        return None
    if not (_EDIT_CHANGE_RE.search(request) or _EDIT_COLOUR_RE.search(request)):
        return None
    # "generate a red dragon" or "make a new 3D model" is a new build, not an edit; "make a red version of it" is an edit.
    if re.search(r"\b(?:make|build|create|generate|sculpt|design)\s+(?:me\s+)?(?:a|an|another|new|some)\b", request, re.I) and not re.search(
        r"\b(?:again|it|this|that|one|the\s+(?:model|mesh))\b", request, re.I
    ):
        return None
    path = _last_glb_path(messages, latest_index)
    if not path:
        return None
    note = _clean(raw_user_text)
    # A trailing insert request belongs to the insert chain, not to the change note.
    note = re.sub(
        r"\s*(?:,|and)?\s*(?:then\s+)?(?:insert|import|put|place)\s+(?:it|the\s+model|this\s+model|the\s+mesh)\b.*$",
        "",
        note,
        flags=re.I,
    ).strip(" .,;")
    if not note:
        return None
    return {"name": "edit_3d_model", "arguments": {"path": path, "change": note[:200]}, "thinking": (
        f"You asked me to change the saved 3D model ({os.path.basename(path)}). I will call edit_3d_model to edit it on this PC "
        "with your note, then report the new file and what changed."
    )}


def _insert_extra_args(request: str) -> dict[str, Any]:
    """Read the optional name, size, position and yaw for insert_3d_model."""
    extra: dict[str, Any] = {}
    named = re.search(r"\b(?:named|called)\s+[\"']?([^\"'\n,]+)", request, re.I)
    if named:
        name = re.split(
            r"\s+(?:size|at|position|rotation|facing|yaw|in|into)\b|\s+and\b", named.group(1).strip(), maxsplit=1, flags=re.I
        )[0]
        name = name.strip(" .,:;-")[:40]
        if name:
            extra["name"] = name
    size = re.search(r"\b(?:size\s+)?(\d+(?:\.\d+)?)\s*studs?\b|\bsize\s+(\d+(?:\.\d+)?)\b", request, re.I)
    if size:
        value = size.group(1) or size.group(2)
        extra["size"] = max(2.0, min(64.0, float(value)))
    point = re.search(
        r"\b(?:at|position|pos)\s*[\(\[]?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*[\)\]]?",
        request,
        re.I,
    )
    if not point:
        point = re.search(
            r"\bx\s*=?\s*(-?\d+(?:\.\d+)?)\s*,?\s*y\s*=?\s*(-?\d+(?:\.\d+)?)\s*,?\s*z\s*=?\s*(-?\d+(?:\.\d+)?)\b",
            request,
            re.I,
        )
    if point:
        position = [float(point.group(1)), float(point.group(2)), float(point.group(3))]
        if all(abs(value) <= 100000 for value in position):
            extra["position"] = position
    rotation = re.search(
        r"\b(?:rotation|rotated|facing|yaw|turn(?:ed)?)\s*(?:of|to|by|at|:)?\s*(-?\d+(?:\.\d+)?)\s*(?:deg(?:rees?)?|°)?\b",
        request,
        re.I,
    )
    if rotation:
        extra["rotation"] = float(rotation.group(1)) % 360
    return extra


def _plan_insert(request: str, messages: list[dict[str, Any]], latest_index: int) -> dict[str, Any] | None:
    if not _is_command(request):
        return None
    if not re.search(r"\b(?:insert|import|put|place)\b[^.\n]{0,60}\b(?:model|glb|it|mesh|studio|place|workspace|game)\b", request, re.I):
        return None
    path = _last_glb_path(messages, latest_index)
    if not path:
        direct = re.search(r"([A-Za-z]:\\[^\s\"']+?\.glb|/[^\s\"']+?\.glb)", request, re.I)
        candidate = direct.group(1).strip(".,;") if direct else ""
        if candidate and os.path.isfile(candidate):
            path = candidate
    if not path:
        return None
    args: dict[str, Any] = {"path": path}
    args.update(_insert_extra_args(request))
    return {
        "name": "insert_3d_model",
        "arguments": args,
        "thinking": (
            f"You asked to import the saved .glb ({os.path.basename(path)}) into Studio. I will call "
            "insert_3d_model so it becomes a real MeshPart in the open place, then report the result."
        ),
    }


_IMAGE_NOUN_PATTERN = (
    r"\b(?:image|decal|icon|texture|sprite|illustration|painting|artwork|art|background|banner|backdrop|"
    r"logo|emblem|poster|wallpaper|mural|material|pattern)\b"
)
# An art ask that names only the asset kind ("draw a logo") still gets a usable painter subject.
_IMAGE_BARE_ART_SUBJECTS = {
    "logo": "game logo emblem",
    "emblem": "game emblem badge",
    "poster": "poster artwork",
    "wallpaper": "wallpaper background artwork",
    "mural": "mural painting artwork",
    "backdrop": "game backdrop artwork",
}
# Words that describe the asset, not what the texture is made of.
_IMAGE_TEXTURE_FILLER = r"(?:seamless|tileable|tiling|texture|textures|material|materials|pattern|patterns|surface)"
_IMAGE_EMPTY_TEXTURE_SUBJECTS = frozenset({
    "a", "an", "the", "my part", "a part", "the part", "part", "my model", "a model", "the model",
    "my mesh", "a mesh", "the mesh", "this part", "my object", "a object", "my block", "a block",
})


def _clean_image_subject(kind: str, subject: str) -> str:
    """Removes the asset noun from icon and texture subjects: "an icon for coins" becomes "coins"
    and "a seamless lava texture" becomes "lava". Plain decal and UI prompts keep their wording."""
    text = subject.strip()
    if kind not in ("texture", "icon"):
        return text[:700]
    asset_words = rf"(?:icon|icons|decal|decals|logo|logos|emblem|emblems|sprite|sprites|image|images|art|artwork|{_IMAGE_TEXTURE_FILLER})"
    for_for = re.match(rf"^(?:a\s+|an\s+|the\s+)?{asset_words}(?:\s+{asset_words})*\s+for\s+(.+)$", text, re.I)
    if for_for:
        text = for_for.group(1)
    if kind == "texture":
        text = re.sub(rf"\b{_IMAGE_TEXTURE_FILLER}\b", " ", text, flags=re.I)
        with_part = re.match(r"^(.*?)\s+with\s+(?:a\s+|an\s+|the\s+|some\s+)?(.+)$", text, re.I)
        if with_part and with_part.group(1).strip() and with_part.group(2).strip():
            # "a sword with a wood texture" names the material after the object: "wood surface for a sword".
            text = f"{with_part.group(2).strip()} surface for {with_part.group(1).strip()}"
    cleaned = re.sub(r"\s+", " ", text).strip(" .,:;!?-")
    if kind == "texture" and (not cleaned or cleaned.lower() in _IMAGE_EMPTY_TEXTURE_SUBJECTS):
        return "abstract surface"
    return cleaned[:700]


def _plan_image(request: str) -> dict[str, Any] | None:
    if not _is_command(request) or _GENERIC_CODE_WORDS.search(request):
        return None
    # "a pattern of floating platforms" is level design, not a texture.
    if re.search(r"\bpattern\s+of\s+(?:floating|moving|jumping|spinning|platforms?|obstacles?|enemies|enemy|spawns?|levels?|traps?|jumps?|patrols?)\b", request, re.I):
        return None
    noun = _IMAGE_NOUN_PATTERN
    if not re.search(noun, request, re.I):
        return None
    if not re.search(r"\b(?:generate|make|build|create|paint|draw|design|need|want|give\s+me|render)\b", request, re.I):
        return None
    if re.search(r"\b(?:gui|ui|screen|menu|panel)\b", request, re.I) and not re.search(r"\b(?:background|banner|icon|logo|emblem|image|texture|art|poster|wallpaper|mural|backdrop|decal|sprite)\b", request, re.I):
        return None
    subject = _extract_subject(request, noun)
    if not subject:
        bare = re.search(noun, request, re.I)
        subject = _IMAGE_BARE_ART_SUBJECTS.get(bare.group(0).lower(), "") if bare else ""
    if not subject:
        return None
    if re.match(r"^(?:on|in|at|above|behind|inside|under)\b", subject, re.I):
        bare = re.search(noun, request, re.I)
        if bare:
            # "paint a mural on my wall" kept only "on my wall": put the asset noun back in front.
            subject = f"{bare.group(0).lower()} {subject}"
    stripped = _strip_follow_clauses(_clean(request))
    tail_for = re.search(r"\bfor\s+(.+)$", stripped, re.I)
    if tail_for and not re.search(r"\bof\b", stripped, re.I):
        head_object = re.split(r"\bfor\b", stripped, maxsplit=1, flags=re.I)[0]
        head_object = re.sub(
            r"^(?:please\s+)?(?:(?:can|could|would|will)\s+(?:you|u)\s+)?"
            r"(?:generate|make|build|create|paint|draw|design|render|give\s+me|i\s+want|i\s+need)\s+(?:me\s+)?",
            "",
            head_object,
            flags=re.I,
        ).strip(" .,:;")
        tail = _extract_subject(tail_for.group(1), r"\b(?:decal|icon|texture|sprite|illustration|painting|artwork|art|background|banner|logo|emblem|image)\b")
        if head_object and tail:
            subject = f"{head_object} for {tail}"[:700]
    kind = "decal"
    if re.search(r"\b(?:texture|seamless|tileable|tiling|material|pattern)\b", request, re.I):
        kind = "texture"
    elif re.search(r"\bicon\b", request, re.I):
        kind = "icon"
    elif re.search(r"\b(?:ui|gui|hud|screen|background|wallpaper|backdrop|banner|menu|panel|mural)\b", request, re.I):
        kind = "ui"
    subject = _clean_image_subject(kind, subject)
    args: dict[str, Any] = {"prompt": subject, "kind": kind}
    if re.search(r"\b(?:transparent|cut\s*out|no\s+background|alpha)\b", request, re.I):
        args["transparent"] = True
    elif re.search(r"\b(?:keep\s+the\s+background|solid\s+background|not\s+transparent)\b", request, re.I):
        args["transparent"] = False
    size = re.search(r"\b(\d{3,4})\s*(?:px|pixels?)\b", request, re.I)
    if size:
        args["size"] = max(256, min(2048, int(size.group(1))))
    article = "an" if kind == "icon" else "a"
    return {"name": "generate_image", "arguments": args, "thinking": (
        f"You asked for {article} {kind} image asset ({subject}). I will call generate_image to paint it with the "
        "app's image pipeline and report the real saved PNG."
    )}


_SOUND_NOUN_RE = (
    r"\b(?:sound\s+effects?|soundtrack|sound|sfx|audio|music|ambience|ambient\s+loops?|ambient|loops?|"
    r"roar|growl|scream|howl|bark|meow|tune|melody|jingle|chime|ding|whoosh|beep|fanfare|instrumental|songs?|"
    r"clicks?|taps?)\b"
)
_SOUND_KIND_RULES: tuple[tuple[str, str], ...] = (
    ("music-loop", r"\b(?:music(?:al)?|song|tune|melody|soundtrack|theme|jingle|fanfare|instrumental|beat)\b"),
    ("ambience", r"\b(?:ambien\w*|forest|wind|rain|cave|ocean|river|night)\b"),
    ("roar", r"\broar(?:s|ing)?\b"),
    ("growl", r"\bgrowl(?:s|ing)?\b"),
    ("ui-click", r"\b(?:click|button|tap|select)\b"),
    ("ui-hover", r"\bhover\b"),
    ("ui-confirm", r"\b(?:confirm|accept|success|correct)\b"),
    ("ui-error", r"\b(?:error|wrong|denied|fail(?:ed|ure)?)\b"),
    ("ui-reward", r"\b(?:reward|level[- ]?up|victory|achievement)\b"),
    ("notification", r"\b(?:notification|notify|alert|ping|chime|ding|bell)\b"),
    ("sword-swing", r"\b(?:sword\s+swing|swing)\b"),
    ("sword-hit", r"\bsword\s+hit\b"),
    ("coin", r"\bcoins?\b|\bpickup\b"),
    ("jump", r"\bjump(?:ing)?\b"),
    ("land", r"\bland(?:ing)?\b"),
    ("footstep", r"\bfootsteps?\b|\bwalk(?:ing)?\s+(?:sound|step)\b"),
    ("explosion", r"\bexplosion\b|\bexplode\b|\bboom\b"),
    ("gunshot", r"\bgun\s*shot\b|\bgunshot\b|\bshots?\b|\bpistol\b|\brifle\b"),
    ("laser", r"\blaser\b|\bblaster\b"),
    ("punch", r"\bpunch\b|\bhit\b|\bstrike\b"),
    ("impact", r"\bimpact\b|\bcrash\b|\bslam\b|\bthud\b"),
    ("whoosh", r"\bwhoosh\b|\bswoosh\b|\bdash\b|\bswoop\b"),
    ("magic", r"\bmagic\b|\bspell\b|\bportal\b|\bcast\b"),
    ("powerup", r"\bpower[- ]?up\b|\bpowerup\b|\bbuff\b|\bheal\b"),
    ("fire", r"\bfire\b|\bflame\b|\btorch\b"),
    ("water", r"\bwater\b|\bsplash\b"),
    ("engine-start", r"\bignition\b"),
    ("engine", r"\bengine\b"),
    ("skid", r"\bskid\b|\bdrift\b"),
    ("horn", r"\bhorn\b"),
)


def _sound_subject(request: str) -> str:
    text = _strip_polite_prefix(_clean(request))
    text = re.sub(
        r"^(?:please\s+)?(?:generate|make|build|create|design|render|synthesize|give\s+me|i\s+want|i\s+need)\s+"
        r"(?:me\s+)?(?:a\s+|an\s+|the\s+|some\s+|new\s+)?",
        "",
        text,
        flags=re.I,
    )
    head = re.split(r"\b(?:for|in|to|when|with|that|on)\b", text, maxsplit=1)[0]
    had_length = bool(re.search(r"\b\d+(?:\.\d+)?\s*(?:seconds?|secs?|s)\b", head, re.I))
    phrase = re.sub(r"\b\d+(?:\.\d+)?\s*(?:seconds?|secs?|s)\b(?:\s+long)?\b", " ", head, flags=re.I)
    phrase = re.sub(r"\s+", " ", phrase).strip(" .,:;!?-")
    core = re.sub(_SOUND_NOUN_RE, " ", phrase, flags=re.I)
    core = re.sub(r"\b(?:the|a|an|some|new|please|me|roblox|local)\b", " ", core, flags=re.I)
    core = re.sub(r"\s+", " ", core).strip(" .,:;!?-")
    if not core and not had_length:
        tail = re.search(r"\bfor\s+(.+)$", text, re.I)
        if tail:
            tail_text = re.sub(
                r"^(?:a|an|the|my|our|this|that)\s+", "", _clean(tail.group(1)), flags=re.I
            ).strip(" .,:;!?-")
            core = re.sub(_SOUND_NOUN_RE, " ", tail_text, flags=re.I)
            core = re.sub(r"\s+", " ", core).strip(" .,:;!?-")
            if not core or re.fullmatch(r"(?i)ui|gui|hud|menu|screen|button", core):
                core = tail_text
    if re.fullmatch(r"(?i)ui|gui|hud|menu|screen|button", core):
        # "make a UI click sound" or "make a click sound for a button": keep the fuller phrase.
        core = phrase or core
    if not core:
        core = phrase
    return core[:160]


_UI_HEAD_NOUN_RE = re.compile(
    r"\b(?:ui|gui|hud|interface|screen|panel|settings?|options|inventory|leaderboard|shop|store|dialog(?:ue)?|menu)\b",
    re.I,
)


def _head_phrase(request: str) -> str:
    """The build target part of a request, before 'with', 'for' and similar tails."""
    return re.split(r"\b(?:with|for|showing|that|which)\b", _clean(request), maxsplit=1, flags=re.I)[0]


def _sound_is_target(request: str) -> bool:
    """True when the build target is an audio asset, not a screen that mentions sound."""
    head = _head_phrase(request)
    audio = list(re.finditer(_SOUND_NOUN_RE, head, re.I))
    screens = list(_UI_HEAD_NOUN_RE.finditer(head))
    if not audio:
        return False
    if not screens:
        return True
    return audio[-1].start() > screens[-1].start()


def _plan_sound(request: str) -> dict[str, Any] | None:
    if not _is_command(request) or _GENERIC_CODE_WORDS.search(request):
        return None
    # A screen that contains a music toggle or sound slider is a UI build, not a sound asset.
    if _UI_HEAD_NOUN_RE.search(_head_phrase(request)) and not _sound_is_target(request):
        return None
    # "make a click button" is a control, not a sound; "make a button click sound" is a sound.
    if re.search(r"\bbuttons?\b", request, re.I) and not re.search(r"\b(?:sound|sfx|audio|music)\b", request, re.I):
        return None
    if re.search(r"\b(?:when\s+(?:clicked|touched|pressed|activated|triggered)|on\s+(?:click|touch|press)|script|plays?\s+when|sound\s+system)\b", request, re.I):
        return None
    if not re.search(_SOUND_NOUN_RE, request, re.I):
        return None
    if not re.search(r"\b(?:generate|make|build|create|design|render|synthesize|need|want|give\s+me)\b", request, re.I):
        return None
    subject = _sound_subject(request)
    if not subject:
        return None
    args: dict[str, Any] = {"prompt": subject, "kind": "auto"}
    for kind, pattern in _SOUND_KIND_RULES:
        if re.search(pattern, request, re.I):
            args["kind"] = kind
            break
    if re.search(r"\b(?:retro|8[- ]?bit|chiptune|arcade)\b", request, re.I):
        args["style"] = "retro"
    elif re.search(r"\b(?:sci[- ]?fi|laser|robot|space|metallic|futuristic|alien)\b", request, re.I):
        args["style"] = "sci-fi"
    elif re.search(r"\b(?:cinematic|epic|movie|orchestral)\b", request, re.I):
        args["style"] = "cinematic"
    elif re.search(r"\b(?:organic|natural|soft|growl|roar)\b", request, re.I):
        args["style"] = "organic"
    elif re.search(r"\b(?:punchy|heavy|impact|explosion|gunshot)\b", request, re.I):
        args["style"] = "punchy"
    length = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b", request, re.I)
    if length:
        args["duration"] = max(0.08, min(12.0, float(length.group(1))))
    if re.search(r"\b(?:loop(?:ing|ed)?|seamless)\b", request, re.I) or args["kind"] in ("music-loop", "ambience"):
        args["loop"] = True
    return {"name": "generate_sound", "arguments": args, "thinking": (
        f"You asked for a sound ({subject}). I will call generate_sound to synthesize it on this PC and report "
        "the real saved WAV."
    )}


def _split_list(value: str) -> list[str]:
    raw = re.split(r"\s*(?:,|\band\b|\n)\s*", value.strip(" ."))
    return [re.sub(r"\s+", " ", part).strip(" .") for part in raw if part.strip(" .")][:12]


_UI_HEAD_ASSET_RE = re.compile(
    r"^(?:generate|make|build|create|paint|draw|design|render|give\s+me|i\s+need|i\s+want)\s+(?:me\s+)?"
    r"(?:(?:a|an|the|some|new)\s+)?(?!(?:with|and)\b)(?:[a-z0-9'-]+\s+){0,2}?"
    r"(?:image|decal|icon|texture|sprite|illustration|painting|artwork|art|background|backdrop|banner|logo|emblem|poster|wallpaper|mural|material|pattern)\b",
    re.I,
)
_SHOP_BUTTON_RE = re.compile(
    r"\b(?:shop|store)\s+(?:gui\s+|ui\s+)?button\b|\bbutton\b[^.\n]{0,30}\b(?:opens?|shows?|toggles?)\b[^.\n]{0,30}\b(?:shop|store)\b|"
    r"\b(?:opens?|shows?|toggles?)\b[^.\n]{0,25}\b(?:shop|store)\b[^.\n]{0,20}\bbutton\b",
    re.I,
)
_UI_ACCENTS = {
    "red": "#E5484D", "orange": "#F59E0B", "yellow": "#EAB308", "gold": "#D4A017",
    "green": "#22C55E", "teal": "#14B8A6", "cyan": "#06B6D4", "blue": "#3B82F6",
    "purple": "#8B5CF6", "violet": "#8B5CF6", "pink": "#EC4899",
}
_UI_COUNT_LIST_RE = re.compile(r"^\d+\s+(?:items?|slots?|rows?|entries|products?|upgrades?|tabs?)$", re.I)
_UI_DESCRIPTIVE_WORDS_RE = re.compile(
    r"\b(?:themes?|styles?|accents?|colou?rs?|backgrounds?|images?|banners?|logos?|icons?|titles?|subtitles?|headers?|footers?|"
    r"dark|light|clean|bold|red|orange|yellow|gold|green|teal|cyan|blue|purple|violet|pink|fancy|modern|minimal|cool|nice|"
    r"ui|gui|hud|interface|screens?|items?|lists?|grids?|layouts?)\b",
    re.I,
)


def _ui_title_text(value: str) -> str:
    clean = _clean(value).strip(" .,:;-")
    if not clean:
        return ""
    if clean.islower():
        clean = clean[:1].upper() + clean[1:]
    return clean[:40]


def _ui_take_span(pattern: str, text: str) -> tuple[re.Match[str] | None, str]:
    """Match one option phrase and return it with the remaining text."""
    match = re.search(pattern, text, re.I)
    if not match:
        return None, text
    remainder = (text[: match.start()] + " " + text[match.end() :]).strip()
    return match, remainder


def _ui_items_from_list(list_text: str, kind: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for raw in _split_list(list_text):
        label_text = raw.strip(" .")
        if not label_text or _UI_COUNT_LIST_RE.match(label_text):
            continue
        item: dict[str, Any] = {}
        if kind == "shop":
            price = re.match(
                r"^(.+?)\s*(?:[-\u2013\u2014:=]\s*|\s+for\s+|\s+costs?\s+|\s+at\s+|\s+)(\d[\d,]*)\s*(?:coins?|cash|gems?|gold|robux|\$)?$",
                label_text,
                re.I,
            )
            if price:
                item = {"label": _ui_title_text(price.group(1)) or price.group(1)[:40], "value": price.group(2)}
            else:
                item = {"label": _ui_title_text(label_text)[:40] or label_text[:40]}
        else:
            item = {"label": _ui_title_text(label_text)[:40] or label_text[:40]}
        if item.get("label") and item["label"].lower() not in {str(existing.get("label", "")).lower() for existing in items}:
            items.append(item)
        if len(items) >= 12:
            break
    return items


def _plan_ui(request: str) -> dict[str, Any] | None:
    if not _is_command(request):
        return None
    stripped = _strip_polite_prefix(_clean(request))
    # "create a UI background for a fantasy shop" or "design a banner for the main
    # menu" asks for an image asset, not a ScreenGui.
    if _UI_HEAD_ASSET_RE.match(stripped):
        return None
    # "make a shop GUI button" is the tested working shop-button recipe, not a static UI.
    if _SHOP_BUTTON_RE.search(request):
        return None
    # Audio requests often name a menu ("music for the main menu"); they are not UI builds.
    if _sound_is_target(request):
        return None
    if not re.search(
        r"\b(?:ui|gui|screen|interface|hud|menu|panel|dialog(?:ue)?\s+(?:box|ui|gui|screen)|"
        r"shop\s+(?:ui|gui|screen)|inventory\s+(?:ui|gui|screen)|leaderboard\s+(?:ui|gui|screen)|"
        r"settings\s+(?:ui|gui|screen)|quest\s+(?:ui|gui|screen|tracker))\b",
        request,
        re.I,
    ):
        return None
    if re.search(r"\b(?:health\s*bar|speed\s*pad|kill\s*brick|leader\s*stats|datastore|remote\s*event)\b", request, re.I):
        return None
    # "make a UI system" asks for reusable UI code, not one finished screen.
    if re.search(r"\b(?:systems?|frameworks?|librar(?:y|ies))\b", request, re.I):
        return None

    def kind_in(text: str) -> str:
        if re.search(r"\bshop\b|\bstore\b", text, re.I):
            return "shop"
        if re.search(r"\binventory\b|\bhotbar\b", text, re.I):
            return "inventory"
        if re.search(r"\bsettings?\b|\boptions\b", text, re.I):
            return "settings"
        if re.search(r"\bleaderboard\b|\branking\b|\btop\s+players?\b", text, re.I):
            return "leaderboard"
        if re.search(r"\bdialog(?:ue)?\b|\bspeaker\b|\bspeech\s+box\b", text, re.I):
            return "dialog"
        if re.search(r"\bhud\b|\bammo\b|\bcrosshair\b", text, re.I):
            return "hud"
        if re.search(r"\b(?:main\s+|title\s+|start\s+)?menu\b|\btitle\s+screen\b|\bstart\s+screen\b", text, re.I):
            return "menu"
        return ""

    # The screen kind comes from the head phrase, so a "Settings" button in a main
    # menu does not turn the menu into a settings screen.
    head = re.split(r"\bwith\b", request, maxsplit=1, flags=re.I)[0]
    kind = kind_in(head) or kind_in(request) or "panel"
    default_titles = {
        "shop": "Shop", "inventory": "Inventory", "settings": "Settings",
        "leaderboard": "Leaderboard", "dialog": "Dialogue", "hud": "HUD",
        "menu": "Main Menu", "panel": "Panel",
    }
    title = ""
    quoted_title = re.search(r"\b(?:called|named|titled)\s+(?:\"([^\"\n]{1,64})\"|'([^'\n]{1,64})')", request, re.I)
    if quoted_title:
        title = _clean(quoted_title.group(1) or quoted_title.group(2)).strip(" .,:;-")[:64]
    if not title:
        plain_title = re.search(
            r"\b(?:called|named|titled)\s+([^,\n]+?)(?=\s+with\b|\s+and\s+(?:buttons?|items?|tabs?|actions?)\b|$)",
            request,
            re.I,
        )
        if plain_title:
            title = _clean(plain_title.group(1)).strip(" .,:;-")[:64]
    if not title:
        title = default_titles[kind]
    if not title:
        title = default_titles[kind]
    if kind == "panel" and re.search(r"\bquests?\b", request, re.I):
        title = "Quest Tracker"
    args: dict[str, Any] = {"kind": kind, "title": title}

    work = request
    tabs_match, work = _ui_take_span(
        r"\bwith\s+(?:up\s+to\s+)?(?:one|two|three|four|five|\d+)?\s*tabs?(?:\s*:\s*|\s+)((?!and\b).+?)"
        r"(?=\s+with\b|\s+(?:and\s+)?(?:items?|buttons?|actions?|choices?)\b|$)",
        work,
    )
    if tabs_match:
        tabs: list[str] = []
        for part in _split_list(tabs_match.group(1)):
            part = re.sub(r"^and\s+", "", part, flags=re.I).strip()
            if not part or re.fullmatch(r"\d+", part) or _UI_COUNT_LIST_RE.match(part):
                continue
            tab = _ui_title_text(part)[:24]
            if tab and tab.lower() not in {existing.lower() for existing in tabs}:
                tabs.append(tab)
        if tabs:
            args["tabs"] = tabs[:5]
        work = re.sub(r"\band\s+(?=(?:items?|buttons?|actions?|choices?)\b)", "with ", work, flags=re.I)

    actions_match, work = _ui_take_span(
        r"\bwith\s+(?:buttons?|actions?|choices?)\s*:?\s+(.+?)(?=\s+with\b|\s+tabs?\b|$)", work
    )
    if not actions_match:
        actions_match, work = _ui_take_span(r"\bwith\s+(.+?)\s+(?:buttons?|actions?|choices?)\b(?=\s+with\b|$)", work)
    if actions_match:
        actions: list[str] = []
        for part in _split_list(actions_match.group(1)):
            action = re.sub(r"^(?:and\s+)?(?:a|an|the|one)\s+", "", part, flags=re.I)
            if _UI_COUNT_LIST_RE.match(re.sub(r"^and\s+", "", action, flags=re.I).strip()):
                continue
            action = re.sub(r"\s+(?:buttons?|actions?|choices?)$", "", action, flags=re.I).strip()
            action = _ui_title_text(action)[:32]
            if action and action.lower() not in {existing.lower() for existing in actions}:
                actions.append(action)
        if actions:
            args["actions"] = actions[:4]

    items_match, work = _ui_take_span(
        r"\bwith\s+(?:(?:items|products|upgrades|weapons|rewards|rows)\s*:?|item\s*:)\s*(.+?)(?=\s+with\b|$)", work
    )
    items: list[dict[str, Any]] = []
    if items_match:
        items = _ui_items_from_list(items_match.group(1), kind)
    elif kind in ("shop", "inventory"):
        bare, _ = _ui_take_span(r"\bwith\s+(.+?)(?=\s+with\b|$)", work)
        if bare:
            candidate = bare.group(1).strip()
            if not _UI_COUNT_LIST_RE.match(candidate) and not _UI_DESCRIPTIVE_WORDS_RE.search(candidate):
                parsed = _ui_items_from_list(candidate, kind)
                if len(parsed) >= 2 or (
                    len(parsed) == 1
                    and len(candidate.split()) <= 3
                    and not re.match(r"^(?:a|an|the|some)\b", candidate, re.I)
                ):
                    items = parsed
    elif kind == "hud":
        bare, _ = _ui_take_span(r"\bwith\s+(.+?)(?=\s+with\b|$)", work)
        if bare:
            candidate = bare.group(1).strip()
            if not _UI_COUNT_LIST_RE.match(candidate) and not _UI_DESCRIPTIVE_WORDS_RE.search(candidate):
                for label in _split_list(candidate):
                    clean_label = re.sub(r"^(?:a|an|the)\s+", "", label, flags=re.I)
                    if not clean_label or re.match(r"^(?:bar|meter|stat)s?$", clean_label, re.I):
                        continue
                    name = _ui_title_text(clean_label)
                    if name and name.lower() not in {str(item.get("label", "")).lower() for item in items}:
                        value = "100%" if re.search(
                            r"\b(?:health|hp|stamina|mana|energy|shield|xp|experience|armou?r)\b", name, re.I
                        ) else "0"
                        items.append({"label": name, "value": value})
    elif kind == "settings":
        bare, _ = _ui_take_span(r"\bwith\s+(.+?)(?=\s+with\b|$)", work)
        if bare:
            for part in _split_list(bare.group(1)):
                control_match = re.match(
                    r"^(?:(?:a|an|the)\s+)?(.+?)\s+(toggle|switch|checkbox|slider|slider\s+bar|drop[- ]?down|dropdown|selector|button)\b"
                    r"(?:\s+(?:for|on|to)\s+(.+))?$",
                    part,
                    re.I,
                )
                if not control_match:
                    continue
                label = _ui_title_text(control_match.group(1))
                word = control_match.group(2).lower()
                control = "slider" if word.startswith("slider") else ("toggle" if word in ("toggle", "switch", "checkbox") else "button")
                value = "On" if control == "toggle" else ("65%" if control == "slider" else "")
                item: dict[str, Any] = {"label": label, "control": control}
                if value:
                    item["value"] = value
                detail = _clean(control_match.group(3) or "")
                if detail:
                    item["detail"] = detail[:120]
                if label:
                    items.append(item)
                if len(items) >= 12:
                    break
    if items:
        args["items"] = items[:12]

    accent = re.search(r"#([0-9a-fA-F]{6})\b", request)
    if accent:
        args["accent"] = f"#{accent.group(1).upper()}"
    else:
        named_accent = re.search(
            r"\b(red|orange|yellow|gold|green|teal|cyan|blue|purple|violet|pink)\s+(?:accent|highlight|theme\s+colou?r)\b|"
            r"\b(?:accent|highlight)\s*(?:colou?r)?\s*(?:of|to|:|in)?\s*(red|orange|yellow|gold|green|teal|cyan|blue|purple|violet|pink)\b",
            request,
            re.I,
        )
        if named_accent:
            colour = (named_accent.group(1) or named_accent.group(2)).lower()
            args["accent"] = _UI_ACCENTS[colour]
    if re.search(r"\blight\s+(?:theme|mode|ui|style|colou?rs?)\b", request, re.I):
        args["theme"] = "light"
    elif re.search(r"\bdark\s+(?:theme|mode|ui|style|colou?rs?)\b", request, re.I):
        args["theme"] = "dark"
    if re.search(r"\b(?:bold|playful|chunky|flashy|big[- ]?budget)\b", request, re.I):
        args["style"] = "bold"
    return {"name": "build_ui", "arguments": args, "thinking": (
        f"You asked for a {kind} UI screen ({title}) while Studio is connected. I will call build_ui to create "
        "and insert the responsive ScreenGui into StarterGui, then report what Studio returned."
    )}


# ---------------------------------------------------------------- Studio recipe builds

_RECIPE_BUILD: dict[str, dict[str, Any]] = {
    "sprint": {"title": "Sprint system", "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeSprint")], "world": []},
    "double_jump": {"title": "Double jump", "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeDoubleJump")], "world": []},
    "dash": {"title": "Dash system", "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeDash")], "world": []},
    "health_bar": {"title": "Health bar", "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeHealthBar")], "world": []},
    "mobile_detect": {"title": "Mobile detection", "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeMobileDetect")], "world": []},
    "gui_shop_button": {"title": "Shop GUI button", "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeShopGui")], "world": []},
    "dialogue_system": {
        "title": "Dialogue system",
        "world": [{"kind": "part", "name": "DialogueNpc", "size": (2, 5, 2), "position": (0, 3, -14), "color": (230, 170, 90), "prompt": {"action": "Talk", "object": "Guide"}}],
        "scripts": [(0, "LocalScript", "StarterPlayerScripts", "ForgeDialogue")],
    },
    "inventory": {
        "title": "Inventory system",
        "scripts": [
            (0, "Script", "ServerScriptService", "ForgeInventoryServer"),
            (1, "LocalScript", "StarterPlayerScripts", "ForgeInventoryClient"),
        ],
        "world": [],
    },
    "leaderboard_top": {
        "title": "Top 10 coins leaderboard",
        "scripts": [
            (0, "Script", "ServerScriptService", "ForgeTopCoinsServer"),
            (1, "LocalScript", "StarterPlayerScripts", "ForgeTopCoinsClient"),
        ],
        "world": [],
    },
    "leaderboard": {"title": "Leaderboard", "scripts": [(0, "Script", "ServerScriptService", "ForgeLeaderboard")], "world": []},
    "save_multiple": {"title": "Multi-value player saves", "scripts": [(0, "Script", "ServerScriptService", "ForgeSaveMultiple")], "world": []},
    "pet_follow": {"title": "Pet follower", "scripts": [(0, "Script", "ServerScriptService", "ForgePetFollow")], "world": []},
    "teams_balance": {"title": "Auto-balanced teams", "scripts": [(0, "Script", "ServerScriptService", "ForgeTeams")], "world": []},
    "day_night": {"title": "Day and night cycle", "scripts": [(0, "Script", "ServerScriptService", "ForgeDayNight")], "world": []},
    "safe_zone": {
        "title": "Safe zone",
        "world": [{"kind": "part", "name": "SafeZone", "size": (40, 20, 40), "position": (0, 10, 0), "color": (90, 200, 120)}],
        "scripts": [(0, "Script", "ServerScriptService", "ForgeSafeZone")],
    },
    "keycard_door": {
        "title": "Keycard door",
        "world": [
            {"kind": "part", "name": "Door", "size": (6, 8, 1), "position": (0, 4, -20), "color": (120, 90, 60)},
            {"kind": "tool", "name": "Keycard", "color": (230, 190, 80)},
        ],
        "scripts": [(0, "Script", "part:Door", "ForgeKeycardDoor")],
    },
    "teleport_pad": {
        "title": "Teleport pad",
        "world": [
            {"kind": "part", "name": "TeleportPad", "size": (6, 1, 6), "position": (-10, 1, 0), "color": (110, 90, 230)},
            {"kind": "part", "name": "TeleportDestination", "size": (6, 1, 6), "position": (25, 3, 0), "color": (90, 200, 230)},
        ],
        "scripts": [(0, "Script", "part:TeleportPad", "ForgeTeleportPad")],
    },
    "speed_pad": {
        "title": "Speed boost pad",
        "world": [{"kind": "part", "name": "SpeedPad", "size": (6, 1, 6), "position": (0, 1, 0), "color": (80, 200, 255)}],
        "scripts": [(0, "Script", "part:SpeedPad", "ForgeSpeedPad")],
    },
    "jump_pad": {
        "title": "Jump pad",
        "world": [{"kind": "part", "name": "JumpPad", "size": (6, 1, 6), "position": (0, 1, 6), "color": (250, 170, 60)}],
        "scripts": [(0, "Script", "part:JumpPad", "ForgeJumpPad")],
    },
    "coin_pickup": {
        "title": "Coin pickup",
        "world": [{"kind": "part", "name": "Coin", "size": (2, 2, 2), "position": (0, 3, 8), "color": (250, 205, 60)}],
        "scripts": [(0, "Script", "part:Coin", "ForgeCoinPickup")],
    },
    "health_pack": {
        "title": "Health pack",
        "world": [{"kind": "part", "name": "HealthPack", "size": (2, 2, 2), "position": (4, 3, 8), "color": (80, 220, 120)}],
        "scripts": [(0, "Script", "part:HealthPack", "ForgeHealthPack")],
    },
    "health_regen": {
        "title": "Health regen",
        "world": [],
        "scripts": [(0, "Script", "ServerScriptService", "ForgeHealthRegen")],
    },
    "touch_door": {
        "title": "Touch door",
        "world": [{"kind": "part", "name": "AutoDoor", "size": (8, 8, 1), "position": (0, 4, -14), "color": (150, 110, 70)}],
        "scripts": [(0, "Script", "part:AutoDoor", "ForgeTouchDoor")],
    },
    "damage_trap": {
        "title": "Damage trap",
        "world": [{"kind": "part", "name": "Trap", "size": (8, 1, 8), "position": (0, 1, -8), "color": (200, 60, 60)}],
        "scripts": [(0, "Script", "part:Trap", "ForgeTrap")],
    },
    "checkpoint": {
        "title": "Checkpoint",
        "world": [{"kind": "part", "name": "Checkpoint", "size": (8, 1, 8), "position": (0, 1, 18), "color": (90, 200, 120)}],
        "scripts": [(0, "Script", "part:Checkpoint", "ForgeCheckpoint")],
    },
    "ladder": {
        "title": "Ladder",
        "world": [{"kind": "part", "name": "LadderBase", "size": (4, 1, 4), "position": (0, 1, 14), "color": (180, 140, 90)}],
        "scripts": [(0, "Script", "part:LadderBase", "ForgeLadder")],
    },
    "moving_platform": {
        "title": "Moving platform",
        "world": [{"kind": "part", "name": "MovingPlatform", "size": (10, 1, 10), "position": (0, 3, 26), "color": (120, 170, 230)}],
        "scripts": [(0, "Script", "part:MovingPlatform", "ForgeMovingPlatform")],
    },
    "conveyor_belt": {
        "title": "Conveyor belt",
        "world": [{"kind": "part", "name": "ConveyorBelt", "size": (8, 1, 20), "position": (18, 1, 0), "color": (95, 100, 115)}],
        "scripts": [(0, "Script", "part:ConveyorBelt", "ForgeConveyor")],
    },
    "spinner_part": {
        "title": "Spinning part",
        "world": [{"kind": "part", "name": "Spinner", "size": (4, 4, 4), "position": (10, 3, 12), "color": (250, 200, 80)}],
        "scripts": [(0, "Script", "part:Spinner", "ForgeSpinner")],
    },
    "sword_tool": {
        "title": "Sword tool",
        "world": [{"kind": "tool", "name": "Sword", "color": (200, 205, 215)}],
        "scripts": [(0, "Script", "tool:Sword", "ForgeSword")],
    },
    "kill_brick_point": {
        "title": "Kill brick with points",
        "world": [{"kind": "part", "name": "KillBrick", "size": (8, 1, 8), "position": (0, 1, -12), "color": (225, 60, 60)}],
        "scripts": [(0, "Script", "part:KillBrick", "ForgeKillBrick")],
    },
    "part_disappear": {
        "title": "Reward part that disappears",
        "world": [{"kind": "part", "name": "RewardPart", "size": (6, 1, 6), "position": (0, 1, 12), "color": (240, 200, 60)}],
        "scripts": [(0, "Script", "part:RewardPart", "ForgeRewardPart")],
    },
    "flashlight_tool": {
        "title": "Flashlight tool",
        "world": [{"kind": "tool", "name": "Flashlight", "color": (90, 90, 100)}],
        "scripts": [(0, "Script", "tool:Flashlight", "ForgeFlashlight")],
    },
    "projectile_tool": {
        "title": "Projectile tool",
        "world": [{"kind": "tool", "name": "Blaster", "color": (60, 140, 220)}],
        "scripts": [(0, "Script", "tool:Blaster", "ForgeBlaster")],
    },
    "quest_system": {
        "title": "Quest system",
        "world": [
            {"kind": "part", "name": "QuestGiver", "size": (2, 4, 2), "position": (0, 3, -18), "color": (170, 110, 230)},
            {"kind": "part", "name": "QuestItem", "key": "QuestItem1", "size": (2, 2, 2), "position": (-8, 2, -6), "color": (240, 200, 70)},
            {"kind": "part", "name": "QuestItem", "key": "QuestItem2", "size": (2, 2, 2), "position": (-3, 2, -8), "color": (240, 200, 70)},
            {"kind": "part", "name": "QuestItem", "key": "QuestItem3", "size": (2, 2, 2), "position": (3, 2, -8), "color": (240, 200, 70)},
            {"kind": "part", "name": "QuestItem", "key": "QuestItem4", "size": (2, 2, 2), "position": (8, 2, -6), "color": (240, 200, 70)},
            {"kind": "part", "name": "QuestItem", "key": "QuestItem5", "size": (2, 2, 2), "position": (0, 2, -11), "color": (240, 200, 70)},
        ],
        "scripts": [(0, "Script", "ServerScriptService", "ForgeQuestSystem")],
    },
}

_LONG_BRACKET_RE = re.compile(r"\](=*)\]")


def _lua_long_string(source: str) -> str:
    level = 1
    while True:
        close = "]" + ("=" * level) + "]"
        if close not in source and ("[" + ("=" * level) + "[") not in source:
            return "[" + ("=" * level) + "[\n" + source + "\n" + close
        level += 1


def _code_blocks(answer: str) -> list[str]:
    return [match.group(1).strip() for match in _FENCE_RE.finditer(answer or "")]


def _single_recipe_parts(recipe_id: str, request: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[str]] | None:
    entry = next((item for item in patterns.RECIPES if item[0] == recipe_id), None)
    if entry is None or recipe_id not in _RECIPE_BUILD:
        return None
    spec = _RECIPE_BUILD[recipe_id]
    try:
        answer, _thinking = entry[2](request, patterns._flags(request.lower()))
    except Exception:
        return None
    blocks = _code_blocks(answer)
    if not blocks:
        return None
    world = [dict(item) for item in spec["world"]]
    scripts: list[dict[str, Any]] = []
    for block_index, class_name, parent, script_name in spec["scripts"]:
        if block_index >= len(blocks):
            return None
        scripts.append({
            "className": class_name,
            "parent": parent,
            "name": script_name,
            "source": blocks[block_index],
        })
    return world, [], scripts, [spec["title"]]


def studio_build_plan(request: str) -> dict[str, Any] | None:
    """Build one execute_luau payload that installs supported recipe scripts in Studio."""
    if not _is_command(request):
        return None
    recipe = patterns.match_recipe(request)
    if not recipe:
        return None
    ids = [item for item in str(recipe.get("id") or "").split("+") if item]
    if not ids or any(item not in _RECIPE_BUILD for item in ids):
        return None
    world: list[dict[str, Any]] = []
    scripts: list[dict[str, Any]] = []
    titles: list[str] = []
    used_script_names: set[str] = set()
    used_world_names: set[str] = set()
    for recipe_id in ids:
        built = _single_recipe_parts(recipe_id, request)
        if built is None:
            return None
        recipe_world, _unused, recipe_scripts, recipe_titles = built
        for item in recipe_world:
            if item["name"] not in used_world_names:
                used_world_names.add(item["name"])
                world.append(item)
        for item in recipe_scripts:
            script = dict(item)
            base = script["name"]
            suffix = 2
            while script["name"] in used_script_names:
                script["name"] = f"{base}{suffix}"
                suffix += 1
            used_script_names.add(script["name"])
            scripts.append(script)
        titles.extend(recipe_titles)
    if not scripts:
        return None
    code = _installer_code(world, scripts)
    paths: list[str] = []
    for item in world:
        if item["kind"] == "part":
            paths.append(f"Workspace.{item['name']}")
        else:
            paths.append(f"StarterPack.{item['name']}")
    for script in scripts:
        parent = script["parent"]
        if parent.startswith("part:"):
            paths.append(f"Workspace.{parent.split(':', 1)[1]}.{script['name']} ({script['className']})")
        elif parent.startswith("tool:"):
            paths.append(f"StarterPack.{parent.split(':', 1)[1]}.{script['name']} ({script['className']})")
        else:
            paths.append(f"{parent}.{script['name']} ({script['className']})")
    return {
        "id": "+".join(ids),
        "title": " and ".join(titles),
        "code": code,
        "paths": paths,
    }


def studio_game_plan(request: str) -> dict[str, Any] | None:
    """Build one execute_luau payload that installs a complete starter game: map, server Script and client HUD."""
    if not _is_command(request):
        return None
    game = forge_games.match_full_game(request)
    if not game:
        return None
    scripts = forge_games.game_scripts(game)
    return {
        "id": f"game-{game['id']}",
        "title": game["title"],
        "code": _installer_code([], scripts, setup=game["setup"]),
        "paths": list(game["paths"]),
        "setup": game["setup"],
        "scripts": scripts,
    }


def _installer_code(world: list[dict[str, Any]], scripts: list[dict[str, Any]], setup: str = "") -> str:
    lines: list[str] = [
        "-- StudioForge Forge V1.0 installer: creates the checked recipe scripts in this place.",
        'local ServerScriptService = game:GetService("ServerScriptService")',
        # StarterPlayerScripts is a child of StarterPlayer, not a service; GetService would error.
        'local StarterPlayer = game:GetService("StarterPlayer")',
        'local StarterPlayerScripts = StarterPlayer:WaitForChild("StarterPlayerScripts")',
        'local StarterPack = game:GetService("StarterPack")',
        'local Workspace = game:GetService("Workspace")',
        "local created = {}",
        "local function remember(inst)",
        "    table.insert(created, inst:GetFullName())",
        "end",
        "local function putScript(className, scriptName, parent, source)",
        "    local existing = parent:FindFirstChild(scriptName)",
        "    if existing and existing:IsA(className) then",
        "        existing.Source = source",
        "        remember(existing)",
        "        return existing",
        "    end",
        "    if existing then",
        '        scriptName = scriptName .. "_Forge"',
        "    end",
        '    local item = Instance.new(className)',
        "    item.Name = scriptName",
        "    item.Source = source",
        "    item.Parent = parent",
        "    remember(item)",
        "    return item",
        "end",
        "local function putPart(partName, size, position, color)",
        "    local existing = Workspace:FindFirstChild(partName)",
        '    if existing and existing:IsA("BasePart") then',
        "        remember(existing)",
        "        return existing",
        "    end",
        '    local part = Instance.new("Part")',
        "    part.Name = partName",
        "    part.Anchored = true",
        "    part.Size = size",
        "    part.CFrame = CFrame.new(position)",
        "    part.Color = color",
        "    part.Material = Enum.Material.SmoothPlastic",
        "    part.TopSurface = Enum.SurfaceType.Smooth",
        "    part.BottomSurface = Enum.SurfaceType.Smooth",
        "    part.Parent = Workspace",
        "    remember(part)",
        "    return part",
        "end",
        "local function putPrompt(parent, actionText, objectText)",
        '    local existing = parent:FindFirstChildOfClass("ProximityPrompt")',
        "    if existing then",
        "        existing.ActionText = actionText",
        "        existing.ObjectText = objectText",
        "        existing.Enabled = true",
        "        return existing",
        "    end",
        '    local prompt = Instance.new("ProximityPrompt")',
        "    prompt.ActionText = actionText",
        "    prompt.ObjectText = objectText",
        "    prompt.HoldDuration = 0",
        "    prompt.MaxActivationDistance = 10",
        "    prompt.Enabled = true",
        "    prompt.Parent = parent",
        "    return prompt",
        "end",
        "local function putTool(toolName, color)",
        "    local existing = StarterPack:FindFirstChild(toolName)",
        '    if existing and existing:IsA("Tool") then',
        "        remember(existing)",
        "        return existing",
        "    end",
        '    local tool = Instance.new("Tool")',
        "    tool.Name = toolName",
        "    tool.RequiresHandle = true",
        "    tool.CanBeDropped = false",
        '    local handle = Instance.new("Part")',
        '    handle.Name = "Handle"',
        "    handle.Size = Vector3.new(1, 1, 2)",
        "    handle.Color = color",
        "    handle.Parent = tool",
        "    tool.Parent = StarterPack",
        "    remember(tool)",
        "    return tool",
        "end",
    ]
    if setup:
        # The map setup lives in its own do block, so its locals cannot clash with the helpers above.
        lines.append("-- Map setup for this game: creates the parts, folders and attributes the game scripts use.")
        lines.append("do")
        lines.extend(setup.rstrip().splitlines())
        lines.append("end")
    refs: dict[str, str] = {}
    for index, item in enumerate(world, start=1):
        safe = re.sub(r"[^A-Za-z0-9_]", "", item["name"])
        var = f"v{safe}{index}"
        refs[item.get("key") or item["name"]] = var
        refs.setdefault(item["name"], var)
        if item["kind"] == "part":
            size = ", ".join(_number_text(value) for value in item["size"])
            pos = ", ".join(_number_text(value) for value in item["position"])
            color = ", ".join(str(int(value)) for value in item["color"])
            lines.append(f'local {var} = putPart("{item["name"]}", Vector3.new({size}), Vector3.new({pos}), Color3.fromRGB({color}))')
            prompt = item.get("prompt")
            if isinstance(prompt, dict):
                action = json.dumps(str(prompt.get("action") or "Use"))
                obj = json.dumps(str(prompt.get("object") or item["name"]))
                lines.append(f"putPrompt({var}, {action}, {obj})")
        else:
            color = ", ".join(str(int(value)) for value in item["color"])
            lines.append(f'local {var} = putTool("{item["name"]}", Color3.fromRGB({color}))')
    for script in scripts:
        parent = script["parent"]
        if parent.startswith("part:"):
            parent_expr = refs.get(parent.split(":", 1)[1], "Workspace")
        elif parent.startswith("tool:"):
            parent_expr = refs.get(parent.split(":", 1)[1], "StarterPack")
        else:
            parent_expr = parent
        lines.append(
            f'putScript("{script["className"]}", "{script["name"]}", {parent_expr}, {_lua_long_string(script["source"])})'
        )
    lines.append('print("StudioForge built: " .. table.concat(created, ", "))')
    return "\n".join(lines)


def _number_text(value: float) -> str:
    rounded = round(float(value), 3)
    if abs(rounded - round(rounded)) < 1e-9:
        return str(int(round(rounded)))
    return f"{rounded:g}"


def _plan_full_game_build(request: str) -> dict[str, Any] | None:
    plan = studio_game_plan(request)
    if plan is None:
        return None
    return {
        "name": "execute_luau",
        "arguments": {"code": plan["code"], "datamodel_type": "Edit"},
        "thinking": (
            f"You asked to make a {plan['title'].lower()}. I will call execute_luau in Edit mode to install the complete "
            "starter game in the connected Studio place: the map setup, a server Script that owns the state, saving and "
            "rewards, and a client LocalScript that builds the HUD and talks to the server. Then I will report the real "
            "Studio result and the scripts it created."
        ),
        "_build": plan,
    }


def _plan_recipe_build(request: str) -> dict[str, Any] | None:
    plan = studio_build_plan(request)
    if plan is None:
        return None
    return {
        "name": "execute_luau",
        "arguments": {"code": plan["code"], "datamodel_type": "Edit"},
        "thinking": (
            f"You asked me to build {plan['title']} in the connected Studio place. I will call execute_luau in "
            "Edit mode with the tested local recipe installer, then report the real Studio result."
        ),
        "_build": plan,
    }


def _plan_run_user_code(request: str) -> dict[str, Any] | None:
    if not _is_command(request):
        return None
    blocks = _code_blocks(request)
    if not blocks:
        return None
    if not re.search(r"\b(?:run|execute|test|try)\b[^.\n]{0,50}\b(?:code|script|it|this|in\s+studio|in\s+roblox)\b", request, re.I):
        return None
    mode = "Edit"
    if re.search(r"\b(?:in|on)\s+(?:the\s+)?server\b|\bserver\s+mode\b", request, re.I):
        mode = "Server"
    elif re.search(r"\b(?:in|on)\s+(?:the\s+)?client\b|\bclient\s+mode\b", request, re.I):
        mode = "Client"
    return {
        "name": "execute_luau",
        "arguments": {"code": "\n\n".join(blocks), "datamodel_type": mode},
        "thinking": (
            f"You asked me to run the Luau you pasted in Studio ({mode} mode). I will call execute_luau with your "
            "exact code snippet and report the real result."
        ),
    }


def _quoted_target(request: str, verbs: str, nouns: str) -> str:
    match = re.search(
        rf"\b(?:{verbs})\s+(?:the\s+)?(?:{nouns})\s+(?:named|called|at|in)?\s*[\"'`]?(.+?)[\"'`]?\s*(?:in\s+studio|please)?[?.!]*$",
        request,
        re.I,
    )
    if not match:
        return ""
    value = match.group(1).strip(" .,:;\"'`")
    value = re.sub(r"^(?:named|called|at|in)\s+", "", value, flags=re.I)
    return value[:160]


_STUDIO_ROOTS = {
    "workspace": "Workspace", "players": "Players", "lighting": "Lighting", "replicatedstorage": "ReplicatedStorage",
    "serverstorage": "ServerStorage", "serverscriptservice": "ServerScriptService", "startergui": "StarterGui",
    "starterpack": "StarterPack", "starterplayer": "StarterPlayer", "soundservice": "SoundService",
    "textchatservice": "TextChatService", "materialservice": "MaterialService", "debris": "Debris",
    "teams": "Teams", "chat": "Chat", "localization": "Localization",
}


def _instance_path(raw: str) -> str:
    """Normalize a typed instance path such as Workspace.SpawnLocation to game.Workspace.SpawnLocation."""
    value = (raw or "").strip().strip('"\'`').rstrip(".,;:!?)")
    parts = value.split(".")
    if parts and parts[0].lower() == "game":
        parts = parts[1:]
    if not parts or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", parts[0]):
        return ""
    root = _STUDIO_ROOTS.get(parts[0].lower())
    if root:
        parts[0] = root
    return "game." + ".".join(parts)


def _plan_studio_read(request: str) -> dict[str, Any] | None:
    if not _is_command(request):
        return None
    if re.search(r"\b(?:get\s+studio\s+state|show\s+(?:me\s+)?(?:the\s+)?studio\s+state|inspect\s+(?:the\s+|my\s+)?(?:place|game|studio|scene)|what(?:'s|\s+is)\s+(?:in|open\s+in)\s+(?:my|the)\s+(?:place|game|studio|workspace)|what(?:'s|\s+is)\s+(?:currently\s+)?open\s+in\s+(?:studio|roblox))\b", request, re.I):
        return {"name": "get_studio_state", "arguments": {}, "thinking": (
            "You asked what is in the connected Studio place. I will call get_studio_state to read the real place "
            "state and open scripts, then summarize what Studio returns."
        )}
    if re.search(r"\b(?:read|check|show|get|what(?:'s|\s+is)|any|see)\b[^.\n]{0,30}\b(?:console|output|errors?|logs?|warnings?)\b", request, re.I) and re.search(r"\b(?:console|output|errors?|logs?)\b", request, re.I):
        if not re.search(r"\b(?:print|log|warn|write)\b", request, re.I):
            return {"name": "get_console_output", "arguments": {}, "thinking": (
                "You asked about the Studio Output window. I will call get_console_output and report the real "
                "errors or messages it returns."
            )}
    if re.search(r"\b(?:take|capture|grab|show|get)\b[^.\n]{0,40}\b(?:screenshot|screen\s*shot|screen\s+capture|viewport\s+capture)\b", request, re.I) or re.search(r"\bwhat\s+does\s+(?:the\s+)?(?:viewport|game|screen)\s+look\s+like\b", request, re.I):
        return {"name": "screen_capture", "arguments": {"capture_id": "ForgeCapture"}, "thinking": (
            "You asked to see the Studio viewport. I will call screen_capture and return the real capture."
        )}
    if re.search(r"\b(?:stop|end|finish)\b[^.\n]{0,30}\b(?:playtest|play\s*test|playing|play\s+mode|play|game\s+test)\b", request, re.I):
        return {"name": "start_stop_play", "arguments": {"is_start": False}, "thinking": (
            "You asked to stop the playtest. I will call start_stop_play with is_start false and report the result."
        )}
    if re.search(r"\b(?:start|begin|play)\b[^.\n]{0,30}\b(?:playtest|play\s*test|playing|play\s+mode|the\s+game|it)\b", request, re.I) and not re.search(r"\b(?:how|why|what)\b", request, re.I):
        return {"name": "start_stop_play", "arguments": {"is_start": True}, "thinking": (
            "You asked to start a playtest in Studio. I will call start_stop_play with is_start true and report "
            "the real result."
        )}
    if re.search(r"\b(?:search|find|look\s+for)\b[^.\n]{0,30}\b(?:game\s+tree|in\s+(?:the\s+)?(?:place|game|workspace)|instances?)\b", request, re.I):
        target = _quoted_target(request, r"search|find|look\s+for", r"game\s+tree|in\s+(?:the\s+)?(?:place|game|workspace)|instances?")
        target = re.sub(r"^for\s+", "", target, flags=re.I).strip()
        args: dict[str, Any] = {"datamodel_type": "Edit"}
        # Only pass a real dotted instance path; a search phrase is not a path.
        looks_like_path = target.lower().startswith("game.") or "/" in target or "." in target
        candidate = target if target.lower().startswith("game.") else (f"game.{target.replace('/', '.')}" if target else "")
        if looks_like_path and candidate and re.fullmatch(r"game(?:\.[A-Za-z0-9_]+)+", candidate):
            args["path"] = candidate
        return {"name": "search_game_tree", "arguments": args, "thinking": (
            "You asked me to search the connected game tree. I will call search_game_tree and report what Studio returns."
        )}
    read_script = re.search(r"\b(?:read|open|show|get|look\s+up)\s+[\"'`]?([A-Za-z0-9_./]+)[\"'`]?\s+script\b", request, re.I)
    if read_script and read_script.group(1).strip(" .,:;\"'`").lower() in {"the", "a", "an", "script"}:
        read_script = None
    if not read_script:
        read_script = re.search(r"\b(?:read|open|show|get|look\s+up)\b[^.\n]{0,20}\bscript\b[^.\n]{0,10}?(?:named|called|at)?\s*[\"'`]?([A-Za-z0-9_./\"' -]{2,120})[\"'`]?\s*(?:in\s+studio|please)?[?.!]*$", request, re.I)
    if read_script and not re.search(r"\b(?:how|why|when|where)\b", request, re.I) and not re.search(r"\bwhat\b.*\?", request, re.I):
        target = read_script.group(1).strip(" .,:;\"'`")
        target = re.sub(r"^(?:named|called|at)\s+", "", target, flags=re.I).strip()
        target = re.sub(r"\s+(?:contents?|code|source)$", "", target, flags=re.I).strip()
        if target and target.lower() not in {"the", "a", "my", "it", "code", "script"}:
            return {"name": "script_read", "arguments": {"target_file": target, "should_read_entire_file": True}, "thinking": (
                f"You asked me to read the script {target}. I will call script_read and show what Studio returns."
            )}
    grep_match = re.search(r"\b(?:search|grep|find)\b[^.\n]{0,20}\bscripts?\b\s+(?:for|containing)\s+[\"'`]?(.+?)[\"'`]?\s*(?:in\s+studio|please)?[?.!]*$", request, re.I)
    if grep_match:
        query = grep_match.group(1).strip(" .,:;\"'`")
        if query:
            return {"name": "script_grep", "arguments": {"keywords": query, "datamodel_type": "Edit"}, "thinking": (
                f"You asked me to search script contents for {query}. I will call script_grep and report the real matches."
            )}
    search_match = re.search(r"\b(?:find|search)\b[^.\n]{0,20}\bscripts?\b\s+(?:named|called|matching)?\s*[\"'`]?(.+?)[\"'`]?\s*(?:in\s+studio|please)?[?.!]*$", request, re.I)
    if search_match and not grep_match:
        query = search_match.group(1).strip(" .,:;\"'`")
        if query and query.lower() not in {"for", "in", "the", "my", "all"}:
            return {"name": "script_search", "arguments": {"keywords": query, "datamodel_type": "Edit"}, "thinking": (
                f"You asked me to find scripts named {query}. I will call script_search and report the real matches."
            )}
    if re.search(r"\b(?:how|why|when|where)\b", request, re.I):
        return None
    inspect_match = re.search(
        r"\b(?:inspect|examine|describe)\s+(?:the\s+)?(?:instance\s+)?(game\.[A-Za-z0-9_.]+|[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\b"
        r"|\b(?:show|get|what\s+are|list)\b[^.\n]{0,25}\b(?:properties|children|details)\s+of\s+(?:the\s+)?(?:instance\s+)?"
        r"(game\.[A-Za-z0-9_.]+|[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\b",
        request,
        re.I,
    )
    if inspect_match:
        path = _instance_path(inspect_match.group(1) or inspect_match.group(2) or "")
        if path:
            return {"name": "inspect_instance", "arguments": {"path": path}, "thinking": (
                f"You asked me to inspect {path} in the connected place. I will call inspect_instance and summarize the "
                "real properties and children Studio returns."
            )}
    asset_search = re.search(
        r"\b(?:search|find|look\s+(?:for|up))\b[^.\n]{0,45}\b(?:asset\s+(?:library|store)|creator\s+store|toolbox|marketplace)\b"
        r"\s*(?:for|matching)?\s*(.+?)\s*(?:in\s+studio|please)?[?.!]*$",
        request,
        re.I,
    ) or re.search(
        r"\b(?:search|find|look\s+for)\b\s+(?:a\s+|an\s+|some\s+)?(.+?)\s+(?:in|from|on)\s+(?:the\s+)?"
        r"(?:creator\s+store|asset\s+library|toolbox|marketplace)\b",
        request,
        re.I,
    )
    if asset_search:
        query = re.sub(r"^(?:for|matching)\s+", "", asset_search.group(1).strip(), flags=re.I).strip(" .,:;\"'`")
        query = re.sub(r"^(?:a|an|some|the)\s+", "", query, flags=re.I).strip()
        if query:
            return {"name": "search_asset", "arguments": {"query": query[:120]}, "thinking": (
                f"You asked me to search the Creator Store for {query}. I will call search_asset and list the real assets "
                "Studio returns."
            )}
    insert_asset = re.search(
        r"\b(?:insert|add|place|put|use)\b[^.\n]{0,30}\b(?:creator\s+store\s+|marketplace\s+|library\s+)?asset\b[^.\n]{0,15}?#?(\d{5,15})\b"
        r"|\b(?:insert|add|place|put)\b[^.\n]{0,20}\b(?:asset|model)\s+(?:id\s+)?#?(\d{5,15})\b",
        request,
        re.I,
    )
    if insert_asset and not re.search(r"\.glb\b|3d\s+model", request, re.I):
        asset_id = insert_asset.group(1) or insert_asset.group(2)
        return {"name": "insert_asset", "arguments": {"assetId": asset_id}, "thinking": (
            f"You asked me to insert Creator Store asset {asset_id} into the place. I will call insert_asset and report "
            "what Studio returns, including any approval prompt."
        )}
    url_match = re.search(r"(https?://[^\s\"'<>]+)", request)
    if url_match and re.search(r"\b(?:fetch|get|read|open|download|grab|load|curl|http_get)\b", request, re.I):
        url = url_match.group(1).rstrip(".,;:!?)")
        return {"name": "http_get", "arguments": {"url": url}, "thinking": (
            f"You asked me to read {url}. I will call http_get and summarize what the page returns."
        )}
    return None


_WEB_SEARCH_VERB_RE = re.compile(
    r"\b(?:search(?:\s+the)?\s+(?:web|internet|online|net)|web\s+search|google|"
    r"look\s+(?:it\s+)?up\b[^.?!\n]{0,80}?\b(?:online|on\s+the\s+(?:web|internet))\b|"
    r"browse\s+(?:the\s+)?(?:web|internet|online)|"
    r"(?:use|access|go\s+on|check)\s+(?:the\s+)?(?:internet|web|online)|"
    r"find\b[^.\n]{0,80}?\b(?:online|on\s+the\s+(?:web|internet)))\b",
    re.I,
)


def _web_search_query(request: str) -> str:
    text = _clean(request)
    # "search the web for X and edit my script" searches X, then the next planner step can edit.
    text = re.split(
        r"\s+(?:and\s+then|then|and)\s+(?=(?:edit|update|change|modify|create|make|build|write|add|fix|patch|insert|read|run|open|use)\b)",
        text,
        maxsplit=1,
        flags=re.I,
    )[0].strip()
    query = ""
    for pattern in (
        r"^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search(?:\s+the)?\s+(?:web|internet|online|net)|web\s+search|search\s+online)\s*(?:for\s+)?(.+)$",
        r"^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:look\s+(?:it\s+)?up|google|search\s+for)\s+(.+)$",
        r"^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:use|access|check|browse)\s+(?:the\s+)?(?:internet|web|online)\s+(?:to\s+|for\s+)?(.+)$",
        r"^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?find\s+(.+)\s+(?:online|on\s+the\s+(?:web|internet))$",
    ):
        match = re.match(pattern, text, re.I)
        if not match:
            continue
        query = match.group(1).strip(" .,:;?!\"'`")
        query = re.sub(r"^(?:for|about)\s+", "", query, flags=re.I).strip()
        query = re.sub(r"\s+(?:on|in)\s+(?:the\s+)?(?:web|internet|online)\b.*$", "", query, flags=re.I)
        query = re.sub(r"\s+(?:online|on\s+the\s+(?:internet|web))\b.*$", "", query, flags=re.I)
        break
    if not query:
        query = _WEB_SEARCH_VERB_RE.sub(" ", text, count=1)
        query = re.sub(r"^\s*(?:for|about|to\s+(?:check|find|see))?\s*", "", query, flags=re.I)
        query = re.sub(r"\s+(?:online|on\s+the\s+(?:internet|web))\b.*$", "", query, flags=re.I)
        query = query.strip(" .,:;?!\"'`")
    return query[:240].rstrip()


def _web_search_requested(request: str) -> bool:
    raw = _clean(request)
    if not _WEB_SEARCH_VERB_RE.search(raw):
        return False
    if re.match(r"^(?:can|could|would|will)\s+(?:you|u)\b", raw, re.I):
        return True
    # A how-to or question about search is not a search command, but "search the web for how to ..." is.
    if re.match(r"^(?:how|what|why|when|where|who|which|does|do|is|are|should|explain|describe|teach|tell\s+me)\b", raw, re.I):
        return False
    return True


def _plan_web_search(request: str) -> dict[str, Any] | None:
    if not _web_search_requested(request):
        return None
    query = _web_search_query(request)
    if len(query) < 2:
        return None
    return {
        "name": "web_search",
        "arguments": {"query": query},
        "thinking": (
            f"You asked me to search the internet for {query}. I will call web_search with StudioForge "
            "Search and summarize the real sources it returns."
        ),
    }


_SCRIPT_STOP_WORDS = {
    "the", "a", "an", "my", "this", "that", "new", "named", "called", "in", "of", "to", "for",
    "with", "and", "from", "on", "at", "by", "please", "script", "code", "file", "inside",
    "replace", "change", "edit", "update", "modify", "fix", "patch", "multi", "make", "create",
}


def _multi_edit_pairs(raw_request: str) -> list[dict[str, str]]:
    verb_re = re.compile(
        r"\b(?:replace|change|swap|update|edit|modify|patch)\s+(?:the\s+)?(?:(?:text|string|line|code|all)\s+)?"
        r"#?([`\"'])(.+?)\1\s+(?:with|to|into)\s+#?([`\"'])(.*?)\3",
        re.S | re.I,
    )
    bare_re = re.compile(
        r"(?<![`\"'])#?([`\"'])(.+?)\1\s+(?:with|to|into)\s+#?([`\"'])(.*?)\3",
        re.S | re.I,
    )
    raw = raw_request or ""
    first = verb_re.search(raw)
    if not first:
        return []
    found: list[tuple[str, str]] = [(first.group(2), first.group(4))]
    for match in bare_re.finditer(raw, first.end()):
        found.append((match.group(2), match.group(4)))
    pairs: list[dict[str, str]] = []
    for old, new in found:
        if old == new:
            continue
        pairs.append({"old_string": old, "new_string": new})
    return pairs


def _script_parent_path(request: str, class_name: str) -> str:
    explicit = re.search(
        r"\b(StarterPlayer\.StarterPlayerScripts|StarterPlayer\.StarterCharacterScripts|StarterPlayerScripts|"
        r"StarterCharacterScripts|ServerScriptService|ServerStorage|ReplicatedStorage|ReplicatedFirst|"
        r"StarterGui|StarterPack|Workspace)\b",
        request,
        re.I,
    )
    if explicit:
        parent = explicit.group(1)
        if parent in ("StarterPlayerScripts", "StarterCharacterScripts"):
            parent = f"StarterPlayer.{parent}"
        return parent
    if class_name == "LocalScript":
        return "StarterPlayer.StarterPlayerScripts"
    if class_name == "ModuleScript":
        return "ReplicatedStorage"
    return "ServerScriptService"


def _plan_multi_edit(request: str, raw_request: str) -> dict[str, Any] | None:
    if not _is_command(request) or not re.search(r"\b(?:script|localscript|modulescript)\b", request, re.I):
        return None
    blocks = _code_blocks(raw_request)
    new_match = re.search(
        r"\b(?:create|make|add|write|new)\b[^.\n]{0,60}?\b(LocalScript|ModuleScript|Script)\b"
        r"(?:\s+(?:named|called)\s*[`\"']?([A-Za-z_][A-Za-z0-9_]*)[`\"']?)?",
        request,
        re.I,
    )
    if new_match and blocks and not re.search(r"\b(?:replace|swap)\b", request, re.I):
        raw_class = new_match.group(1).lower()
        class_name = "LocalScript" if raw_class == "localscript" else "ModuleScript" if raw_class == "modulescript" else "Script"
        name = new_match.group(2) or ""
        if not name:
            named = re.search(r"\b(?:named|called)\s*[`\"']?([A-Za-z_][A-Za-z0-9_]*)[`\"']?", request, re.I)
            name = named.group(1) if named else ""
        if not name or name.lower() in _SCRIPT_STOP_WORDS:
            name = f"Forge{class_name}"
        parent = _script_parent_path(request, class_name)
        return {
            "name": "multi_edit",
            "arguments": {
                "file_path": f"game.{parent}.{name}",
                "className": class_name,
                "datamodel_type": "Edit",
                "edits": [{"old_string": "", "new_string": blocks[0]}],
            },
            "thinking": (
                f"You asked me to create a {class_name} named {name} in {parent}. I will call multi_edit with your "
                "exact code and report what Studio returns."
            ),
        }
    pairs = _multi_edit_pairs(raw_request)
    if not pairs:
        return None
    target = ""
    dotted = re.search(r"\b(game\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)\b", request)
    if dotted:
        target = dotted.group(1)
    if not target:
        for pattern in (
            r"\b(?:script|LocalScript|ModuleScript)\s+(?:named\s+|called\s+)?[`\"']?([A-Za-z_][A-Za-z0-9_./]*)[`\"']?",
            r"\b([A-Za-z_][A-Za-z0-9_]*)\s+(?:LocalScript|ModuleScript|Script)\b",
            r"\b(?:edit|update|modify|fix|patch)\s+(?:the\s+)?(?:LocalScript|ModuleScript|Script)?\s*[`\"']?([A-Za-z_][A-Za-z0-9_./]*)[`\"']?",
        ):
            match = re.search(pattern, request, re.I)
            if match and match.group(1).lower() not in _SCRIPT_STOP_WORDS:
                target = match.group(1)
                break
    if not target or target.lower() in _SCRIPT_STOP_WORDS:
        return None
    if "LocalScript" in target:
        class_name = "LocalScript"
        target = target.replace("LocalScript", "").strip(".")
    elif "ModuleScript" in target:
        class_name = "ModuleScript"
        target = target.replace("ModuleScript", "").strip(".")
    elif re.search(r"\bLocalScript\b", request, re.I):
        class_name = "LocalScript"
    elif re.search(r"\bModuleScript\b", request, re.I):
        class_name = "ModuleScript"
    else:
        class_name = ""
    if target.startswith("game."):
        file_path = target
    elif "." in target:
        file_path = f"game.{target}"
    else:
        file_path = f"game.{_script_parent_path(request, class_name or 'Script')}.{target}"
    args: dict[str, Any] = {"file_path": file_path, "datamodel_type": "Edit", "edits": pairs}
    if class_name:
        args["className"] = class_name
    return {
        "name": "multi_edit",
        "arguments": args,
        "thinking": (
            f"You asked me to change {file_path} with {len(pairs)} targeted edit{'s' if len(pairs) != 1 else ''}. "
            "I will call multi_edit with your exact old and new text and report what Studio returns."
        ),
    }


def _find_tool_name(tools: dict[str, dict[str, Any]], *names: str) -> str | None:
    for name in names:
        if name in tools:
            return name
    return None


def plan_tool_call(messages: Any, tools: Any) -> dict[str, Any] | None:
    """Return one native tool call for the current user turn, or None to answer normally."""
    messages = _message_list(messages)
    offered = _offered_tools(tools)
    if not messages or not offered:
        return None
    latest_index = _latest_user_index(messages)
    if latest_index < 0:
        return None
    latest_user = messages[latest_index]
    raw_latest = message_text(latest_user.get("content"))
    if not raw_latest.strip() or _is_wrapper(raw_latest):
        return None
    previous_user = ""
    for index in range(latest_index - 1, -1, -1):
        if messages[index].get("role") != "user":
            continue
        text = message_text(messages[index].get("content")).strip()
        if text and not _is_wrapper(text):
            previous_user = text
            break
    request = _clean(raw_latest)
    calls, results = _calls_and_results(messages, latest_index)
    ultracode = _ultracode_mode(messages)
    # The app's deadline is final: at "reached" the engine plans no more tool calls so the turn
    # ends with the real summary of what already ran.
    if ultracode == "reached":
        return None
    if len(calls) >= (ULTRACODE_MAX_TOOL_STEPS if ultracode else MAX_TOOL_STEPS):
        return None
    last_is_tool = bool(messages) and messages[-1].get("role") == "tool"

    # A generated .glb can be inserted next when the user asked for that in the same turn.
    if last_is_tool and results:
        last = results[-1]
        # A web lookup can feed a targeted script edit the user asked for in the same turn.
        if last["name"] == "web_search" and "multi_edit" in offered and not any(call["name"] == "multi_edit" for call in calls):
            planned_edit = _plan_multi_edit(request, raw_latest)
            if planned_edit:
                return {
                    "name": "multi_edit",
                    "arguments": planned_edit["arguments"],
                    "thinking": (
                        "The web lookup finished. You also asked to edit this script, so I will call multi_edit "
                        "with your exact old and new text and report what Studio returns."
                    ),
                }
        if last["name"] in ("generate_3d_model", "edit_3d_model") and "insert_3d_model" in offered:
            path_match = re.search(r"Saved:\s*([^\n]+?\.glb)", last["content"], re.I) or _GLB_PATH_RE.search(last["content"])
            if path_match and not any(call["name"] == "insert_3d_model" for call in calls):
                wants_insert = re.search(r"\b(?:insert|import|put|place)\b[^.\n]{0,50}\b(?:model|glb|it|mesh|studio|place|workspace|game)\b", request, re.I)
                if wants_insert:
                    path = path_match.group(1).strip().rstrip(".,;")
                    args: dict[str, Any] = {"path": path}
                    args.update(_insert_extra_args(request))
                    return {
                        "name": "insert_3d_model",
                        "arguments": args,
                        "thinking": (
                            "The local 3D model is saved. You also asked to insert it, so I will call insert_3d_model "
                            "with that exact file path and report the real import result."
                        ),
                    }
        if ultracode in ("on", "wrap"):
            planned = _plan_ultracode_followup(calls, results, offered, wrap=ultracode == "wrap")
            if planned:
                return planned
        return None

    if calls:
        # A previous tool step already ran for this turn. Only the insert chain above and the
        # Ultracode check chain may add another.
        if ultracode in ("on", "wrap") and results:
            planned = _plan_ultracode_followup(calls, results, offered, wrap=ultracode == "wrap")
            if planned:
                return planned
        return None

    def emit(name: str, plan: dict[str, Any] | None) -> dict[str, Any] | None:
        if plan is None or name not in offered:
            return None
        result = {"name": name, "arguments": plan["arguments"], "thinking": plan["thinking"]}
        if "_build" in plan:
            result["_build"] = plan["_build"]
        return result

    # Explicit code supplied by the user and an order to run it in Studio.
    run_code = emit("execute_luau", _plan_run_user_code(raw_latest.strip()))
    if run_code:
        return run_code

    # First-class internet lookup through StudioForge Search.
    if "web_search" in offered:
        planned = emit("web_search", _plan_web_search(request))
        if planned:
            return planned

    # Targeted script edits and new scripts through Studio's multi_edit tool.
    if "multi_edit" in offered:
        planned = emit("multi_edit", _plan_multi_edit(request, raw_latest))
        if planned:
            return planned

    # A word edit of the saved model ("make the model taller") wins over a new build; its own
    # guards reject build requests like "make a new 3D model of a taller dragon".
    if "edit_3d_model" in offered:
        planned = emit("edit_3d_model", _plan_3d_edit(request, raw_latest, messages, latest_index))
        if planned:
            return planned
    # A new 3D model request wins over a direct insert; the chain above inserts it next.
    if "generate_3d_model" in offered:
        planned = emit("generate_3d_model", _plan_3d_model(request, raw_latest))
        if planned:
            return planned
    if re.search(r"\b(?:rig|rigged|skeleton|bones?|animate(?:d)?|animatable)\b", request, re.I):
        planned = emit("rig_3d_model", _plan_rig(request))
        if planned:
            return planned
    if "insert_3d_model" in offered and re.search(r"\b(?:insert|import)\b", request, re.I):
        planned = emit("insert_3d_model", _plan_insert(request, messages, latest_index))
        if planned:
            return planned
    if "generate_sound" in offered:
        planned = emit("generate_sound", _plan_sound(request))
        if planned:
            return planned
    if "build_ui" in offered:
        planned = emit("build_ui", _plan_ui(request))
        if planned:
            return planned
    if "generate_image" in offered:
        planned = emit("generate_image", _plan_image(request))
        if planned:
            return planned
    if "execute_luau" in offered:
        # A whole-game ask installs the complete starter game before a single recipe can claim it
        # ("make a full obby game with checkpoints and a timer" is the game, not one checkpoint).
        planned = emit("execute_luau", _plan_full_game_build(request))
        if planned:
            return planned
        planned = emit("execute_luau", _plan_recipe_build(request))
        if planned:
            return planned
    if any(name in offered for name in (
        "get_studio_state", "get_console_output", "screen_capture", "start_stop_play",
        "search_game_tree", "script_read", "script_grep", "script_search",
        "inspect_instance", "search_asset", "insert_asset", "http_get",
    )):
        planned = _plan_studio_read(request)
        if planned and planned["name"] in offered:
            return planned
    if "load_skill" in offered:
        match = re.search(r"\b(?:load|use)\s+(?:the\s+)?skill\s+[\"']?([A-Za-z0-9_-]+)", request, re.I)
        if match and re.search(r"\b(?:load|use)\b", request, re.I):
            return {
                "name": "load_skill",
                "arguments": {"name": match.group(1)},
                "thinking": f"You asked to load the {match.group(1)} skill. I will call load_skill and use its guidance.",
            }
    return None


def _plan_ultracode_followup(
    calls: list[dict[str, Any]],
    results: list[dict[str, Any]],
    offered: dict[str, dict[str, Any]],
    wrap: bool = False,
) -> dict[str, Any] | None:
    """Ultracode: check the change the turn just made with read-only Studio tools.

    After a change that finished, the engine chains the checks a careful builder runs: read
    the edited script back, read Studio's Output for errors, read the place state and take
    one screenshot. Each check runs at most once per turn and only when the app offered it.
    In the wrap phase (deadline near) it keeps to one quick check so the turn can stop clean.
    """
    changed = [call for call in calls if call.get("name") in _CHANGE_TOOLS]
    if not changed:
        return None
    by_id = {str(result.get("id") or ""): str(result.get("content") or "") for result in results}
    # Only a change that finished is checked; a failed or blocked write is reported as it is.
    succeeded: list[dict[str, Any]] = []
    for call in changed:
        content = by_id.get(str(call.get("id") or ""))
        if content is None or _looks_failed(content) or _UNFINISHED_CHANGE_RE.search(content[:240]):
            continue
        succeeded.append(call)
    if not succeeded:
        return None
    # In the wrap phase (deadline near) only one quick check runs, then the turn can stop clean.
    first_change = next(index for index, call in enumerate(calls) if call.get("name") in _CHANGE_TOOLS)
    if wrap and any(call.get("name") in _ULTRACODE_CHECKS for call in calls[first_change + 1:]):
        return None
    plan: list[tuple[str, dict[str, Any], str]] = []
    # The edited script read-back is the most direct check, so it comes first.
    for call in reversed(succeeded):
        if call.get("name") != "multi_edit":
            continue
        path = str((call.get("arguments") or {}).get("file_path") or "").strip()
        already_read = any(
            seen.get("name") == "script_read"
            and str((seen.get("arguments") or {}).get("target_file") or "") == path
            for seen in calls
        )
        if path and not already_read:
            plan.append(("script_read", {"target_file": path, "should_read_entire_file": True}, f"read {path} back"))
    plan.append(("get_console_output", {}, "read Studio's Output for errors"))
    plan.append(("get_studio_state", {}, "read the place state"))
    plan.append(("screen_capture", {"capture_id": "ForgeCapture"}, "take one screenshot"))
    if wrap:
        plan = plan[:1]
    done = {str(call.get("name") or "") for call in calls}
    for name, arguments, what in plan:
        if name not in offered or name in done:
            continue
        thinking = (
            f"The change finished. Ultracode checks the result now: I will call {name} to {what} "
            "and report only what Studio returns."
        )
        return {"name": name, "arguments": arguments, "thinking": thinking}
    return None


# ---------------------------------------------------------------- result summaries

def _trim_output(text: str, limit: int = 1100) -> str:
    clean = (text or "").replace("```", "'''").strip()
    clean = re.sub(r"\n{3,}", "\n\n", clean)
    if len(clean) <= limit:
        return clean
    return clean[:limit].rstrip() + " …"


def _looks_failed(content: str) -> str:
    text = (content or "").strip()
    if not text:
        return "The tool returned no result."
    if re.search(r"StudioForge preflight/review refused this write|\[StudioForge preflight\]|\[StudioForge review\]", text):
        return text
    if re.search(r"^The user declined", text, re.I):
        return text
    if re.search(
        r"^(?:The\s+[^\n]{0,70}(?:failed|refused|declined|is switched off|could not)|"
        r"Could not\b|Error\b|Studio is not connected|That tool is not available|Unknown\b|"
        r"The UI was not changed|Nothing was imported|The local 3D tool is switched off|The model asked for|"
        r"The model requested|Incomplete tool call|No Studio instance|Studio took too long|"
        r"previous Studio write|A Studio write may have)",
        text,
        re.I,
    ):
        return text
    if re.search(r"\b(?:not sent to Studio|nothing was sent to Studio|No pending tools were run)\b", text, re.I):
        return text
    return ""


def _line_value(content: str, prefix: str) -> str:
    match = re.search(rf"^{re.escape(prefix)}\s*(.+)$", content or "", re.M)
    return match.group(1).strip() if match else ""


def _summarize_one(
    name: str,
    args: dict[str, Any],
    content: str,
    request: str,
    insert_succeeded: bool = False,
    insert_attempted: bool = False,
) -> tuple[str, bool]:
    """Return (summary text, failed)."""
    failure = _looks_failed(content)
    if failure:
        text = _trim_output(failure, 700)
        if re.search(r"^The user declined", text, re.I):
            return "You declined the Studio change, so nothing was changed.", True
        if re.search(r"StudioForge preflight/review refused|\[StudioForge preflight\]|\[StudioForge review\]", text):
            return f"The app check refused this Studio write before it ran, so nothing changed in the place. {text}", True
        return f"The tool did not finish: {text}", True
    if name == "generate_3d_model":
        prompt = _line_value(content, "Generated a local 3D model for:") or str(args.get("prompt") or "")
        saved = _line_value(content, "Saved:")
        geometry = _line_value(content, "Geometry:")
        file_line = _line_value(content, "File:")
        lines = [f"I built a 3D model on this PC for: {prompt}." if prompt else "I built a 3D model on this PC."]
        details = [part for part in (geometry, file_line, f"Saved at {saved}." if saved else "") if part]
        if details:
            lines.append(" ".join(details))
        if insert_succeeded:
            pass
        elif insert_attempted:
            lines.append("It is not in the place yet: the import did not finish.")
        elif "Call insert_3d_model" in content and saved:
            lines.append(f"It is not in the place yet. Ask me to insert it and I will import `{saved}` as a real MeshPart with no upload.")
        elif "insert_3d_model" not in content:
            lines.append("Open the file in Studio's 3D Importer or import it from this PC to place it.")
        return " ".join(lines), False
    if name == "edit_3d_model":
        with_note = re.search(r"Edited the local 3D model with:\s*([^\n]+)", content)
        changes = _line_value(content, "Changes:")
        saved = _line_value(content, "Saved:")
        geometry = _line_value(content, "Geometry:")
        size = _line_value(content, "Size now:")
        lines = [f"I edited the saved 3D model with your note: {with_note.group(1).strip()}." if with_note else "I edited the saved 3D model in place."]
        if changes:
            lines.append(changes if changes.endswith(".") else changes + ".")
        details = [part for part in (geometry, size, f"Saved at `{saved}`." if saved else "") if part]
        if details:
            lines.append(" ".join(details))
        if insert_succeeded:
            pass
        elif insert_attempted:
            lines.append("It is not in the place yet: the import did not finish.")
        elif "Call insert_3d_model" in content and saved:
            lines.append(f"It is not in the place yet. Ask me to insert it and I will import `{saved}` as a real MeshPart with no upload.")
        else:
            lines.append("The original model file is unchanged.")
        return " ".join(lines), False
    if name == "generate_image":
        generated = _line_value(content, "Generated a ") 
        saved = _line_value(content, "Saved:")
        image = _line_value(content, "Image:")
        kind = "image"
        match = re.match(r"(decal|texture|icon|ui)\b", generated)
        if match:
            kind = match.group(1)
        lines = [f"I generated a {kind} image asset with StudioForge's own image pipeline."]
        if saved:
            lines.append(f"Saved at `{saved}`.")
        if image:
            lines.append(image if image.endswith(".") else image + ".")
        if "offline procedural asset" in content:
            lines.append("The free painter was unavailable, so this is the offline procedural asset.")
        lines.append("The PNG is local and was not uploaded to Roblox; upload it once before using it in a Decal or ImageLabel.")
        return " ".join(lines), False
    if name == "generate_sound":
        designed = _line_value(content, "Designed a ")
        saved = _line_value(content, "Saved:")
        audio = _line_value(content, "Audio:")
        lines = [f"I designed a sound on this PC: {designed}." if designed else "I designed a sound on this PC."]
        if saved:
            lines.append(f"Saved at `{saved}`.")
        if audio:
            lines.append(audio if audio.endswith(".") else audio + ".")
        lines.append("The WAV is local and was not uploaded to Roblox; upload it once before setting a Sound's SoundId.")
        return " ".join(lines), False
    if name == "rig_3d_model":
        import re as _re
        built = _re.search(r"Built and inserted a (humanoid|quadruped) rig for: ([^\n]+)", content)
        rig = _line_value(content, "Rig:")
        controller = _line_value(content, "Controller:")
        glb = _line_value(content, "Saved unrigged reference GLB:")
        lines = ["I built and inserted the rigged model in Studio."]
        if built:
            lines = [f"I built and inserted a {built.group(1)} rig for: {built.group(2)}."]
        if rig:
            lines.append(rig if rig.endswith(".") else rig + ".")
        if controller:
            lines.append(controller if controller.endswith(".") else controller + ".")
        if glb:
            lines.append(f"Reference GLB saved at `{glb}`.")
        lines.append("Run a playtest to see the client-side RigPreview idle and walk motion; the root starts anchored.")
        return " ".join(lines), False
    if name == "insert_3d_model":
        first = _line_value(content, "Imported ") 
        placed = re.search(r"Placed with its base at[^\n]+", content)
        lines = []
        if first:
            lines.append(content.splitlines()[0].strip())
        else:
            lines.append("I imported the saved .glb into the connected Studio place.")
        if placed:
            lines.append(placed.group(0).strip())
        lines.append("It is a live MeshPart in the place and needed no upload or asset id.")
        return " ".join(lines), False
    if name == "build_ui":
        kind = str(args.get("kind") or "panel")
        title = str(args.get("title") or kind.title())
        return (
            f'I built and inserted the {kind} screen "{title}" into StarterGui as a responsive ScreenGui. '
            "The demo values are local; connect its buttons to server-authoritative systems before treating purchases or rewards as live. "
            f"Studio returned: {_trim_output(content, 420)}"
        ), False
    if name == "execute_luau":
        if args.get("code") and "StudioForge Forge V1.0 installer" in str(args.get("code")):
            # A complete starter game installs through the same installer header, so name the game.
            plan = studio_game_plan(request) or studio_build_plan(request)
            if plan:
                paths = "; ".join(plan["paths"][:8])
                extra = "" if len(plan["paths"]) <= 8 else f" and {len(plan['paths']) - 8} more"
                return (
                    f'I built {plan["title"]} in the connected Studio place with one execute_luau call. '
                    f"Created or updated: {paths}{extra}. Studio returned: {_trim_output(content, 360)}"
                ), False
        mode = str(args.get("datamodel_type") or "Edit")
        return f"I ran the Luau in Studio ({mode} mode). Studio returned: {_trim_output(content, 700)}", False
    if name == "get_studio_state":
        return f"Here is the Studio place state I read:\n{_trim_output(content, 1400)}", False
    if name == "get_console_output":
        return f"Here is what Studio's Output window returned:\n{_trim_output(content, 1400)}", False
    if name == "screen_capture":
        return f"I captured the Studio viewport. {_trim_output(content, 420) or 'The capture is shown above.'}", False
    if name == "start_stop_play":
        started = bool(args.get("is_start"))
        action = "started" if started else "stopped"
        tail = _trim_output(content, 400)
        return f"I {action} the playtest in Studio. {tail}".strip(), False
    if name == "script_read":
        target = str(args.get("target_file") or "the script")
        return f"Here is what Studio returned for {target}:\n{_trim_output(content, 1400)}", False
    if name in ("script_search", "script_grep", "search_game_tree"):
        return f"Here is what Studio returned:\n{_trim_output(content, 1400)}", False
    if name == "inspect_instance":
        path = str(args.get("path") or "the instance")
        return f"Here is what Studio returned for {path}:\n{_trim_output(content, 1400)}", False
    if name == "search_asset":
        query = str(args.get("query") or "the asset library")
        return f'Here are the Creator Store results Studio returned for "{query}":\n{_trim_output(content, 1200)}', False
    if name == "insert_asset":
        asset_id = str(args.get("assetId") or "")
        return (
            f"I inserted Creator Store asset {asset_id} into the connected Studio place. Studio returned: {_trim_output(content, 500)}",
            False,
        )
    if name == "http_get":
        url = str(args.get("url") or "the page")
        return f"Here is what {url} returned:\n{_trim_output(content, 1400)}", False
    if name == "web_search":
        query = str(args.get("query") or "your question")
        return (
            f'I searched the internet for "{query}" with StudioForge Search. '
            f"{_trim_output(content, 1600)}"
        ), False
    if name == "multi_edit":
        path = str(args.get("file_path") or "the script")
        edits = args.get("edits")
        count = len(edits) if isinstance(edits, list) else 0
        full_script = bool(
            count == 1 and isinstance(edits, list) and isinstance(edits[0], dict) and edits[0].get("old_string") == ""
        )
        if full_script:
            return (
                f"I created the script {path} in the connected Studio place with multi_edit. "
                f"Studio returned: {_trim_output(content, 500)}"
            ), False
        return (
            f"I applied {count} targeted edit{'s' if count != 1 else ''} to {path} with multi_edit. "
            f"Studio returned: {_trim_output(content, 500)}"
        ), False
    if name == "load_skill":
        skill = str(args.get("name") or "the skill")
        return f"I loaded the {skill} skill. {_trim_output(content, 500)}", False
    return f"The tool returned: {_trim_output(content, 900)}", False


def summarize_tool_results(messages: Any, request: str = "") -> tuple[str, str] | None:
    """Compose a grounded final answer from the real tool results of the current turn."""
    messages = _message_list(messages)
    if not messages or messages[-1].get("role") != "tool":
        return None
    latest_index = _latest_user_index(messages)
    if latest_index < 0:
        return None
    request_text = _clean(request) or _clean(message_text(messages[latest_index].get("content")))
    calls, results = _calls_and_results(messages, latest_index)
    if not results:
        return None
    parts: list[str] = []
    failed_any = False
    names: list[str] = []
    insert_attempted = any(result["name"] == "insert_3d_model" for result in results)
    insert_succeeded = any(
        result["name"] == "insert_3d_model" and not _looks_failed(result["content"])
        for result in results
    )
    for result in results:
        summary, failed = _summarize_one(
            result["name"], result["arguments"], result["content"], request_text,
            insert_succeeded=insert_succeeded, insert_attempted=insert_attempted,
        )
        parts.append(summary)
        failed_any = failed_any or failed
        names.append(result["name"])
    # Generate then insert reads best as one story: generation first, then the import.
    reply = "\n\n".join(parts)
    if failed_any:
        thinking = (
            f"You asked: {request_text[:110]}. I called {', '.join(names)}, but the tool did not succeed, so I will "
            "report the real error plainly and not claim anything changed."
        )
    else:
        thinking = (
            f"You asked: {request_text[:110]}. I called {', '.join(names)} and read the real tool result. I will "
            "report only what the tool returned and what still needs a manual step."
        )
    return thinking, reply


def selftest() -> int:
    tools = [
        {"type": "function", "function": {"name": name}}
        for name in (
            "generate_3d_model", "generate_image", "generate_sound", "generate_sound",
            "generate_3d_model", "edit_3d_model", "rig_3d_model", "insert_3d_model", "build_ui", "execute_luau",
            "get_studio_state", "get_console_output", "screen_capture", "start_stop_play",
            "search_game_tree", "script_read", "script_grep", "script_search", "inspect_instance",
            "search_asset", "insert_asset", "http_get", "load_skill", "multi_edit", "web_search",
        )
    ]
    seen: set[str] = set()

    def plan(prompt: str) -> dict[str, Any] | None:
        found = plan_tool_call([{"role": "user", "content": prompt}], tools)
        return found

    model = plan("make a 3D model of a chunky low-poly dragon")
    assert model and model["name"] == "generate_3d_model" and model["arguments"]["prompt"] == "a chunky low-poly dragon"
    assert model["arguments"]["style"] == "block"
    seen.add(model["name"])
    assert plan("how do I make a 3D model of a dragon?") is None
    assert plan("make it taller and paint it gold") is None, "no saved model in the chat yet, so there is nothing to edit"
    glb_fixture = os.path.abspath("model-well.glb")
    if os.path.isfile(glb_fixture):
        build_step = [
            {"role": "user", "content": "make a 3D model of a well"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "generate_3d_model", "arguments": "{\"prompt\":\"well\"}"}}]},
            {"role": "tool", "tool_call_id": "c1", "content": f"Generated a local 3D model for: well\nSaved: {glb_fixture}\nGeometry: 1,000 triangles."},
        ]
        edit = plan_tool_call(build_step + [{"role": "user", "content": "make it taller and paint it gold"}], tools)
        assert edit and edit["name"] == "edit_3d_model", edit
        assert edit["arguments"]["path"] == glb_fixture
        assert edit["arguments"]["change"] == "make it taller and paint it gold"
        seen.add(edit["name"])
        assert plan_tool_call(build_step + [{"role": "user", "content": "make a new 3D model of a taller dragon"}], tools)["name"] == "generate_3d_model"
        assert plan_tool_call(build_step + [{"role": "user", "content": "generate a red dragon model"}], tools)["name"] == "generate_3d_model"
        assert plan_tool_call(build_step + [{"role": "user", "content": "how do I make the model taller?"}], tools) is None
        for note in ("make the model taller", "make the 3D model blue", "make it big and red", "double its height", "turn left", "set it on the ground"):
            planned_edit = plan_tool_call(build_step + [{"role": "user", "content": note}], tools)
            assert planned_edit and planned_edit["name"] == "edit_3d_model" and planned_edit["arguments"]["change"] == note, (note, planned_edit)
        edit_chain = build_step + [
            {"role": "user", "content": "make it taller and gold and insert it"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "c2", "type": "function", "function": {"name": "edit_3d_model", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "c2", "content": "Edited the local 3D model with: make it taller and gold\nSaved: C:\\Users\\me\\Downloads\\well-edited.glb\nChanges: 30% taller, painted it gold.\nCall insert_3d_model with path \"C:\\Users\\me\\Downloads\\well-edited.glb\" to import the edited model as a real MeshPart without uploading anything."},
        ]
        follow = plan_tool_call(edit_chain, tools)
        assert follow and follow["name"] == "insert_3d_model" and follow["arguments"]["path"].endswith("well-edited.glb"), follow
        edit_summary = summarize_tool_results(edit_chain, "make it taller and gold and insert it")
        assert edit_summary, "no edit summary"
        assert "edited the saved 3d model" in edit_summary[1].lower(), edit_summary[1][:160]
        assert "well-edited.glb" in edit_summary[1], edit_summary[1][-160:]
    image = plan("generate a seamless texture icon of a lava rock")
    assert image and image["name"] == "generate_image" and image["arguments"]["kind"] == "texture"
    seen.add(image["name"])
    sound = plan("make a heavy sword swing sound effect")
    assert sound and sound["name"] == "generate_sound" and sound["arguments"]["prompt"] == "heavy sword swing"
    seen.add(sound["name"])
    assert plan("how do I play a sound in Roblox?") is None
    ui = plan("build a shop UI titled \"Coin Shop\" with items Sword for 10 coins and Shield for 25 coins with buttons Close")
    assert ui and ui["name"] == "build_ui" and ui["arguments"]["kind"] == "shop"
    assert ui["arguments"]["title"] == "Coin Shop"
    assert ui["arguments"]["items"][0] == {"label": "Sword", "value": "10"}
    assert ui["arguments"]["actions"] == ["Close"]
    seen.add(ui["name"])
    assert plan("make a shop with saved coins") is None or plan("make a shop with saved coins")["name"] == "execute_luau"
    health = plan("make a health bar")
    assert health and health["name"] == "execute_luau"
    assert "ForgeHealthBar" in health["arguments"]["code"]
    assert "HealthChanged" in health["arguments"]["code"] or "Humanoid" in health["arguments"]["code"]
    seen.add(health["name"])
    combo = plan("build a sprint system and a double jump")
    assert combo and combo["name"] == "execute_luau"
    assert "ForgeSprint" in combo["arguments"]["code"] and "ForgeDoubleJump" in combo["arguments"]["code"]
    key = plan("make a keycard door that opens with a key")
    assert key and "StarterPack" in key["arguments"]["code"] and "ForgeKeycardDoor" in key["arguments"]["code"]
    assert plan("how do I make a health bar?") is None
    rig = plan("rig a dragon")
    assert rig and rig["name"] == "rig_3d_model" and rig["arguments"]["kind"] == "quadruped"
    seen.add(rig["name"])
    assert plan("make a wall run") is None
    for prompt, tool in (
        ("read the script Main", "script_read"),
        ("search scripts for Coins", "script_grep"),
        ("find scripts named Shop", "script_search"),
        ("what is in my place?", "get_studio_state"),
        ("check the console output", "get_console_output"),
        ("take a screenshot", "screen_capture"),
        ("start a playtest", "start_stop_play"),
        ("stop the playtest", "start_stop_play"),
        ("inspect Workspace.SpawnLocation", "inspect_instance"),
        ("search the asset library for a sword mesh", "search_asset"),
        ("insert asset 1234567", "insert_asset"),
        ("get https://example.com/version.json", "http_get"),
    ):
        found = plan(prompt)
        assert found and found["name"] == tool, (prompt, found)
        seen.add(found["name"])
    assert plan("inspect Workspace.SpawnLocation")["arguments"] == {"path": "game.Workspace.SpawnLocation"}
    assert plan("find a tree model in the toolbox")["arguments"] == {"query": "tree model"}
    assert plan("insert creator store asset 1234567")["arguments"] == {"assetId": "1234567"}
    assert plan("fetch https://example.com/version.json")["arguments"] == {"url": "https://example.com/version.json"}
    web = plan("search the web for latest Roblox Studio release notes")
    assert web and web["name"] == "web_search", web
    assert web["arguments"]["query"] == "latest Roblox Studio release notes", web
    seen.add(web["name"])
    assert plan("look up the newest Roblox update online and edit my script Main")["arguments"]["query"] == "the newest Roblox update"
    assert plan("how do I search the web?") is None
    howto_web = plan("search the web for how to make a game")
    assert howto_web and howto_web["name"] == "web_search", howto_web
    assert howto_web["arguments"]["query"] == "how to make a game", howto_web
    looked = plan("look up the script Main")
    assert looked and looked["name"] == "script_read", looked
    local_lookup = plan("look up health bar in my scripts")
    assert local_lookup is None or local_lookup["name"] != "web_search", local_lookup
    multi = plan("In script Main in ServerScriptService replace `print(1)` with `print(2)` and `print(3)` with `print(4)`")
    assert multi and multi["name"] == "multi_edit", multi
    assert multi["arguments"]["file_path"] == "game.ServerScriptService.Main", multi
    assert multi["arguments"]["datamodel_type"] == "Edit"
    assert multi["arguments"]["edits"] == [
        {"old_string": "print(1)", "new_string": "print(2)"},
        {"old_string": "print(3)", "new_string": "print(4)"},
    ], multi
    seen.add(multi["name"])
    created = plan("create a LocalScript named CoinHUD in StarterPlayerScripts with this code:\n```lua\nlocal x = 1\nprint(x)\n```")
    assert created and created["name"] == "multi_edit", created
    assert created["arguments"]["file_path"] == "game.StarterPlayer.StarterPlayerScripts.CoinHUD", created
    assert created["arguments"]["className"] == "LocalScript"
    assert created["arguments"]["edits"] == [{"old_string": "", "new_string": "local x = 1\nprint(x)"}], created
    assert plan("how do I edit a script in Roblox?") is None
    search_step = [
        {"role": "user", "content": "search the web for Roblox release notes"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "web_search", "arguments": "{\"query\":\"Roblox release notes\"}"}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "[1] Roblox release notes — https://create.roblox.com/docs/release-notes"},
    ]
    web_summary = summarize_tool_results(search_step, "search the web for Roblox release notes")
    assert web_summary and "StudioForge Search" in web_summary[1] and "create.roblox.com" in web_summary[1]
    chained = plan_tool_call([
        {"role": "user", "content": "search the web for the latest Roblox update and replace `print(1)` with `print(2)` in script Main"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "web_search", "arguments": "{\"query\":\"the latest Roblox update\"}"}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "StudioForge Search results for Roblox update: https://create.roblox.com/docs/release-notes"},
    ], tools)
    assert chained and chained["name"] == "multi_edit", chained
    assert chained["arguments"]["file_path"] == "game.ServerScriptService.Main"
    assert chained["arguments"]["edits"] == [{"old_string": "print(1)", "new_string": "print(2)"}]
    run = plan("run this code in studio in server mode:\n```lua\nprint('hi')\n```")
    assert run and run["name"] == "execute_luau" and run["arguments"]["datamodel_type"] == "Server"
    assert run["arguments"]["code"] == "print('hi')"
    assert plan("insert the model into studio") is None
    tool_step = [
        {"role": "user", "content": "make a 3D model of a dragon"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "generate_3d_model", "arguments": "{\"prompt\":\"dragon\"}"}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "Generated a local 3D model for: dragon\nSaved: C:\\Users\\me\\Downloads\\dragon.glb\nGeometry: 1,200 triangles, 600 vertices.\nNothing is in the place yet. Call insert_3d_model with path \"C:\\Users\\me\\Downloads\\dragon.glb\" to import it."},
    ]
    summary = summarize_tool_results(tool_step, "make a 3D model of a dragon")
    assert summary and "dragon.glb" in summary[1] and "not in the place yet" in summary[1]
    done = plan_tool_call(tool_step, tools)
    assert done is None

    # Ultracode: after a change that finished, read-only checks chain once each; in the wrap
    # phase only one quick check runs; at "reached" no more tool work is planned.
    def uc_messages(phase: str, steps: list[tuple[str, str, dict[str, Any], str]]) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = [
            {"role": "system", "content": f"Forge V1.0 reasoning level: ultra. Forge V1.0 ultracode: {phase}, 300 seconds left."},
            {"role": "user", "content": "replace print(1) with print(2) in script Main"},
        ]
        for name, tool_id, arguments, content in steps:
            rows.append({"role": "assistant", "content": "", "tool_calls": [{"id": tool_id, "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}]})
            rows.append({"role": "tool", "tool_call_id": tool_id, "content": content})
        return rows

    edit_args = {"file_path": "game.ServerScriptService.Main", "edits": [{"old_string": "print(1)", "new_string": "print(2)"}]}
    uc_steps: list[tuple[str, str, dict[str, Any], str]] = [
        ("multi_edit", "u1", edit_args, "Edited game.ServerScriptService.Main: 1 edit applied."),
    ]
    uc_chain: list[str] = []
    for _ in range(8):
        follow = plan_tool_call(uc_messages("on", uc_steps), tools)
        if follow is None:
            break
        uc_chain.append(follow["name"])
        uc_steps.append((follow["name"], f"u{len(uc_steps) + 1}", follow["arguments"], "Studio returned real data."))
    assert uc_chain == ["script_read", "get_console_output", "get_studio_state", "screen_capture"], uc_chain
    assert uc_steps[1][2] == {"target_file": "game.ServerScriptService.Main", "should_read_entire_file": True}, uc_steps[1]
    assert uc_steps[4][2] == {"capture_id": "ForgeCapture"}, uc_steps[4]
    assert plan_tool_call(uc_messages("on", uc_steps), tools) is None
    assert plan_tool_call(uc_messages("reached", uc_steps), tools) is None
    wrap_first = plan_tool_call(uc_messages("wrap", [uc_steps[0]]), tools)
    assert wrap_first and wrap_first["name"] == "script_read", wrap_first
    assert plan_tool_call(uc_messages("wrap", uc_steps[:2]), tools) is None
    assert plan_tool_call(uc_messages("on", [("multi_edit", "u1", edit_args, "The tool did not finish: Studio is not connected")]), tools) is None
    normal_step = uc_messages("on", [uc_steps[0]])
    normal_step[0] = {"role": "system", "content": "Forge V1.0 reasoning level: high."}
    assert plan_tool_call(normal_step, tools) is None
    uc_summary = summarize_tool_results(uc_messages("on", uc_steps), "replace print(1) with print(2) in script Main")
    assert uc_summary and "applied 1 targeted edit" in uc_summary[1] and "captured the Studio viewport" in uc_summary[1], uc_summary

    # Complete starter games: a whole-game ask installs the map, a server Script and a client HUD
    # in one execute_luau build; single pieces and questions stay out of the game builder.
    for prompt, server_name in (
        ("make a full game", "ForgeObbyServer"),
        ("make an obby", "ForgeObbyServer"),
        ("make a tycoon", "ForgeTycoonServer"),
        ("make a mining simulator", "ForgeSimulatorServer"),
        ("make a round-based arena game", "ForgeArenaServer"),
    ):
        game_plan = plan(prompt)
        assert game_plan and game_plan["name"] == "execute_luau", (prompt, game_plan)
        assert game_plan["arguments"]["datamodel_type"] == "Edit", prompt
        assert f'putScript("Script", "{server_name}", ServerScriptService' in game_plan["arguments"]["code"], prompt
        assert 'GetService("StarterPlayerScripts")' not in game_plan["arguments"]["code"], prompt
    for prompt in (
        "make a tycoon upgrade button", "make a complete tycoon save system", "make a full leaderboard system for my tycoon",
        "make a tycoon with a shop", "make a pet simulator", "make a tycoon game pass", "make a simulator script", "how do I make a tycoon?",
    ):
        blocked = plan(prompt)
        assert blocked is None or "ForgeTycoonServer" not in json.dumps(blocked.get("arguments", {})), (prompt, blocked)
        assert blocked is None or "ForgeSimulatorServer" not in json.dumps(blocked.get("arguments", {})), (prompt, blocked)
    full_game = studio_game_plan("make a full game")
    assert full_game and full_game["id"] == "game-obby" and len(full_game["scripts"]) == 2, full_game
    assert studio_game_plan("make a tycoon upgrade button") is None
    print("FORGE_TOOLS_SELFTEST_OK", len(seen))
    return 0


if __name__ == "__main__":
    raise SystemExit(selftest())

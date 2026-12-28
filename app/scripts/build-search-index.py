"""Build the bundled StudioForge Search index from public Roblox Creator Docs Markdown and the Lua manual.

Covers every public Roblox class (from the Roblox API dump), the common Roblox datatypes, the
guide pages and the Lua 5.4 manual. Short excerpts only, with source links back to the page.

Usage: python scripts/build-search-index.py [--limit N] [--workers N] [--no-merge]
Writes resources/forge-search-index.json.
"""

from __future__ import annotations

import concurrent.futures
import datetime
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "resources", "forge-search-index.json")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudioForgeAI/0.1 (chat search index)"
DOCS_BASE = "https://create.roblox.com/docs"
LUA_MANUAL_URL = "https://www.lua.org/manual/5.4/manual.html"
API_DUMP_URL = "https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/roblox/API-Dump.json"

CORE_PATHS = [
    # Luau language
    "/luau", "/luau/nil", "/luau/booleans", "/luau/numbers", "/luau/strings", "/luau/tables",
    "/luau/enums", "/luau/tuples", "/luau/userdata", "/luau/metatables", "/luau/comments",
    "/luau/variables", "/luau/scope", "/luau/operators", "/luau/control-structures",
    "/luau/functions", "/luau/type-coercion", "/luau/type-checking",
    # Scripting
    "/scripting", "/scripting/locations", "/scripting/module", "/scripting/services",
    "/scripting/attributes", "/scripting/events", "/scripting/events/deferred",
    "/scripting/events/bindable", "/scripting/events/remote", "/scripting/scheduler",
    "/scripting/multithreading", "/scripting/debounce", "/scripting/security/client-server-boundary",
    "/scripting/security/security-tactics",
    # Client/server model
    "/projects/data-model", "/projects/client-server", "/projects/server-authority",
    "/projects/server-authority/techniques",
    # Data and cloud services
    "/cloud-services/data-stores", "/cloud-services/data-stores/data-stores-manager",
    "/cloud-services/data-stores/versioning-listing-and-caching",
    "/cloud-services/data-stores/error-codes-and-limits",
    "/cloud-services/data-stores/best-practices",
    "/cloud-services/data-stores-vs-memory-stores", "/cloud-services/http-service",
    "/cloud-services/memory-stores", "/cloud-services/messaging-service",
    # Players, input, workspace, parts, characters, UI
    "/players", "/players/users", "/players/teams", "/players/tools", "/players/leaderboards",
    "/input", "/input/input-action-system", "/input/mouse-and-keyboard", "/input/mobile", "/input/gamepad",
    "/workspace", "/workspace/camera", "/workspace/cframes", "/workspace/collisions", "/workspace/raycasting",
    "/parts", "/parts/solid-modeling", "/parts/models", "/parts/materials", "/parts/meshes",
    "/characters", "/characters/name-health-display", "/characters/pathfinding",
    "/characters/character-controller-library/quick-start",
    "/ui",
    # Studio basics
    "/studio", "/studio/overview", "/studio/script-editor", "/studio/debugging", "/studio/testing-modes",
    "/studio/output", "/studio/developer-console", "/studio/explorer", "/studio/properties",
    "/studio/mcp", "/studio/plugins",
    # Guided scripting tutorials
    "/tutorials/fundamentals/coding-1/create-a-script",
    "/tutorials/fundamentals/coding-1/object-properties",
    "/tutorials/fundamentals/coding-1/parents-and-children",
    "/tutorials/fundamentals/coding-2/functions-and-events",
    "/tutorials/fundamentals/coding-2/code-a-function",
    "/tutorials/fundamentals/coding-2/use-parameters-and-events",
    "/tutorials/fundamentals/coding-3/intro-to-if-statements",
    "/tutorials/fundamentals/coding-3/give-points",
    "/tutorials/fundamentals/coding-4/repeat-code-with-while-loops",
    "/tutorials/fundamentals/coding-4/intro-to-for-loops",
    "/tutorials/fundamentals/coding-4/nested-loops",
    "/tutorials/fundamentals/coding-5/intro-to-arrays",
    "/tutorials/fundamentals/coding-5/intro-to-dictionaries",
    "/tutorials/fundamentals/coding-5/pairs-and-ipairs",
    "/tutorials/fundamentals/coding-6/intro-to-module-scripts",
    "/tutorials/use-case-tutorials/scripting/basic-scripting/intro-to-scripting",
    "/tutorials/use-case-tutorials/scripting/basic-scripting/deadly-lava",
    "/tutorials/use-case-tutorials/scripting/basic-scripting/score-points",
    "/tutorials/use-case-tutorials/scripting/intermediate-scripting/create-player-tools",
    "/tutorials/use-case-tutorials/scripting/intermediate-scripting/hit-detection-with-lasers",
    # Physics basics
    "/physics", "/physics/assemblies", "/physics/network-ownership", "/physics/2d-physics",
    # Extra guide pages (each is skipped cleanly if the docs site has no matching page)
    "/audio", "/lighting", "/terrain", "/animation", "/monetization", "/production", "/performance",
    "/network", "/physics/constraints", "/physics/forces", "/characters/animations",
    "/studio/publish", "/production/publishing", "/production/monetization", "/resources/assets",
    "/cloud-services/open-cloud", "/ui/design-and-ux", "/ui/in-experience-components",
    "/workspace/collisions-and-collision-groups", "/players/player-teams", "/scripting/optimization",
]
# Fallback class list, used only if the API dump cannot be fetched.
CLASS_PATHS = [
    "Part", "BasePart", "Script", "LocalScript", "ModuleScript", "RemoteEvent", "RemoteFunction",
    "DataStoreService", "GlobalDataStore", "Players", "Player", "Workspace", "RunService",
    "TweenService", "UserInputService", "ContextActionService", "Humanoid", "Tool", "ScreenGui",
    "Frame", "TextLabel", "TextButton", "ImageLabel", "ScrollingFrame", "UIListLayout", "UIGridLayout",
    "UIPadding", "UICorner", "CollectionService", "HttpService", "MarketplaceService", "SoundService",
    "Camera", "Instance", "Enum", "Debris", "StarterGui", "StarterPlayer", "ServerScriptService",
    "ReplicatedStorage", "ReplicatedFirst", "ServerStorage", "TeleportService", "MemoryStoreService",
    "MessagingService", "ProximityPrompt", "AnimationController", "Animator", "BillboardGui",
    "SurfaceGui", "Sound", "Lighting", "Guide", "Model", "Folder", "Vector3", "CFrame", "Color3",
]
DATATYPE_NAMES = [
    "Vector2", "Vector3", "Vector3int16", "Vector2int16", "CFrame", "Color3", "Color3int16", "BrickColor",
    "UDim", "UDim2", "TweenInfo", "Ray", "RaycastParams", "RaycastResult", "Region3", "Region3int16",
    "Rect", "NumberRange", "NumberSequence", "NumberSequenceKeypoint", "ColorSequence",
    "ColorSequenceKeypoint", "PhysicalProperties", "Random", "Faces", "Axes", "Font", "OverlapParams",
    "CatalogSearchParams", "PathWaypoint", "DockWidgetPluginGuiInfo", "FloatCurveKey", "RotationCurveKey",
    "SharedTable", "Secret", "Content", "DateTime", "Enum", "EnumItem", "RBXScriptSignal",
    "RBXScriptConnection", "Vector3Curve", "SecurityCapabilities", "PluginDrag", "Quaternion",
    "CFrameCurve", "Instance", "Color3uint8", "Vector1", "Region2",
]
for name in CLASS_PATHS:
    CORE_PATHS.append(f"/reference/engine/classes/{name}")
for name in DATATYPE_NAMES:
    CORE_PATHS.append(f"/reference/engine/datatypes/{name}")


def fetch(url: str, timeout: float = 16.0, retries: int = 2) -> tuple[int, str]:
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return res.status, res.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return 404, ""
            last = err
        except Exception as err:  # noqa: BLE001 - transient network errors get a retry
            last = err
        if attempt < retries:
            time.sleep(0.5 * (attempt + 1))
    if isinstance(last, urllib.error.HTTPError):
        return last.code, ""
    return 0, ""


def fetch_api_dump() -> list[str]:
    try:
        status, raw = fetch(API_DUMP_URL, timeout=30.0, retries=2)
        if status != 200 or not raw:
            return []
        payload = json.loads(raw)
        names = []
        for cls in payload.get("Classes", []):
            name = str(cls.get("Name") or "").strip()
            if name and name not in names:
                names.append(name)
        return names
    except Exception:  # noqa: BLE001 - fall back to the built-in class list
        return []


def clean_markdown(raw: str) -> str:
    text = raw
    text = re.sub(r"```[\s\S]*?```", " ", text)
    text = re.sub(r"~~~[\s\S]*?~~~", " ", text)
    text = re.sub(r"<Alert[^>]*>([\s\S]*?)</Alert>", r" \1 ", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"!\[[^\]]*]\([^)]*\)", " ", text)
    text = re.sub(r"\[([^\]]+)]\([^)]*\)", r"\1", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s*", "", text, flags=re.M)
    text = re.sub(r"^\s*[-*+]\s+", "", text, flags=re.M)
    text = re.sub(r"[`*_~|]>?", " ", text)
    text = html.unescape(text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def parse_frontmatter(raw: str) -> tuple[dict[str, str], str]:
    meta: dict[str, str] = {}
    body = raw
    match = re.match(r"^---\s*\n([\s\S]*?)\n---\s*\n?", raw)
    if match:
        for line in match.group(1).splitlines():
            field = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$", line)
            if field:
                value = field.group(2).strip().strip('"').strip("'")
                if value:
                    meta[field.group(1)] = value
        body = raw[match.end():]
    return meta, body


def build_roblox_doc(path: str) -> dict | None:
    page_url = DOCS_BASE + path
    md_url = page_url + ".md"
    try:
        status, raw = fetch(md_url)
    except Exception:
        return None
    if status != 200 or len(raw) < 80:
        return None
    meta, body = parse_frontmatter(raw)
    if meta.get("redirect"):
        return None
    title = meta.get("title") or meta.get("name") or path.rsplit("/", 1)[-1].replace("-", " ").title()
    title = clean_markdown(title)
    summary = clean_markdown(meta.get("summary", ""))
    text = clean_markdown(body)
    if summary and not text.lower().startswith(summary.lower()[:40]):
        text = summary + " " + text
    if len(text) < 120:
        return None
    return {
        "title": title,
        "url": page_url,
        "source": "Roblox Creator Docs",
        "summary": summary[:320],
        "text": text[:3600],
        "updatedAt": meta.get("last_updated", ""),
    }


def strip_html(raw: str) -> str:
    raw = re.sub(r"<(script|style)[^>]*>[\s\S]*?</\1>", " ", raw, flags=re.I)
    raw = re.sub(r"<[^>]+>", " ", raw)
    return re.sub(r"\s+", " ", html.unescape(raw)).strip()


def build_lua_docs() -> list[dict]:
    try:
        status, raw = fetch(LUA_MANUAL_URL, timeout=25, retries=1)
    except Exception:
        return []
    if status != 200:
        return []
    wanted = re.compile(
        r"(Basic Concepts|Values and Types|Variables|Statements|Functions|Tables|Metatables|"
        r"String Manipulation|Table Manipulation|Mathematical Functions|Error Handling|"
        r"Expressions|Control Structures|Visibility Rules)",
        re.I,
    )
    headings = list(re.finditer(r"<(h[23])\b([^>]*)>([\s\S]*?)</\1>", raw, re.I))
    docs: list[dict] = []
    seen: set[str] = set()
    for index, heading in enumerate(headings):
        title = strip_html(heading.group(3))
        if not wanted.search(title) or title in seen:
            continue
        end = headings[index + 1].start() if index + 1 < len(headings) else min(len(raw), heading.end() + 12000)
        body = strip_html(raw[heading.end():end])
        if len(body) < 120:
            continue
        anchor_match = re.search(r'id="([^"]+)"', heading.group(2))
        anchor = anchor_match.group(1) if anchor_match else ""
        url = LUA_MANUAL_URL + (f"#{anchor}" if anchor else "")
        seen.add(title)
        docs.append({
            "title": f"Lua 5.4: {title}",
            "url": url,
            "source": "Lua 5.4 Reference Manual",
            "summary": body[:240],
            "text": body[:3200],
            "updatedAt": "",
        })
    return docs[:20]


def load_existing_docs() -> list[dict]:
    try:
        with open(OUT, "r", encoding="utf-8") as handle:
            payload = json.load(handle)
        docs = payload.get("docs", []) if isinstance(payload, dict) else []
        return [doc for doc in docs if isinstance(doc, dict) and doc.get("url")]
    except Exception:  # noqa: BLE001 - no old index is fine
        return []


def _arg_value(flag: str, default: int) -> int:
    if flag in sys.argv:
        try:
            return int(sys.argv[sys.argv.index(flag) + 1])
        except Exception:  # noqa: BLE001
            return default
    return default


def main() -> int:
    limit = _arg_value("--limit", 0)
    workers = max(2, _arg_value("--workers", 12))
    no_merge = "--no-merge" in sys.argv
    existing = load_existing_docs()

    class_names = fetch_api_dump()
    class_source = "api-dump"
    if not class_names:
        class_names = list(CLASS_PATHS)
        class_source = "fallback-list"
    paths: list[str] = list(dict.fromkeys(
        list(CORE_PATHS)
        + [f"/reference/engine/classes/{urllib.parse.quote(name, safe='')}" for name in class_names]
    ))
    if limit:
        paths = paths[:limit]

    docs: list[dict] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(build_roblox_doc, path): path for path in paths}
        for future in concurrent.futures.as_completed(futures):
            try:
                doc = future.result()
            except Exception:
                doc = None
            if doc:
                docs.append(doc)

    lua_docs = build_lua_docs()
    if not lua_docs:
        lua_docs = [doc for doc in existing if doc.get("source") == "Lua 5.4 Reference Manual"]
        if lua_docs:
            print(f"lua manual fetch failed; kept {len(lua_docs)} Lua docs from the current index", file=sys.stderr)
    docs.extend(lua_docs)

    before_merge = len(docs)
    if not no_merge:
        have = {doc["url"] for doc in docs}
        kept = 0
        for old in existing:
            if old["url"] not in have:
                docs.append(old)
                have.add(old["url"])
                kept += 1
    else:
        kept = 0

    docs = [doc for doc in docs if str(doc.get("title") or "").strip() and str(doc.get("url") or "").strip() and len(str(doc.get("text") or "")) >= 120]
    docs.sort(key=lambda doc: (doc["source"], doc["url"]))
    payload = {
        "name": "StudioForge Search Index",
        "version": 1,
        "builtAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "docs": docs,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write("\n")
    by_source: dict[str, int] = {}
    for doc in docs:
        by_source[doc["source"]] = by_source.get(doc["source"], 0) + 1
    print(json.dumps({
        "ok": True, "out": OUT, "bytes": os.path.getsize(OUT),
        "docs": len(docs), "bySource": by_source,
        "requested": len(paths), "freshDocs": before_merge, "keptFromOldIndex": kept,
        "classes": len(class_names), "classSource": class_source,
        "requestedClasses": sum(1 for p in paths if "/reference/engine/classes/" in p),
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

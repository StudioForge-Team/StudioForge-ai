"""Build the bundled Roblox API reference from the public Roblox API dump.

Usage: python scripts/build-roblox-api.py [--dump <path>]

Reads the Roblox API dump (downloaded once and cached in the temp folder, or
given with --dump) and writes resources/forge-roblox-api.json.gz: every class
with its flags and the members a normal script can read or call. Forge V1.0
uses it to answer any "how do I use <Service>" or "what is <Class>" ask.
"""

from __future__ import annotations

import datetime
import gzip
import io
import json
import os
import sys
import tempfile
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "resources", "forge-roblox-api.json.gz")
CACHE = os.path.join(tempfile.gettempdir(), "sf-student-exp", "roblox-api-dump.json")
DUMP_URL = "https://raw.githubusercontent.com/MaximumADHD/Roblox-Client-Tracker/roblox/API-Dump.json"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudioForgeAI/0.1 (chat API index)"
MEMBER_KINDS = ("Function", "Event", "Property", "Callback")
SKIP_TAGS = ("Hidden", "NotScriptable")


def load_dump(path: str = "") -> dict:
    if path:
        with open(path, "rb") as handle:
            return json.loads(handle.read().decode("utf-8"))
    if os.path.isfile(CACHE) and os.path.getsize(CACHE) > 1_000_000:
        with open(CACHE, "rb") as handle:
            return json.loads(handle.read().decode("utf-8"))
    req = urllib.request.Request(DUMP_URL, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=60) as res:
        data = res.read()
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE, "wb") as handle:
        handle.write(data)
    return json.loads(data.decode("utf-8"))


def read_security_ok(member: dict) -> bool:
    """True when a normal script can read or call this member."""
    sec = member.get("Security")
    if sec is None:
        return True
    if isinstance(sec, str):
        return sec == "None"
    if isinstance(sec, dict):
        return str(sec.get("Read", "None")) == "None"
    return False


def type_name(value) -> str:
    if isinstance(value, dict):
        return str(value.get("Name") or "")
    if isinstance(value, list):
        inner = [type_name(v) for v in value]
        return "(" + ", ".join(x or "any" for x in inner) + ")"
    if isinstance(value, str):
        return value
    return ""


def return_name(value) -> str:
    if value is None:
        return ""
    name = type_name(value)
    return "" if name in ("null", "nil") else name


def param_text(param: dict) -> str:
    name = str(param.get("Name") or "value")
    ptype = type_name(param.get("Type")) or "any"
    return f"{name}: {ptype}"


def build_member(member: dict) -> dict | None:
    kind = member.get("MemberType")
    name = member.get("Name")
    if kind not in MEMBER_KINDS or not name:
        return None
    tags = [str(t) for t in (member.get("Tags") or [])]
    if any(t in SKIP_TAGS for t in tags) or not read_security_ok(member):
        return None
    if kind == "Property":
        return {"kind": kind, "name": str(name), "type": type_name(member.get("ValueType")), "tags": tags}
    params = [param_text(p) for p in (member.get("Parameters") or []) if isinstance(p, dict)]
    return {"kind": kind, "name": str(name), "params": params, "returns": return_name(member.get("ReturnType")), "tags": tags}


def build_classes(dump: dict) -> list[dict]:
    out: list[dict] = []
    for cls in dump.get("Classes") or []:
        name = str(cls.get("Name") or "")
        if not name:
            continue
        tags = [str(t) for t in (cls.get("Tags") or [])]
        members: list[dict] = []
        seen: set[tuple[str, str]] = set()
        for member in cls.get("Members") or []:
            built = build_member(member)
            if built is None:
                continue
            key = (built["kind"], built["name"])
            if key in seen:
                continue
            seen.add(key)
            members.append(built)
        out.append({
            "name": name,
            "super": str(cls.get("Superclass") or ""),
            "service": "Service" in tags,
            "creatable": "NotCreatable" not in tags,
            "deprecated": "Deprecated" in tags,
            "members": members,
        })
    out.sort(key=lambda c: c["name"])
    return out


def main() -> int:
    dump_path = ""
    if "--dump" in sys.argv:
        dump_path = sys.argv[sys.argv.index("--dump") + 1]
    dump = load_dump(dump_path)
    classes = build_classes(dump)
    payload = {
        "name": "StudioForge Roblox API Index",
        "version": 1,
        "builtAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": DUMP_URL,
        "classes": classes,
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
    packed = gzip.compress(raw, compresslevel=9, mtime=0)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with io.open(OUT, "wb") as handle:
        handle.write(packed)
    by_kind: dict[str, int] = {}
    for cls in classes:
        for m in cls["members"]:
            by_kind[m["kind"]] = by_kind.get(m["kind"], 0) + 1
    print(json.dumps({
        "ok": True,
        "out": OUT,
        "classes": len(classes),
        "services": sum(1 for c in classes if c["service"]),
        "creatable": sum(1 for c in classes if c["creatable"]),
        "members": by_kind,
        "rawBytes": len(raw),
        "gzBytes": len(packed),
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

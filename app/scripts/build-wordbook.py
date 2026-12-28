"""Build the bundled Forge V1.0 local wordbook from Princeton WordNet 3.0.

Usage:
  python scripts/build-wordbook.py [--wordnet DIR]

Writes resources/forge-wordbook.json.gz (gzip-compressed JSON, fixed mtime): for every single English
word in WordNet, the part of speech,
the first-sense definition and one short usage example. Words, definitions and examples come from
WordNet (WordNet 3.0 License, see resources/forge-wordbook.LICENSE.txt); nothing is hand-written.

DIR must contain the WordNet 3.0 database files (data.noun, data.verb, data.adj, data.adv,
index.noun, index.verb, index.adj, index.adv, index.sense) from the nltk_data `wordnet` corpus
package: https://github.com/nltk/nltk_data/blob/gh-pages/packages/corpora/wordnet.zip
The default DIR is the WORDNET_DIR environment variable, else a `wordnet` folder in the temp dir.
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "resources", "forge-wordbook.json.gz")
POS_FILES = {"noun": "n", "verb": "v", "adj": "a", "adv": "r"}
WORD_RE = re.compile(r"^[A-Za-z][A-Za-z'\-]{0,23}$")
MAX_DEF = 150
MAX_EX = 90


def parse_index(src: str, name: str) -> dict[str, dict]:
    """lemma -> {'pos': pos, 'offsets': [offsets in sense order], 'count': number of senses}."""
    out: dict[str, dict] = {}
    path = os.path.join(src, f"index.{name}")
    for line in open(path, encoding="latin-1"):
        if not line or line[0].isspace():
            continue
        parts = line.split()
        if len(parts) < 6:
            continue
        lemma, pos, synset_cnt = parts[0], parts[1], int(parts[2])
        offsets = [p for p in parts if re.fullmatch(r"\d{8}", p)][:synset_cnt]
        out[lemma] = {"pos": pos, "offsets": offsets, "count": len(offsets)}
    return out


def parse_data(src: str, name: str) -> dict[str, dict]:
    """synset offset -> {'words': [(lemma, lex_id)], 'gloss': text}."""
    out: dict[str, dict] = {}
    path = os.path.join(src, f"data.{name}")
    for line in open(path, encoding="latin-1"):
        if not line.strip() or line.startswith("  "):
            continue
        offset = line[:8]
        bar = line.find("|")
        if bar < 0:
            continue
        head = line[:bar].split()
        w_cnt = int(head[3], 16)
        words: list[tuple[str, int]] = []
        idx = 4
        for _ in range(w_cnt):
            if idx + 1 >= len(head):
                break
            words.append((head[idx], int(head[idx + 1], 16)))
            idx += 2
        out[offset] = {"words": words, "gloss": line[bar + 1 :].strip()}
    return out


def parse_sense(src: str) -> dict[str, dict[int, int]]:
    """(lemma, ss_type) -> {sense_number: tag_cnt}."""
    out: dict[str, dict[int, int]] = {}
    path = os.path.join(src, "index.sense")
    for line in open(path, encoding="latin-1"):
        parts = line.split()
        if len(parts) < 5:
            continue
        key = parts[0]
        lemma, rest = key.split("%", 1)
        ss_type = rest.split(":", 1)[0][:1]  # 1 noun, 2 verb, 3 adj, 4 adv, 5 adj satellite
        ss_type = {"1": "n", "2": "v", "3": "a", "4": "r", "5": "a"}.get(ss_type, "")
        if not ss_type:
            continue
        try:
            sense_number = int(parts[2])
            tag_cnt = int(parts[3])
        except ValueError:
            continue
        slot = out.setdefault(f"{lemma}|{ss_type}", {})
        slot[sense_number] = max(slot.get(sense_number, 0), tag_cnt)
    return out


def clean_gloss(gloss: str) -> tuple[str, str]:
    """Split a WordNet gloss into a short definition and one short example."""
    text = re.sub(r"\s+", " ", gloss).strip()
    # Examples in WordNet follow a semicolon and are wrapped in double quotes.
    split_at = None
    for marker in ('; "', "; '", ';"', ";'"):
        at = text.find(marker)
        if at >= 0 and (split_at is None or at < split_at):
            split_at = at
    definition = text[:split_at].strip() if split_at is not None else text
    examples = [m.strip() for m in re.findall(r'"([^"]+)"', text[split_at:] if split_at is not None else "")]
    definition = definition.rstrip("; ,")
    if len(definition) > MAX_DEF:
        cut = definition[:MAX_DEF]
        space = cut.rfind(" ")
        definition = (cut[:space] if space > 60 else cut).rstrip("; ,") + "…"
    example = ""
    for item in examples:
        candidate = item.strip().strip('"\'').rstrip(".,;")
        if 8 <= len(candidate) <= MAX_EX and candidate.lower() != definition.lower():
            example = candidate
            break
    return definition, example


def build(src: str) -> dict[str, dict]:
    sense = parse_sense(src)
    data = {name: parse_data(src, name) for name in POS_FILES}
    index = {name: parse_index(src, name) for name in POS_FILES}
    # lemma (lowercase) -> (pos, data name, offsets, sense count, tag count of sense 1, lemma)
    lemmas: dict[str, list[tuple[str, str, list[str], int, int, str]]] = {}
    for name, pos in POS_FILES.items():
        for lemma, info in index[name].items():
            if not WORD_RE.match(lemma) or "_" in lemma or len(lemma) < 2:
                continue
            key = lemma.lower()
            tags = sense.get(f"{lemma}|{pos}", {})
            first_tag = tags.get(1, 0)
            if not first_tag:
                first_tag = max(tags.values()) if tags else 0
            lemmas.setdefault(key, []).append((pos, name, info["offsets"], info["count"], first_tag, lemma))
    entries: dict[str, dict] = {}
    for key, options in lemmas.items():
        # Prefer the lowercase common word over a capitalized proper noun with the same key.
        options.sort(key=lambda o: (0 if o[5] == o[5].lower() else 1, -o[4], -o[3]))
        variants = []
        for pos, name, offsets, count, first_tag, lemma in options:
            if not offsets:
                continue
            syn = data[name].get(offsets[0])
            if not syn:
                continue
            # The word must be in this synset (adjective satellite markers are stripped).
            words = {w.split("(")[0] for w, _ in syn["words"]}
            if lemma not in words:
                continue
            definition, example = clean_gloss(syn["gloss"])
            if len(definition) < 4:
                continue
            variants.append({"p": pos, "d": definition, "e": example, "f": first_tag, "c": count, "upper": lemma != lemma.lower()})
        if not variants:
            continue
        # Primary sense: the part of speech whose first sense is used most (tag count), else
        # the part of speech with the most senses.
        variants.sort(key=lambda v: (-v["f"], -v["c"], {"n": 0, "v": 1, "a": 2, "r": 3}[v["p"]]))
        primary = variants[0]
        entry = {"p": primary["p"], "d": primary["d"]}
        if primary["e"]:
            entry["e"] = primary["e"]
        if primary["upper"]:
            entry["u"] = 1
        # Add one more meaning from another part of speech when it is also used.
        for alt in variants[1:]:
            if alt["p"] == primary["p"]:
                continue
            if primary["f"] and alt["f"] and alt["f"] * 4 < primary["f"]:
                continue
            if alt["upper"] and not primary["upper"]:
                continue
            entry["p2"] = alt["p"]
            entry["d2"] = alt["d"]
            if alt["e"]:
                entry["e2"] = alt["e"]
            break
        entries[key] = entry
    return dict(sorted(entries.items()))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--wordnet", default=os.environ.get("WORDNET_DIR") or os.path.join(tempfile.gettempdir(), "wordnet"))
    args = parser.parse_args()
    if not os.path.isfile(os.path.join(args.wordnet, "index.sense")):
        print(f"WordNet 3.0 files not found in {args.wordnet}. Download the nltk_data `wordnet` corpus zip and unzip its `wordnet` folder there, or pass --wordnet DIR.")
        return 1
    words = build(args.wordnet)
    payload = {
        "name": "Forge V1.0 local wordbook",
        "version": 1,
        "builtFrom": "Princeton WordNet 3.0 (nltk_data wordnet corpus), single English words with their first meaning and a short example; see forge-wordbook.LICENSE.txt",
        "license": "WordNet 3.0 License (Princeton University)",
        "words": words,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    # Fixed mtime and no stored file name: the same WordNet files always give the same bytes.
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(OUT, "wb") as handle:
        handle.write(gzip.compress(raw, compresslevel=9, mtime=0))
    sample = {w: words.get(w) for w in ("ephemeral", "serendipity", "cat")}
    print(json.dumps({"ok": True, "words": len(words), "bytes": os.path.getsize(OUT), "out": OUT, "sample": sample}, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())

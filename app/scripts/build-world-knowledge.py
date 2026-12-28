"""Build Forge V1.0's bundled world knowledge from public sources.

Usage: python scripts/build-world-knowledge.py [--skip-aliases]

Outputs:
  resources/forge-world-knowledge.json.gz  Wikipedia intro summaries for the
      Wikipedia Vital Articles Level 3 and Level 4 lists plus a modern topics
      list. Every entry keeps its source URL and short aliases (redirects).
  resources/forge-world-facts.json.gz     Structured facts: countries (capital,
      currency, languages, area, population, borders), the 118 chemical
      elements, and planets and the Sun.

The build caches raw API replies in the temp folder, so a second run is fast.
Text from Wikipedia is licensed CC BY-SA 4.0; see
resources/forge-world-knowledge.LICENSE.txt.
"""

from __future__ import annotations

import concurrent.futures
import datetime
import gzip
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESOURCES = os.path.join(ROOT, "resources")
OUT_WORLD = os.path.join(RESOURCES, "forge-world-knowledge.json.gz")
OUT_FACTS = os.path.join(RESOURCES, "forge-world-facts.json.gz")
CACHE = os.path.join(tempfile.gettempdir(), "sf-student-exp", "world-knowledge-cache")
UA = "StudioForgeAI/0.1 (local offline knowledge build; https://studioforge.ai)"
WIKI_API = "https://en.wikipedia.org/w/api.php"
WIKI_RAW = "https://en.wikipedia.org/w/index.php"
COUNTRIES_URL = "https://raw.githubusercontent.com/mledoze/countries/master/countries.json"
ELEMENTS_URL = "https://raw.githubusercontent.com/Bowserinator/Periodic-Table-JSON/master/PeriodicTableJSON.json"
POPULATION_URL = "https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&date=2024&per_page=400"

VITAL4_SUBPAGES = [
    "Arts",
    "Biology and health sciences",
    "Everyday life",
    "Geography",
    "History",
    "Mathematics",
    "People",
    "Philosophy and religion",
    "Physical sciences",
    "Society and social sciences",
    "Technology",
]

# Modern and practical topics that the Vital Articles lists cover thinly or not at all.
EXTRA_TOPICS = [
    "Roblox", "Roblox Studio", "Luau (programming language)", "Minecraft", "Fortnite", "Among Us",
    "Genshin Impact", "Pokémon", "Super Mario", "The Legend of Zelda", "Sonic the Hedgehog", "Tetris",
    "Mario (franchise)", "League of Legends", "Dota 2", "Counter-Strike", "Valorant", "Call of Duty",
    "Grand Theft Auto", "PUBG: Battlegrounds", "Rocket League", "Apex Legends", "Overwatch",
    "Elden Ring", "The Witcher 3: Wild Hunt", "Animal Crossing: New Horizons", "Stardew Valley",
    "Terraria", "Geometry Dash", "Five Nights at Freddy's", "Bendy and the Ink Machine",
    "Discord", "YouTube", "TikTok", "Instagram", "Snapchat", "Reddit", "Twitch", "Netflix", "Spotify",
    "WhatsApp", "Telegram (software)", "Twitter", "X (social network)", "Facebook", "Pinterest",
    "ChatGPT", "OpenAI", "Anthropic", "Claude (language model)", "Gemini (language model)",
    "Llama (language model)", "DeepSeek", "Stable Diffusion", "Midjourney", "GitHub Copilot",
    "Python (programming language)", "JavaScript", "TypeScript", "Rust (programming language)",
    "Go (programming language)", "Kotlin (programming language)", "Swift (programming language)",
    "Dart (programming language)", "Scala (programming language)", "Haskell", "Elixir (programming language)",
    "Lua (programming language)", "C (programming language)", "Assembly language",
    "React (software)", "Next.js", "Node.js", "Express.js", "Vue.js", "Angular (web framework)",
    "Svelte", "Django (web framework)", "Flask (web framework)", "Laravel", "Ruby on Rails",
    "Tailwind CSS", "Bootstrap (front-end framework)", "jQuery", "Webpack",
    "Git", "GitHub", "GitLab", "Docker (software)", "Kubernetes", "PostgreSQL", "MySQL", "MongoDB",
    "Redis", "SQLite", "Apache HTTP Server", "Nginx", "Linux", "Ubuntu", "Debian", "Arch Linux",
    "Windows 11", "macOS", "Android (operating system)", "iOS", "Arduino", "Raspberry Pi",
    "Virtual reality", "Augmented reality", "Mixed reality", "Blockchain", "Cryptocurrency",
    "Bitcoin", "Ethereum", "Non-fungible token", "Smart contract", "Decentralized finance",
    "HTTP", "HTTPS", "JSON", "XML", "YAML", "Representational state transfer", "GraphQL",
    "WebAssembly", "WebSocket", "Domain Name System", "Transmission Control Protocol",
    "Internet Protocol", "Virtual private network", "Wi-Fi", "Bluetooth", "5G", "Unicode", "UTF-8",
    "Data structure", "Binary search", "Sorting algorithm", "Hash table", "Linked list",
    "Stack (abstract data type)", "Queue (abstract data type)", "Tree (data structure)",
    "Graph (discrete mathematics)", "Big O notation", "Object-oriented programming",
    "Functional programming", "Design pattern", "Computer security", "Malware", "Ransomware",
    "Phishing", "Encryption", "Public-key cryptography", "Two-factor authentication",
    "Cloud computing", "Data center", "Quantum computing", "Computer vision",
    "Natural language processing", "Neural network", "Deep learning", "Reinforcement learning",
    "Generative artificial intelligence", "Prompt engineering", "Game engine",
    "Unity (game engine)", "Unreal Engine", "Godot (game engine)", "Game design",
    "Video game development", "Indie game", "Esports", "Game mechanics", "Level design",
    "Speedrunning", "Roblox Corporation", "David Baszucki",
    "Scratch (programming language)", "Blockly", "Visual programming language",
    "No-code development platform", "Low-code development platform", "Application programming interface",
    "Software development", "Agile software development", "Version control", "Unit testing",
    "Debugging", "Compiler", "Interpreter (computing)", "Operating system", "File system",
    "Computer architecture", "Central processing unit", "Graphics processing unit", "Random-access memory",
    "Solid-state drive", "Motherboard", "Computer network", "Router (computing)", "IP address",
    "Server (computing)", "Client (computing)", "Database", "Relational database", "SQL",
    "NoSQL", "Data science", "Data analysis", "Statistics", "Probability", "Linear algebra",
    "Calculus", "Geometry", "Trigonometry", "Algebra", "Number theory", "Game theory",
    "Physics", "Chemistry", "Biology", "Astronomy", "Earth science", "Neuroscience",
    "Psychology", "Sociology", "Economics", "Personal finance", "Investing", "Stock market",
    "Inflation", "Interest", "Compound interest", "Tax", "Budget", "Credit score",
    "Nutrition", "Exercise", "Mental health", "Sleep", "First aid", "Vaccine", "Antibiotic",
    "Climate change", "Renewable energy", "Solar energy", "Wind power", "Nuclear power",
    "Artificial intelligence", "Robot", "Self-driving car", "Electric car", "3D printing",
    "Space exploration", "International Space Station", "James Webb Space Telescope", "SpaceX",
    "NASA", "RFID", "QR code", "Barcode", "Augmented reality", "Virtual world",
    "Metaverse", "Roblox Studio", "GameMaker", "Blender (software)", "Photoshop",
    "Figma", "Canva", "OBS Studio", "Visual Studio Code", "GitHub Actions",
]

LANG_NAMES = {
    "ara": "Arabic", "ces": "Czech", "cym": "Welsh", "deu": "German", "ell": "Greek",
    "eng": "English", "est": "Estonian", "fin": "Finnish", "fra": "French", "heb": "Hebrew",
    "hin": "Hindi", "hrv": "Croatian", "hun": "Hungarian", "ind": "Indonesian", "isl": "Icelandic",
    "ita": "Italian", "jpn": "Japanese", "kor": "Korean", "lav": "Latvian", "lit": "Lithuanian",
    "nld": "Dutch", "nor": "Norwegian", "nob": "Norwegian (Bokmål)", "nno": "Norwegian (Nynorsk)",
    "pol": "Polish", "por": "Portuguese", "ron": "Romanian", "rus": "Russian", "slk": "Slovak",
    "slv": "Slovenian", "spa": "Spanish", "srp": "Serbian", "swe": "Swedish", "swa": "Swahili",
    "tha": "Thai", "tur": "Turkish", "ukr": "Ukrainian", "vie": "Vietnamese", "zho": "Chinese",
    "fas": "Persian", "ben": "Bengali", "urd": "Urdu", "tam": "Tamil", "tel": "Telugu",
    "mar": "Marathi", "mal": "Malayalam", "kan": "Kannada", "guj": "Gujarati", "pan": "Punjabi",
    "mya": "Burmese", "khm": "Khmer", "lao": "Lao", "amh": "Amharic", "som": "Somali",
    "hau": "Hausa", "yor": "Yoruba", "ibo": "Igbo", "zul": "Zulu", "xho": "Xhosa",
    "afr": "Afrikaans", "sq": "Albanian", "sqi": "Albanian", "hy": "Armenian", "hye": "Armenian",
    "aze": "Azerbaijani", "bak": "Bashkir", "bel": "Belarusian", "bos": "Bosnian", "bul": "Bulgarian",
    "cat": "Catalan", "dan": "Danish", "epo": "Esperanto", "eus": "Basque", "glg": "Galician",
    "kat": "Georgian", "kaz": "Kazakh", "kir": "Kyrgyz", "lat": "Latin", "mkd": "Macedonian",
    "mlt": "Maltese", "mon": "Mongolian", "nep": "Nepali", "nya": "Chichewa", "pus": "Pashto",
    "sin": "Sinhala", "slk2": "Slovak", "tgk": "Tajik", "tuk": "Turkmen", "uzb": "Uzbek",
    "fij": "Fijian", "mri": "Māori", "smo": "Samoan", "ton": "Tongan", "her": "Herero",
    "kal": "Greenlandic", "roh": "Romansh", "ltz": "Luxembourgish", "prs": "Dari", "ber": "Berber",
}


def cached_fetch(url: str, timeout: float = 35.0, cache_key: str = "", binary: bool = False):
    """Fetch a URL, caching the response under CACHE for fast repeat builds."""
    os.makedirs(CACHE, exist_ok=True)
    key = hashlib.sha1((cache_key or url).encode("utf-8")).hexdigest()
    path = os.path.join(CACHE, key + (".bin" if binary else ".txt"))
    if os.path.isfile(path) and os.path.getsize(path) > 20:
        mode = "rb" if binary else "r"
        with open(path, mode, **({} if binary else {"encoding": "utf-8"})) as handle:
            return handle.read()
    last: Exception | None = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                data = res.read()
            if binary:
                with open(path, "wb") as handle:
                    handle.write(data)
                return data
            text = data.decode("utf-8", "replace")
            with open(path, "w", encoding="utf-8", newline="") as handle:
                handle.write(text)
            return text
        except urllib.error.HTTPError as err:
            last = err
            if err.code == 404:
                return b"" if binary else ""
            time.sleep(0.8 * (attempt + 1))
        except Exception as err:  # noqa: BLE001
            last = err
            time.sleep(0.8 * (attempt + 1))
    print(f"warning: fetch failed for {url}: {last}", file=sys.stderr)
    return b"" if binary else ""


def fetch_wikitext(title: str) -> str:
    query = urllib.parse.urlencode({"title": title, "action": "raw"})
    return cached_fetch(f"{WIKI_RAW}?{query}", cache_key="raw:" + title)


def extract_article_links(text: str) -> list[str]:
    out: list[str] = []
    for match in re.finditer(r"\[\[([^\[\]]+)\]\]", text or ""):
        target = match.group(1).split("|", 1)[0].split("#", 1)[0].strip().replace("_", " ")
        if not target or ":" in target:
            continue
        if re.match(r"^(?:List of|Index of|Outline of|Timeline of)\b", target, re.I):
            continue
        out.append(target)
    return out


def vital_titles() -> list[str]:
    titles: list[str] = []
    titles.extend(extract_article_links(fetch_wikitext("Wikipedia:Vital articles/Level 3")))
    for sub in VITAL4_SUBPAGES:
        text = fetch_wikitext(f"Wikipedia:Vital articles/Level 4/{sub}")
        titles.extend(extract_article_links(text))
    titles.extend(EXTRA_TOPICS)
    seen: set[str] = set()
    unique: list[str] = []
    for title in titles:
        key = title.lower()
        if key in seen:
            continue
        seen.add(key)
        unique.append(title)
    return unique


def clean_extract(raw: str) -> str:
    text = (raw or "").replace("\u200b", " ").replace("\u00ad", "")
    text = re.sub(r"\[\d+\]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    # Drop pronunciation clutter such as " (/.../; ...)" early in the first sentence.
    text = re.sub(r"\s*\([^)]{0,90}(?:/|listen|pronounced|IPA)[^)]{0,90}\)", "", text, count=1)
    return text


def trim_sentences(text: str, limit: int) -> str:
    """Keep complete sentences up to limit characters; fall back to a word cut."""
    if len(text) <= limit:
        return text
    cut = text[: limit + 1]
    best = -1
    for match in re.finditer(r"[.!?](?=\s|$)", cut):
        if match.end() <= limit:
            best = match.end()
    if best >= max(80, limit // 2):
        return cut[:best].strip()
    space = cut.rfind(" ")
    return (cut[:space] if space > 60 else cut[:limit]).rstrip(" ,;:") + "…"


def split_summary_text(text: str, summary_limit: int = 430, body_limit: int = 900) -> tuple[str, str]:
    clean = clean_extract(text)
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(])", clean) if s.strip()]
    summary_parts: list[str] = []
    summary_len = 0
    index = 0
    for sentence in sentences:
        if summary_parts and summary_len + len(sentence) > summary_limit:
            break
        if len(sentence) > summary_limit and not summary_parts:
            summary_parts.append(trim_sentences(sentence, summary_limit))
            summary_len = summary_limit
            index = 1
            break
        summary_parts.append(sentence)
        summary_len += len(sentence) + 1
        index += 1
        if len(summary_parts) >= 3:
            break
    body_text = " ".join(sentences[index:])
    body = trim_sentences(body_text, body_limit) if body_text else ""
    return " ".join(summary_parts).strip(), body.strip()


def fetch_extract_batch(titles: list[str]) -> list[dict]:
    query = urllib.parse.urlencode(
        {
            "action": "query",
            "prop": "extracts|info",
            "inprop": "url",
            "exintro": "1",
            "explaintext": "1",
            "exlimit": "max",
            "titles": "|".join(titles),
            "redirects": "1",
            "format": "json",
            "formatversion": "2",
        }
    )
    raw = cached_fetch(f"{WIKI_API}?{query}", timeout=40, cache_key="extracts:" + "|".join(titles))
    try:
        payload = json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001
        return []
    pages = payload.get("query", {}).get("pages", [])
    out: list[dict] = []
    for page in pages:
        if not isinstance(page, dict) or page.get("missing") or page.get("invalid"):
            continue
        title = str(page.get("title") or "").strip()
        extract = clean_extract(str(page.get("extract") or ""))
        if not title or len(extract) < 100:
            continue
        low = extract[:260].lower()
        if "may refer to" in low or "can refer to" in low or "may also refer to" in low:
            continue
        url = str(page.get("fullurl") or ("https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"))))
        summary, body = split_summary_text(extract)
        if len(summary) < 50:
            continue
        out.append({"title": title, "url": url, "summary": summary, "text": body})
    return out


def fetch_alias_batch(titles: list[str]) -> dict[str, list[str]]:
    query = urllib.parse.urlencode(
        {
            "action": "query",
            "prop": "redirects",
            "rdlimit": "max",
            "rdnamespace": "0",
            "titles": "|".join(titles),
            "redirects": "1",
            "format": "json",
            "formatversion": "2",
        }
    )
    raw = cached_fetch(f"{WIKI_API}?{query}", timeout=40, cache_key="aliases:" + "|".join(titles))
    try:
        payload = json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001
        return {}
    out: dict[str, list[str]] = {}
    for page in payload.get("query", {}).get("pages", []):
        if not isinstance(page, dict):
            continue
        title = str(page.get("title") or "").strip()
        aliases: list[str] = []
        for redirect in page.get("redirects") or []:
            if not isinstance(redirect, dict):
                continue
            alias = str(redirect.get("title") or "").strip()
            if not alias or alias.lower() == title.lower():
                continue
            if len(alias) > 38 or len(alias.split()) > 5 or ":" in alias:
                continue
            if re.search(r"disambiguation|^list of\b", alias, re.I):
                continue
            aliases.append(alias)
            if len(aliases) >= 12:
                break
        if aliases:
            out[title] = aliases
    return out


def chunks(items: list[str], size: int) -> list[list[str]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def build_world_docs(include_aliases: bool = True, reuse_aliases: bool = False) -> list[dict]:
    titles = vital_titles()
    print(f"requested titles: {len(titles)}", flush=True)
    seed_aliases: dict[str, list[str]] = {}
    if reuse_aliases:
        try:
            with gzip.open(OUT_WORLD, "rt", encoding="utf-8") as handle:
                old = json.load(handle)
            for item in (old.get("docs") if isinstance(old, dict) else []) or []:
                if isinstance(item, dict) and item.get("title"):
                    seed_aliases[str(item["title"]).lower()] = [str(a) for a in (item.get("aliases") or [])]
            print(f"reusing aliases for {len(seed_aliases)} existing pages", flush=True)
        except Exception as err:  # noqa: BLE001
            print(f"could not reuse old aliases: {err}", file=sys.stderr)
    docs_by_title: dict[str, dict] = {}
    batches = chunks(titles, 20)
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(fetch_extract_batch, batch) for batch in batches]
        for done, future in enumerate(concurrent.futures.as_completed(futures), 1):
            try:
                items = future.result()
            except Exception as err:  # noqa: BLE001
                print(f"extract batch error: {err}", file=sys.stderr)
                items = []
            for item in items:
                docs_by_title[item["title"].lower()] = item
            if done % 50 == 0 or done == len(futures):
                print(f"extracts {done}/{len(futures)} batches, {len(docs_by_title)} pages", flush=True)
    if reuse_aliases and seed_aliases:
        for doc in docs_by_title.values():
            doc.setdefault("aliases", list(seed_aliases.get(doc["title"].lower(), [])))
    if include_aliases and not reuse_aliases:
        alias_titles = [doc["title"] for doc in docs_by_title.values()]
        # Ten titles per request keeps redirects under the API's shared 500-result cap,
        # so every page gets its aliases without continuation. Two workers stay under
        # Wikipedia's bot rate limit; reply caches make later rebuilds fast.
        alias_batches = chunks(alias_titles, 10)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(fetch_alias_batch, batch) for batch in alias_batches]
            alias_count = 0
            for done, future in enumerate(concurrent.futures.as_completed(futures), 1):
                try:
                    mapping = future.result()
                except Exception:  # noqa: BLE001
                    mapping = {}
                for title, aliases in mapping.items():
                    doc = docs_by_title.get(title.lower())
                    if doc is None:
                        continue
                    existing = doc.setdefault("aliases", [])
                    for alias in aliases:
                        if alias.lower() not in {doc["title"].lower(), *(a.lower() for a in existing)}:
                            existing.append(alias)
                            alias_count += 1
                if done % 40 == 0 or done == len(futures):
                    print(f"aliases {done}/{len(futures)} batches, {alias_count} names", flush=True)
    docs = sorted(docs_by_title.values(), key=lambda d: d["title"].lower())
    # Precompute search tokens with the same tokenizer the reasoner uses. The reasoner
    # then opens the whole encyclopedia in well under a second instead of tokenizing
    # thousands of articles on every launch.
    trainer_dir = os.path.join(ROOT, "trainer")
    if trainer_dir not in sys.path:
        sys.path.insert(0, trainer_dir)
    import forge_reasoner as reasoner
    for doc in docs:
        doc["tt"] = " ".join(sorted(reasoner.token_set(doc["title"])))
        doc["st"] = " ".join(sorted(reasoner.token_set(doc["summary"])))
        doc["bt"] = " ".join(sorted(reasoner.token_set(doc["text"])))
        doc["at"] = " ".join(sorted(reasoner.token_set(" ".join(doc.get("aliases") or []))))
    return docs


def clean_languages(raw: dict | None) -> list[str]:
    out: list[str] = []
    for code, name in (raw or {}).items():
        label = LANG_NAMES.get(str(code).lower()) or str(name or code)
        if label and label not in out:
            out.append(label)
    return out


def build_countries() -> dict:
    raw = cached_fetch(COUNTRIES_URL, timeout=45)
    countries_raw = json.loads(raw) if raw else []
    population: dict[str, tuple[int, int]] = {}
    try:
        pop_raw = cached_fetch(POPULATION_URL, timeout=45)
        pop_data = json.loads(pop_raw) if pop_raw else []
        for row in (pop_data[1] if isinstance(pop_data, list) and len(pop_data) > 1 else []):
            iso = str(row.get("countryiso3code") or "").upper()
            value = row.get("value")
            year = 0
            try:
                year = int(str(row.get("date") or "0"))
            except ValueError:
                year = 0
            if iso and isinstance(value, (int, float)) and year:
                population[iso] = (int(value), year)
    except Exception as err:  # noqa: BLE001
        print(f"population fetch failed: {err}", file=sys.stderr)
    by_iso3: dict[str, str] = {}
    by_iso2: dict[str, str] = {}
    name_by_iso3: dict[str, str] = {}
    countries: dict[str, dict] = {}
    aliases: dict[str, str] = {}
    for item in countries_raw:
        if not isinstance(item, dict):
            continue
        name_info = item.get("name") or {}
        common = str(name_info.get("common") or "").strip()
        official = str(name_info.get("official") or "").strip()
        if not common:
            continue
        key = common.lower()
        currencies = []
        for code, info in (item.get("currencies") or {}).items():
            if isinstance(info, dict):
                currencies.append({"code": str(code), "name": str(info.get("name") or code), "symbol": str(info.get("symbol") or "")})
        iso3 = str(item.get("cca3") or "").upper()
        iso2 = str(item.get("cca2") or "").upper()
        pop = population.get(iso3)
        record = {
            "name": common,
            "official": official,
            "capital": [str(c) for c in (item.get("capital") or []) if c],
            "currencies": currencies,
            "languages": clean_languages(item.get("languages")),
            "region": str(item.get("region") or ""),
            "subregion": str(item.get("subregion") or ""),
            "areaKm2": item.get("area"),
            "population": pop[0] if pop else None,
            "populationYear": pop[1] if pop else None,
            "alpha2": iso2,
            "alpha3": iso3,
            "landlocked": bool(item.get("landlocked")),
            "borders": [str(b).upper() for b in (item.get("borders") or [])],
            "drivesOn": str((item.get("car") or {}).get("side") or ""),
        }
        countries[key] = record
        if iso3:
            by_iso3[iso3] = key
            name_by_iso3[iso3] = common
        if iso2:
            by_iso2[iso2] = key
        names = [common, official, *(str(x) for x in (item.get("altSpellings") or []))]
        for alias in names:
            alias = re.sub(r"\s+", " ", alias).strip()
            if not alias or len(alias) > 60:
                continue
            alias_key = re.sub(r"^the\s+", "", alias.lower()).strip(" .,")
            if alias_key:
                aliases.setdefault(alias_key, key)
        for alias in (iso2, iso3):
            if alias:
                aliases[alias.lower()] = key
    extra_aliases = {
        "united states": ["America", "US", "USA", "U.S.", "U.S.A."],
        "united kingdom": ["Britain", "Great Britain", "UK", "U.K."],
        "united arab emirates": ["UAE", "U.A.E."],
        "south korea": ["Republic of Korea", "ROK"],
        "north korea": ["DPRK", "Democratic People's Republic of Korea"],
        "russia": ["Russian Federation"],
        "czechia": ["Czech Republic"],
        "ivory coast": ["Cote d'Ivoire", "Côte d'Ivoire"],
        "democratic republic of the congo": ["DR Congo", "DRC", "Congo-Kinshasa"],
        "republic of the congo": ["Congo-Brazzaville"],
        "vatican city": ["Holy See"],
        "east timor": ["Timor-Leste"],
        "turkey": ["Türkiye", "Turkiye"],
        "eswatini": ["Swaziland"],
        "netherlands": ["Holland"],
        "myanmar": ["Burma"],
    }
    for key, names in extra_aliases.items():
        if key in countries:
            for alias in names:
                aliases.setdefault(re.sub(r"\s+", " ", alias.lower()).strip(" .,"), key)
    for key, record in countries.items():
        record["borders"] = [name_by_iso3.get(code, code) for code in record["borders"]]
    return {"countries": countries, "aliases": aliases}


def build_elements() -> dict:
    raw = cached_fetch(ELEMENTS_URL, timeout=45)
    payload = json.loads(raw) if raw else {}
    elements: dict[str, dict] = {}
    aliases: dict[str, str] = {}
    for item in payload.get("elements") or []:
        if not isinstance(item, dict):
            continue
        number = item.get("number")
        name = str(item.get("name") or "").strip()
        symbol = str(item.get("symbol") or "").strip()
        if not isinstance(number, int) or number < 1 or number > 118 or not name or not symbol:
            continue
        summary = clean_extract(str(item.get("summary") or ""))
        summary = trim_sentences(summary, 300)
        record = {
            "name": name,
            "symbol": symbol,
            "number": number,
            "atomicMass": item.get("atomic_mass"),
            "category": str(item.get("category") or ""),
            "phase": str(item.get("phase") or ""),
            "discoveredBy": str(item.get("discovered_by") or "").strip(),
            "period": item.get("period"),
            "group": item.get("group"),
            "block": str(item.get("block") or ""),
            "density": item.get("density"),
            "meltK": item.get("melt"),
            "boilK": item.get("boil"),
            "summary": summary,
        }
        elements[name.lower()] = record
        aliases[name.lower()] = name.lower()
        aliases[symbol.lower()] = name.lower()
        if symbol.lower() == "k":
            aliases["potassium"] = name.lower()
    return {"elements": elements, "aliases": aliases}


PLANETS = [
    {
        "name": "Mercury", "order": 1, "type": "terrestrial planet", "diameterKm": 4879,
        "moons": 0, "day": "about 58.6 Earth days", "year": "about 88 Earth days",
        "avgTempC": 167, "distanceMillionKm": 57.9, "description": "Mercury is the smallest planet and the closest to the Sun. It has almost no atmosphere, so its surface is covered in craters and swings from very hot to very cold.",
    },
    {
        "name": "Venus", "order": 2, "type": "terrestrial planet", "diameterKm": 12104,
        "moons": 0, "day": "about 243 Earth days (it spins backward)", "year": "about 224.7 Earth days",
        "avgTempC": 464, "distanceMillionKm": 108.2, "description": "Venus is the second planet from the Sun and the hottest planet. A thick carbon dioxide atmosphere traps heat in a runaway greenhouse effect.",
    },
    {
        "name": "Earth", "order": 3, "type": "terrestrial planet", "diameterKm": 12742,
        "moons": 1, "day": "about 24 hours", "year": "about 365.25 days",
        "avgTempC": 15, "distanceMillionKm": 149.6, "description": "Earth is the third planet from the Sun and the only known place with life. Liquid water covers about 71 percent of its surface, and its atmosphere is mostly nitrogen and oxygen.",
    },
    {
        "name": "Mars", "order": 4, "type": "terrestrial planet", "diameterKm": 6779,
        "moons": 2, "day": "about 24.6 hours", "year": "about 687 Earth days",
        "avgTempC": -65, "distanceMillionKm": 227.9, "description": "Mars is the fourth planet from the Sun. Iron oxide dust gives it a red color, and it has the largest volcano and one of the deepest canyons in the solar system.",
    },
    {
        "name": "Jupiter", "order": 5, "type": "gas giant", "diameterKm": 139820,
        "moons": "dozens (at least 95 confirmed)", "day": "about 9.9 hours", "year": "about 11.9 Earth years",
        "avgTempC": -110, "distanceMillionKm": 778.5, "description": "Jupiter is the largest planet and the fifth from the Sun. It is a gas giant with a Great Red Spot, a giant storm larger than Earth.",
    },
    {
        "name": "Saturn", "order": 6, "type": "gas giant", "diameterKm": 116460,
        "moons": "dozens (more than 100 confirmed)", "day": "about 10.7 hours", "year": "about 29.5 Earth years",
        "avgTempC": -140, "distanceMillionKm": 1434, "description": "Saturn is the sixth planet and the second largest. Its bright rings are made of ice and rock, and its average density is lower than water.",
    },
    {
        "name": "Uranus", "order": 7, "type": "ice giant", "diameterKm": 50724,
        "moons": "dozens (at least 28 confirmed)", "day": "about 17.2 hours (it spins on its side)", "year": "about 84 Earth years",
        "avgTempC": -195, "distanceMillionKm": 2871, "description": "Uranus is the seventh planet. It is an ice giant that rotates on its side, and methane in its atmosphere gives it a pale blue-green color.",
    },
    {
        "name": "Neptune", "order": 8, "type": "ice giant", "diameterKm": 49244,
        "moons": "dozens (at least 16 confirmed)", "day": "about 16.1 hours", "year": "about 164.8 Earth years",
        "avgTempC": -200, "distanceMillionKm": 4495, "description": "Neptune is the eighth planet and the farthest from the Sun. It is an ice giant with the fastest winds in the solar system.",
    },
    {
        "name": "Pluto", "order": 0, "type": "dwarf planet", "diameterKm": 2377,
        "moons": 5, "day": "about 6.4 Earth days", "year": "about 248 Earth years",
        "avgTempC": -225, "distanceMillionKm": 5906, "description": "Pluto is a dwarf planet in the Kuiper belt. It was counted as the ninth planet until 2006, when astronomers created the dwarf planet category.",
    },
]
SUN = {
    "name": "Sun", "type": "star", "diameterKm": 1392700, "avgSurfaceTempC": 5500,
    "coreTempC": 15000000, "ageBillionYears": 4.6, "distanceMillionKm": 149.6,
    "description": "The Sun is the star at the center of the solar system. It is a ball of hot plasma that makes energy by fusing hydrogen into helium.",
}


def write_gz(path: str, payload: dict) -> tuple[int, int]:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
    packed = gzip.compress(raw, compresslevel=9, mtime=0)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with io.open(path, "wb") as handle:
        handle.write(packed)
    return len(raw), len(packed)


def main() -> int:
    include_aliases = "--skip-aliases" not in sys.argv
    reuse_aliases = "--reuse-aliases" in sys.argv
    docs = build_world_docs(include_aliases=include_aliases, reuse_aliases=reuse_aliases)
    world_payload = {
        "name": "Forge V1.0 world knowledge",
        "version": 1,
        "builtAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Wikipedia (English), Vital Articles Level 3 and Level 4 plus modern topics. Text is CC BY-SA 4.0.",
        "license": "CC BY-SA 4.0 (Wikipedia contributors); see forge-world-knowledge.LICENSE.txt",
        "docs": docs,
    }
    raw_world, gz_world = write_gz(OUT_WORLD, world_payload)
    countries = build_countries()
    elements = build_elements()
    facts_payload = {
        "name": "Forge V1.0 world facts",
        "version": 1,
        "builtAt": world_payload["builtAt"],
        "sources": [
            "Countries: mledoze/countries (ODbL 1.0), https://github.com/mledoze/countries",
            "Population: World Bank indicator SP.POP.TOTL, CC BY 4.0",
            "Elements: Bowserinator/Periodic-Table-JSON (MIT), https://github.com/Bowserinator/Periodic-Table-JSON",
            "Planets and Sun: NASA planetary fact sheets (public domain)",
        ],
        "countries": countries["countries"],
        "countryAliases": countries["aliases"],
        "elements": elements["elements"],
        "elementAliases": elements["aliases"],
        "planets": {p["name"].lower(): p for p in PLANETS},
        "sun": SUN,
    }
    raw_facts, gz_facts = write_gz(OUT_FACTS, facts_payload)
    alias_total = sum(len(doc.get("aliases") or []) for doc in docs)
    print(json.dumps({
        "ok": True,
        "worldDocs": len(docs),
        "aliases": alias_total,
        "worldBytes": len(json.dumps(world_payload, ensure_ascii=False).encode("utf-8")),
        "worldGzBytes": os.path.getsize(OUT_WORLD),
        "countries": len(countries["countries"]),
        "elements": len(elements["elements"]),
        "factsGzBytes": os.path.getsize(OUT_FACTS),
        "outWorld": OUT_WORLD,
        "outFacts": OUT_FACTS,
    }, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

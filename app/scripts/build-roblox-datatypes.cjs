// Build resources/forge-roblox-datatypes.json.gz from the public Roblox Creator Docs
// datatype pages (content/en-us/reference/engine/datatypes/*.yaml in Roblox/creator-docs).
//
// Usage: node scripts/build-roblox-datatypes.cjs [--cache <dir>]
//
// The YAML pages are cached in the temp folder after the first download, so later
// builds work offline. Every documented datatype lands in the index with its real
// summary, constructors, properties, methods, events, callbacks, constants and
// math operators, plus the code samples from the docs. Forge V1.0 reads this index
// to answer "what does CFrame:GetComponents do?" or "how do I use Magnitude".
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");
const zlib = require("zlib");

let yaml;
try {
  yaml = require("js-yaml");
} catch {
  console.error("build-roblox-datatypes: js-yaml is missing. Run npm install first.");
  process.exit(1);
}

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "resources", "forge-roblox-datatypes.json.gz");
const API_URL = "https://api.github.com/repos/Roblox/creator-docs/contents/content/en-us/reference/engine/datatypes";
const RAW_URL = "https://raw.githubusercontent.com/Roblox/creator-docs/main/content/en-us/reference/engine/datatypes/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudioForgeAI/0.1 (datatype index builder)";

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : "";
}

const CACHE = argValue("--cache") || path.join(os.tmpdir(), "sf-student-exp", "creator-docs-datatypes");

function get(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { "User-Agent": UA, Accept: "*/*" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(get(res.headers.location));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${url} -> ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      })
      .on("error", reject);
  });
}

async function yamlFiles() {
  fs.mkdirSync(CACHE, { recursive: true });
  const cached = fs.readdirSync(CACHE).filter((name) => name.endsWith(".yaml"));
  if (cached.length >= 40) return cached.map((name) => path.join(CACHE, name));
  const list = JSON.parse((await get(API_URL)).toString("utf8"));
  const names = list.filter((x) => x && String(x.name).endsWith(".yaml")).map((x) => String(x.name));
  for (const name of names) {
    const target = path.join(CACHE, name);
    if (fs.existsSync(target) && fs.statSync(target).size > 200) continue;
    fs.writeFileSync(target, await get(RAW_URL + name));
  }
  return names.map((name) => path.join(CACHE, name));
}

function cleanText(value, maxLen = 320) {
  let s = String(value || "").replace(/\r/g, "");
  s = s.replace(/```[\s\S]*?```/g, " ");
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  s = s.replace(/`([^`]+)`/g, (_m, code) => {
    const pick = String(code).split("|").pop().trim();
    return pick.replace(/^(?:Datatype|Class)\./, "");
  });
  s = s
    .replace(/&times;/g, "×")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  s = s.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/__([^_]+)__/g, "$1");
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return "";
  // Split sentences only after . ! or ? followed by whitespace or the end, so dots inside
  // member names like BasePart.Color or GuiObject.BackgroundColor3 stay inside the sentence.
  const sentences = s.split(/(?<=[.!?])\s+/);
  let out = "";
  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) continue;
    if (out && out.length + piece.length + 1 > maxLen) break;
    out = out ? `${out} ${piece}` : piece;
    if (out.length >= maxLen * 0.6) break;
  }
  out = out.slice(0, maxLen).trim();
  if (out && !/[.!?]$/.test(out)) out += ".";
  return out;
}

function codeExample(value) {
  const m = String(value || "").match(/```(?:lua|luau)?\s*\n([\s\S]*?)```/);
  if (!m) return "";
  const lines = m[1]
    .replace(/\r/g, "")
    .replace(/\t/g, "  ")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  let code = lines.slice(0, 12).join("\n");
  if (code.length > 600) code = code.slice(0, 600).replace(/\n[^\n]*$/, "");
  if (lines.length > 12) code += "\n-- ...";
  return code;
}

const SECTION_KINDS = [
  ["constructors", "Function", true],
  ["properties", "Property", false],
  ["methods", "Function", false],
  ["events", "Event", false],
  ["callbacks", "Callback", false],
  ["functions", "Function", true],
  ["constants", "Constant", true],
];

function splitMemberName(dtName, rawName) {
  const name = String(rawName || "").trim();
  if (name.startsWith(dtName + ".")) return { name: name.slice(dtName.length + 1), sep: "." };
  if (name.startsWith(dtName + ":")) return { name: name.slice(dtName.length + 1), sep: ":" };
  const m = name.match(/^[A-Za-z0-9_]+([.:])(.+)$/);
  if (m) return { name: m[2], sep: m[1] };
  return { name, sep: "." };
}

function paramRecord(p) {
  const name = String((p && p.name) || "value").trim();
  let type = p && p.type !== undefined && p.type !== null ? String(p.type).trim() : "any";
  if (!type) type = "any";
  let def = p && p.default !== undefined ? p.default : null;
  if (typeof def === "string" && (def.trim() === "" || def.trim() === "nil")) def = null;
  return { n: name, t: type, d: def === undefined ? null : def };
}

function memberFromRaw(dtName, raw, section, kind, metaStatic) {
  const { name, sep } = splitMemberName(dtName, raw.name);
  const staticMember = section === "constructors" || section === "constants" || section === "functions" ? true : metaStatic;
  const params = (Array.isArray(raw.parameters) ? raw.parameters : []).map(paramRecord);
  const returns =
    section === "constructors"
      ? dtName
      : Array.isArray(raw.returns) && raw.returns.length
        ? String(raw.returns[0].type || "").trim()
        : "";
  const type = section === "properties" || section === "constants" ? String(raw.type || "").trim() : "";
  const description = String(raw.description || "");
  const summary = cleanText(raw.summary || description, 320);
  const example = codeExample(description);
  const deprecated =
    Boolean(raw.deprecation_message && String(raw.deprecation_message).trim()) ||
    (Array.isArray(raw.tags) && raw.tags.includes("Deprecated"));
  return {
    name,
    kind,
    static: staticMember,
    params,
    returns,
    type,
    summary,
    example,
    deprecated,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    overloads: 1,
    sep,
  };
}

function betterOverload(candidate, current) {
  if (candidate.deprecated !== current.deprecated) return !candidate.deprecated;
  // Prefer the overload with the most documented defaults (the easiest call to show),
  // then the fewest positive parameters, then a zero-parameter form.
  const defaults = (m) => m.params.filter((p) => p.d !== null && p.d !== undefined).length;
  const candDefaults = defaults(candidate);
  const curDefaults = defaults(current);
  if (candDefaults !== curDefaults) return candDefaults > curDefaults;
  const candPos = candidate.params.length > 0 ? candidate.params.length : Infinity;
  const curPos = current.params.length > 0 ? current.params.length : Infinity;
  return candPos < curPos;
}

function buildDatatype(doc) {
  const dtName = String(doc.name || "").trim();
  const members = [];
  const byKey = new Map();
  for (const [section, kind, metaStatic] of SECTION_KINDS) {
    const list = Array.isArray(doc[section]) ? doc[section] : [];
    for (const raw of list) {
      if (!raw || !raw.name) continue;
      const member = memberFromRaw(dtName, raw, section, kind, metaStatic);
      const key = `${member.kind}:${member.name.toLowerCase()}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.overloads += 1;
        if (betterOverload(member, existing)) {
          const { overloads, tags, ...fresh } = member;
          Object.assign(existing, fresh);
          existing.overloads = overloads;
          existing.tags = tags;
        }
        continue;
      }
      const record = { ...member, order: members.length };
      byKey.set(key, record);
      members.push(record);
    }
  }
  const operators = (Array.isArray(doc.math_operations) ? doc.math_operations : [])
    .filter((op) => op && (op.operation || op.name))
    .map((op) => ({ op: String(op.operation || op.name), summary: cleanText(op.summary || op.description || "", 220) }))
    .filter((op) => op.summary);
  return {
    summary: cleanText(doc.summary || doc.description || "", 320),
    description: cleanText(doc.description || "", 520),
    members: members.map(({ order, ...rest }) => rest),
    operators,
  };
}

async function main() {
  const files = await yamlFiles();
  const datatypes = {};
  for (const file of files.sort()) {
    let doc;
    try {
      doc = yaml.load(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.error(`skip ${path.basename(file)}: ${e.message}`);
      continue;
    }
    if (!doc || !doc.name) continue;
    datatypes[String(doc.name).trim()] = buildDatatype(doc);
  }
  const payload = {
    name: "StudioForge Roblox Datatype Index",
    version: 1,
    builtAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    source: "https://github.com/Roblox/creator-docs (content/en-us/reference/engine/datatypes)",
    note: "Documentation text from Roblox Creator Docs (create.roblox.com/docs), the same source as forge-search-index.json.",
    datatypes,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 9 }));
  const memberCount = Object.values(datatypes).reduce((sum, d) => sum + d.members.length, 0);
  const withExamples = Object.values(datatypes).reduce(
    (sum, d) => sum + d.members.filter((m) => m.example).length,
    0,
  );
  console.log(
    JSON.stringify(
      {
        output: OUT,
        bytes: fs.statSync(OUT).size,
        datatypes: Object.keys(datatypes).length,
        members: memberCount,
        membersWithDocExample: withExamples,
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

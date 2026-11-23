/** Tiny syntax highlighter for chat code blocks. Keeps markup free of HTML strings. */

export type Segment = { text: string; kind?: "comment" | "string" | "number" | "keyword" | "builtin" | "fn" };

type Lang = "lua" | "js" | "py" | "bash" | "json" | "plain";

const KEYWORDS: Record<Lang, Set<string>> = {
  lua: new Set(
    "and break do else elseif end false for function if in local nil not or repeat return then true until while continue export type typeof declare".split(" "),
  ),
  js: new Set(
    "as async await break case catch class const continue debugger default delete do else export extends false finally for from function get if import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while yield implements interface keyof readonly enum type namespace declare abstract private protected public".split(" "),
  ),
  py: new Set(
    "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case".split(" "),
  ),
  bash: new Set(
    "if then else elif fi for in do done case esac function return exit export local readonly while until select declare set unset echo cd source".split(" "),
  ),
  json: new Set(["true", "false", "null"]),
  plain: new Set(),
};

const BUILTINS: Record<Lang, Set<string>> = {
  lua: new Set(
    "game workspace script print warn error pcall xpcall assert type typeof tostring tonumber pairs ipairs next require wait task spawn delay tick os math string table Instance Vector3 Vector2 CFrame Color3 ColorSequence UDim UDim2 Enum Ray Region3 BrickColor NumberRange TweenInfo Random DateTime utf8 bit32 debug coroutine".split(" "),
  ),
  js: new Set(
    "console window document Math JSON Promise Array Object Map Set String Number Boolean Date RegExp Error process globalThis fetch setTimeout clearTimeout setInterval queueMicrotask structuredClone requestAnimationFrame".split(" "),
  ),
  py: new Set("print len range str int float list dict set tuple open self super enumerate zip map filter".split(" ")),
  bash: new Set("cd ls pwd cat mkdir rm cp mv grep sed awk curl npm node git python".split(" ")),
  json: new Set(),
  plain: new Set(),
};

function family(lang?: string): Lang {
  const l = (lang ?? "").toLowerCase();
  if (l === "luau" || l === "lua" || l === "rbx" || l === "rbxlua") return "lua";
  if (["js", "javascript", "jsx", "ts", "typescript", "tsx", "mjs", "cjs", "node"].includes(l)) return "js";
  if (["py", "python", "python3"].includes(l)) return "py";
  if (["bash", "sh", "shell", "zsh", "console", "powershell", "ps1"].includes(l)) return "bash";
  if (l === "json" || l === "jsonc") return "json";
  return "plain";
}

function lineEnd(code: string, from: number): number {
  const j = code.indexOf("\n", from);
  return j < 0 ? code.length : j;
}

/** Splits code into coloured segments. Unrecognised languages come back as one plain segment. */
export function highlight(code: string, lang?: string): Segment[] {
  const fam = family(lang);
  if (fam === "plain") return [{ text: code }];
  const keywords = KEYWORDS[fam];
  const builtins = BUILTINS[fam];
  const out: Segment[] = [];
  let i = 0;
  let plain = "";

  const push = (text: string, kind?: Segment["kind"]) => {
    if (!text) return;
    if (!kind) {
      plain += text;
      return;
    }
    if (plain) {
      out.push({ text: plain });
      plain = "";
    }
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };

  while (i < code.length) {
    const rest = code.slice(i);

    // Comments
    if (fam === "lua" && (rest.startsWith("--[[") || rest.startsWith("--[=["))) {
      const close = rest.startsWith("--[[") ? "]]" : "]=]";
      const end = code.indexOf(close, i + 4);
      const j = end < 0 ? code.length : end + close.length;
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }
    if (fam === "lua" && rest.startsWith("--")) {
      const j = lineEnd(code, i);
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }
    if (fam === "js" && rest.startsWith("//")) {
      const j = lineEnd(code, i);
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }
    if (fam === "js" && rest.startsWith("/*")) {
      const end = code.indexOf("*/", i + 2);
      const j = end < 0 ? code.length : end + 2;
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }
    if ((fam === "py" || fam === "bash") && rest.startsWith("#")) {
      const j = lineEnd(code, i);
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }

    // Strings
    const ch = code[i];
    if (ch === '"' || ch === "'" || (fam === "js" && ch === "`")) {
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === ch) {
          j += 1;
          break;
        }
        // Unescaped single/double quotes do not continue past a line in Lua/JS/Python.
        if (code[j] === "\n" && ch !== "`") break;
        j += 1;
      }
      push(code.slice(i, j), "string");
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && !/[A-Za-z0-9_]/.test(code[i - 1] ?? "")) {
      const m = /^0x[0-9a-f]+|\d+(\.\d+)?([eE][+-]?\d+)?/i.exec(rest);
      if (m) {
        push(m[0], "number");
        i += m[0].length;
        continue;
      }
    }

    // Words
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
      if (m) {
        const word = m[0];
        const after = code[i + word.length] ?? "";
        const kind: Segment["kind"] | undefined = keywords.has(word)
          ? "keyword"
          : builtins.has(word)
            ? "builtin"
            : after === "("
              ? "fn"
              : undefined;
        push(word, kind);
        i += word.length;
        continue;
      }
    }

    push(ch);
    i += 1;
  }

  if (plain) out.push({ text: plain });
  return out;
}

const LABELS: Record<string, string> = {
  luau: "Luau",
  lua: "Lua",
  rbx: "Luau",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  json: "JSON",
  py: "Python",
  python: "Python",
  bash: "Bash",
  sh: "Shell",
  shell: "Shell",
  console: "Console",
  powershell: "PowerShell",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  md: "Markdown",
  markdown: "Markdown",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  text: "Text",
  txt: "Text",
};

/** Human label for a fence language, e.g. `luau` → `Luau`. */
export function langLabel(lang?: string): string {
  const l = (lang ?? "").trim().toLowerCase();
  if (!l) return "Code";
  if (LABELS[l]) return LABELS[l];
  return l.charAt(0).toUpperCase() + l.slice(1);
}

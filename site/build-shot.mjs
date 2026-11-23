// Builds _shot.html: the hero mockup on a bare page, themed from a query string.
// Only the app's colour tokens are pulled in, not its component rules, so the mockup's own
// class names (bubble, seg, send…) can never be re-styled by the application stylesheet.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const read = (relative) => readFileSync(path.join(root, relative), "utf8");

const page = read("site/index.html");
const START = "<!-- mockup:start -->";
const END = "<!-- mockup:end -->";
const from = page.indexOf(START);
const to = page.indexOf(END);
if (from < 0 || to < 0) throw new Error("Mockup markers are missing from site/index.html");
const mockup = page.slice(from + START.length, to).trim();
const spriteStart = page.indexOf('<svg class="sprite"');
const spriteEnd = page.indexOf("</svg>", spriteStart) + 6;
const sprite = spriteStart >= 0 ? page.slice(spriteStart, spriteEnd) : "";

/** First `:root { … }` block of a stylesheet: the base tokens and derived --theme-* values. */
function baseTokens(css) {
  const start = css.indexOf(":root {");
  if (start < 0) return "";
  return css.slice(start, css.indexOf("}", start) + 1);
}

/** One flat variable block, e.g. :root[data-theme-id="…"][data-theme="dark"] { … }. */
function palette(css, id, mode) {
  const needle = `:root[data-theme-id="${id}"][data-theme="${mode}"] {`;
  const start = css.indexOf(needle);
  if (start < 0) return "";
  return css.slice(start, css.indexOf("}", start) + 1);
}

const appStyles = read("src/styles.css");
const redesign = read("src/redesign.css");
const THEMES = ["studioforge-og", "studioforge-default", "studioforge-classic", "studioforge-classic-gold", "studioforge-aurora"];
const paletteCss = [
  baseTokens(appStyles),
  ...THEMES.flatMap((id) => [palette(redesign, id, "dark"), palette(redesign, id, "light")]),
].filter(Boolean).join("\n");

const siteCss = read("site/styles.css");

const shotCss = `
/* The preview host stamps a badge onto <html>; keep it out of the captured frame. */
html > div[style*="2147483647"] { display: none !important; }

body.shot {
  margin: 0; min-height: 100vh; padding: 18px;
  display: grid; place-items: center;
  background: var(--bg); color: var(--text);
  font-family: "InterLocal", "Segoe UI", system-ui, sans-serif;
}
body.shot .reveal { opacity: 1; transform: none; }
body.shot .stage { margin: 0; max-width: 1140px; width: 100%; perspective: none; }
body.shot .stage-glow { opacity: 0.5; }
body.shot .app-frame { transform: none !important; }

body.shot .app-frame { background: var(--panel); border-color: var(--border); }
body.shot .app-titlebar { background: linear-gradient(180deg, var(--panel-2), var(--panel)); border-bottom-color: var(--border); }
body.shot .app-title, body.shot .app-live { color: var(--muted); }
body.shot .traffic i { background: var(--border); }
body.shot .app-rail { background: var(--bg); border-right-color: var(--border); }
body.shot .rail-dot { background: transparent; border-color: transparent; color: var(--muted); }
body.shot .rail-dot.active { background: var(--theme-selected); border-color: var(--theme-selected-line); color: var(--accent); box-shadow: none; }
body.shot .app-logo { background: var(--accent-grad, var(--accent)); color: var(--on-accent, #fff); }
body.shot .app-side { background: var(--panel); border-right-color: var(--border); }
body.shot .side-new { background: var(--theme-selected); border-color: var(--theme-selected-line); color: var(--text); }
body.shot .side-new span { color: var(--accent); }
body.shot .side-label { color: var(--muted); }
body.shot .side-row { color: var(--text); }
body.shot .side-row.on { background: var(--theme-selected); border-color: var(--theme-selected-line); box-shadow: none; color: var(--text); }
body.shot .model-row { color: var(--muted); }
body.shot .status-dot, body.shot .live-dot { background: var(--ok); }
body.shot .app-chat { background: var(--bg); }
body.shot .bubble.user { background: var(--theme-bubble); border-color: var(--theme-bubble-line); color: var(--text); box-shadow: none; }
body.shot .turn, body.shot .turn-tools { color: var(--muted); }
body.shot .turn-title { color: var(--text); }
body.shot .turn-mark { background: var(--theme-selected); border-color: var(--theme-selected-line); color: var(--accent); }
body.shot .answer { color: var(--text); text-align: left; align-self: stretch; max-width: 100%; }
body.shot .answer strong { color: var(--text); }
body.shot .answer ul { color: var(--muted); }
body.shot .turn { text-align: left; }
body.shot .mini { background: var(--panel-2); border-color: var(--border); color: var(--muted); }
body.shot .mini.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 30%, transparent); background: color-mix(in srgb, var(--ok) 8%, transparent); }
body.shot .app-composer { background: var(--panel); border-color: var(--border); box-shadow: 0 18px 44px -30px rgba(0,0,0,0.55); }
body.shot .composer-text { color: var(--muted); }
body.shot .seg, body.shot .pill { background: var(--panel-2); border-color: var(--border); color: var(--muted); }
body.shot .seg b { background: var(--theme-selected); color: var(--text); }
body.shot .ctx { color: var(--muted); }
body.shot .send { background: var(--accent-grad, var(--accent)); }
`;

const html = `<!doctype html>
<html lang="en" data-theme="dark" data-theme-id="studioforge-default" data-theme-family="studioforge">
<head>
<meta charset="utf-8" />
<title>StudioForge preview</title>
<link rel="icon" href="img/logo.png" type="image/png" />
<style>${siteCss}</style>
<style>${paletteCss}</style>
<style>${shotCss}</style>
</head>
<body class="shot">
${sprite}
${mockup}
<script>
  const params = new URLSearchParams(location.search);
  const themeId = params.get("t") || "studioforge-default";
  const mode = params.get("m") === "light" ? "light" : "dark";
  const family = themeId === "studioforge-classic" || themeId === "studioforge-classic-gold" ? "classic" : "studioforge";
  document.documentElement.dataset.themeId = themeId;
  document.documentElement.dataset.theme = mode;
  document.documentElement.dataset.themeFamily = family;
</script>
</body>
</html>
`;

writeFileSync(path.join(here, "_shot.html"), html);
console.log(`wrote site/_shot.html (${Math.round(html.length / 1024)} KB, palette ${paletteCss.length} chars)`);

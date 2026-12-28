// Stage app/site for the Freebuff Sites deploy: public files under deploy-build/assets/,
// worker.mjs and manifest.json beside them. Run from anywhere: node app/site/build-deploy.mjs
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "deploy-build");
const assets = join(out, "assets");
const FILES = ["index.html", "styles.css", "main.js"];
const DIRS = ["img", "fonts"];

const missing = [...FILES, ...DIRS].filter((name) => !existsSync(join(root, name)));
if (missing.length) {
  console.error(`Missing site inputs in ${root}: ${missing.join(", ")}`);
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
for (const file of FILES) cpSync(join(root, file), join(assets, file));
for (const dir of DIRS) cpSync(join(root, dir), join(assets, dir), { recursive: true });

writeFileSync(
  join(out, "worker.mjs"),
  'export default {\n  async fetch(request, env) {\n    return env.ASSETS.fetch(request);\n  },\n};\n',
);
writeFileSync(
  join(out, "manifest.json"),
  `${JSON.stringify(
    {
      entrypoint: "worker.mjs",
      compatibilityDate: "2026-12-28",
      modules: [{ name: "worker.mjs", type: "esm", path: "worker.mjs" }],
      assetsDirectory: "assets",
      spa: false,
    },
    null,
    2,
  )}\n`,
);
console.log(`staged ${FILES.length + DIRS.length} inputs into ${out}`);

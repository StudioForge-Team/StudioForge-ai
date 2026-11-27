/**
 * Ship the material trainer beside the compiled Electron modules.
 *
 * The in-app training worker runs the same trainer as the build script. Copying it into
 * dist-electron keeps one implementation in both the source checkout and the packaged app.
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const source = path.join(root, "scripts", "train-material-model.cjs");
const target = path.join(root, "dist-electron", "train-material-model.cjs");

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(source, target);
console.log(`[material-trainer] copied ${path.relative(root, target)}`);

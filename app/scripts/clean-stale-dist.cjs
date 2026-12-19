#!/usr/bin/env node
/**
 * Remove compiled files whose source was deleted, so a stale module from an earlier build
 * cannot reach the electron-builder package. `tsc` does not delete output for removed files.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "..", "dist-electron");
const removed = ["robloxRecipes", "recipeHelpers"].flatMap((base) => [
  `${base}.js`,
  `${base}.js.map`,
  `${base}.d.ts`,
]);
for (const name of removed) {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) continue;
  fs.rmSync(file, { force: true });
  console.log(`removed stale dist-electron/${name}`);
}

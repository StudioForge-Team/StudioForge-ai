#!/usr/bin/env node
/**
 * Pack/unpack Forge game data for large collections.
 *
 *   npm run build:electron
 *   node scripts/forge-pack.mjs pack <folder-or-files...> <out.sfpack>
 *   node scripts/forge-pack.mjs unpack <file.sfpack> <folder>
 *   node scripts/forge-pack.mjs list <file.sfpack>
 *   node scripts/forge-pack.mjs --self-test
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
let archive;
try {
  archive = require("../dist-electron/forgePack.js");
} catch (error) {
  console.error("Build the main process first: npm run build:electron");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

function usage() {
  console.error(`Usage:
  forge-pack.mjs pack <folder-or-files...> <out.sfpack>
  forge-pack.mjs unpack <file.sfpack> <folder>
  forge-pack.mjs list <file.sfpack>
  forge-pack.mjs --self-test`);
}

function size(bytes) {
  return bytes >= 1_073_741_824
    ? `${(bytes / 1_073_741_824).toFixed(2)} GB`
    : bytes >= 1_048_576
      ? `${(bytes / 1_048_576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-pack-test-"));
  try {
    const input = path.join(root, "games");
    fs.mkdirSync(path.join(input, "nested"), { recursive: true });
    fs.writeFileSync(path.join(input, "one.rbxl"), Buffer.from("place-one"));
    fs.writeFileSync(path.join(input, "nested", "two.rbxm"), Buffer.from("model-two"));
    const pack = path.join(root, "games.sfpack");
    const packed = await archive.packForgeGames([input], pack);
    if (packed.files !== 2) throw new Error(`expected 2 packed files, got ${packed.files}`);
    const out = path.join(root, "unpacked");
    const unpacked = await archive.unpackForgePack(pack, out);
    if (unpacked.files !== 2) throw new Error(`expected 2 unpacked files, got ${unpacked.files}`);
    const one = fs.readFileSync(path.join(out, "one.rbxl"), "utf8");
    const two = fs.readFileSync(path.join(out, "nested", "two.rbxm"), "utf8");
    if (one !== "place-one" || two !== "model-two") throw new Error("unpacked bytes differ");
    const summary = archive.forgePackSummary(pack);
    if (summary.files !== 2) throw new Error("summary has the wrong file count");
    console.log(JSON.stringify({ ok: true, files: summary.files, bytes: summary.packedBytes }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.includes("--self-test")) {
  await selfTest();
} else if (args[0] === "pack" && args.length >= 3) {
  const output = args.at(-1);
  const inputs = args.slice(1, -1);
  const summary = await archive.packForgeGames(inputs, output);
  console.log(`Packed ${summary.files.toLocaleString()} game files into ${output}`);
  console.log(`${size(summary.sourceBytes)} source -> ${size(summary.packedBytes)} packed`);
} else if (args[0] === "unpack" && args.length === 3) {
  const summary = await archive.unpackForgePack(args[1], args[2], (done, total) => {
    if (done === total || done % 250 === 0) console.log(`${done.toLocaleString()} / ${total.toLocaleString()} files`);
  });
  console.log(`Unpacked ${summary.files.toLocaleString()} game files into ${summary.path}`);
} else if (args[0] === "list" && args.length === 2) {
  const summary = archive.forgePackSummary(args[1]);
  console.log(JSON.stringify(summary, null, 2));
} else {
  usage();
  process.exit(1);
}

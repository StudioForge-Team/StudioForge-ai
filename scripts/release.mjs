#!/usr/bin/env node
/**
 * One step for a new version: bump, commit, tag, push. Pushing the tag starts the macOS build
 * in GitHub Actions; the Windows installer is still built on the Windows machine because it
 * bundles the local Python trainer runtime.
 *
 *   npm run release:prepare              # patch bump
 *   npm run release:prepare -- minor      # or: major
 *   npm run release:prepare -- --no-bump  # tag the current version
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const noBump = args.includes("--no-bump");
const bump = args.find((value) => ["patch", "minor", "major"].includes(value)) || "patch";

const run = (command, commandArgs) => {
  execFileSync(command, commandArgs, { stdio: "inherit", shell: process.platform === "win32" });
};

if (!noBump) {
  console.log(`Bumping ${bump}…`);
  run("npm", ["version", bump, "--no-git-tag-version"]);
}

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const tag = `v${version}`;

const existing = execFileSync("git", ["tag", "--list", tag], { encoding: "utf8" }).trim();
if (existing) {
  console.error(`Tag ${tag} already exists. Bump the version or delete the tag first.`);
  process.exit(1);
}

run("git", ["add", "package.json", "package-lock.json"]);
run("git", ["commit", "-m", `Release ${tag}`]);
run("git", ["tag", tag]);
run("git", ["push", "origin", "HEAD", "--follow-tags"]);

console.log(`
Tagged ${tag} and pushed.

  macOS      GitHub Actions builds both architectures and attaches the .dmg, .zip and
             latest-mac.yml to the rolling "studioforge" release.
  Windows    Run \`npm run package\`, then upload StudioForge.Installer.exe and latest.yml
             to the same release.

The release stays a draft until you publish it, so nothing reaches users early.
`);

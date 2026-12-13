#!/usr/bin/env node
/**
 * One step for a new version: bump, commit, tag, push. Pushing the tag starts the macOS build
 * in GitHub Actions; the Windows installer is still built on the Windows machine because it
 * bundles the local Python trainer runtime.
 *
 *   npm run release:prepare               # patch bump
 *   npm run release:prepare -- minor      # or: major
 *   npm run release:prepare -- --no-bump  # tag the current version
 *   npm run release:prepare -- --dry-run  # print what it would do, change nothing
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const noBump = args.includes("--no-bump");
const dryRun = args.includes("--dry-run");
const bump = args.find((value) => ["patch", "minor", "major"].includes(value)) || "patch";

const run = (command, commandArgs) => {
  execFileSync(command, commandArgs, { stdio: "inherit", shell: process.platform === "win32" });
};

const git = (commandArgs) =>
  execFileSync("git", commandArgs, { encoding: "utf8" }).trim();

const nextVersion = (version, kind) => {
  const [major, minor, patch] = version.split(".").map((part) => Number.parseInt(part, 10));
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
};

const branch = (() => {
  try {
    return git(["rev-parse", "--abbrev-ref", "HEAD"]);
  } catch {
    return "";
  }
})();
const remote = (() => {
  try {
    return git(["remote", "get-url", "origin"]);
  } catch {
    return "";
  }
})();

if (!branch || branch === "HEAD") {
  console.error("Check out a branch before preparing a release.");
  process.exit(1);
}
if (!remote) {
  console.error("No git remote named origin. Add it before preparing a release.");
  process.exit(1);
}

const currentVersion = JSON.parse(readFileSync("package.json", "utf8")).version;
if (!noBump && !dryRun) {
  console.log(`Bumping ${bump}…`);
  run("npm", ["version", bump, "--no-git-tag-version"]);
}
const version =
  dryRun && !noBump
    ? nextVersion(currentVersion, bump)
    : JSON.parse(readFileSync("package.json", "utf8")).version;
const tag = `v${version}`;

const existing = git(["tag", "--list", tag]);
if (existing) {
  console.error(`Tag ${tag} already exists. Bump the version or delete the tag first.`);
  process.exit(1);
}

const stagesLockfile = existsSync("package-lock.json");
const steps = [
  ...(noBump ? [] : [[`npm version ${bump} --no-git-tag-version`]]),
  [`git add package.json${stagesLockfile ? " package-lock.json" : ""}`],
  [`git commit -m "Release ${tag}"`],
  [`git tag ${tag}`],
  [`git push origin ${branch}`],
  [`git push origin ${tag}`],
].map((step) => step[0]);

if (dryRun) {
  console.log(`Dry run on branch "${branch}" (origin: ${remote}). Nothing was changed.\n`);
  console.log(`Version: ${currentVersion}${noBump ? " (unchanged)" : ` -> ${version}`}   Tag: ${tag}\n`);
  console.log("Would run:");
  for (const step of steps) console.log(`  ${step}`);
  console.log(`
Pushing ${tag} matches the macOS workflow's \`on.push.tags: v*\` trigger, so GitHub Actions
builds both architectures and attaches the dmg, zip and latest-mac.yml to the rolling
"studioforge" release.

Windows stays local: run \`npm run package\`, then upload the installer. Windows builds have no update feed.
`);
  process.exit(0);
}

run("git", ["add", "package.json", ...(stagesLockfile ? ["package-lock.json"] : [])]);
run("git", ["commit", "-m", `"Release ${tag}"`]);
run("git", ["tag", tag]);
run("git", ["push", "origin", branch]);
run("git", ["push", "origin", tag]);

console.log(`
Tagged ${tag} and pushed.

  macOS      GitHub Actions builds both architectures and attaches the .dmg, .zip and
             latest-mac.yml to the rolling "studioforge" release.
  Windows    Build the secure relay installer locally: \`cd app && npm run relay:build\`
             then \`npm run package\`. Do not run keys:free or upload an owner-key build.
             Windows builds have no update feed.

The "studioforge" release is published, so uploaded assets are live immediately.
`);

#!/usr/bin/env node
/**
 * Cross-platform development launcher.
 *
 * The old npm script used a shell `&`, which is a command separator on Windows and a background
 * operator on POSIX. That meant Electron either never started or raced the renderer build. This
 * launcher builds the main process first, starts the watch build, and starts Electron once the
 * first renderer build has completed.
 */
import { spawn } from "node:child_process";

const shell = process.platform === "win32";
const dryRun = process.argv.includes("--dry-run");
const children = new Set();
let stopping = false;

function start(command, args, stdio = "inherit") {
  const child = spawn(command, args, { cwd: process.cwd(), stdio, shell, env: process.env });
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // The process may already have exited.
    }
  }
  setTimeout(() => process.exit(code), 100);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stop(0));
}

if (dryRun) {
  console.log("Would run: npm run build:electron");
  console.log("Would run: npx vite build --mode development --watch");
  console.log("Would run: npx electron . (after the first renderer build)");
  process.exit(0);
}

const mainBuild = start("npm", ["run", "build:electron"]);
mainBuild.on("exit", (code) => {
  if (code) process.exit(code ?? 1);
  startRenderer();
});

function startRenderer() {
  let electron = null;
  let started = false;
  let output = "";
  const vite = start("npx", ["vite", "build", "--mode", "development", "--watch"], ["ignore", "pipe", "inherit"]);

  const startElectron = () => {
    if (started || stopping) return;
    started = true;
    electron = start("npx", ["electron", "."]);
    electron.on("exit", (code) => stop(code ?? 0));
  };

  vite.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    output += chunk.toString();
    if (!started && /built in\s+\d+\s*ms/i.test(output)) startElectron();
  });
  vite.on("exit", (code) => {
    if (!started) {
      if (code) process.exit(code);
      startElectron();
    }
  });

  // A build can print a different success banner on a new Vite version. Starting after a short
  // delay is safer than leaving the developer with a Vite watcher and no Electron window.
  setTimeout(startElectron, 10_000);
}

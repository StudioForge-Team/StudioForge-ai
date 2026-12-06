/**
 * Starts a private Vite server, runs the offscreen Electron renderer against it, then shuts both
 * down. One command produces the screenshots and the assertion report.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "vite";
import electronPath from "electron";

const PORT = 5180;
const HARNESS = `http://127.0.0.1:${PORT}/harness.html`;
const OUTPUT = path.join(process.cwd(), "renders", "chat-harness");

// A repeatable run owns its evidence directory: stale scenarios from an earlier matrix must not
// look like current results. Keep the report and non-screenshot files.
fs.mkdirSync(OUTPUT, { recursive: true });
for (const file of fs.readdirSync(OUTPUT)) {
  if (file.endsWith(".png")) fs.unlinkSync(path.join(OUTPUT, file));
}

const server = await createServer({
  root: path.join(process.cwd(), "src"),
  configFile: path.join(process.cwd(), "vite.config.ts"),
  server: { host: "127.0.0.1", port: PORT, strictPort: true },
  logLevel: "error",
});

try {
  await server.listen();
  console.log(`Chat harness at ${HARNESS}`);

  const child = spawn(electronPath, ["scripts/chat-render.cjs"], {
    stdio: "inherit",
    env: { ...process.env, CHAT_HARNESS_URL: HARNESS },
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (status, signal) => resolve(signal ? 1 : status ?? 1));
  });
  process.exitCode = code;
} finally {
  await server.close();
}

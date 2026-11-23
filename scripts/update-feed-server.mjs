#!/usr/bin/env node
/**
 * Minimal loopback-only static server for the local auto-update proof.
 * Supports Range requests so electron-updater can use the blockmap differential download.
 *
 * Usage: node scripts/update-feed-server.mjs [root] [port]
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? path.join(process.cwd(), "release"));
const port = Number(process.argv[3] ?? 8787);
const MIME = {
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".exe": "application/octet-stream",
  ".blockmap": "application/octet-stream",
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const requested = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  const file = path.resolve(root, requested);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
    response.writeHead(403);
    response.end("forbidden");
    return;
  }
  let stat;
  try {
    stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error("not a file");
  } catch {
    response.writeHead(404);
    response.end("not found");
    return;
  }

  const headers = {
    "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Content-Length": stat.size,
  };
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start <= end && start < stat.size) {
        headers["Content-Length"] = end - start + 1;
        headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
        response.writeHead(206, headers);
        if (request.method === "HEAD") return response.end();
        fs.createReadStream(file, { start, end }).pipe(response);
        return;
      }
    }
    response.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
    response.end();
    return;
  }

  response.writeHead(200, headers);
  if (request.method === "HEAD") return response.end();
  fs.createReadStream(file).pipe(response);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`update feed ${root} at http://127.0.0.1:${port}/updates/`);
});

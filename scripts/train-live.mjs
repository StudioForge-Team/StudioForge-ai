#!/usr/bin/env node
/**
 * Live training dashboard. Trains in a worker thread and streams per-batch loss, held-out IoU and
 * ETA to http://localhost:5178 so progress is visible from the first batch, not after the run.
 *
 *   node scripts/train-live.mjs --samples 900 --epochs 12
 */
import http from "node:http";
import path from "node:path";
import { Worker } from "node:worker_threads";

const args = process.argv.slice(2);
const num = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? Number(args[index + 1]) : fallback;
};
const samples = num("--samples", 900);
const epochs = num("--epochs", 12);
const outIndex = args.indexOf("--out");
const out = outIndex >= 0 ? path.resolve(args[outIndex + 1]) : path.resolve("electron/model/own-field.bin");
const port = num("--port", 5178);

const clients = new Set();
const history = [];
const broadcast = (event) => {
  history.push(event);
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of clients) client.write(payload);
};

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>StudioForge training</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0f14; color: #e6edf3; font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; }
  header { padding: 18px 24px; border-bottom: 1px solid #1c2530; display: flex; justify-content: space-between; align-items: baseline; }
  h1 { font-size: 15px; margin: 0; letter-spacing: .2px; } h1 span { color: #6b7d90; font-weight: 400; }
  #status { color: #7ee0b0; font-variant-numeric: tabular-nums; }
  .stats { display: grid; grid-template-columns: repeat(5, 1fr); gap: 1px; background: #1c2530; }
  .stat { background: #0b0f14; padding: 14px 24px; }
  .stat b { display: block; font-size: 22px; font-variant-numeric: tabular-nums; font-weight: 600; }
  .stat i { color: #6b7d90; font-style: normal; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; }
  #chart { display: block; width: 100%; height: 320px; }
  .legend { display: flex; gap: 18px; padding: 8px 24px; color: #6b7d90; font-size: 12px; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
  #log { margin: 0; padding: 10px 24px 24px; list-style: none; font: 12px ui-monospace, monospace; color: #9fb0c0; max-height: 180px; overflow: auto; }
  #log li { padding: 2px 0; } #log li.done { color: #7ee0b0; }
</style></head><body>
<header><h1>StudioForge · training the app's own 3D field <span id="device">detecting hardware…</span></h1><div id="status">starting…</div></header>
<div class="stats">
  <div class="stat"><i>epoch</i><b id="epoch">0</b></div>
  <div class="stat"><i>batch loss</i><b id="loss">—</b></div>
  <div class="stat"><i>held-out IoU</i><b id="iou">—</b></div>
  <div class="stat"><i>worst class</i><b id="worst">—</b></div>
  <div class="stat"><i>eta</i><b id="eta">—</b></div>
</div>
<canvas id="chart"></canvas>
<div class="legend"><span><i class="dot" style="background:#4f9dff"></i>batch loss</span><span><i class="dot" style="background:#7ee0b0"></i>held-out IoU</span></div>
<ul id="log"></ul>
<script>
const $ = (id) => document.getElementById(id);
const steps = [], ious = [];
let old = "";
let meta = {};
const canvas = $("chart"), ctx = canvas.getContext("2d");
function fit() { const r = devicePixelRatio || 1; canvas.width = canvas.clientWidth * r; canvas.height = canvas.clientHeight * r; ctx.setTransform(r, 0, 0, r, 0, 0); draw(); }
addEventListener("resize", fit);
function line(points, height, width, color, scale) {
  if (points.length < 2) return;
  ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 2;
  const pad = 24, w = width - pad * 2, h = height - pad * 2;
  points.forEach((value, i) => {
    const x = pad + (i / (points.length - 1)) * w;
    const y = pad + h - Math.min(1, Math.max(0, value / scale)) * h;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.stroke();
}
function draw() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = "#141b24"; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) { const y = 24 + i * (h - 48) / 4; ctx.beginPath(); ctx.moveTo(24, y); ctx.lineTo(w - 24, y); ctx.stroke(); }
  line(steps, h, w, "#4f9dff", Math.max(...steps, 1));
  line(ious, h, w, "#7ee0b0", 1);
}
function addLog(text) {
  const li = document.createElement("li");
  li.textContent = text;
  if (text.startsWith("saved")) li.className = "done";
  $("log").appendChild(li);
  $("log").scrollTop = 1e9;
}
fit();
new EventSource("/events").onmessage = (message) => {
  const event = JSON.parse(message.data);
  if (event.type === "status") $("status").textContent = event.text;
  if (event.type === "device") { $("device").textContent = event.note; $("status").textContent = "hardware profile: " + event.label; }
  if (event.type === "cache") { old = $("status").textContent; $("status").textContent = event.target + (event.hit ? " loaded from cache" : " generated (will cache)"); }
  if (event.type === "data") $("status").textContent = "generating samples " + event.made + " / " + event.total;
  if (event.type === "baseline") $("iou").textContent = (event.iou * 100).toFixed(1) + "%";
  if (event.type === "step") {
    steps.push(event.loss); meta = event;
    $("loss").textContent = event.loss.toFixed(1);
    $("epoch").textContent = event.epoch;
    if (steps.length > 600) steps.shift();
    draw();
  }
  if (event.type === "epoch") {
    ious.push(event.iou);
    $("iou").textContent = (event.iou * 100).toFixed(1) + "%";
    const perBatch = event.elapsed / Math.max(1, event.epoch * (meta.batches || 1));
    const left = perBatch * (meta.batches || 0);
    $("eta").textContent = left > 1 ? Math.round(left) + "s" : "finishing";
    addLog(event.line);
    draw();
  }
  if (event.type === "done") {
    $("status").textContent = "done — weights saved";
    $("worst").textContent = (event.worst * 100).toFixed(1) + "%";
    addLog("saved " + event.file);
  }
};
</script></body></html>`;

const server = http.createServer((request, response) => {
  if (request.url === "/events") {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    for (const event of history) response.write(`data: ${JSON.stringify(event)}\n\n`);
    clients.add(response);
    request.on("close", () => clients.delete(response));
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(page);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`training dashboard: http://127.0.0.1:${port}`);
  const worker = new Worker(new URL("./train-worker.mjs", import.meta.url), { workerData: { samples, epochs, out } });
  worker.on("message", broadcast);
  worker.on("error", (error) => broadcast({ type: "status", text: `error: ${error.message}` }));
  worker.on("exit", (code) => { console.log(`worker exited ${code}`); setTimeout(() => server.close(), 500); });
});

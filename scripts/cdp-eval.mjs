#!/usr/bin/env node
/**
 * Evaluate one expression in the running StudioForge renderer over CDP.
 * Usage: node scripts/cdp-eval.mjs "window.sf.updates.status()"
 */
const port = Number(process.env.SF_CDP_PORT ?? 9222);
const expression = process.argv.slice(2).join(" ");
if (!expression) {
  console.error("usage: node scripts/cdp-eval.mjs <expression>");
  process.exit(2);
}

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((target) => target.type === "page" && /StudioForge/i.test(target.title))
  ?? targets.find((target) => target.type === "page");
if (!page) {
  console.error("no page target");
  process.exit(1);
}

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let id = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const next = ++id;
    pending.set(next, resolve);
    socket.send(JSON.stringify({ id: next, method, params }));
  });
const response = await send("Runtime.evaluate", {
  expression,
  awaitPromise: true,
  returnByValue: true,
});
const result = response.result?.result;
if (response.result?.exceptionDetails) {
  console.error(JSON.stringify(response.result.exceptionDetails, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(result?.value ?? null, null, 2));
socket.close();

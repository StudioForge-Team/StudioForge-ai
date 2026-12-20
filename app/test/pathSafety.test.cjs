const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isExternalUrl, isPathWithin, isTrustedRendererUrl } = require("../dist-electron/pathSafety");
const { RENDERER_INDEX, guardIpcHandle, isTrustedIpcSender } = require("../dist-electron/ipcSender");

test("external links allow only web and mail protocols", () => {
  assert.equal(isExternalUrl("https://example.com/a"), true);
  assert.equal(isExternalUrl("http://localhost:8080"), true);
  assert.equal(isExternalUrl("mailto:help@example.com"), true);
  assert.equal(isExternalUrl("file:///C:/Windows/System32"), false);
  assert.equal(isExternalUrl("data:text/html,hello"), false);
  assert.equal(isExternalUrl("javascript:alert(1)"), false);
  assert.equal(isExternalUrl("not a URL"), false);
  assert.equal(isExternalUrl(`https://example.com/${"a".repeat(5000)}`), false);
});

test("path boundaries reject siblings and parent traversal", () => {
  const root = path.resolve("test-root", "output");
  assert.equal(isPathWithin(root, root), true);
  assert.equal(isPathWithin(root, path.join(root, "nested", "model.glb")), true);
  assert.equal(isPathWithin(root, path.resolve(root, "..", "outside.glb")), false);
  assert.equal(isPathWithin(root, path.resolve(root, "..", "output-evil", "model.glb")), false);
});

test("only the packaged renderer or the dev origin may navigate", () => {
  const index = path.resolve("test-root", "dist-renderer", "index.html");
  const rendererUrl = pathToFileURL(index).href;

  assert.equal(isTrustedRendererUrl(rendererUrl, index), true);
  assert.equal(isTrustedRendererUrl(`${rendererUrl}#chat`, index), true);
  assert.equal(isTrustedRendererUrl(pathToFileURL(path.resolve("test-root", "other.html")).href, index), false);
  assert.equal(isTrustedRendererUrl("https://example.com/", index), false);
  assert.equal(isTrustedRendererUrl("about:blank", index), false);
  assert.equal(isTrustedRendererUrl(rendererUrl, index, "http://127.0.0.1:5173/"), false);
  assert.equal(isTrustedRendererUrl("http://127.0.0.1:5173/settings", index, "http://127.0.0.1:5173/"), true);
  assert.equal(isTrustedRendererUrl("http://127.0.0.1:9999/", index, "http://127.0.0.1:5173/"), false);
});

test("IPC calls are accepted only from the packaged renderer or the dev origin", () => {
  const index = path.resolve("test-root", "dist-renderer", "index.html");
  const rendererUrl = pathToFileURL(index).href;
  const from = (url) => ({ senderFrame: { url } });

  assert.equal(isTrustedIpcSender(from(rendererUrl), index), true);
  assert.equal(isTrustedIpcSender(from(`${rendererUrl}#chat`), index), true);
  assert.equal(isTrustedIpcSender(from("https://example.com/"), index), false);
  assert.equal(isTrustedIpcSender(from("about:blank"), index), false);
  assert.equal(isTrustedIpcSender(from("file:///C:/other/index.html"), index), false);
  assert.equal(isTrustedIpcSender(from("data:text/html,hello"), index), false);
  assert.equal(isTrustedIpcSender({ senderFrame: null }, index), false);
  assert.equal(isTrustedIpcSender(null, index), false);
  assert.equal(isTrustedIpcSender(from("http://127.0.0.1:5173/settings"), index, "http://127.0.0.1:5173/"), true);
  assert.equal(isTrustedIpcSender(from("http://127.0.0.1:9999/"), index, "http://127.0.0.1:5173/"), false);
  assert.equal(isTrustedIpcSender(from(rendererUrl), index, "http://127.0.0.1:5173/"), false);
});

test("the IPC guard passes trusted senders and blocks everything else", () => {
  const index = path.resolve("test-root", "dist-renderer", "index.html");
  const rendererUrl = pathToFileURL(index).href;
  const handlers = new Map();
  const guarded = guardIpcHandle((channel, listener) => handlers.set(channel, listener), index);
  let calls = 0;
  guarded("demo", (_event, value) => {
    calls += 1;
    return value + 1;
  });
  const handler = handlers.get("demo");
  assert.equal(typeof handler, "function");
  assert.equal(handler({ senderFrame: { url: rendererUrl } }, 1), 2, "the packaged renderer page is allowed");
  assert.equal(handler({ senderFrame: { url: `${rendererUrl}#chat` } }, 2), 3);
  assert.throws(() => handler({ senderFrame: { url: "http://127.0.0.1:5173/settings" } }, 3), /untrusted page/, "the dev origin is refused without a dev server");
  assert.throws(() => handler({ senderFrame: { url: "https://example.com/" } }, 1), /untrusted page/, "a foreign page is refused");
  assert.throws(() => handler({ senderFrame: { url: "file:///C:/other/index.html" } }, 1), /untrusted page/);
  assert.throws(() => handler({ senderFrame: null }, 1), /untrusted page/);
  assert.equal(calls, 2, "blocked calls never reach the listener");

  const devHandlers = new Map();
  const devGuarded = guardIpcHandle((channel, listener) => devHandlers.set(channel, listener), index, "http://127.0.0.1:5173/");
  devGuarded("demo", (_event, value) => value + 1);
  const devHandler = devHandlers.get("demo");
  assert.equal(devHandler({ senderFrame: { url: "http://127.0.0.1:5173/settings" } }, 3), 4, "the dev origin is allowed while developing");
  assert.throws(() => devHandler({ senderFrame: { url: rendererUrl } }, 1), /untrusted page/, "the packaged page is not trusted while the dev server runs");
  assert.match(RENDERER_INDEX, /dist-renderer[\\/]index\.html$/, "navigation and IPC trust share one renderer path");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
/** Common shapes of provider keys. A match in a built bundle means a key was hardcoded. */
const KEY_SHAPES =
  /(sk-[A-Za-z0-9_-]{16,}|nvapi-[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|sk-or-v1-[A-Za-z0-9]{10,})/;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

test("built bundles contain no API key-shaped strings", () => {
  for (const dir of ["dist-electron", "dist-renderer"]) {
    const full = path.join(root, dir);
    assert.equal(fs.existsSync(full), true, `${dir} is missing; run npm run build before npm test`);
    for (const file of walk(full)) {
      if (!/\.(js|mjs|cjs|html|css|json)$/i.test(file)) continue;
      // The trained model ships as one huge base64 blob; random base64 can contain an "AIza" run
      // that is model data, not a credential. Blank the weights value by index: running a regex
      // replace across the multi-megabyte string overflows the stack.
      let text = fs.readFileSync(file, "utf8");
      const weightsKey = text.indexOf('"weights"');
      if (weightsKey >= 0) {
        let cursor = weightsKey + 9;
        while (cursor < text.length && /[\s:]/.test(text[cursor])) cursor += 1;
        if (text[cursor] === '"') {
          const end = text.indexOf('"', cursor + 1);
          if (end - cursor > 200) text = `${text.slice(0, cursor + 1)}<model data>${text.slice(end)}`;
        }
      }
      assert.equal(KEY_SHAPES.test(text), false, `${path.relative(root, file)} contains a key-shaped string`);
    }
  }
});

test("no environment or settings file is packed into the app", () => {
  for (const dir of ["dist-electron", "dist-renderer"]) {
    const full = path.join(root, dir);
    assert.equal(fs.existsSync(full), true, `${dir} is missing; run npm run build before npm test`);
    for (const file of walk(full)) {
      const name = path.basename(file).toLowerCase();
      assert.equal(name.startsWith(".env"), false, `${path.relative(root, file)} would ship secrets`);
      assert.notEqual(name, "settings.json", `${path.relative(root, file)} would ship saved settings`);
    }
  }
});

test("the installer packages built output only and keeps user data on uninstall", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  // The app imports only the MCP client and stdio transport. Express, Hono, OAuth/SSE and
  // their transitive HTTP-server packages are never required by the packaged main process.
  const serverOnly = [
    "@hono",
    "hono",
    "express",
    "express-rate-limit",
    "cors",
    "body-parser",
    "raw-body",
    "content-type",
    "content-disposition",
    "cookie",
    "cookie-signature",
    "etag",
    "finalhandler",
    "fresh",
    "merge-descriptors",
    "mime-types",
    "mime-db",
    "on-finished",
    "parseurl",
    "proxy-addr",
    "forwarded",
    "ipaddr.js",
    "qs",
    "range-parser",
    "router",
    "path-to-regexp",
    "send",
    "serve-static",
    "statuses",
    "type-is",
    "vary",
    "accepts",
    "depd",
    "encodeurl",
    "escape-html",
    "http-errors",
    "setprototypeof",
    "toidentifier",
    "unpipe",
    "bytes",
    "destroy",
    "ee-first",
    "media-typer",
    "methods",
    "negotiator",
    "object-inspect",
    "side-channel",
    "side-channel-list",
    "side-channel-map",
    "side-channel-weakmap",
    "jose",
    "eventsource",
    "eventsource-parser",
    "pkce-challenge",
    "iconv-lite",
    "safer-buffer",
    "call-bind",
    "call-bind-apply-helpers",
    "call-bound",
    "es-define-property",
    "es-errors",
    "es-object-atoms",
    "function-bind",
    "get-intrinsic",
    "gopd",
    "has-symbols",
    "hasown",
    "json-schema-typed",
    "math-intrinsics",
    "adm-zip",
    "ip-address",
  ];
  const sdkUnused = [
    "dist/cjs/examples/**/*",
    "dist/cjs/server/index.js",
    "dist/cjs/server/mcp.js",
    "dist/cjs/server/webStandardStreamableHttp.js",
    "dist/cjs/server/sse.js",
    "dist/cjs/server/stdio.js",
    "dist/cjs/server/streamableHttp.js",
    "dist/cjs/server/express.js",
    "dist/cjs/server/sseKeepAlive.js",
    "dist/cjs/server/completable.js",
    "dist/cjs/server/requestBody.js",
    "dist/cjs/server/auth/**/*",
    "dist/cjs/server/middleware/**/*",
    "dist/cjs/client/auth.js",
    "dist/cjs/client/auth-extensions.js",
    "dist/cjs/client/sse.js",
    "dist/cjs/client/streamableHttp.js",
    "dist/cjs/client/websocket.js",
    "dist/cjs/validation/cfworker-provider.js",
    "dist/cjs/experimental/tasks/index.js",
    "dist/cjs/experimental/tasks/server.js",
    "dist/cjs/experimental/tasks/mcp-server.js",
    "dist/cjs/experimental/tasks/stores/**/*",
    "dist/cjs/shared/auth.js",
    "dist/cjs/shared/auth-utils.js",
    "dist/cjs/shared/uriTemplate.js",
    "dist/cjs/shared/transport.js",
    "dist/cjs/shared/toolNameValidation.js",
    "dist/cjs/shared/mediaType.js",
    "dist/cjs/shared/metadataUtils.js",
    "dist/cjs/shared/responseMessage.js",
    "dist/cjs/client/middleware.js",
    "dist/cjs/validation/index.js",
    "dist/cjs/validation/types.js",
    "dist/cjs/experimental/tasks/types.js",
    "dist/cjs/experimental/index.js",
    "dist/cjs/inMemory.js",
    "dist/cjs/spec.types.js",
  ];
  const meshoptUnused = [
    "index.js",
    "benchmark.js",
    "wasi_trace.js",
    "meshopt_clusterizer.js",
    "meshopt_clusterizer.test.js",
    "meshopt_decoder.cjs",
    "meshopt_decoder.mjs",
    "meshopt_decoder.test.js",
    "meshopt_decoder_reference.js",
    "meshopt_encoder.js",
    "meshopt_encoder.test.js",
    "meshopt_simplifier.test.js",
    "meshopt_tangents.js",
    "meshopt_tangents.test.js",
  ];
  assert.deepEqual(pkg.build.files, [
    "dist-electron/**/*",
    "!dist-electron/duo.js",
    "dist-renderer/**/*",
    "package.json",
    "build/icon.png",
    // The renderer is bundled by Vite; its React and Markdown sources are not needed at runtime.
    "!node_modules/react/**/*",
    "!node_modules/react-dom/**/*",
    "!node_modules/scheduler/**/*",
    "!node_modules/marked/**/*",
    "!node_modules/zod/src/**/*",
    "!node_modules/zod/**/*.map",
    "!node_modules/zod/**/*.d.ts",
    "!node_modules/zod/**/*.js",
    "!node_modules/**/*.d.cts",
    "!node_modules/**/*.d.mts",
    "!node_modules/ajv/lib/**/*",
    "!node_modules/ajv-formats/src/**/*",
    "!node_modules/zod-to-json-schema/dist/esm/**/*",
    "!node_modules/@modelcontextprotocol/sdk/dist/esm/**/*",
    "!node_modules/@modelcontextprotocol/sdk/**/*.map",
    "!node_modules/@modelcontextprotocol/sdk/**/*.d.ts",
    "!node_modules/**/*.map",
    "!node_modules/**/*.d.ts",
    "!node_modules/**/README*",
    "!node_modules/**/CHANGELOG*",
    "!node_modules/**/HISTORY*",
    ...sdkUnused.map((name) => `!node_modules/@modelcontextprotocol/sdk/${name}`),
    ...meshoptUnused.map((name) => `!node_modules/meshoptimizer/${name}`),
    ...serverOnly.map((name) => `!node_modules/${name}/**/*`),
    // Keep only the Windows x64 ONNX runtime; the other platform payloads are dead weight.
    "!node_modules/onnxruntime-node/bin/napi-v6/linux/**/*",
    "!node_modules/onnxruntime-node/bin/napi-v6/darwin/**/*",
    "!node_modules/onnxruntime-node/bin/napi-v6/win32/arm64/**/*",
    // WebGPU and CPU are the only execution providers this app opens.
    "!node_modules/onnxruntime-node/bin/napi-v6/win32/x64/DirectML.dll",
    "!node_modules/onnxruntime-node/lib/**/*",
    "!node_modules/onnxruntime-node/script/**/*",
  ]);
  assert.equal(pkg.build.afterPack, "scripts/afterPack.cjs");
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
});

test("afterPack keeps Electron's renderer DLL and removes only dxcompiler on Windows", async () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-afterpack-"));
  try {
    for (const name of ["dxcompiler.dll", "ffmpeg.dll"]) {
      fs.writeFileSync(path.join(appOutDir, name), "");
    }
    await require("../scripts/afterPack.cjs")({ appOutDir, electronPlatformName: "win32" });
    assert.equal(fs.existsSync(path.join(appOutDir, "dxcompiler.dll")), false, "dxcompiler.dll should be removed");
    assert.equal(fs.existsSync(path.join(appOutDir, "ffmpeg.dll")), true, "ffmpeg.dll is required by the renderer");
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});

test("afterPack leaves the macOS bundle untouched", async () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-afterpack-mac-"));
  try {
    const runtime = path.join(appOutDir, "Contents", "Resources", "trainer", "runtime", "Lib", "site-packages", "torch");
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(path.join(appOutDir, "dxcompiler.dll"), "macOS does not ship this");
    fs.writeFileSync(path.join(runtime, "__init__.py"), "");
    await require("../scripts/afterPack.cjs")({ appOutDir, electronPlatformName: "darwin" });
    assert.equal(fs.existsSync(path.join(appOutDir, "dxcompiler.dll")), true);
    assert.equal(fs.existsSync(path.join(runtime, "__init__.py")), true);
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});

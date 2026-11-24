import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const yaml = require("js-yaml");
const { getConfig, validateConfiguration } = require("app-builder-lib/out/util/config/config.js");
const { DebugLogger } = require("builder-util");

function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(root, relative), "utf8"));
}

/** electron-builder resolves NSIS includes from buildResources as well as the project root. */
function resolvePackagingPath(value, buildResources = "build") {
  for (const base of [root, path.join(root, buildResources)]) {
    const candidate = path.join(base, value);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(root, value);
}

function parseIcns(buffer) {
  assert.equal(buffer.toString("ascii", 0, 4), "icns", "missing ICNS magic");
  assert.equal(buffer.readUInt32BE(4), buffer.length, "ICNS header length does not match the file");
  const entries = [];
  let offset = 8;
  while (offset < buffer.length) {
    assert.ok(offset + 8 <= buffer.length, "truncated ICNS entry header");
    const type = buffer.toString("ascii", offset, offset + 4);
    const length = buffer.readUInt32BE(offset + 4);
    assert.ok(length >= 8, `${type} has an invalid length`);
    assert.ok(offset + length <= buffer.length, `${type} runs past the end of the file`);
    entries.push({ type, length, payload: buffer.subarray(offset + 8, offset + length) });
    offset += length;
  }
  assert.equal(offset, buffer.length, "ICNS entries do not exactly fill the file");
  return entries;
}

function pngSize(payload, type) {
  assert.equal(payload.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${type} is not a PNG`);
  return { width: payload.readUInt32BE(16), height: payload.readUInt32BE(20) };
}

function parseIco(buffer) {
  assert.equal(buffer.readUInt16LE(0), 0, "ICO reserved field");
  assert.equal(buffer.readUInt16LE(2), 1, "ICO is not an icon file");
  const count = buffer.readUInt16LE(4);
  assert.ok(count >= 7, `expected a multi-size ICO, found ${count} entries`);
  const sizes = [];
  for (let index = 0; index < count; index += 1) {
    const at = 6 + index * 16;
    const width = buffer[at] || 256;
    const height = buffer[at + 1] || 256;
    const bytes = buffer.readUInt32LE(at + 8);
    const offset = buffer.readUInt32LE(at + 12);
    assert.equal(width, height, "ICO entries must be square");
    assert.ok(offset + bytes <= buffer.length, "ICO entry runs past the end of the file");
    sizes.push(width);
  }
  return sizes;
}

test("electron-builder loads and validates the mac config, and Windows still loads from package.json", async () => {
  const macConfig = await getConfig(root, "electron-builder.mac.yml", null);
  assert.equal(macConfig.mac.icon, "build/icon.icns");
  assert.equal(macConfig.afterPack, "scripts/afterPack.cjs");
  assert.ok(Array.isArray(macConfig.files), "the separate config must carry its own files list");
  assert.equal(macConfig.win, undefined);
  await validateConfiguration(macConfig, new DebugLogger(false));

  const windowsConfig = await getConfig(root, null, null);
  assert.equal(windowsConfig.win.icon, "build/icon.ico");
  assert.equal(windowsConfig.mac, undefined);
  await validateConfiguration(windowsConfig, new DebugLogger(false));
});

test("the macOS icon is a complete, internally consistent ICNS consumed by the mac config", () => {
  const config = yaml.load(fs.readFileSync(path.join(root, "electron-builder.mac.yml"), "utf8"));
  assert.equal(config.mac.icon, "build/icon.icns");
  assert.equal(config.directories.buildResources, "build");

  const iconPath = path.join(root, config.mac.icon);
  assert.equal(fs.existsSync(iconPath), true, "mac.icon does not resolve");
  const entries = parseIcns(fs.readFileSync(iconPath));
  const byType = new Map(entries.map((entry) => [entry.type, entry]));
  const expected = new Map([
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
    ["ic10", 1024],
    ["ic11", 32],
    ["ic12", 64],
    ["ic13", 256],
    ["ic14", 512],
  ]);
  for (const [type, size] of expected) {
    const entry = byType.get(type);
    assert.ok(entry, `ICNS is missing ${type}`);
    assert.deepEqual(pngSize(entry.payload, type), { width: size, height: size });
  }

  // The TOC is what macOS reads first; every entry it names must match the actual entry and
  // every real entry must be listed.
  const toc = byType.get("TOC ");
  assert.ok(toc, "ICNS has no table of contents");
  assert.equal(toc.payload.length % 8, 0);
  const indexed = new Map();
  for (let at = 0; at < toc.payload.length; at += 8) {
    indexed.set(toc.payload.toString("ascii", at, at + 4), toc.payload.readUInt32BE(at + 4));
  }
  for (const entry of entries) {
    if (entry.type === "TOC ") continue;
    assert.equal(indexed.get(entry.type), entry.length, `TOC length mismatch for ${entry.type}`);
  }
  assert.equal(indexed.size, entries.length - 1);
});

test("the macOS electron-builder config is valid and excludes Windows-only payloads", () => {
  const pkg = readJson("package.json");
  const config = yaml.load(fs.readFileSync(path.join(root, "electron-builder.mac.yml"), "utf8"));

  assert.equal(config.appId, pkg.build.appId);
  assert.equal(config.productName, pkg.build.productName);
  assert.deepEqual(config.mac.target.map((target) => target.target), ["dmg", "zip"]);
  for (const target of config.mac.target) {
    assert.deepEqual(target.arch, ["x64", "arm64"]);
  }
  assert.equal(config.mac.identity, null);
  assert.equal(config.mac.hardenedRuntime, false);
  assert.equal(config.mac.gatekeeperAssess, false);
  assert.equal(config.publish.provider, "github");
  assert.equal(config.afterPack, pkg.build.afterPack);
  assert.ok(config.files.includes("dist-electron/**/*"));
  assert.ok(config.files.includes("dist-renderer/**/*"));
  assert.ok(config.files.includes("!node_modules/onnxruntime-node/**/*"));

  const sources = config.extraResources.map((entry) => entry.from);
  assert.ok(sources.includes("electron/model"), "the bundled own model must ship on macOS");
  assert.ok(sources.includes("trainer"), "trainer source assets must ship on macOS");
  for (const windowsOnly of ["trainer/runtime", "build/bundle", "build/StudioForge Contribute.exe"]) {
    assert.equal(sources.includes(windowsOnly), false, `${windowsOnly} is Windows-only`);
  }
  for (const source of sources) {
    assert.equal(fs.existsSync(path.join(root, source)), true, `extraResources source ${source} is missing`);
  }
  const trainerResource = config.extraResources.find((entry) => entry.from === "trainer");
  assert.ok(trainerResource.filter.includes("!**/runtime/**/*"), "the Windows Python runtime must not leak into the app");
  assert.ok(config.dmg.contents.some((entry) => entry.type === "link" && entry.path === "/Applications"));

  assert.equal(pkg.scripts["package:mac"].includes("--config electron-builder.mac.yml"), true);
  assert.equal(fs.existsSync(path.join(root, pkg.build.afterPack)), true);
});

test("the Windows icon, NSIS and ONNX packaging config still resolves", () => {
  const pkg = readJson("package.json");
  assert.equal(pkg.build.win.icon, "build/icon.ico");
  for (const key of ["installerIcon", "uninstallerIcon", "installerHeaderIcon"]) {
    assert.equal(pkg.build.nsis[key], "build/icon.ico");
    assert.equal(fs.existsSync(path.join(root, pkg.build.nsis[key])), true, `nsis.${key} is missing`);
  }
  assert.equal(fs.existsSync(resolvePackagingPath(pkg.build.nsis.include)), true, "installer.nsh is missing");
  const sizes = parseIco(fs.readFileSync(path.join(root, pkg.build.win.icon)));
  for (const size of [16, 32, 48, 256]) assert.ok(sizes.includes(size), `ICO is missing ${size}px`);

  assert.deepEqual(pkg.build.win.target, [{ target: "nsis", arch: ["x64"] }]);
  assert.equal(pkg.build.files.includes("!node_modules/onnxruntime-node/bin/napi-v6/darwin/**/*"), true);
  assert.equal(pkg.build.files.includes("!node_modules/onnxruntime-node/bin/napi-v6/linux/**/*"), true);
  assert.equal(pkg.build.files.includes("!node_modules/onnxruntime-node/bin/napi-v6/win32/arm64/**/*"), true);
  assert.equal(pkg.build.files.includes("!node_modules/onnxruntime-node/bin/napi-v6/win32/x64/DirectML.dll"), true);
  assert.equal(pkg.build.files.includes("!node_modules/onnxruntime-node/bin/napi-v6/win32/x64/**/*"), false);
});

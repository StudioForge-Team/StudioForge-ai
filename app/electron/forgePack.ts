/**
 * A single-file archive for Forge game data.
 *
 * Ten thousand places are painful to copy and hand to another PC as loose files. This format
 * stores the same `.rbxl`, `.rbxlx`, `.rbxm` and `.rbxmx` files in one stream, gzip-compresses
 * each one, and keeps a checksum and byte range for every entry. The game files are still
 * ordinary files after unpacking; no proprietary conversion is involved.
 *
 * This is a small, dependency-free container, not a general ZIP replacement. It deliberately
 * rejects absolute paths, `..` paths and symlinks so an archive from another person cannot write
 * outside the chosen folder.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const MAGIC = Buffer.from("SFPACK1\n", "ascii");
const FORMAT = "studioforge-game-pack";
const VERSION = 1;
const MAX_HEADER_BYTES = 64 * 1024 * 1024;
const GAME_EXTENSIONS = new Set([".rbxl", ".rbxlx", ".rbxm", ".rbxmx"]);

export type ForgePackEntry = {
  /** Slash-separated path relative to the unpack folder. */
  path: string;
  /** Uncompressed size. */
  size: number;
  /** SHA-256 of the uncompressed bytes. */
  sha256: string;
  /** Compressed byte range, relative to the first byte after the header. */
  offset: number;
  compressedSize: number;
};

export type ForgePackHeader = {
  format: typeof FORMAT;
  version: number;
  createdAt: string;
  files: ForgePackEntry[];
  sourceBytes: number;
  packedBytes: number;
};

export type ForgePackSummary = {
  path: string;
  files: number;
  sourceBytes: number;
  packedBytes: number;
  createdAt: string;
};

function isGameFile(file: string): boolean {
  return GAME_EXTENSIONS.has(path.extname(file).toLowerCase());
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Collect game files in sorted order. Symlinks are ignored, not followed. */
export function collectGameFiles(inputs: string[], exclude?: string): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  const excluded = exclude ? path.resolve(exclude) : "";
  const walk = (target: string, depth: number): void => {
    if (depth > 64) return;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(target);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isFile()) {
      const resolved = path.resolve(target);
      if (excluded && resolved === excluded) return;
      if (isGameFile(resolved) && !seen.has(resolved)) {
        seen.add(resolved);
        files.push(resolved);
      }
      return;
    }
    if (!stat.isDirectory()) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => compareText(a.name, b.name))) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      walk(path.join(target, entry.name), depth + 1);
    }
  };
  for (const input of inputs) walk(input, 0);
  return files.sort(compareText);
}

async function writeChunk(stream: fs.WriteStream, chunk: Buffer): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      stream.off("error", onError);
      resolve();
    };
    const onError = (error: Error) => {
      stream.off("drain", onDrain);
      reject(error);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

function safeRelativePath(input: string): string {
  const normalized = input.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.startsWith("../") || normalized.includes("/../") || normalized.includes("\0")) {
    throw new Error(`unsafe path in pack: ${input}`);
  }
  if (path.isAbsolute(normalized) || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`absolute path in pack: ${input}`);
  }
  return normalized;
}

/** Pack one folder or a list of game files. The output is replaced atomically. */
export async function packForgeGames(
  inputs: string[],
  output: string,
): Promise<ForgePackSummary> {
  const out = path.resolve(output);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const files = collectGameFiles(inputs, out);
  if (!files.length) throw new Error("no .rbxl, .rbxlx, .rbxm or .rbxmx files were found");
  const body = `${out}.body-${process.pid}-${Date.now()}`;
  const temporary = `${out}.tmp-${process.pid}-${Date.now()}`;
  const bodyStream = fs.createWriteStream(body);
  const entries: ForgePackEntry[] = [];
  let sourceBytes = 0;
  let packedBytes = 0;
  // Keep the input folder name inside the archive, but never write a ../ entry when the output
  // file sits beside the input folder. A common ancestor gives every file a stable relative path.
  let base = path.dirname(files[0]);
  for (const file of files) {
    while (file !== base && !file.startsWith(`${base}${path.sep}`)) base = path.dirname(base);
  }
  try {
    for (const file of files) {
      const relative = safeRelativePath(path.relative(base, file));
      const stat = fs.statSync(file);
      if (!stat.isFile()) continue;
      const offset = packedBytes;
      const hash = crypto.createHash("sha256");
      let size = 0;
      let compressedSize = 0;
      const source = fs.createReadStream(file);
      const gzip = zlib.createGzip({ level: 9 });
      source.on("data", (chunk: Buffer) => {
        hash.update(chunk);
        size += chunk.length;
      });
      source.on("error", (error) => gzip.destroy(error));
      source.pipe(gzip);
      for await (const chunk of gzip) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        compressedSize += buffer.length;
        await writeChunk(bodyStream, buffer);
      }
      if (size !== stat.size) throw new Error(`file changed while packing: ${file}`);
      entries.push({
        path: relative,
        size,
        sha256: hash.digest("hex"),
        offset,
        compressedSize,
      });
      sourceBytes += size;
      packedBytes += compressedSize;
    }
  } finally {
    await new Promise<void>((resolve) => bodyStream.end(resolve));
  }
  try {
    const header: ForgePackHeader = {
      format: FORMAT,
      version: VERSION,
      createdAt: new Date().toISOString(),
      files: entries,
      sourceBytes,
      packedBytes,
    };
    const encoded = Buffer.from(JSON.stringify(header), "utf8");
    if (encoded.length > MAX_HEADER_BYTES) throw new Error("the pack header is too large");
    const length = Buffer.alloc(4);
    length.writeUInt32LE(encoded.length, 0);
    const final = fs.openSync(temporary, "w");
    try {
      fs.writeSync(final, MAGIC);
      fs.writeSync(final, length);
      fs.writeSync(final, encoded);
    } finally {
      fs.closeSync(final);
    }
    await new Promise<void>((resolve, reject) => {
      const source = fs.createReadStream(body);
      const destination = fs.createWriteStream(temporary, { flags: "a" });
      source.on("error", reject);
      destination.on("error", reject);
      destination.on("finish", resolve);
      source.pipe(destination);
    });
    fs.renameSync(temporary, out);
  } finally {
    try { fs.rmSync(body, { force: true }); } catch { /* temporary */ }
    try { fs.rmSync(temporary, { force: true }); } catch { /* temporary */ }
  }
  return {
    path: out,
    files: entries.length,
    sourceBytes,
    packedBytes,
    createdAt: new Date().toISOString(),
  };
}

function readHeader(pack: string): { header: ForgePackHeader; dataStart: number } {
  const resolved = path.resolve(pack);
  const fd = fs.openSync(resolved, "r");
  try {
    const prefix = Buffer.alloc(12);
    if (fs.readSync(fd, prefix, 0, 12, 0) !== 12 || !prefix.subarray(0, 8).equals(MAGIC)) {
      throw new Error("not a StudioForge game pack");
    }
    const length = prefix.readUInt32LE(8);
    if (!length || length > MAX_HEADER_BYTES) throw new Error("invalid game pack header");
    const encoded = Buffer.alloc(length);
    if (fs.readSync(fd, encoded, 0, length, 12) !== length) {
      throw new Error("the game pack header is cut short");
    }
    let header: ForgePackHeader;
    try {
      header = JSON.parse(encoded.toString("utf8")) as ForgePackHeader;
    } catch {
      throw new Error("the game pack header is not valid JSON");
    }
    if (header.format !== FORMAT || header.version !== VERSION || !Array.isArray(header.files)) {
      throw new Error("unsupported game pack version");
    }
    for (const entry of header.files) {
      if (!entry || typeof entry.path !== "string"
        || !Number.isFinite(entry.size) || !Number.isFinite(entry.offset)
        || !Number.isFinite(entry.compressedSize) || typeof entry.sha256 !== "string") {
        throw new Error("invalid game pack entry");
      }
      safeRelativePath(entry.path);
    }
    return { header, dataStart: 12 + length };
  } finally {
    fs.closeSync(fd);
  }
}

export function forgePackSummary(pack: string): ForgePackSummary {
  const { header } = readHeader(pack);
  return {
    path: path.resolve(pack),
    files: header.files.length,
    sourceBytes: header.sourceBytes,
    packedBytes: header.packedBytes,
    createdAt: header.createdAt,
  };
}

/** Unpack one archive. Each file is checksum-verified before it is renamed into place. */
export async function unpackForgePack(
  pack: string,
  destination: string,
  onProgress?: (done: number, total: number) => void,
): Promise<ForgePackSummary> {
  const { header, dataStart } = readHeader(pack);
  const root = path.resolve(destination);
  fs.mkdirSync(root, { recursive: true });
  let done = 0;
  for (const entry of header.files) {
    const relative = safeRelativePath(entry.path);
    const target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error(`unsafe path in pack: ${entry.path}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
    try {
      const source = fs.createReadStream(pack, {
        start: dataStart + entry.offset,
        end: dataStart + entry.offset + entry.compressedSize - 1,
      });
      const gunzip = zlib.createGunzip();
      const hash = crypto.createHash("sha256");
      let size = 0;
      const output = fs.createWriteStream(temporary);
      source.on("error", (error) => gunzip.destroy(error));
      source.pipe(gunzip);
      try {
        for await (const chunk of gunzip) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          size += buffer.length;
          hash.update(buffer);
          await writeChunk(output, buffer);
        }
      } finally {
        await new Promise<void>((resolve) => output.end(resolve));
      }
      if (size !== entry.size) throw new Error(`size mismatch for ${entry.path}`);
      if (hash.digest("hex") !== entry.sha256) throw new Error(`checksum mismatch for ${entry.path}`);
      fs.renameSync(temporary, target);
      done += 1;
      onProgress?.(done, header.files.length);
    } finally {
      try { fs.rmSync(temporary, { force: true }); } catch { /* temporary */ }
    }
  }
  return {
    path: root,
    files: header.files.length,
    sourceBytes: header.sourceBytes,
    packedBytes: header.packedBytes,
    createdAt: header.createdAt,
  };
}

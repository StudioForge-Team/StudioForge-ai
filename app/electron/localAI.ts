import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * Shared resumable downloader for the remaining local add-ons.
 *
 * The old downloaded language-model chat add-on has been removed. Forge 3D uses
 * the app's own spatial model, so no language-model runtime or GGUF download is installed.
 * This helper is kept for the on-PC reference image model.
 */
export async function downloadFile(
  url: string,
  dest: string,
  options: {
    signal: AbortSignal;
    expectedBytes?: number;
    fetchImpl?: typeof fetch;
    onProgress?: (received: number, total: number) => void;
    check?: (file: string) => Promise<void>;
    hash?: boolean;
  },
): Promise<{ bytes: number; sha256?: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const part = `${dest}.part`;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  let start = 0;
  try {
    start = (await fsp.stat(part)).size;
  } catch {
    start = 0;
  }
  if (start > 0 && options.expectedBytes && start > options.expectedBytes) {
    await fsp.rm(part, { force: true });
    start = 0;
  }

  let res = await fetchImpl(url, {
    headers: start > 0 ? { Range: `bytes=${start}-` } : {},
    signal: options.signal,
    redirect: "follow",
  });
  if (start > 0 && res.status !== 206) {
    await fsp.rm(part, { force: true });
    start = 0;
    res = await fetchImpl(url, { signal: options.signal, redirect: "follow" });
  }
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
  if (!res.body) throw new Error("Download failed: the server sent no data.");

  const length = Number(res.headers.get("content-length") ?? 0) || undefined;
  const total = options.expectedBytes ?? (length ? length + start : undefined);
  const hasher = options.hash ? crypto.createHash("sha256") : null;
  const handle = await fsp.open(part, start > 0 ? "a" : "w");
  let received = start;
  let lastReport = 0;
  try {
    if (hasher && start > 0) {
      const prior = fs.createReadStream(part, { end: Math.max(0, start - 1) });
      for await (const chunk of prior) hasher.update(chunk as Buffer);
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      await handle.write(value);
      hasher?.update(value);
      received += value.byteLength;
      const now = Date.now();
      if (now - lastReport > 200) {
        lastReport = now;
        options.onProgress?.(received, total ?? received);
      }
    }
  } finally {
    await handle.close();
  }
  if (options.signal.aborted) throw new Error("Install cancelled.");
  if (total && received !== total) {
    throw new Error(`Download stopped at ${received.toLocaleString()} of ${total.toLocaleString()} bytes. Retry to resume.`);
  }
  await fsp.rename(part, dest);
  if (options.check) await options.check(dest);
  options.onProgress?.(received, total ?? received);
  return { bytes: received, sha256: hasher?.digest("hex") };
}

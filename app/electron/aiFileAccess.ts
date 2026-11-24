import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { isPathWithin } from "./pathSafety";

function canonical(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/**
 * AI tools may read a model or reference image the user asked for, but not arbitrary files.
 * Downloads keeps generated assets and files the user chose to share; chat-images holds the
 * attachments the app saved itself. Resolving links prevents a shortcut from escaping either.
 */
export function resolveAiAssetPath(raw: string): string {
  const text = raw.trim().replace(/^"|"$/g, "");
  if (!text) throw new Error("No file path was given.");
  let resolved: string;
  try {
    resolved = fs.realpathSync(path.resolve(text));
  } catch {
    throw new Error(`There is no file at ${path.resolve(text)}.`);
  }
  const roots = [
    app.getPath("downloads"),
    path.join(app.getPath("userData"), "chat-images"),
  ].map(canonical);
  if (!roots.some((root) => isPathWithin(root, resolved))) {
    throw new Error(
      `${path.basename(resolved)} is outside Downloads. Move it to Downloads or attach it in chat, then try again.`,
    );
  }
  return resolved;
}

import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { normalizeDisplayName } from "./displayName";

const settingsFile = () => path.join(app.getPath("userData"), "settings.json");

/** The name this PC chose for shared training files. Empty means Anonymous. */
export function savedDisplayName(): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as { displayName?: unknown };
    return normalizeDisplayName(parsed.displayName);
  } catch {
    return "";
  }
}

import path from "node:path";

export type UninstallDataOptions = {
  preferences: boolean;
  chats: boolean;
  models: boolean;
  training: boolean;
  updates: boolean;
};

export type UninstallPathInput = {
  userData: string;
  /** The app's private LocalAppData\StudioForge folder. */
  localRoot: string;
  localAppData: string;
  options: UninstallDataOptions;
};

function unique(paths: string[]): string[] {
  return [...new Set(paths)];
}

/**
 * The files and folders the custom uninstall flow may delete. The application itself is removed
 * by the installer's own uninstaller; this module never returns the install folder.
 */
export function buildUninstallPaths(input: UninstallPathInput): string[] {
  const { userData, localRoot, localAppData, options } = input;
  const all = Object.values(options).every(Boolean);

  // Selecting every category is a complete profile reset. Removing the whole user-data folder
  // also clears Chromium's caches and the other small files the app leaves behind.
  if (all) {
    return unique([
      userData,
      localRoot,
      path.join(localAppData, "studioforge-ai-updater"),
    ]);
  }

  const paths: string[] = [];

  if (options.preferences) {
    paths.push(
      path.join(userData, "settings.json"),
      path.join(userData, "contribution.json"),
      // Legacy key file from the removed in-app key screen.
      path.join(userData, "free-keys.bin"),
    );
  }

  if (options.chats) {
    paths.push(
      path.join(userData, "Local Storage"),
      path.join(userData, "Session Storage"),
    );
  }

  if (options.models) {
    paths.push(
      path.join(userData, "addons"),
      path.join(userData, "own-model"),
      path.join(userData, "mesh-knowledge.json"),
      path.join(userData, "mesh-study.json"),
      path.join(userData, "mesh-training.json"),
    );
  }

  if (options.training) {
    paths.push(
      localRoot,
      path.join(userData, "training-cache"),
      path.join(userData, "trainer-history.json"),
      path.join(userData, "training-data.json"),
    );
  }

  if (options.updates) {
    paths.push(
      path.join(localAppData, "studioforge-ai-updater"),
      path.join(userData, "updates.log"),
      path.join(userData, ".updaterId"),
    );
  }

  return unique(paths);
}

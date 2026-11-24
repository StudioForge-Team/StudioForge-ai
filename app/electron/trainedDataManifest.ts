/**
 * The public trained-data manifest.
 *
 * Keep this module free of Electron and filesystem imports: the app's tests load it in plain Node
 * to verify that a malformed or unexpected manifest can never point the installer at arbitrary data.
 */
export const TRAINED_DATA_FILE_NAMES = ["own-model.json", "text-model.json", "own-field.bin"] as const;

export type TrainedDataFileName = (typeof TRAINED_DATA_FILE_NAMES)[number];

export type TrainedDataFile = {
  name: TrainedDataFileName;
  sha256: string;
  size: number;
};

export type TrainedDataManifest = {
  version: string;
  publishedAt?: string;
  files: TrainedDataFile[];
};

/** 200 MB is far above the current ~62 MB payload but stops a bad manifest from filling a disk. */
export const MAX_TRAINED_DATA_FILE_BYTES = 200 * 1024 * 1024;

const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const REQUIRED = new Set<string>(TRAINED_DATA_FILE_NAMES);

function fail(message: string): never {
  throw new Error(message);
}

/**
 * Validates the remote manifest before any file is downloaded. A release manifest is untrusted
 * input even though it lives on GitHub: only the known trained-data filenames and bounded,
 * checksummed payloads are accepted.
 */
export function parseTrainedDataManifest(raw: unknown): TrainedDataManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("Trained-data manifest is not an object.");
  const value = raw as Record<string, unknown>;
  if (typeof value.version !== "string" || !VERSION_PATTERN.test(value.version)) {
    fail("Trained-data manifest has an invalid version.");
  }
  if (value.publishedAt !== undefined && typeof value.publishedAt !== "string") {
    fail("Trained-data manifest has an invalid publishedAt.");
  }
  if (!Array.isArray(value.files)) fail("Trained-data manifest has no files list.");

  const files = new Map<TrainedDataFileName, TrainedDataFile>();
  for (const entry of value.files) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail("Trained-data manifest contains an invalid file entry.");
    const file = entry as Record<string, unknown>;
    if (typeof file.name !== "string" || !REQUIRED.has(file.name)) {
      fail("Trained-data manifest contains an unexpected file name.");
    }
    const name = file.name as TrainedDataFileName;
    if (files.has(name)) fail(`Trained-data manifest lists ${name} more than once.`);
    if (typeof file.sha256 !== "string" || !SHA256_PATTERN.test(file.sha256)) {
      fail(`Trained-data manifest has an invalid SHA-256 for ${name}.`);
    }
    if (typeof file.size !== "number" || !Number.isSafeInteger(file.size)
      || file.size <= 0 || file.size > MAX_TRAINED_DATA_FILE_BYTES) {
      fail(`Trained-data manifest has an invalid size for ${name}.`);
    }
    files.set(name, { name, sha256: file.sha256.toLowerCase(), size: file.size });
  }

  for (const name of TRAINED_DATA_FILE_NAMES) {
    if (!files.has(name)) fail(`Trained-data manifest is missing ${name}.`);
  }

  return {
    version: value.version,
    ...(typeof value.publishedAt === "string" ? { publishedAt: value.publishedAt } : {}),
    files: TRAINED_DATA_FILE_NAMES.map((name) => files.get(name)!),
  };
}

/** The owner-key fields the personal build accepts. */
export const FREE_KEY_FIELDS = [
  { id: "zai", label: "Z.ai" },
  { id: "nvidia", label: "NVIDIA" },
  { id: "google", label: "Google" },
];

/**
 * Read and verify the untracked free-keys.local.json object. Returns only complete keys.
 * The caller decides whether to write the build module; any problem must stop the build.
 */
export function prepareFreeKeys(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      keys: {},
      problems: ["free-keys.local.json must contain one object with zai, nvidia and/or google keys."],
    };
  }

  const keys = {};
  const problems = [];
  for (const provider of FREE_KEY_FIELDS) {
    const raw = input[provider.id];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string") {
      problems.push(`${provider.label}: use one string value.`);
      continue;
    }
    const key = raw.trim();
    if (!key) continue;
    if (/\s/.test(key) || key.length < 8 || key.length > 512) {
      problems.push(`${provider.label}: paste one complete key (8 to 512 characters, no spaces).`);
      continue;
    }
    keys[provider.id] = key;
  }

  if (Object.keys(keys).length === 0 && problems.length === 0) {
    problems.push("No key found. Add the zai, nvidia or google field to free-keys.local.json.");
  }
  return { keys, problems };
}

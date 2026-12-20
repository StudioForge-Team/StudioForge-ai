/**
 * Remote providers that answer without a user key. The shared relay is added separately when the
 * owner configures one. Ollama and LM Studio are retired. Forge V1.0 is our virtual app profile
 * that runs only on the local engine on this PC, never on a remote route. The chat gate below lets
 * Forge reach only its own local engine URL and keeps every other provider on a secure remote
 * route. Keep this list aligned with the renderer's keyless presets.
 */
export const CORE_KEYLESS_PROVIDERS = [
  "aihorde",
  "pollinations",
  "llm7",
  "kilo",
  "ovh",
  "blockrun",
] as const;

export function isCoreKeylessProvider(providerId: unknown): boolean {
  return typeof providerId === "string"
    && (CORE_KEYLESS_PROVIDERS as readonly string[]).includes(providerId);
}

const LOCAL_CHAT_PROVIDERS = new Set(["ollama", "lmstudio", "custom"]);

/** True for a chat provider that runs a model on this PC instead of a remote service. */
export function isLocalChatProvider(providerId: unknown): boolean {
  return typeof providerId === "string" && LOCAL_CHAT_PROVIDERS.has(providerId.trim().toLowerCase());
}

function localIPv4(host: string): boolean | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return true;
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  return first === 0
    || first === 10
    || first === 127
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

function mappedIPv4(host: string): string | null {
  const at = host.indexOf("::ffff:");
  if (at < 0) return null;
  if (at > 0 && !/^0(?::0){0,5}$/.test(host.slice(0, at).replace(/:$/, ""))) return null;
  const suffix = host.slice(at + 7);
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(suffix)) return suffix;
  const groups = suffix.split(":");
  if (groups.length === 2 && groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) {
    const high = parseInt(groups[0], 16);
    const low = parseInt(groups[1], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return null;
}

function isLocalHost(hostname: string): boolean {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  host = host.replace(/\.+$/, "");
  if (!host) return true;
  if (host.includes(":")) {
    // Unspecified and loopback IPv6.
    if (host === "::" || /^(?:0+:){7}0$/.test(host)) return true;
    if (host === "::1" || /^(?:0+:){7}0*1$/.test(host)) return true;
    // IPv4-mapped IPv6 (URL normalizes dotted forms to hex, such as ::ffff:7f00:1).
    const mapped = mappedIPv4(host);
    if (mapped) return localIPv4(mapped) !== false;
    // Link-local (fe80::/10) and unique local (fc00::/7) IPv6 addresses stay on the local network.
    if (/^fe[89ab][0-9a-f]?:/.test(host) || /^f[cd][0-9a-f]{0,2}:/.test(host)) return true;
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  const v4 = localIPv4(host);
  if (v4 !== null) return v4;
  // A single-label name (such as "ollama") is a local network name, not a public host.
  return !host.includes(".");
}

/** True when a chat URL points at this PC or a local network, not a remote service. */
export function isLocalChatEndpoint(value: unknown): boolean {
  let url: URL;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    return true;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return true;
  return isLocalHost(url.hostname);
}

export type RemoteChatOptions = {
  /** The owner-configured shared relay URL. It may use a local address in a development run. */
  relayUrl?: string | null;
};

/**
 * The final gate for a remote chat route. It refuses retired local providers, local-network
 * addresses and plain HTTP for model routes. The owner-run shared relay is the one HTTP exception.
 * Forge V1.0 uses its own local engine and is checked by requireChatBaseUrl instead.
 */
export function requireRemoteChatBaseUrl(
  providerId: unknown,
  baseUrl: unknown,
  options: RemoteChatOptions = {},
): string {
  if (typeof providerId !== "string" || !providerId.trim()) {
    throw new Error("Choose a model first.");
  }
  const id = providerId.trim().toLowerCase();
  if (LOCAL_CHAT_PROVIDERS.has(id)) {
    throw new Error("Ollama and LM Studio chat are removed. Forge V1.0 uses the local engine; other models use free remote models.");
  }
  const raw = typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") : "";
  if (!raw) throw new Error("The selected provider has no chat address.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The selected provider has an invalid chat address.");
  }
  const relayUrl = typeof options.relayUrl === "string" ? options.relayUrl.trim().replace(/\/+$/, "") : "";
  if (relayUrl && raw === relayUrl) {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("The shared relay needs an HTTP or HTTPS address.");
    }
    return raw;
  }
  if (isLocalHost(url.hostname)) {
    throw new Error("Chat cannot use a local network address. Forge V1.0 uses the local engine; other models use a free remote model.");
  }
  if (url.protocol !== "https:") throw new Error("Chat needs a secure remote HTTPS endpoint.");
  return raw;
}

export type ChatRouteOptions = RemoteChatOptions & {
  /** The configured local engine URL for Forge V1.0. It is the only local chat route. */
  forgeLocalUrl?: string | null;
};

/**
 * The one gate every chat request passes. Forge V1.0 may reach only the configured local engine
 * URL on this PC, never a remote route. Every other provider must pass the remote-only gate.
 */
export function requireChatBaseUrl(
  providerId: unknown,
  baseUrl: unknown,
  options: ChatRouteOptions = {},
): string {
  const id = typeof providerId === "string" ? providerId.trim().toLowerCase() : "";
  if (id === "forge") {
    const raw = typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") : "";
    const local = typeof options.forgeLocalUrl === "string" ? options.forgeLocalUrl.trim().replace(/\/+$/, "") : "";
    let url: URL | null = null;
    let localUrl: URL | null = null;
    try { url = new URL(raw); } catch { url = null; }
    try { localUrl = new URL(local); } catch { localUrl = null; }
    if (!raw || !local || raw !== local || !url || !localUrl
      || url.protocol !== "http:" || localUrl.protocol !== "http:"
      || !isLocalHost(url.hostname) || !isLocalHost(localUrl.hostname)
      || url.hostname !== localUrl.hostname || url.port !== localUrl.port) {
      throw new Error("Forge V1.0 runs only on the local engine on this PC.");
    }
    return raw;
  }
  return requireRemoteChatBaseUrl(providerId, baseUrl, options);
}

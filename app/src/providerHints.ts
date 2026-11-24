/** One sentence telling the user what to do for each provider error code. */
export const PROVIDER_HINTS: Record<string, string> = {
  network: "Check that this computer is online and that a VPN or proxy is not blocking the provider.",
  auth: "Check the free API key if this provider uses one, or pick another free provider.",
  credit: "This free path is unavailable right now. Pick another free provider.",
  rate: "Wait a minute, then try again.",
  server: "The provider is having trouble. Try again shortly.",
  empty: "This provider returned no models. Refresh, or switch to another free provider.",
  url: "The base URL must be the provider's API root, usually ending in /v1, and start with https:// or http://.",
  model: "The provider does not offer that model for chat. Pick another model from the list.",
  request: "The provider could not handle the request. Try a different model.",
};

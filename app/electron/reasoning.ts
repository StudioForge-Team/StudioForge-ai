import type { ReasoningCapability } from "./modelList";

/**
 * The effort value to send with a chat request.
 *
 * - Forge AI V1.0: send the nearest published level when the chosen level is not published.
 * - Other models: send only the exact published level the user chose.
 * - A provider that says the model reasons without levels: nothing (the model decides).
 * - A provider that says the model does not reason: nothing.
 * - A provider that publishes nothing: send nothing. Inventing a reasoning field can make a
 *   compatible server reject the whole request, and an unsupported effort would be a lie.
 */
const ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** The strongest level the model actually publishes, used when "max" is an app-added entry. */
function highestPublished(levels: string[]): string | undefined {
  return levels
    .filter((level) => level.toLowerCase() !== "max")
    .sort((a, b) => ORDER.indexOf(a.toLowerCase()) - ORDER.indexOf(b.toLowerCase()))
    .at(-1)
    ?.toLowerCase();
}

/**
 * The strongest effort that will actually be sent for this model. It uses the same order as
 * effortToSend, so a provider that lists ["medium", "low"] still gets "medium".
 * A provider that maps the app's "max" entry to its own top level is normalized here too.
 */
export function highestEffort(cap: ReasoningCapability | undefined): string | undefined {
  const levels = cap?.efforts;
  if (!cap?.supported || !levels?.length) return undefined;
  if (cap.maxIsMapped) return highestPublished(levels);
  return levels
    .filter((level) => ORDER.includes(level.toLowerCase()))
    .sort((a, b) => ORDER.indexOf(a.toLowerCase()) - ORDER.indexOf(b.toLowerCase()))
    .at(-1)
    ?.toLowerCase();
}

/** The level a model starts on: its strongest published level, or automatic when it has no levels. */
export function startingThinking(cap: ReasoningCapability | undefined): string {
  if (!cap?.supported) return "off";
  return highestEffort(cap) ?? "auto";
}

export function effortToSend(cap: ReasoningCapability | undefined, thinking: string | undefined): string | undefined {
  if (!cap) return undefined;
  const levels = cap.efforts;
  if (!cap.supported || !levels?.length) return undefined;
  const wanted = (thinking ?? "").toLowerCase();
  if (wanted === "auto") return undefined;
  const normalized = wanted === "off" ? "none" : wanted;
  // "max" may be the app's own top entry: send the model's strongest real level instead.
  if (normalized === "max" && cap.maxIsMapped) return highestPublished(levels);
  const exact = levels.find((level) => level.toLowerCase() === normalized);
  if (exact) return exact;
  // Forge AI offers every level. A level the provider did not publish goes to the nearest level
  // it does publish, so the control still has a real effect. Off never becomes a higher level.
  if (normalized === "none") return undefined;
  const target = ORDER.indexOf(normalized);
  if (target < 0) return undefined;
  const published = levels
    .map((level) => level.toLowerCase())
    .filter((level): level is string => ORDER.includes(level))
    .sort((a, b) => Math.abs(ORDER.indexOf(a) - target) - Math.abs(ORDER.indexOf(b) - target));
  return published[0];
}

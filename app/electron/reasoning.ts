import type { ReasoningCapability } from "./modelList";

/**
 * The effort value to send with a chat request.
 *
 * - A provider that publishes levels: only the selected level, and only if it is one of them.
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

export function effortToSend(cap: ReasoningCapability | undefined, thinking: string | undefined): string | undefined {
  if (!cap) return undefined;
  const levels = cap.efforts;
  if (!cap.supported || !levels?.length) return undefined;
  const wanted = (thinking ?? "").toLowerCase();
  // "max" may be the app's own top entry: send the model's strongest real level instead.
  if (wanted === "max" && cap.maxIsMapped) return highestPublished(levels);
  return levels.some((level) => level.toLowerCase() === wanted) ? wanted : undefined;
}

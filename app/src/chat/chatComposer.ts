/**
 * Pure composer decisions: whether a draft can be sent, what a provider receives for an
 * image-only turn, and how the context popover labels the pending draft.
 */

export type OutgoingPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** An attachment without words is still a complete message. */
export function hasSendableMessage(text: string, image?: { name: string } | null): boolean {
  return Boolean(text.trim() || image);
}

/**
 * Provider content for a user turn. An image-only message deliberately has no text part:
 * some OpenAI-compatible providers reject an empty text part.
 */
export function outgoingContent(text: string, imageDataUrl?: string): string | OutgoingPart[] {
  if (!imageDataUrl) return text;
  const parts: OutgoingPart[] = [];
  if (text) parts.push({ type: "text", text });
  parts.push({ type: "image_url", image_url: { url: imageDataUrl } });
  return parts;
}

/** The context popover's description of what the next request's draft contains. */
export function composerDraftLabel(
  text: string,
  image?: { name: string } | null,
): "None" | "Text" | "Image" | "Text + image" {
  if (text.trim()) return image ? "Text + image" : "Text";
  return image ? "Image" : "None";
}

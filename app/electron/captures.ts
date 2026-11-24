import fs from "node:fs";
import path from "node:path";

/** A viewport capture from Studio: on disk for the user, in memory as a data URL for the model. */
export type Capture = { path: string; dataUrl: string; bytes: number };

/**
 * Writes each captured image into `dir` with a timestamped name. A capture that cannot be decoded
 * or written is dropped: the transcript must never claim an image exists when it does not.
 */
export function saveCaptures(images: string[], dir: string): Capture[] {
  const saved: Capture[] = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return saved;
  }
  images.forEach((dataUrl, index) => {
    const match = /^data:(image\/[a-z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
    if (!match) return;
    const ext = match[1].toLowerCase() === "image/jpeg" ? "jpg" : match[1].split("/")[1].replace(/[^a-z0-9]/gi, "") || "png";
    const file = path.join(dir, `capture-${Date.now()}-${index}.${ext}`);
    try {
      const bytes = Buffer.from(match[2], "base64");
      if (bytes.length === 0) return;
      fs.writeFileSync(file, bytes);
      saved.push({ path: file, dataUrl, bytes: bytes.length });
    } catch {
      /* an unwritable file is skipped rather than reported as captured */
    }
  });
  return saved;
}

/** Append screenshot pixels only after every response to the assistant's tool calls is present. */
export function appendCaptureMessage(convo: Array<Record<string, unknown>>, captures: Capture[], canSee: boolean): void {
  if (!canSee || captures.length === 0) return;
  let lastAssistant = convo.length - 1;
  while (lastAssistant >= 0 && convo[lastAssistant].role !== "assistant") lastAssistant--;
  const calls = lastAssistant < 0 ? undefined : convo[lastAssistant].tool_calls;
  if (!Array.isArray(calls)) throw new Error("Cannot attach Studio captures without the originating tool calls.");
  const expected = calls.map((call: { id?: unknown }) => call.id);
  const results = convo.slice(lastAssistant + 1);
  if (expected.some((id) => typeof id !== "string") || results.length !== expected.length ||
      results.some((message, index) => message.role !== "tool" || message.tool_call_id !== expected[index])) {
    throw new Error("Cannot attach Studio captures before all tool results are complete.");
  }
  convo.push({
    role: "user",
    content: [
      { type: "text", text: `Viewport capture from Roblox Studio${captures.length > 1 ? ` (${captures.length} images)` : ""}. Inspect the visible scene or layout, including alignment, overlap, clipping and readability where relevant.` },
      ...captures.map((capture) => ({ type: "image_url", image_url: { url: capture.dataUrl } })),
    ],
  });
}

/** What the model is told about a capture, depending on whether the image itself can be sent to it. */
export function captureNote(captures: Capture[], canSee: boolean): string {
  const files = captures.map((c) => `${c.path} (${Math.round(c.bytes / 1024)} KB)`).join(", ");
  return canSee
    ? `Viewport capture attached as an image and saved at ${files}. Judge the layout from the image, not from the code.`
    : `Viewport capture saved at ${files}; it is on screen for the user. This model is not recorded as accepting image input, so work from the measurements above and say plainly what you could not check visually.`;
}

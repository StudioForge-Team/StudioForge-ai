/**
 * Cloud transcripts are Brotli-compressed and base64-wrapped so the existing `messages` jsonb
 * column can hold them without a schema change. Compression is lossless: every message, field and
 * character comes back exactly as saved, including reasoning and tool details.
 *
 * Rows written before compression existed are still plain arrays, so reads accept both forms.
 * Base64 is 33% larger than the packed bytes, but it keeps the value valid JSON and avoids a
 * migration; without it the database would have to store the full transcript text. A very short
 * transcript stays a plain array when packing would make it bigger.
 */
import { brotliCompress, brotliDecompressSync, constants } from "node:zlib";
import { promisify } from "node:util";

const compress = promisify(brotliCompress);

/** Versioned prefix, so the encoding can change later without guessing at old rows. */
const PREFIX = "sfz1:";

export async function encodeMessages(messages: unknown[]): Promise<string | unknown[]> {
  const json = JSON.stringify(messages);
  const raw = Buffer.from(json, "utf8");
  const packed = await compress(raw, {
    params: {
      // Storage is the priority; the work runs off the main thread and only changed chats are packed.
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
  const encoded = `${PREFIX}${packed.toString("base64")}`;
  // A one-message chat can be smaller as plain JSON; never make storage worse to use an encoding.
  return Buffer.byteLength(encoded, "utf8") < raw.length ? encoded : messages;
}

/** Returns the messages array for a stored row, or null when the value is not a transcript. */
export function expandMessages(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.startsWith(PREFIX)) return null;
  try {
    const raw = brotliDecompressSync(Buffer.from(value.slice(PREFIX.length), "base64"));
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

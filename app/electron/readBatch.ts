/**
 * Speed helper for the tool loop.
 *
 * Models batch independent reads into one round. Awaiting them one at a time makes the turn
 * wait for the sum of every call, so the leading run of read-only calls is fetched together.
 * The batch stops at the first call that changes state, asks the user, or is unknown, which
 * keeps the original order intact and never runs a write before the read it may depend on.
 */
export type ToolCallLike = { id: string; function: { name: string } };

/** Studio handles a handful of concurrent calls well; beyond that the gain is small. */
export const READ_BATCH_LIMIT = 4;

export function leadingReadBatch<T extends ToolCallLike>(calls: T[], isRead: (name: string) => boolean): T[] {
  const batch: T[] = [];
  for (const call of calls) {
    if (batch.length >= READ_BATCH_LIMIT) break;
    if (!isRead(call.function.name)) break;
    batch.push(call);
  }
  return batch;
}

/** A read-only Studio tool is anything offered that cannot change the place or run code. */
export function isPlainRead(name: string, available: Set<string>, writes: Set<string>): boolean {
  return available.has(name) && !writes.has(name);
}

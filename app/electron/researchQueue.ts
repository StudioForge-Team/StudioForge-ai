/**
 * Background knowledge work.
 *
 * A build should never wait on the internet, and it should never be the only time the app learns
 * anything. This queue keeps researching the words people actually type — the whole phrase and
 * each content word inside it — at a polite pace, and writes what it finds to the same study book
 * the build reads. The next build of that subject is therefore instant *and* informed, even for a
 * phrase nobody has typed before.
 *
 * Everything is cached on disk by subjectStudy, so a word is researched once per machine, and a
 * failed lookup is not retried in a tight loop.
 */
import { studySubject } from "./subjectStudy";

export type ResearchFiles = { studyFile?: string; cacheFile?: string };

type Job = { query: string; files: ResearchFiles; tries: number };

const queue: Job[] = [];
const queued = new Set<string>();
const finished = new Set<string>();
let running = 0;
let lastStarted = 0;

/** Two at a time keeps the app responsive and is considerate to the reference services. */
const CONCURRENCY = 2;
const SPACING_MS = 350;
/** How many times a word may be queued again after a failure (a flaky network is not a verdict). */
const MAX_TRIES = 2;

const STOP_WORDS = new Set([
  "a", "an", "the", "of", "in", "on", "with", "and", "or", "for", "to", "at", "by", "from",
  "my", "your", "his", "her", "its", "their", "some", "this", "that", "very", "holding",
  "wearing", "made", "style", "styled", "looking", "big", "small", "tiny", "huge", "little",
]);

/** The words worth researching in a phrase: “a guy in blue cloths” → guy, blue, cloths. */
export function researchTerms(prompt: string): string[] {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
  const terms = new Set<string>();
  if (words.length) terms.add(words[words.length - 1]); // the head noun carries the identity
  for (const word of words) terms.add(word);
  return [...terms];
}

export function queueResearch(query: string, files: ResearchFiles = {}, tries = 0): boolean {
  const key = query.trim().toLowerCase();
  if (!key || queued.has(key) || finished.has(key)) return false;
  queued.add(key);
  queue.push({ query: key, files, tries });
  void drain();
  return true;
}

/**
 * Queue everything worth knowing about a prompt. Deliberately fire-and-forget: the build that
 * called this keeps its own synchronous study result and never waits for the extra terms.
 */
export function warmCourse(prompt: string, files: ResearchFiles = {}): string[] {
  const terms = researchTerms(prompt);
  const whole = prompt.trim().toLowerCase();
  const accepted: string[] = [];
  if (queued.size + queue.length < 64 && queueResearch(whole, files)) accepted.push(whole);
  for (const term of terms) {
    if (queue.length > 48) break;
    if (queueResearch(term, files)) accepted.push(term);
  }
  return accepted;
}

async function drain(): Promise<void> {
  if (running >= CONCURRENCY) return;
  const job = queue.shift();
  if (!job) return;
  running += 1;
  const wait = Math.max(0, lastStarted + SPACING_MS - Date.now());
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  lastStarted = Date.now();
  let found = false;
  try {
    found = (await studySubject(job.query, job.files)) !== null;
  } catch {
    found = false;
  }
  running -= 1;
  if (found || job.tries >= MAX_TRIES) {
    finished.add(job.query);
    queued.delete(job.query);
  } else if (queue.length < 48) queue.push({ ...job, tries: job.tries + 1 });
  void drain();
}

/** Exposed for the build notes: how much background knowledge is still being gathered. */
export function researchPending(): number {
  return queue.length + running;
}

/** Clears the queue. Used by tests so one case cannot leak work into the next. */
export function resetResearch(): void {
  queue.length = 0;
  queued.clear();
  finished.clear();
  running = 0;
  lastStarted = 0;
}

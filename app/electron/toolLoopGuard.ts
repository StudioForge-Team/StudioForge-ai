/**
 * Progress guards for the Studio tool loop.
 *
 * A turn should keep going until the work is done, so there is no meaningful round ceiling.
 * The only things worth interrupting are genuine dead ends: the same information coming back,
 * or the same failure repeating. Even then the model is first told to change approach and the
 * turn continues; it stops only after several corrections in a row produced no progress.
 */
export const LOOP_LIMITS = { rounds: 10_000, stalled: 6, failedCalls: 4, corrections: 6 };

/** A failed Studio write may have partially applied; do not send another until inspected. */
/** Reuse one guard per Studio window across chat turns, never across different windows. */
export class WriteRecoveryRegistry {
  private readonly guards = new Map<string, WriteRecoveryGuard>();

  forStudio(id: string): WriteRecoveryGuard {
    let guard = this.guards.get(id);
    if (!guard) {
      guard = new WriteRecoveryGuard();
      this.guards.set(id, guard);
    }
    return guard;
  }
}

export type RecoveryInspection = { name: "script_read" | "search_game_tree"; args: Record<string, unknown>; label: string };

export class WriteRecoveryGuard {
  private uncertain: string | null = null;
  private uncertainName: string | null = null;
  private uncertainArgs: Record<string, unknown> | null = null;
  private scriptPath: string | null = null;
  private pendingVerification: { name: string; target: string; args: Record<string, unknown> } | null = null;
  private writeInFlight = false;
  private revision = 0;

  /** A read may only be reused if no write started since it began. */
  readStamp(): number | null {
    return this.writeInFlight ? null : this.revision;
  }

  isReadCurrent(stamp: number | null): boolean {
    return stamp !== null && !this.writeInFlight && stamp === this.revision;
  }

  /** Play-mode and simulated input changes can also invalidate project reads. */
  invalidateReads(): void {
    this.revision++;
  }

  beginWrite(): boolean {
    if (this.writeInFlight) return false;
    this.revision++;
    this.writeInFlight = true;
    return true;
  }

  endWrite(): void {
    this.writeInFlight = false;
  }

  recordSuccess(name: string, target: string, args: Record<string, unknown>): void {
    this.revision++;
    this.pendingVerification = { name, target, args };
  }

  recordFailure(name: string, target: string, args: Record<string, unknown>): void {
    // Also invalidate reads which began before an uncertain outcome was recorded.
    this.revision++;
    this.pendingVerification = null;
    this.uncertain = target || name;
    this.uncertainName = name;
    this.uncertainArgs = args;
    this.scriptPath = name === "multi_edit" && typeof args.file_path === "string" ? args.file_path : null;
  }

  /** A concrete read-only call that can clear the current recovery warning, if one exists. */
  recoveryInspection(): RecoveryInspection | null {
    if (this.writeInFlight) return null;
    const pending = this.pendingVerification;
    if (pending) {
      const scriptPath = pending.name === "multi_edit" && typeof pending.args.file_path === "string"
        ? pending.args.file_path
        : null;
      if (scriptPath) return { name: "script_read", args: { target_file: scriptPath, should_read_entire_file: true }, label: `read ${scriptPath} back` };
      return { name: "search_game_tree", args: this.sceneInspectionArgs(pending.name, pending.args), label: "inspect the changed scene" };
    }
    if (this.uncertain) {
      if (this.scriptPath) return { name: "script_read", args: { target_file: this.scriptPath, should_read_entire_file: true }, label: `read ${this.scriptPath} back` };
      return { name: "search_game_tree", args: this.sceneInspectionArgs(this.uncertainName ?? "", this.uncertainArgs ?? {}), label: "inspect the changed scene" };
    }
    return null;
  }

  /**
   * search_game_tree requires an exact datamodel mode and a path without the `game.` prefix.
   * The old plan omitted datamodel_type and used `game.Workspace`, so it could never verify a
   * write and every later write stayed blocked. Keep the inspection bounded as well.
   */
  private sceneInspectionArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
    const rawParent = name === "insert_asset" && typeof args.parentPath === "string" ? args.parentPath.trim() : "";
    const path = name === "build_ui" ? "StarterGui" : rawParent.replace(/^game\./i, "") || "Workspace";
    return { datamodel_type: "Edit", path, max_depth: 2, head_limit: 100 };
  }

  needsFreshInspection(): boolean {
    return this.writeInFlight || this.uncertain !== null || this.pendingVerification !== null;
  }

  recordInspection(name: string, args: Record<string, unknown>, fullyDelivered = true): void {
    if (this.writeInFlight) return;
    if (this.pendingVerification) {
      const scriptPath = this.pendingVerification.name === "multi_edit" && typeof this.pendingVerification.args.file_path === "string"
        ? this.pendingVerification.args.file_path
        : null;
      const normalize = (value: string) => value.replace(/^game\./i, "").toLowerCase();
      const entireScript = args.should_read_entire_file !== false &&
        args.start_line_one_indexed === undefined && args.end_line_one_indexed_inclusive === undefined;
      const verifiedScript = !!scriptPath && name === "script_read" && fullyDelivered && entireScript &&
        typeof args.target_file === "string" && normalize(args.target_file) === normalize(scriptPath);
      const sceneInspection = !scriptPath && ["search_game_tree", "inspect_instance", "script_read", "script_search", "script_grep", "screen_capture"].includes(name);
      if (verifiedScript || sceneInspection) this.pendingVerification = null;
    }
    // A partial or truncated script read cannot show every change that may have applied.
    // A world command can affect arbitrary instances, so its recovery requires inspecting the scene.
    if (this.scriptPath) {
      const normalize = (value: string) => value.replace(/^game\./i, "").toLowerCase();
      const entireScript = args.should_read_entire_file !== false &&
        args.start_line_one_indexed === undefined && args.end_line_one_indexed_inclusive === undefined;
      if (name === "script_read" && fullyDelivered && entireScript && typeof args.target_file === "string" && normalize(args.target_file) === normalize(this.scriptPath)) {
        this.uncertain = null;
        this.uncertainName = null;
        this.uncertainArgs = null;
        this.scriptPath = null;
      }
    } else if (["search_game_tree", "inspect_instance", "script_read", "script_search", "script_grep", "get_console_output", "screen_capture"].includes(name)) {
      this.uncertain = null;
      this.uncertainName = null;
      this.uncertainArgs = null;
    }
  }

  messageFor(name: string, isWrite: boolean): string | null {
    if (!isWrite) return null;
    if (this.writeInFlight) return "Another Studio write is still in progress; this write was not run. Wait for it to finish and inspect the result before retrying.";
    if (this.uncertain) {
      const inspection = this.scriptPath ? `Read the entire affected script ${this.scriptPath} with script_read (without a line range)` : "Inspect the affected scripts or objects with a read-only Studio tool";
      return `The previous Studio write (${this.uncertain}) failed or was interrupted and may have partially applied. ${name} was not run. ${inspection} before attempting another write; do not blindly repeat it.`;
    }
    if (this.pendingVerification) {
      const inspection = this.pendingVerification.name === "multi_edit" && typeof this.pendingVerification.args.file_path === "string"
        ? `Read back ${this.pendingVerification.args.file_path} with script_read`
        : "Inspect the affected objects or scripts with a read-only Studio tool";
      return `The prior Studio write (${this.pendingVerification.target}) returned, but its result is not verified yet. ${name} was not run. ${inspection} before claiming or making another change.`;
    }
    return null;
  }
}

export type LoopState = {
  /** Rounds that produced information the model had not already seen. */
  progress: number;
  /** Consecutive rounds with nothing new. */
  stalled: number;
  /** Failed Studio calls since the last success. */
  failedCalls: number;
  /** The most recent failure, for the correction text. */
  lastFailure: string;
  /** Course corrections sent since the last real progress. */
  corrections: number;
};

export type GuardOutcome =
  | { action: "nudge"; message: string; reason: "stalled" | "failed" }
  | { action: "stop"; message: string; reason: "stalled" | "failed" };

export function emptyLoopState(): LoopState {
  return { progress: 0, stalled: 0, failedCalls: 0, lastFailure: "", corrections: 0 };
}

/**
 * Records one finished round. Returns null to continue normally, a nudge to inject and keep
 * going, or a stop when repeated corrections still produced nothing.
 */
export function advanceRound(s: LoopState, progressBefore: number): GuardOutcome | null {
  if (s.progress > progressBefore) {
    s.stalled = 0;
    // Real progress means the previous dead end was solved, so its correction count resets.
    s.corrections = 0;
  } else {
    s.stalled++;
  }

  if (s.failedCalls >= LOOP_LIMITS.failedCalls) {
    const detail = s.lastFailure ? ` The last error was: ${s.lastFailure}.` : "";
    const message = `${s.failedCalls} Studio calls failed without a success between them.${detail} Do not repeat the same call; change the argument, pick a different tool, or check the state first.`;
    s.failedCalls = 0;
    s.corrections++;
    if (s.corrections > LOOP_LIMITS.corrections) {
      return {
        action: "stop",
        reason: "failed",
        message: `I stopped because ${LOOP_LIMITS.corrections} attempts to recover from failing Studio calls still made no progress.${detail} Tell me how you want to proceed.`,
      };
    }
    return { action: "nudge", reason: "failed", message };
  }

  if (s.stalled >= LOOP_LIMITS.stalled) {
    const rounds = s.stalled;
    s.stalled = 0;
    s.corrections++;
    if (s.corrections > LOOP_LIMITS.corrections) {
      return {
        action: "stop",
        reason: "stalled",
        message: `I stopped because the last ${rounds} rounds only repeated information I already had, and changing approach did not help. Tell me what to change and I'll take a different route.`,
      };
    }
    return {
      action: "nudge",
      reason: "stalled",
      message: `The last ${rounds} rounds returned nothing you did not already have. Do not read the same things again. Take a different route: inspect a different instance, search instead of reading, or make the change you have been circling.`,
    };
  }

  return null;
}

const STUDIO_BUILD_VERB = /\b(?:make|making|build|building|add|adding|create|creating|implement|implementing|rig|rigging|animate|animating|spawn|spawning|design|designing|set\s?up|setting\s+up|replace|replacing|remove|removing|delete|deleting|rename|renaming|move|moving|change|changing|update|updating|fix|fixing|give|giving|write|writing|generate|generating|convert|converting|turn|turning|put|putting|place|placing|code|coding|program|programming|attach|attaching|connect|connecting|finish|finishing|complete|completing|continue|continuing|rebuild|rebuilding|improve|improving|upgrade|upgrading|start|starting|begin|beginning|do|doing)\b/i;
const LEAD_FILLER = /^(?:\s*(?:yo|bro|bruh|hey|hi|hello|ok|okay|so|um|uh|dude|man|mate|alright|right|well|now|and|please|pls|plz)[\s,!\-.]+)+/i;
const CONTINUE_REQUEST = /\b(?:keep\s+going|go\s+ahead|carry\s+on|resume)\b/i;
const PERSIST_REQUEST = /\b(?:don'?t|do\s+not|never)\s+stop\s+until\b|\bkeep\s+going\b|\bgo\s+ahead\b|\bcarry\s+on\b|\bresume\b/i;
const GAME_NOUN = /\b(?:game|minigame|mini-game|obby|obstacle course|tycoon|simulator|arena|roleplay|rpg|battle royale|tower defense|clicker)\b/i;
const GAME_LED = /^(?:a\s+|an\s+|some\s+|another\s+|new\s+)?(?:game|obby|tycoon|simulator|arena|minigame|mini-game)\b/i;

// The user told us not to change Studio, or asked for steps, a plan or an explanation instead.
const NO_BUILD_OPT_OUT = /\b(?:don'?t|do\s+not|never|no\s+need\s+to|without|skip)\b[^.?!\n]{0,40}\b(?:build|building|make|making|create|creating|change|changing|edit|editing|modify|modifying|touch|touching|write|writing|code|coding|add|adding|put|placing)\b|\b(?:without|no)\s+(?:using\s+)?studio\b|\b(?:don'?t|do\s+not|never)\b[^.?!\n]{0,20}\b(?:use|using|touch|open|change)\s+studio\b/i;
const ASK_FOR_INSTRUCTIONS = /\b(?:give|show|tell|list|send|want|need|prefer|just|only|write)\b[^.?!\n]{0,30}\b(?:steps?|instructions?|plans?|explanation|tutorial|guide|walkthrough|advice)\b|\b(?:steps?|instructions?|plans?)\s+only\b|^\s*(?:a\s+)?(?:plan|steps?|guide|tutorial|instructions?)\b/i;
const EXPLANATION_LEAD = /^\s*(?:what|why|how|where|who|which|when|is|are|should|explain|describe|define|tell\s+me|show\s+me|teach\s+me|walk\s+me\s+through|step[- ]by[- ]step|tutorial|guide)\b/i;
const EXPLANATION_HINT = /\b(?:what\s+to\s+do|help\s+me\s+(?:understand|learn)|(?:want|need|would\s+like)\s+to\s+learn|learn\s+how|teach\s+me|explain|explanation|show\s+me\s+how|tell\s+me\s+how|walk\s+me\s+through|step[- ]by[- ]step|tutorial|walkthrough|in\s+theory|hypothetically)\b/i;
const POLITE_BUILD = /^(?:can|could|would|will)\s+(?:you|u|we)\s+(?:(?:please|pls|plz|possibly|kindly)\s+)*(?:help\s+me\s+)?(?:make|build|create|add|implement|fix|update|change|give|write|generate|design|set\s?up|start|finish|complete|do|put|place|code|program|remove|delete|rename|move|attach|connect|rig|animate|spawn)\b/i;
const WANT_BUILD = /^(?:i\s+)?(?:wanna|want\s+to|would\s+like\s+to|gonna|going\s+to|need\s+to|let'?s|lets)\s+(?:make|build|create|add|implement|fix|update|change|start|finish|complete|do|put|place|code|design|set\s?up|generate|write)\b/i;
const IMPERATIVE_BUILD = /^(?:(?:please|pls|plz|kindly)\s+)*(?:make|build|create|add|implement|fix|update|change|give|write|generate|design|set\s?up|start|finish|complete|do|put|place|code|program|remove|delete|rename|move|attach|connect|rig|animate|spawn|replace|convert|turn|improve|upgrade|rebuild)\b/i;
const REQUEST_SHAPE = /^(?:a|an|some|another|new|one|my\s+own|let'?s|lets|gimme|i(?:'d|\s+would)\s+like|i\s+(?:want|need|wanna)\b(?!\s+help\b))\b|\b(?:please|pls|plz)\b|\bfor\s+me\b/i;

function stripNegatedAsks(text: string): string {
  return text
    .replace(/\b(?:no|not|without|never)\s+(?:any\s+)?(?:steps?|plans?|instructions?|explanation|tutorials?|guides?)\b/gi, "")
    .replace(/\b(?:don'?t|do\s+not|never|no)\s+(?:give|show|tell|send|write|want|need)\b[^.?!\n]{0,30}\b(?:steps?|plans?|instructions?|explanation|tutorial|guide)\b/gi, "")
    .replace(/\b(?:don'?t|do\s+not|never|no)\s+(?:explain|describe|teach|show|tell)\b[^.,;!?\n]*/gi, "");
}

/**
 * True when the text tells the AI not to build in Studio, or to give steps/a plan instead. Used for
 * a chat opt-out and for an answer to the model's own question in the middle of a turn.
 */
export function optsOutOfStudioBuild(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean) return false;
  if (/^(?:no|nope|nah|not\s+now|not\s+yet|later|stop|skip\s+it|cancel)\b/i.test(clean)) return true;
  const lead = clean.replace(LEAD_FILLER, "");
  const noStop = lead.replace(/\b(?:don'?t|do\s+not|never)\s+stop\b/gi, "");
  if (noStop.split(/[.,;!?\n]+/).some((clause) => NO_BUILD_OPT_OUT.test(clause))) return true;
  const asked = stripNegatedAsks(noStop);
  return ASK_FOR_INSTRUCTIONS.test(asked) || EXPLANATION_LEAD.test(asked) || EXPLANATION_HINT.test(asked);
}

/**
 * True when the user asked for a change in Studio rather than for an explanation. "Can you make a
 * tycoon game?" is a build order; "How do I make a tycoon game?" is not. An explicit opt-out wins:
 * "don't build it, just give me steps" returns false.
 */
export function looksLikeStudioBuildRequest(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean) return false;
  const lead = clean.replace(LEAD_FILLER, "");
  const noStop = lead.replace(/\b(?:don'?t|do\s+not|never)\s+stop\b/gi, "");
  if (noStop.split(/[.,;!?\n]+/).some((clause) => NO_BUILD_OPT_OUT.test(clause))) return false;
  const asked = stripNegatedAsks(noStop);
  if (ASK_FOR_INSTRUCTIONS.test(asked) || EXPLANATION_LEAD.test(asked) || EXPLANATION_HINT.test(asked)) return false;
  if (PERSIST_REQUEST.test(clean)) return true;
  if (POLITE_BUILD.test(asked) || WANT_BUILD.test(asked) || IMPERATIVE_BUILD.test(asked)) return true;
  if (clean.endsWith("?")) return false;
  if (STUDIO_BUILD_VERB.test(clean) || CONTINUE_REQUEST.test(clean)) return true;
  if (GAME_LED.test(clean)) return true;
  return GAME_NOUN.test(clean) && REQUEST_SHAPE.test(clean);
}

/** True when the request asks to make a game, not only one feature or fix. */
export function looksLikeGameRequest(text: string): boolean {
  const clean = (text || "").trim();
  return looksLikeStudioBuildRequest(clean) && GAME_NOUN.test(clean);
}

/** True when a reply is a list of steps, a plan or code instead of Studio work. */
export function looksLikeStepsReply(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean) return false;
  if (clean.includes("```")) return true;
  if (/\bstep\s*\d\b/i.test(clean)) return true;
  if (/\b(?:steps?|plan|guide|tutorial|instructions?)\s*:/i.test(clean)) return true;
  if (/\b(?:first,|then,|next,|finally,|here(?:'s| is) how|here(?:'s| is| are) (?:the|a) (?:steps|plan|guide)|how to (?:make|build|create)|i\s+(?:can'?t|cannot|couldn'?t|won'?t)\s+(?:build|make|create|change|edit|do it))\b/i.test(clean)) return true;
  const listLines = clean.split(/\r?\n/).filter((line) => /^\s*(?:\d+[.)]|[-*•])\s+\S/.test(line));
  if (listLines.length >= 3) return true;
  return /(?:^|\s)1[.)]\s+\S.*?(?:\s|^)2[.)]\s+\S/i.test(clean);
}

/**
 * Sent when a build request is about to end with text and no Studio write. Without this the model
 * happily describes the feature it never created; the last ragdoll-game turn did exactly that.
 */
export function missingWorkPrompt(game = false): string {
  if (game) {
    return "You are about to end the turn without changing Studio, but the user asked you to make a game or gameplay in Studio. A game request is an order to build in Studio now, not a request for steps, a plan, a tutorial or code blocks. Do not repeat or rewrite steps. Call the Studio tools in this same turn: get_studio_state or search_game_tree to inspect the place, execute_luau in Edit mode for the map objects, multi_edit for the server Script and client LocalScript, and build_ui for the HUD; wire the loop together and verify it. Build a runnable core loop first: spawn, objective, action, reward, HUD and restart. Never say something exists, was added, is now in the place, or is ready to try unless a tool call in this turn actually did it. Only answer with steps if the user asks for steps or a plan, says not to build, or Studio is not connected.";
  }
  return "You are about to end the turn without changing Studio, but the user asked for a change. Do the work now with the right write tool, then verify it. Never say something exists, was added, is now in the place, or is ready to try unless a tool call in this turn actually did it. If one fact you cannot read from Studio blocks you, ask for exactly that instead.";
}

/**
 * Follow-up message for a reply the provider cut off at its output limit.
 *
 * A turn that already wrote to Studio is in the middle of a job. Asking it to "finish the answer"
 * there makes it write prose about work it has not done and then stop, so those turns are pushed
 * to make the next tool call instead. A turn with no writes is just a long answer to finish.
 */
export function continuationPrompt(wroteThisTurn: boolean): string {
  return wroteThisTurn
    ? "Your previous reply was cut off by the output limit. Do not restate or summarise what you already wrote. You are still mid-build: call the next Studio tool now and keep going until the requested work exists and is verified. Only then write the final message."
    : "Your previous reply was cut off by the output limit. Continue exactly where it stopped and do not repeat text that is already shown. If any work is still pending, call the next tool now instead of describing it; otherwise finish the answer.";
}

export function exhaustedMessage(): string {
  return `I used all ${LOOP_LIMITS.rounds.toLocaleString()} tool rounds without finishing. Send "continue" and I'll pick up where I left off.`;
}

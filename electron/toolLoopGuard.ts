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

const STUDIO_BUILD_VERB = /\b(make|build|add|create|implement|rig|animate|spawn|design|set\s?up|replace|remove|delete|rename|move|change|update|fix|give|write|generate|convert|turn)\b/i;
const PURE_QUESTION = /^\s*(what|why|how|where|who|which|when|is|are|does|do|did|should|could|would|explain|tell me)\b/i;

/** True when the user asked for a change to the place rather than an explanation. */
export function looksLikeStudioBuildRequest(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean) return false;
  if (clean.endsWith("?") && PURE_QUESTION.test(clean)) return false;
  return STUDIO_BUILD_VERB.test(clean);
}

/**
 * Sent when a build request is about to end with text and no Studio write. Without this the model
 * happily describes the feature it never created; the last ragdoll-game turn did exactly that.
 */
export function missingWorkPrompt(): string {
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

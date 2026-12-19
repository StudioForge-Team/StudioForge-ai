/**
 * One place that prepares a Studio call the way the chat loop does: a known nickname becomes the
 * real tool, arguments are moved to their schema names, Luau is repaired or refused, and the
 * notes the model must see are built here.
 *
 * The chat loop and scripts/roblox-harness.cjs call this same function, so a harness failure is
 * a real request-path failure, not a second implementation drifting from the app.
 */

import { normalizeStudioArgs } from "./studioTools";
import { preflightStudioWrite, studioWriteContext } from "./luauPreflight";
import { reviewRobloxWrite } from "./robloxReview";
import { repairToolArgs, repairToolName } from "./toolCallRepair";

/** Two chances to fix a review issue, then the write is stopped. */
export const REVIEW_REPAIR_ATTEMPTS = 2;

export type ReviewRepairDecision = { action: "repair" | "stop"; message: string };

/**
 * A review issue is not an ignorable note. The chat loop calls this before a write: the first
 * two attempts return the issue to the model, and a later attempt is stopped. It is a pure
 * function so the bounded rule is tested without starting the app.
 */
export function reviewRepairDecision(warnings: string[], attempts: number): ReviewRepairDecision | null {
  if (warnings.length === 0) return null;
  const list = warnings.slice(0, 5).map((warning) => `- ${warning}`).join("\n");
  if (attempts < REVIEW_REPAIR_ATTEMPTS) {
    return {
      action: "repair",
      message: `StudioForge review found ${warnings.length} intent issue${warnings.length === 1 ? "" : "s"}. Nothing was sent to Studio. Fix every item in a new call:\n${list}`,
    };
  }
  return {
    action: "stop",
    message: `StudioForge review stopped this write after ${REVIEW_REPAIR_ATTEMPTS} repair attempts. Nothing was sent to Studio. Fix the listed issues before you try this target again:\n${list}`,
  };
}

export type PreparedStudioRequest = {
  /** The offered tool name, after nickname repair. Unknown names are returned unchanged. */
  name: string;
  args: Record<string, unknown>;
  argNotes: string[];
  preflightFixes: string[];
  /** Intent-level issues to fix in the same turn, beyond syntax. */
  reviewWarnings: string[];
  /** Empty means the call may run. A non-empty list must stop it before Studio. */
  errors: string[];
  /** Text to append to the tool result, so the model sees every change the app made. */
  modelNote: string;
  /** True when anything changed, so the call history can be kept in sync. */
  changed: boolean;
};

/**
 * Prepares one raw model tool call. Name repair only accepts a known nickname that maps to an
 * offered tool, so an unknown name still reaches the normal unknown-tool error.
 */
export function prepareStudioRequest(
  rawName: string,
  rawArgs: Record<string, unknown>,
  offered: Set<string>,
): PreparedStudioRequest {
  const requested = typeof rawName === "string" ? rawName.trim() : "";
  const name = repairToolName(requested, offered) ?? requested;
  const argRepair = repairToolArgs(name, rawArgs);
  let args = normalizeStudioArgs(name, argRepair.args);
  let preflightFixes: string[] = [];
  let reviewWarnings: string[] = [];
  let errors: string[] = [];

  if (name === "execute_luau" || name === "multi_edit") {
    // Resolve the side before stripping the optional RunContext hint. The hint is not part of
    // Studio's schema, so it must not reach the bridge; the app uses it only for checks.
    const context = studioWriteContext(name, args);
    const check = preflightStudioWrite(name, args);
    args = check.args;
    preflightFixes = [...preflightFixes, ...check.fixes];
    errors = check.errors;
    // A definite wrong-side API call is refused here. Riskier intent choices are returned as a
    // review note, so a weak model gets the same senior correction as a stronger one.
    const review = reviewRobloxWrite(name, args, context);
    for (const error of review.errors) if (!errors.includes(error)) errors.push(error);
    reviewWarnings = review.warnings;
    if (name === "multi_edit") {
      delete args.runContext;
      delete args.RunContext;
      delete args.run_context;
    }
  }

  const noteParts: string[] = [];
  if (argRepair.notes.length > 0) {
    noteParts.push(`[StudioForge] Tool arguments were read from aliases: ${argRepair.notes.join("; ")}.`);
  }
  if (preflightFixes.length > 0) {
    noteParts.push(`[StudioForge preflight] The app applied these fixes to the code before checking it: ${preflightFixes.join("; ")}. Use the corrected form in later calls.`);
  }
  if (reviewWarnings.length > 0) {
    noteParts.push(`[StudioForge review] Fix these before you claim the feature is finished:\n- ${reviewWarnings.join("\n- ")}`);
  }

  const changed = name !== requested
    || noteParts.length > 0
    || JSON.stringify(args) !== JSON.stringify(rawArgs);

  return {
    name,
    args,
    argNotes: argRepair.notes,
    preflightFixes,
    reviewWarnings,
    errors,
    modelNote: noteParts.length > 0 ? `\n\n${noteParts.join("\n\n")}` : "",
    changed,
  };
}

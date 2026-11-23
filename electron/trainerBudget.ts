/**
 * How one training pass spends the machine.
 *
 * The previous budget handed the trainer a slice of the PC's cores and ran them flat out for the
 * whole pass, so a 25% cap still meant two cores pinned at 100% and a hot laptop. This keeps the
 * same average share but spends it as a duty cycle: one or two threads work part of the time and
 * sleep in between, which leaves the machine quiet, cool and responsive while the pass is long
 * enough to learn a lot.
 */
export type TrainerBudget = {
  /** OS threads handed to torch. Never more than the requested share needs. */
  threads: number;
  /** Fraction of each step's compute time spent working; the trainer sleeps the rest. */
  duty: number;
  /** Optimizer steps for this pass. */
  steps: number;
  /** The average share of the whole machine, in percent, after rounding. */
  machineShare: number;
  /** Short human-readable summary for the Training panel. */
  label: string;
};

const MIN_SHARE = 5;
const MAX_SHARE = 80;

/**
 * GPU passes have no thread count to cap. The slider becomes a duty cycle over GPU compute time:
 * a 20% budget trains for one part of the step time and sleeps for the other four, leaving the
 * desktop and any game using the card responsive. GPU memory is capped separately in Python.
 */
export type GpuTrainerBudget = {
  duty: number;
  steps: number;
  machineShare: number;
  label: string;
};

export function gpuTrainerBudget(requestedShare: number): GpuTrainerBudget {
  const share = Math.min(MAX_SHARE, Math.max(MIN_SHARE, Math.round(Number(requestedShare)) || MIN_SHARE));
  const duty = Math.min(1, Math.max(0.05, share / 100));
  return {
    duty: Math.round(duty * 1000) / 1000,
    steps: Math.round(2400 + share * 60),
    machineShare: share,
    label: `about ${share}% GPU time · ${Math.round(duty * 100)}% duty`,
  };
}

export function trainerBudget(cores: number, requestedShare: number, threadsOverride = 0): TrainerBudget {
  const safeCores = Math.max(1, Math.round(Number(cores)) || 1);
  const share = Math.min(MAX_SHARE, Math.max(MIN_SHARE, Math.round(Number(requestedShare)) || MIN_SHARE));
  // The share is a slice of this PC's cores. Ceiling the thread count means the requested share is
  // reachable by lowering the duty, instead of silently handing over less than asked for.
  const targetCores = (safeCores * share) / 100;
  // Auto follows the thread count this PC actually reports: the slider decides how many of them a
  // pass may use, and the duty cycle spends the rest. The old fixed eight-thread ceiling made the
  // top of the slider unreachable on larger CPUs, so the machine itself is the only cap. A user
  // who prefers fewer threads can still pin a count in Advanced hardware settings.
  const automaticThreads = Math.min(safeCores, Math.max(1, Math.ceil(targetCores - 1e-9)));
  const requestedThreads = Math.round(Number(threadsOverride)) || 0;
  // An explicit thread count is a hardware preference, not a second budget. The duty still targets
  // the slider's share; if the chosen count cannot reach it, machineShare reports the real result.
  const threads = requestedThreads > 0
    ? Math.min(safeCores, Math.max(1, requestedThreads))
    : automaticThreads;
  const duty = Math.min(1, Math.max(0.05, targetCores / threads));
  // Steps per pass. A step is cheaper now (one head at a time, no per-step host reads), and the
  // pass is also capped by wall-clock time, so this is an upper bound rather than a promise.
  const steps = Math.round(2400 + share * 60);
  const machineShare = Math.round(((threads * duty) / safeCores) * 1000) / 10;
  const label = `about ${machineShare}% of this PC · ${threads} thread${threads === 1 ? "" : "s"} at ${Math.round(duty * 100)}% duty`;
  return { threads, duty: Math.round(duty * 1000) / 1000, steps, machineShare, label };
}

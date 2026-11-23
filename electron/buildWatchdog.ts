/**
 * A local 3D build has several slow stages, and some of them can wait on a remote reference
 * painter before the sculpt worker even starts. A timer alone is not enough: the UI should
 * fail a genuinely silent stage with a useful message, while allowing a healthy build to keep
 * reporting progress for as long as it needs.
 */
export type LocalBuildProgress = { stage: string; progress: number; message: string };

export type LocalBuildWatchdogOptions = {
  /** The turn's Stop signal. Aborting it aborts this build immediately. */
  signal?: AbortSignal;
  /** Forwarded progress, including periodic "still working" heartbeats. */
  onProgress?: (progress: LocalBuildProgress) => void;
  /** A silent reference lookup or image download is abandoned after this long. */
  networkStallMs?: number;
  /** A silent local model/sculpt stage gets more room than a network wait. */
  computeStallMs?: number;
  /** How long without progress before an "Still working" update is sent. */
  heartbeatMs?: number;
  /** Hard ceiling for the whole build. */
  overallMs?: number;
  /** How often the watchdog checks its timers. */
  pollMs?: number;
};

const NETWORK_STAGES = new Set(["research", "image", "upload", "preprocess", "download"]);

function abortError(): Error {
  const error = new Error("Build stopped.");
  error.name = "AbortError";
  return error;
}

export function watchLocalBuild(options: LocalBuildWatchdogOptions = {}): {
  signal: AbortSignal;
  report: (stage: string, progress: number, message: string) => void;
  run: <T>(work: Promise<T>) => Promise<T>;
} {
  const controller = new AbortController();
  const startedAt = Date.now();
  let lastActivity = startedAt;
  let stage = "start";
  let percent = 0;
  let message = "Preparing the local build…";
  let failure: Error | null = null;
  let disposed = false;
  let rejectStopped: ((error: Error) => void) | null = null;
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject;
  });

  const fail = (error: Error) => {
    if (failure || disposed) return;
    failure = error;
    controller.abort();
    rejectStopped?.(error);
  };

  const onParentAbort = () => fail(abortError());
  if (options.signal?.aborted) onParentAbort();
  else options.signal?.addEventListener("abort", onParentAbort, { once: true });

  const timer = setInterval(() => {
    if (disposed || failure) return;
    const now = Date.now();
    const idle = now - lastActivity;
    const network = NETWORK_STAGES.has(stage);
    const stall = network
      ? options.networkStallMs ?? 150_000
      : options.computeStallMs ?? 240_000;
    const overall = options.overallMs ?? 15 * 60_000;
    if (idle >= stall) {
      const seconds = Math.round(idle / 1000);
      fail(new Error(
        `The 3D build stopped responding during ${stage} after ${seconds}s without progress. ` +
        (network
          ? "The reference or image service may be queued."
          : "The local model may be out of memory or its GPU context may have been lost.") +
        " Try again; if it repeats, choose Game-ready detail.",
      ));
      return;
    }
    if (now - startedAt >= overall) {
      fail(new Error(`The 3D build exceeded its ${Math.round(overall / 60_000)}-minute limit and was stopped. Try again or use Game-ready detail.`));
      return;
    }
    if (idle >= (options.heartbeatMs ?? 30_000)) {
      options.onProgress?.({
        stage,
        progress: percent,
        message: `${message} Still working (${Math.round(idle / 1000)}s)…`,
      });
    }
  }, options.pollMs ?? 5_000);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    options.signal?.removeEventListener("abort", onParentAbort);
  };

  return {
    signal: controller.signal,
    report(nextStage, nextProgress, nextMessage) {
      if (disposed || failure) return;
      stage = nextStage;
      percent = nextProgress;
      message = nextMessage;
      lastActivity = Date.now();
      options.onProgress?.({ stage, progress: percent, message });
    },
    async run<T>(work: Promise<T>): Promise<T> {
      try {
        return await Promise.race([work, stopped]);
      } finally {
        dispose();
      }
    },
  };
}

/**
 * The updater UI only needs a small, deterministic state machine. Keeping it free of Electron
 * imports lets the test suite exercise every transition without starting a desktop app.
 */
export type UpdatePhase =
  | "disabled"
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "error"
  | "installing";

export type UpdateStatus = {
  phase: UpdatePhase;
  /** The StudioForge AI version, never the Electron runtime version. */
  version: string;
  availableVersion: string | null;
  percent: number;
  /** Bytes received and expected, when the feed reports a content length. */
  transferred: number;
  total: number;
  bytesPerSecond: number;
  releaseName: string | null;
  releaseNotes: string;
  releaseDate: string | null;
  message: string;
  canCheck: boolean;
  canInstall: boolean;
};

type ReleaseDetails = {
  version?: string;
  releaseName?: string | null;
  releaseNotes?: string;
  releaseDate?: string | null;
};

export type UpdateEvent =
  | { type: "checking" }
  | ({ type: "available" } & ReleaseDetails)
  | { type: "progress"; percent: number; transferred?: number; total?: number; bytesPerSecond?: number }
  | ({ type: "downloaded" } & ReleaseDetails)
  | { type: "not-available" }
  | { type: "error"; message?: string }
  | { type: "installing" };

const clampPercent = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
};

const nonNegative = (value: number | undefined, fallback: number): number =>
  Number.isFinite(value) ? Math.max(0, Number(value)) : fallback;

export const canCheck = (phase: UpdatePhase): boolean =>
  phase === "idle" || phase === "up-to-date" || phase === "error";

export function initialUpdateStatus(version: string, enabled: boolean): UpdateStatus {
  return {
    phase: enabled ? "idle" : "disabled",
    version,
    availableVersion: null,
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    releaseName: null,
    releaseNotes: "",
    releaseDate: null,
    message: enabled
      ? "Updates are checked automatically, and you can check now."
      : "This build has no update feed yet.",
    canCheck: enabled,
    canInstall: false,
  };
}

export function reduceUpdateStatus(current: UpdateStatus, event: UpdateEvent): UpdateStatus {
  switch (event.type) {
    case "checking":
      return {
        ...current,
        phase: "checking",
        availableVersion: null,
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        releaseName: null,
        releaseNotes: "",
        releaseDate: null,
        message: "Checking for a newer version…",
        canCheck: false,
        canInstall: false,
      };
    case "available":
      return {
        ...current,
        phase: "available",
        availableVersion: event.version ?? current.availableVersion,
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        releaseName: event.releaseName ?? null,
        releaseNotes: event.releaseNotes ?? "",
        releaseDate: event.releaseDate ?? null,
        message: event.version
          ? `StudioForge AI ${event.version} is available. Downloading in the background…`
          : "A newer version is available. Downloading in the background…",
        canCheck: false,
        canInstall: false,
      };
    case "progress": {
      const percent = clampPercent(event.percent);
      return {
        ...current,
        phase: "downloading",
        percent,
        transferred: nonNegative(event.transferred, current.transferred),
        total: nonNegative(event.total, current.total),
        bytesPerSecond: nonNegative(event.bytesPerSecond, current.bytesPerSecond),
        message: `Downloading update… ${percent}%`,
        canCheck: false,
        canInstall: false,
      };
    }
    case "downloaded":
      return {
        ...current,
        phase: "ready",
        availableVersion: event.version ?? current.availableVersion,
        percent: 100,
        transferred: current.total || current.transferred,
        bytesPerSecond: 0,
        releaseName: event.releaseName ?? current.releaseName,
        releaseNotes: event.releaseNotes ?? current.releaseNotes,
        releaseDate: event.releaseDate ?? current.releaseDate,
        message: event.version
          ? `StudioForge AI ${event.version} is ready. Restart to install.`
          : "The update is ready. Restart to install.",
        canCheck: false,
        canInstall: true,
      };
    case "not-available":
      return {
        ...current,
        phase: "up-to-date",
        availableVersion: null,
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        releaseName: null,
        releaseNotes: "",
        releaseDate: null,
        message: "StudioForge AI is up to date.",
        canCheck: current.phase !== "disabled",
        canInstall: false,
      };
    case "error":
      return {
        ...current,
        phase: "error",
        message: event.message?.trim() || "The update check failed. Try again later.",
        canCheck: current.phase !== "disabled",
        canInstall: false,
      };
    case "installing":
      return {
        ...current,
        phase: "installing",
        message: "Restarting to install the update…",
        canCheck: false,
        canInstall: false,
      };
    default:
      return current;
  }
}

/** A short label for the update chip in Settings. */
export function updatePhaseLabel(status: UpdateStatus): string {
  switch (status.phase) {
    case "disabled":
      return "Local build";
    case "idle":
      return "Automatic";
    case "checking":
      return "Checking";
    case "available":
    case "downloading":
      return "Downloading";
    case "ready":
      return "Ready";
    case "up-to-date":
      return "Up to date";
    case "error":
      return "Check failed";
    case "installing":
      return "Restarting";
  }
}

import {
  BUSY_OR_UNAVAILABLE,
  FREE_MODEL_CHOICE,
  formatProviderWait,
  formatProviderWaitShort,
  providerRetrySeconds,
} from "./providerRetry";

/** Socket-close phrases Node and fetch use when a connection drops mid-reply. */
const DROPPED_CONNECTION_RE = /terminated|other side closed|socket hang up|UND_ERR|premature close|EPIPE|broken pipe|connection (?:was )?closed/i;
const HTTP_STATUS_RE = /HTTP\s*\d{3}|\bstatus\s*\d{3}\b/i;

/**
 * True when the text names a dropped socket: Node reports a stopped local engine as
 * "terminated" with cause "other side closed" (UND_ERR_SOCKET). Text that carries an HTTP
 * status is not a drop, because the server answered.
 */
export function isDroppedConnection(text: string): boolean {
  const value = text ?? "";
  return !HTTP_STATUS_RE.test(value) && DROPPED_CONNECTION_RE.test(value);
}

/** True when the text says the host or engine could not be reached or its socket was cut off. */
export function isConnectionFailure(text: string): boolean {
  const value = text ?? "";
  if (HTTP_STATUS_RE.test(value)) return false;
  return isDroppedConnection(value)
    || /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network|TimeoutError/i.test(value);
}

/** What went wrong, where it came from, and what the user can do, shown next to the raw message. */
export type ErrorCause = {
  /** Short headline, e.g. "The model provider failed mid-reply". */
  cause: string;
  /** Who caused it: the provider, the model, the connection, Studio, or this app. */
  source: "provider" | "network" | "studio" | "app" | "unknown";
  /** One concrete action the user can take. */
  next: string;
  /** True when connecting Studio (and retrying) can fix the failure, so the chat offers that button. */
  connectStudio?: boolean;
  /** Present for a busy provider so the chat can show the exact wait, not a generic failure. */
  retrySeconds?: number;
};

/**
 * Map a raw error message to a cause. Matches are on known phrases the app and the
 * provider produce, so the cause is never guessed from unrelated text.
 */
export function explainError(message: string, retrySeconds?: number): ErrorCause {
  const m = message ?? "";

  if (/unexpected tokens remaining in message header|to=functions\./i.test(m)) {
    return {
      cause: "The model wrote a tool call in a format the provider could not parse",
      source: "provider",
      next: "Nothing was run in Studio. Retry; if it repeats, switch to another model.",
    };
  }
  if (/list index out of range/i.test(m)) {
    return {
      cause: "The provider's server failed while parsing the model's reply",
      source: "provider",
      next: "Nothing was run in Studio. Retry; if it repeats, switch to another model.",
    };
  }
  if (/Another program or an older StudioForge engine is using port \d+/i.test(m)) {
    return {
      cause: "Another program is using Forge V1.0's local engine port on this PC",
      source: "app",
      next: "Close that program, then press Retry.",
    };
  }
  if (/Forge V1\.0's local engine/i.test(m)) {
    if (/is busy/i.test(m)) {
      const wait = retrySeconds !== undefined && Number.isFinite(retrySeconds) && retrySeconds > 0
        ? Math.ceil(retrySeconds)
        : providerRetrySeconds(m) ?? undefined;
      return {
        cause: wait ? `Forge V1.0's local engine is busy — retry in ${formatProviderWaitShort(wait)}` : "Forge V1.0's local engine is busy",
        source: "app",
        next: wait ? `Nothing was run in Studio. Try again in ${formatProviderWait(wait)}.` : "Nothing was run in Studio. Try again in a moment.",
        ...(wait ? { retrySeconds: wait } : {}),
      };
    }
    if (/returned (?:an empty reply|no visible answer|only hidden thinking)|stopped answering|did not answer/i.test(m)) {
      return {
        cause: "Forge V1.0's local engine did not return an answer this time",
        source: "app",
        next: "Nothing was run in Studio. Press Retry to ask again.",
      };
    }
    return {
      cause: "Forge V1.0's local engine could not complete this reply",
      source: "app",
      next: "Nothing was run in Studio. Try again.",
    };
  }
  if (/Forge V1\.0's own model is not trained yet/i.test(m)) {
    return {
      cause: "Forge V1.0's own model is not trained on this PC yet",
      source: "app",
      next: "Open Model training and click Train model, or run Train-Model.cmd on this PC, then retry.",
    };
  }
  if (/Forge V1\.0's own model did not start|Forge V1\.0's (?:student|model) server is missing|Forge V1\.0's model files are missing/i.test(m)) {
    return {
      cause: "Forge V1.0's own model could not start on this PC",
      source: "app",
      next: "Press Retry. If it repeats, reinstall StudioForge or run Train-Model.cmd again.",
    };
  }
  if (/Forge V1\.0 did not (?:start replying|finish its reply)/i.test(m)) {
    return {
      cause: "Forge V1.0 did not finish its reply on this PC in time",
      source: "app",
      next: "Nothing was run in Studio. Try again. If it repeats, close other apps that use much CPU, then retry.",
    };
  }
  if (/did not start responding within|provider may be queued, busy, or offline/i.test(m)) {
    return {
      cause: "The provider accepted the request but never started the reply",
      source: "provider",
      next: "The provider may be queued, busy, or offline. Retry in a moment, or switch models. Nothing was run in Studio.",
    };
  }
  if (/stopped sending data|kept the stream open|without sending a reply|did not finish its non-streaming reply/i.test(m)) {
    return {
      cause: "The model stopped making progress on its reply",
      source: "provider",
      next: "Nothing was run in Studio for that step. Retry, or switch to a faster model.",
    };
  }
  if (/The model stream failed/i.test(m)) {
    return {
      cause: "The model provider failed partway through its reply",
      source: "provider",
      next: "Nothing was run in Studio. Retry, or switch to another model if it keeps failing.",
    };
  }
  if (/stream ended before completion/i.test(m) || /invalid streaming data/i.test(m)) {
    return {
      cause: "The model's reply was cut off before it finished",
      source: "provider",
      next: "Nothing was run in Studio. Retry the request.",
    };
  }
  if (/only hidden reasoning|no visible answer or tool call|used its reply for thinking/i.test(m)) {
    return {
      cause: "The model used its reply for hidden reasoning but sent no visible answer",
      source: "provider",
      next: "That round produced no Studio action. Retry; if it repeats, switch to a model that answers directly.",
    };
  }
  if (/finish reason/i.test(m)) {
    return {
      cause: "The model stopped before finishing its reply",
      source: "provider",
      next: "Check the partial reply, then retry if it is incomplete.",
    };
  }
  if (/invalid tool call|incomplete tool call|Tool arguments are not valid JSON/i.test(m)) {
    return {
      cause: "The model sent a Studio tool request in a form the app could not read",
      source: "provider",
      next: "That tool call was not executed. Retry, or switch to a model that handles tool calls reliably.",
    };
  }
  if (/selected window changed|Studio changed while/i.test(m)) {
    return {
      cause: "The selected Studio window changed while the task was running",
      source: "studio",
      next: "The result was discarded to protect your place. Check the selected window, then retry.",
    };
  }
  if (/Studio is not connected|Studio is not linked|No Studio instance selected|Studio bridge/i.test(m)) {
    return {
      cause: "Roblox Studio is not connected",
      source: "studio",
      connectStudio: true,
      next: "Open your place in Roblox Studio, connect Studio (the app opens Studio for you when it is closed), then press Retry.",
    };
  }
  if (/is busy|free capacity is busy|quota/i.test(m)) {
    const wait = retrySeconds !== undefined && Number.isFinite(retrySeconds) && retrySeconds > 0
      ? Math.ceil(retrySeconds)
      : providerRetrySeconds(m) ?? undefined;
    const subject = /shared relay/i.test(m) ? "The shared relay" : "This model";
    return {
      cause: wait
        ? `${subject} is busy — retry in ${formatProviderWaitShort(wait)}`
        : `${subject} is ${BUSY_OR_UNAVAILABLE}`,
      source: "provider",
      next: wait
        ? `Come back in ${formatProviderWait(wait)}, or pick ${FREE_MODEL_CHOICE} from the model menu.`
        : `Come back in a bit, or pick ${FREE_MODEL_CHOICE} from the model menu.`,
      ...(wait ? { retrySeconds: wait } : {}),
    };
  }
  if (/API key was rejected|HTTP 401|HTTP 403|needs a free API key/i.test(m)) {
    return { cause: "The free provider rejected the request", source: "provider", next: "Try another free model or provider." };
  }
  if (/no credit|HTTP 402/i.test(m)) {
    return { cause: "The free provider refused this request", source: "provider", next: `Nothing was charged. Come back in a bit, or pick ${FREE_MODEL_CHOICE}.` };
  }
  if (/Rate limit|HTTP 429/i.test(m)) {
    return { cause: "The provider's rate limit or quota was reached", source: "provider", next: `Come back in a bit, or pick ${FREE_MODEL_CHOICE}.` };
  }
  if (/server error|HTTP 5\d\d/i.test(m)) {
    return { cause: "The provider had a server error", source: "provider", next: `Come back in a bit, or choose ${FREE_MODEL_CHOICE}.` };
  }
  if (isDroppedConnection(m)) {
    return {
      cause: "The connection closed before the reply finished",
      source: "network",
      next: "Nothing was run in Studio. Press Retry to ask again.",
    };
  }
  if (/did not respond within|Can't reach|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed/i.test(m)) {
    return { cause: "The app could not reach the model provider", source: "network", next: "Check your connection, VPN or proxy, then retry." };
  }
  if (/not available on this account|HTTP 404|HTTP 410/i.test(m)) {
    return { cause: "This model is not available from this provider", source: "provider", next: "Choose another free model." };
  }
  if (/payload_too_large|free classic api|characters max|counting messages and tools/i.test(m)) {
    return {
      cause: "This free route has a very small request limit",
      source: "provider",
      next: "Choose another free model with a larger context window.",
    };
  }
  if (/newest message is too large|too large for this model|conversation is too long|context (?:length|window)|HTTP 413|Start a new chat/i.test(m)) {
    return {
      cause: "The newest message is too large for this model",
      source: "app",
      next: "The app shortens older chat automatically. Shorten the newest message, or choose a model with a larger context window.",
    };
  }
  if (/rejected the tool-enabled request|Choose a model that supports tool calling/i.test(m)) {
    return { cause: "This model does not support the Studio tools", source: "provider", next: "Choose a model that supports tool calling." };
  }
  if (/Choose a model/i.test(m)) {
    return { cause: "No model is selected", source: "app", next: "Choose a model from the model menu." };
  }
  return {
    cause: "The request failed for a reason the app did not recognise",
    source: "unknown",
    next: "Check the message below. Retry, or report it with the text shown.",
  };
}

/** The chat error headline, with the busy wait in the same compact form as the model menu. */
export function errorTitle(cause: ErrorCause | null, code?: string): string {
  if (code === "busy" || cause?.retrySeconds) {
    return cause?.retrySeconds ? `Busy · ${formatProviderWaitShort(cause.retrySeconds)}` : "Busy";
  }
  return "Request failed";
}

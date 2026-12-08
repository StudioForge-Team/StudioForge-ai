// StudioForge is keyless and free-only by design. Every provider here answers without an account,
// API key or card; local runtimes stay on this PC.
export type ProviderPreset = {
  id: string;
  name: string;
  description: string;
  baseUrl: string;
  /** Listed as a recommended pick in the picker. */
  recommended?: boolean;
  /** Answers without any key, so the app must not ask for one. */
  keyless?: boolean;
  /** Hidden until its built-in add-on is installed from Settings. */
  requiresInstall?: boolean;
  /** Hidden until the owner configures a shared relay URL. */
  requiresRelay?: boolean;
  /** A shared owner-run relay, not a provider the user signs up for. */
  shared?: boolean;
  /** The provider's free lane is documented as training on prompts. */
  trainsOnPrompts?: boolean;
};

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "pollinations",
    name: "Pollinations (free)",
    description: "Free keyless chat. No account or card; availability is checked when the model menu opens.",
    baseUrl: "https://text.pollinations.ai/openai",
    keyless: true,
    recommended: true,
  },
  {
    id: "llm7",
    name: "LLM7 (free)",
    description: "Free keyless gateway with several open chat models; shared anonymous capacity.",
    baseUrl: "https://api.llm7.io/v1",
    keyless: true,
  },
  {
    id: "kilo",
    name: "Kilo (free)",
    description: "Free models through Kilo's keyless gateway. No account or key; 200 requests an hour, and Kilo's free routes may train on prompts.",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    keyless: true,
    trainsOnPrompts: true,
  },
  {
    id: "relay",
    name: "Shared relay (free)",
    description: "Good free models through the app owner's shared relay. No account or API key; fair per-person limits.",
    baseUrl: "",
    keyless: true,
    shared: true,
    requiresRelay: true,
  },
  {
    id: "ollama",
    name: "Ollama (local, free)",
    description: "Models already installed on this PC through Ollama. Nothing leaves the computer.",
    baseUrl: "http://127.0.0.1:11434/v1",
    keyless: true,
  },
  {
    id: "lmstudio",
    name: "LM Studio (local, free)",
    description: "Models served by LM Studio on this PC. Nothing leaves the computer.",
    baseUrl: "http://127.0.0.1:1234/v1",
    keyless: true,
  },
  {
    id: "localai",
    name: "Local AI (built-in, free)",
    description: "The model you install from Settings. Runs on this PC with no account or API key.",
    baseUrl: "http://127.0.0.1:11435/v1",
    keyless: true,
    requiresInstall: true,
  },
];

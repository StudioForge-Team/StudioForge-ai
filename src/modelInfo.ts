// Facts taken from each free provider's own published docs.
// A model with no entry shows "Strengths not verified yet" rather than a guess.

export type ModelInfo = {
  strengths?: string;
  /** Published limit text, shown exactly as the provider states it. */
  limits?: string;
  /** Source page the facts came from. */
  source?: string;
  /** Published context window in tokens. */
  context?: number;
  /** Published maximum output in tokens. */
  maxOutput?: number;
  /** Artificial Analysis Intelligence Index v5.0.1 where published; used only for the Best sort. */
  quality?: number;
};

export const MODEL_INFO: Record<string, Record<string, ModelInfo>> = {
  pollinations: {
    "openai-fast": {
      strengths: "Fast general chat and tool use through the free keyless endpoint",
      limits: "Free keyless tier: shared capacity and a short cooldown between replies.",
      source: "https://github.com/pollinations/pollinations/blob/master/APIDOCS.md",
    },
  },
  groq: {
    "openai/gpt-oss-20b": {
      strengths: "Fast open-weight reasoning and coding model; works with Studio tools",
      limits: "Free plan: 30 requests/minute, 1,000/day and 8,000 tokens/minute per model.",
      source: "https://console.groq.com/docs/rate-limits",
    },
    "openai/gpt-oss-120b": {
      strengths: "Larger open-weight reasoning model on Groq's fast inference",
      limits: "Free plan limits are published per model in the Groq console.",
      source: "https://console.groq.com/docs/rate-limits",
    },
  },
  gemini: {
    "gemini-2.5-flash": {
      strengths: "Fast Gemini model with a free API tier and native tool calling",
      limits: "Free tier: limits are shown in Google AI Studio; no card is needed.",
      source: "https://ai.google.dev/gemini-api/docs/pricing",
    },
  },
  nvidia: {
    "deepseek-ai/deepseek-v4.1-flash": {
      strengths: "Multimodal agentic coding, debugging and long-context reasoning",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_048_576,
      maxOutput: 262_144,
      quality: 33,
      source: "https://build.nvidia.com/deepseek-ai/deepseek-v4.1-flash",
    },
    "stepfun-ai/step-5-preview": {
      strengths: "Agentic coding and professional work with native tools and image input",
      limits: "Preview model; free NIM tier is rate-limited.",
      context: 1_048_576,
      maxOutput: 262_144,
      quality: 29,
      source: "https://build.nvidia.com/stepfun-ai/step-5-preview",
    },
    "minimaxai/minimax-m3.1-flash": {
      strengths: "Fast multimodal MoE for agentic coding and visual input",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 262_144,
      maxOutput: 65_536,
      quality: 29,
      source: "https://build.nvidia.com/minimaxai/minimax-m3.1-flash",
    },
    "z-ai/glm-5.3-flash": {
      strengths: "Fast multimodal reasoning, coding and code generation",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_048_576,
      maxOutput: 131_072,
      quality: 28,
      source: "https://build.nvidia.com/z-ai/glm-5.3-flash",
    },
    "mistralai/mistral-large-4-1t-a52b": {
      strengths: "Large multimodal MoE for agentic coding and documents",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_048_576,
      maxOutput: 262_144,
      quality: 26,
      source: "https://build.nvidia.com/mistralai/mistral-large-4-1t-a52b",
    },
    "nvidia/nemotron-3.5-super-vl-120b-a12b": {
      strengths: "Coding, tools and image input in one agentic model",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_048_576,
      maxOutput: 131_072,
      quality: 14,
      source: "https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b",
    },
    "nvidia/nemotron-3-ultra-550b-a55b": {
      strengths: "Heavy multi-step reasoning, system design and enterprise documents",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_000_000,
      maxOutput: 32_768,
      quality: 12,
      source: "https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b",
    },
    "nvidia/nemotron-3.5-lightning-30b-a3b": {
      strengths: "Fast agentic turns and summarization",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_000_000,
      maxOutput: 32_768,
      quality: 6,
      source: "https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b",
    },
    "meta/muse-glimmer-30b": {
      strengths: "Front-end UI work and visual UX analysis",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 131_072,
      maxOutput: 32_768,
      quality: 6,
      source: "https://build.nvidia.com/meta/muse-glimmer-30b",
    },
    "nvidia/nemotron-3-super-120b-a12b": {
      strengths: "Agentic reasoning, coding, planning and tool use",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 1_000_000,
      maxOutput: 32_768,
      source: "https://build.nvidia.com/nvidia/nemotron-3-super-120b-a12b",
    },
    "openai/gpt-oss-20b": {
      strengths: "Open-weight reasoning and coding model with native tool use on NVIDIA NIM",
      limits: "Free NIM tier: up to 40 requests/minute, with no per-token billing.",
      context: 131_072,
      maxOutput: 32_768,
      source: "https://build.nvidia.com/openai/gpt-oss-20b",
    },
  },
  llm7: {
    "gpt-oss:20b": {
      strengths: "Open-weight reasoning and coding model with a 128K context window",
      limits: "Anonymous keyless tier: about 10 requests/minute; shared capacity can change.",
      source: "https://docs.llm7.io/limits",
    },
    "codestral-latest": {
      strengths: "Mistral's code-focused model with a 32K context window",
      limits: "Anonymous keyless tier: about 10 requests/minute; shared capacity can change.",
      source: "https://docs.llm7.io/limits",
    },
    "mistral-Nemo-Instruct-2407": {
      strengths: "General chat and writing model with a 128K context window",
      limits: "Anonymous keyless tier: about 10 requests/minute; shared capacity can change.",
      source: "https://docs.llm7.io/limits",
    },
  },
};

/** The model the app picks automatically for a provider, when that model is available. */
export const RECOMMENDED: Record<string, string> = {
  pollinations: "openai-fast",
  llm7: "gpt-oss:20b",
  groq: "openai/gpt-oss-20b",
  gemini: "gemini-2.5-flash",
  nvidia: "openai/gpt-oss-20b",
};

export function infoFor(providerId: string, modelId: string): ModelInfo | undefined {
  return MODEL_INFO[providerId]?.[modelId];
}

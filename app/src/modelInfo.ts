// Facts taken from each shipped free provider's own published docs and live catalogue.
// A model with no entry shows its provider and capabilities rather than a guess.

import type { ModelFacts } from "./chat/modelChoices";

export const MODEL_INFO: Record<string, Record<string, ModelFacts>> = {
  pollinations: {
    "openai-fast": {
      strengths: "GPT-6 Luna through Pollinations' free keyless endpoint",
    },
  },
  llm7: {
    "gemma4:31b": {
      strengths: "Gemma 4 31B with a 256K context, image input, and free anonymous access",
    },
    "gpt-oss:20b": {
      strengths: "Fast open-weight reasoning and coding model with a 128K context window",
    },
    "mistral-Nemo-Instruct-2407": {
      strengths: "General chat and writing model with a 128K context window",
    },
  },
  kilo: {
    "nvidia/nemotron-3-ultra-550b-a55b:free": {
      strengths: "NVIDIA's 550B Nemotron 3 Ultra flagship",
    },
    "nvidia/nemotron-3.5-super-vl:free": {
      strengths: "120B Nemotron 3.5 Super VL with a 1M context and image input",
    },
    "meta/muse-ember-1.1:free": {
      strengths: "Muse Ember 1.1 with a 1M context and image, audio and video input",
    },
    "nvidia/nemotron-3.5-lightning:free": {
      strengths: "NVIDIA's fast Nemotron 3.5 model with a 1M context",
    },
    "google/gemma-4-31b-it:free": {
      strengths: "Gemma 4 31B with image and video input",
    },
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": {
      strengths: "Compact 30B Nemotron with text, image, audio and video input",
    },
    "particle-ai/particle-1:free": {
      strengths: "Particle-1, a free long-context model with image input",
    },
    "recursive/flint-v1.1:free": {
      strengths: "Flint 1.1, a free long-context model on Kilo",
    },
  },
};

/** The model the app picks automatically for a provider, when that model is available. */
export const RECOMMENDED: Record<string, string> = {
  pollinations: "openai-fast",
  llm7: "gpt-oss:20b",
  kilo: "nvidia/nemotron-3.5-super-vl:free",
};

export function infoFor(providerId: string, modelId: string): ModelFacts | undefined {
  return MODEL_INFO[providerId]?.[modelId];
}

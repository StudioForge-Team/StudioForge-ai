import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/providers.ts", import.meta.url), "utf8");
const catalogue = source.slice(source.indexOf("export const PROVIDERS"));

test("the shipped provider catalogue is free-only: keyless or free API key", () => {
  const ids = [...catalogue.matchAll(/\bid:\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, ["gemini", "groq", "llm7", "lmstudio", "localai", "nvidia", "ollama", "pollinations"]);
  assert.doesNotMatch(catalogue, /keysUrl|apiKey\s*:|paid plan|freebuff|openrouter|meshy|openai\.com/i);
  assert.equal((catalogue.match(/\bkeyless:\s*true/g) ?? []).length, 5);
  assert.equal((catalogue.match(/\brequiresKey:\s*true/g) ?? []).length, 3);
  assert.match(catalogue, /https:\/\/api\.groq\.com\/openai\/v1/);
  assert.match(catalogue, /https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai/);
  assert.match(catalogue, /https:\/\/integrate\.api\.nvidia\.com\/v1/);
  assert.match(catalogue, /https:\/\/console\.groq\.com\/keys/);
  assert.match(catalogue, /https:\/\/aistudio\.google\.com\/apikey/);
  assert.match(catalogue, /https:\/\/build\.nvidia\.com\/settings\/api-keys/);
});

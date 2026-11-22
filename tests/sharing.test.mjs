import { test } from "node:test";
import assert from "node:assert/strict";
import { hoursForReplacement, lowAllowance, normalizeLimits, openShare, outStatus, quotaStatus, quotaSummary, sealShare, shareIdFor } from "../dist-electron/sharing.js";

const payload = {
  v: 1,
  providerId: "custom",
  baseUrl: "http://127.0.0.1:8920/v1/",
  apiKey: "sk-test-abcdef",
  keyLabel: "Work key",
  from: "Sam",
  limits: { messages: 10, tokens: 5000, expiresAt: Date.now() + 86_400_000 },
  createdAt: 1_700_000_000_000,
};

test("a share code round-trips and keeps its limits", () => {
  const code = sealShare(payload, "correct horse");
  assert.match(code, /^SFKEY1\./);
  // The code is encrypted, so the key is not readable in the string that gets sent.
  assert.equal(code.includes(payload.apiKey), false);
  const opened = openShare(code, "correct horse");
  assert.equal(opened.apiKey, "sk-test-abcdef");
  assert.equal(opened.providerId, "custom");
  assert.equal(opened.baseUrl, "http://127.0.0.1:8920/v1");
  assert.equal(opened.from, "Sam");
  assert.equal(opened.limits.messages, 10);
});

test("a wrong passphrase fails and never returns key material", () => {
  const code = sealShare(payload, "correct horse");
  assert.throws(() => openShare(code, "wrong horse"), /could not be opened|passphrase/i);
});

test("a tampered code is rejected instead of decrypting to garbage", () => {
  const code = sealShare(payload, "correct horse");
  const parts = code.split(".");
  const bytes = Buffer.from(parts[4], "base64url");
  bytes[0] ^= 0xff;
  parts[4] = bytes.toString("base64url");
  assert.throws(() => openShare(parts.join("."), "correct horse"));
});

test("pasting a code with spaces or newlines still opens", () => {
  const code = sealShare(payload, "correct horse");
  const messy = `  ${code.slice(0, 20)}\n${code.slice(20)}  `;
  assert.equal(openShare(messy, "correct horse").keyLabel, "Work key");
});

test("short passphrases are refused at creation time", () => {
  assert.throws(() => sealShare(payload, "abc"), /at least 6/);
});

test("empty limits mean unlimited, and nonsense limits are dropped", () => {
  assert.equal(normalizeLimits({}), undefined);
  assert.equal(normalizeLimits({ messages: 0, tokens: -5, expiresAt: Date.now() - 1000 }), undefined);
  assert.deepEqual(normalizeLimits({ messages: 3, tokens: 1500 }), { messages: 3, tokens: 1500 });
});

test("the same code always maps to the same share id", () => {
  const a = openShare(sealShare(payload, "correct horse"), "correct horse");
  assert.equal(shareIdFor(a), shareIdFor(a));
  const b = { ...a, createdAt: a.createdAt + 1 };
  assert.notEqual(shareIdFor(a), shareIdFor(b));
});

test("quotas block on expiry, messages and tokens", () => {
  const now = Date.now();
  assert.equal(quotaStatus(undefined).blocked, false);
  assert.equal(quotaStatus({ usedMessages: 1, usedTokens: 10 }).blocked, false);

  const expired = quotaStatus({ usedMessages: 0, usedTokens: 0, expiresAt: now - 1000 }, now);
  assert.equal(expired.blocked, true);
  assert.match(expired.reason, /expired/i);

  const messages = quotaStatus({ usedMessages: 5, usedTokens: 0, messages: 5 }, now);
  assert.equal(messages.blocked, true);
  assert.equal(messages.messagesLeft, 0);
  assert.match(messages.reason, /messages/i);

  const tokens = quotaStatus({ usedMessages: 1, usedTokens: 100, tokens: 100 }, now);
  assert.equal(tokens.blocked, true);
  assert.equal(tokens.tokensLeft, 0);
  assert.match(tokens.reason, /token/i);

  const open = quotaStatus({ usedMessages: 2, usedTokens: 300, messages: 10, tokens: 1000, expiresAt: now + 2 * 86_400_000 }, now);
  assert.equal(open.blocked, false);
  assert.equal(open.messagesLeft, 8);
  assert.equal(open.tokensLeft, 700);
  assert.match(quotaSummary({ usedMessages: 2, usedTokens: 300, messages: 10, tokens: 1000, expiresAt: now + 2 * 86_400_000 }, now), /8 of 10 messages left/);
});

test("an expiry under a day is described in hours, not rounded to a day", () => {
  const now = Date.now();
  const shared = { usedMessages: 0, usedTokens: 0, messages: 20, expiresAt: now + 3 * 3_600_000 };
  assert.match(quotaSummary(shared, now), /expires in 3 hours/);
  assert.match(quotaSummary(shared, now), /20 of 20 messages left/);
  // 30 minutes is minutes, and a finished code says expired rather than "in 0 minutes".
  assert.match(quotaSummary({ usedMessages: 0, usedTokens: 0, expiresAt: now + 30 * 60_000 }, now), /expires in 30 minutes/);
  assert.match(quotaSummary({ usedMessages: 0, usedTokens: 0, expiresAt: now - 60_000 }, now), /expired/);
});

test("the low-allowance warning stays quiet until it matters", () => {
  const now = Date.now();
  assert.equal(lowAllowance(undefined, now), null);
  assert.equal(lowAllowance({ usedMessages: 1, usedTokens: 100, messages: 50 }, now), null);
  assert.equal(lowAllowance({ usedMessages: 3, usedTokens: 100, messages: 50, tokens: 200_000 }, now), null);
  assert.equal(lowAllowance({ usedMessages: 48, usedTokens: 0, messages: 50 }, now), "Only 2 messages left on this shared key.");
  assert.equal(lowAllowance({ usedMessages: 49, usedTokens: 0, messages: 50 }, now), "Only 1 message left on this shared key.");
  // A blocked key is not "low", it is finished; the panel shows the reason instead.
  assert.equal(lowAllowance({ usedMessages: 50, usedTokens: 0, messages: 50 }, now), null);
  // Tokens warn on a tenth of the budget or 1000, whichever is larger.
  assert.match(lowAllowance({ usedMessages: 1, usedTokens: 9_700, tokens: 10_000 }, now), /300 tokens left/);
  assert.match(lowAllowance({ usedMessages: 1, usedTokens: 4_600, tokens: 5_000 }, now), /400 tokens left/);
  assert.match(lowAllowance({ usedMessages: 1, usedTokens: 4_000, tokens: 5_000 }, now), /1,000 tokens left/);
  assert.equal(lowAllowance({ usedMessages: 1, usedTokens: 3_000, tokens: 5_000 }, now), null);
});

test("a key about to expire warns in the composer", () => {
  const now = Date.now();
  assert.match(lowAllowance({ usedMessages: 0, usedTokens: 0, messages: 100, expiresAt: now + 5 * 3_600_000 }, now), /stops working in 5 hours/);
  assert.equal(lowAllowance({ usedMessages: 0, usedTokens: 0, messages: 100, expiresAt: now + 5 * 86_400_000 }, now), null);
});

test("the sender can see what a handed-out code still grants", () => {
  const now = Date.now();
  assert.deepEqual(outStatus(undefined, now), { expired: false, text: "No expiry" });
  assert.equal(outStatus({ expiresAt: now - 1000 }, now).expired, true);
  assert.match(outStatus({ expiresAt: now - 1000 }, now).text, /^Expired /);
  const live = outStatus({ expiresAt: now + 48 * 3_600_000 }, now);
  assert.equal(live.expired, false);
  assert.match(live.text, /Valid until .*2 days left/);
});

test("a replacement code keeps the original duration, not the leftover time", () => {
  const createdAt = 1_700_000_000_000;
  assert.equal(hoursForReplacement(undefined, createdAt), undefined);
  assert.equal(hoursForReplacement({ messages: 5 }, createdAt), undefined);
  assert.equal(hoursForReplacement({ expiresAt: createdAt + 168 * 3_600_000 }, createdAt), 168);
  assert.equal(hoursForReplacement({ expiresAt: createdAt - 3_600_000 }, createdAt), undefined);
});

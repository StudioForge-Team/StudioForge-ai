#!/usr/bin/env node
/**
 * Mints one sponsor code after a donation. The code is signed offline, so the app can verify it
 * without an account, a network call or the GitHub Sponsors API.
 *
 *   npm run sponsor:code -- --github someuser --total 50
 *
 * `--total` is the cumulative amount that person has donated. A $25 donor who later gives $30
 * gets a new code with --total 55; the app keeps the higher total.
 */
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const value = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const github = (value("github") || "").trim();
const TIERS = { ember: 1, nebula: 50, aurum: 100 };
const tier = (value("tier") || "").toLowerCase();
const keyFile = value("key") || ".sponsor-key.json";

if (tier && !TIERS[tier]) {
  console.error(`Unknown tier "${tier}". Use ember, nebula or aurum.`);
  process.exit(1);
}
const total = tier ? TIERS[tier] : Number(value("total"));

if (!github || !Number.isFinite(total) || total <= 0) {
  console.error("Usage: npm run sponsor:code -- --github <username> --total <cumulative dollars>");
  console.error("   or: npm run sponsor:code -- --github <username> --tier ember|nebula|aurum");
  process.exit(1);
}

let key;
try {
  key = JSON.parse(readFileSync(keyFile, "utf8"));
} catch {
  console.error(`Could not read ${keyFile}. Run "npm run sponsor:keygen" first.`);
  process.exit(1);
}

const payload = JSON.stringify({
  v: 1,
  id: randomUUID(),
  github,
  total: Math.round(total),
  issued: new Date().toISOString().slice(0, 10),
});
const signature = sign("sha256", Buffer.from(payload), {
  key: createPrivateKey(key.privateKey),
  dsaEncoding: "ieee-p1363",
});

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");
console.log(`SF1.${base64url(Buffer.from(payload))}.${base64url(signature)}`);

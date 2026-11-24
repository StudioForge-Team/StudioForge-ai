#!/usr/bin/env node
/**
 * Creates the ECDSA P-256 keypair used to sign sponsor codes.
 *
 * The private key stays in `.sponsor-key.json` on this machine and must be backed up: losing it
 * means newly minted codes cannot use the same public key. Never commit it.
 *
 *   npm run sponsor:keygen
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const file = process.argv[2] || ".sponsor-key.json";
if (existsSync(file)) {
  console.error(`${file} already exists. Delete it only if you intend to invalidate every code already issued.`);
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const pem = privateKey.export({ type: "pkcs8", format: "pem" });

writeFileSync(file, `${JSON.stringify({ publicKey: spki, privateKey: pem }, null, 2)}\n`, { mode: 0o600 });

console.log(`Wrote ${file} (keep it private and back it up).`);
console.log("\nPaste this into SPONSOR_PUBLIC_KEY in app/src/sponsorAccess.ts:\n");
console.log(spki);

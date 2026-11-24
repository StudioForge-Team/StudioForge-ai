const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync, verify } = require("node:crypto");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

function makeKeyPairFile() {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-sponsor-"));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = path.join(dir, "key.json");
  writeFileSync(file, JSON.stringify({
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
  }));
  return { dir, file, publicKey };
}

function mint(file, github, total) {
  return execFileSync(
    process.execPath,
    [path.join(__dirname, "..", "scripts", "sponsor-code.mjs"), "--github", github, "--total", String(total), "--key", file],
    { encoding: "utf8" },
  ).trim();
}

function verifyCode(publicKey, code) {
  const [tag, payload, signature] = code.split(".");
  assert.equal(tag, "SF1");
  const payloadBytes = Buffer.from(payload, "base64url");
  return {
    valid: verify(
      "sha256",
      payloadBytes,
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
    payload: JSON.parse(payloadBytes.toString("utf8")),
  };
}

test("minted donation codes verify and carry the cumulative total", () => {
  const { dir, file, publicKey } = makeKeyPairFile();
  try {
    const code = mint(file, "someuser", 50);
    const { valid, payload } = verifyCode(publicKey, code);
    assert.equal(valid, true);
    assert.equal(payload.v, 1);
    assert.equal(payload.total, 50);
    assert.equal(payload.github, "someuser");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("editing the total invalidates a donation code", () => {
  const { dir, file, publicKey } = makeKeyPairFile();
  try {
    const code = mint(file, "someuser", 20);
    const [tag, payload, signature] = code.split(".");
    const tampered = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    tampered.total = 500;
    const forged = `${tag}.${Buffer.from(JSON.stringify(tampered)).toString("base64url")}.${signature}`;
    assert.equal(verifyCode(publicKey, forged).valid, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each minted code gets a unique id for one-time redemption", () => {
  const { dir, file, publicKey } = makeKeyPairFile();
  try {
    const first = verifyCode(publicKey, mint(file, "someuser", 50)).payload;
    const second = verifyCode(publicKey, mint(file, "someuser", 50)).payload;
    assert.equal(typeof first.id, "string");
    assert.ok(first.id.length > 0);
    assert.notEqual(first.id, second.id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a code from a different key is rejected", () => {
  const first = makeKeyPairFile();
  const second = makeKeyPairFile();
  try {
    const code = mint(first.file, "someuser", 100);
    assert.equal(verifyCode(second.publicKey, code).valid, false);
  } finally {
    rmSync(first.dir, { recursive: true, force: true });
    rmSync(second.dir, { recursive: true, force: true });
  }
});

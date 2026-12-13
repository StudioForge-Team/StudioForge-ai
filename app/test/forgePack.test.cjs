const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  forgePackSummary,
  packForgeGames,
  unpackForgePack,
} = require("../dist-electron/forgePack.js");

test("Forge game packs round-trip nested files and checksums", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-pack-"));
  try {
    const input = path.join(root, "games");
    fs.mkdirSync(path.join(input, "nested"), { recursive: true });
    fs.writeFileSync(path.join(input, "one.rbxl"), Buffer.from("place-one"));
    fs.writeFileSync(path.join(input, "nested", "two.rbxm"), Buffer.from("model-two"));
    fs.writeFileSync(path.join(input, "notes.txt"), Buffer.from("not a game"));
    const pack = path.join(root, "games.sfpack");
    const packed = await packForgeGames([input], pack);
    assert.equal(packed.files, 2);
    assert.ok(packed.packedBytes > 0);
    assert.equal(forgePackSummary(pack).files, 2);

    const out = path.join(root, "unpacked");
    const unpacked = await unpackForgePack(pack, out);
    assert.equal(unpacked.files, 2);
    assert.equal(fs.readFileSync(path.join(out, "one.rbxl"), "utf8"), "place-one");
    assert.equal(fs.readFileSync(path.join(out, "nested", "two.rbxm"), "utf8"), "model-two");
    assert.equal(fs.existsSync(path.join(out, "notes.txt")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Forge game pack rejects a path escape", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-forge-pack-"));
  try {
    const input = path.join(root, "games");
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, "one.rbxl"), Buffer.from("safe"));
    const pack = path.join(root, "games.sfpack");
    await packForgeGames([input], pack);
    const headerOffset = 12;
    const headerLength = fs.readFileSync(pack).readUInt32LE(8);
    const header = JSON.parse(fs.readFileSync(pack).subarray(headerOffset, headerOffset + headerLength).toString("utf8"));
    header.files[0].path = "../outside.rbxl";
    const bad = path.join(root, "bad.sfpack");
    const encoded = Buffer.from(JSON.stringify(header));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(encoded.length, 0);
    const body = fs.readFileSync(pack).subarray(headerOffset + headerLength);
    fs.writeFileSync(bad, Buffer.concat([Buffer.from("SFPACK1\n"), length, encoded, body]));
    await assert.rejects(
      () => unpackForgePack(bad, path.join(root, "out")),
      /unsafe path/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

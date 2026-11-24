const test = require("node:test");
const assert = require("node:assert/strict");
const { isOwnerAccount } = require("../dist-electron/ownerAccess");

test("owner theme access stays off for empty and ordinary accounts", () => {
  for (const value of ["", "   ", "player@example.com", null, undefined, 42]) {
    assert.equal(isOwnerAccount(value), false);
  }
});
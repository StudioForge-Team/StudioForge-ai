import assert from "node:assert/strict";
import test from "node:test";
import {
  initialUpdateStatus,
  reduceUpdateStatus,
  updatePhaseLabel,
} from "../dist-electron/updateState.js";

test("a packaged build with a feed starts idle and can be checked", () => {
  const status = initialUpdateStatus("0.1.1", true);
  assert.equal(status.phase, "idle");
  assert.equal(status.version, "0.1.1");
  assert.equal(status.canCheck, true);
  assert.equal(status.canInstall, false);
});

test("a build without a feed stays disabled and cannot check", () => {
  const status = initialUpdateStatus("0.1.2", false);
  assert.equal(status.phase, "disabled");
  assert.equal(status.canCheck, false);
  assert.equal(updatePhaseLabel(status), "Local build");
});

test("checking, downloading and ready expose the right action", () => {
  let status = initialUpdateStatus("0.1.1", true);
  status = reduceUpdateStatus(status, { type: "checking" });
  assert.equal(status.phase, "checking");
  assert.equal(status.canCheck, false);

  status = reduceUpdateStatus(status, { type: "available", version: "0.1.2" });
  assert.equal(status.phase, "available");
  assert.equal(status.availableVersion, "0.1.2");
  assert.match(status.message, /0\.1\.2/);

  status = reduceUpdateStatus(status, { type: "progress", percent: 42.6 });
  assert.equal(status.phase, "downloading");
  assert.equal(status.percent, 43);
  assert.equal(status.canInstall, false);

  status = reduceUpdateStatus(status, { type: "downloaded", version: "0.1.2" });
  assert.equal(status.phase, "ready");
  assert.equal(status.percent, 100);
  assert.equal(status.canCheck, false);
  assert.equal(status.canInstall, true);
  assert.match(status.message, /Restart to install/);
});

test("percentage is clamped and an error remains recoverable", () => {
  let status = initialUpdateStatus("0.1.1", true);
  status = reduceUpdateStatus(status, { type: "progress", percent: -20 });
  assert.equal(status.percent, 0);
  status = reduceUpdateStatus(status, { type: "progress", percent: 140 });
  assert.equal(status.percent, 100);
  status = reduceUpdateStatus(status, { type: "error", message: "The update server is offline." });
  assert.equal(status.phase, "error");
  assert.equal(status.canCheck, true);
  assert.equal(status.canInstall, false);
});

test("not-available reports up to date and can be checked again", () => {
  const status = reduceUpdateStatus(initialUpdateStatus("0.1.1", true), { type: "not-available" });
  assert.equal(status.phase, "up-to-date");
  assert.equal(status.canCheck, true);
  assert.equal(updatePhaseLabel(status), "Up to date");
});

test("installing disables both buttons", () => {
  const ready = reduceUpdateStatus(initialUpdateStatus("0.1.1", true), {
    type: "downloaded",
    version: "0.1.2",
  });
  const installing = reduceUpdateStatus(ready, { type: "installing" });
  assert.equal(installing.phase, "installing");
  assert.equal(installing.canCheck, false);
  assert.equal(installing.canInstall, false);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { CASES, VIEWPORTS, runMatrix, runNegativeControl } = require("./uiLayoutHarness.cjs");

test("generated UI meets layout quality gates at phone, laptop and desktop sizes", () => {
  const result = runMatrix();
  const summary = [
    `screens=${result.screens}`,
    `states=${result.states}`,
    `viewports=${result.viewports}`,
    `focusTargets=${result.focusTargets}`,
    `hoverVariants=${result.hoverVariants}`,
    `disabledVariants=${result.disabledVariants}`,
    `disabledContrastMin=${result.disabledContrastMin === null ? "none" : result.disabledContrastMin.toFixed(2)}`,
    `disabledContrastSamples=${result.disabledContrastSamples}`,
  ].join(" ");
  console.log(`[ui-layout] ${summary}`);

  assert.equal(result.screens, CASES.length * 2 * 2, "every screen must run in clean and bold, dark and light");
  assert.equal(result.states, 216, "every viewport and tab state must be laid out");
  assert.equal(result.viewports, VIEWPORTS.length);
  assert.ok(result.focusTargets > 0, "the generated screens must expose focus targets");
  assert.ok(result.hoverVariants > 0, "hover variants must be checked");
  assert.ok(result.disabledVariants > 0, "disabled control variants must be produced and checked");
  assert.ok(result.disabledContrastSamples > 0, "disabled text and glyph colours must be resolved against their backgrounds");
  assert.ok(result.disabledContrastMin !== null && result.disabledContrastMin >= 4.5, "disabled body and glyph text must meet WCAG AA 4.5:1");

  if (result.failures.length > 0) {
    const lines = result.failures.slice(0, 80).map((failure) => {
      return `${failure.screen}/${failure.style}/${failure.theme}/${failure.viewport}${failure.tab ? `/${failure.tab}` : ""} ${failure.gate}: ${failure.path} ${failure.detail}`;
    });
    assert.fail(`${result.failures.length} layout quality failures\n${lines.join("\n")}`);
  }
});

test("layout harness rejects deliberately reintroduced regressions", () => {
  const brokenLayout = runNegativeControl("footer-overflow");
  assert.ok(
    brokenLayout.failures.some((failure) => failure.gate === "overflow"),
    `footer negative control did not trigger overflow: ${brokenLayout.failures.map((failure) => failure.gate).join(", ") || "no failures"}`,
  );

  const brokenDisabled = runNegativeControl("disabled-contrast");
  assert.ok(
    brokenDisabled.failures.some((failure) => failure.gate === "contrast"),
    `disabled contrast negative control did not trigger a disabled contrast failure: ${brokenDisabled.failures.map((failure) => `${failure.gate}:${failure.path}`).join(", ") || "no failures"}`,
  );
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { CASES, VIEWPORTS, runMatrix } = require("./uiLayoutHarness.cjs");

test("generated UI meets layout quality gates at phone, laptop and desktop sizes", () => {
  const result = runMatrix();
  const summary = [
    `screens=${result.screens}`,
    `states=${result.states}`,
    `viewports=${result.viewports}`,
    `focusTargets=${result.focusTargets}`,
    `hoverVariants=${result.hoverVariants}`,
    `disabledVariants=${result.disabledVariants}`,
  ].join(" ");
  console.log(`[ui-layout] ${summary}`);

  assert.equal(result.screens, CASES.length * 2 * 2, "every screen must run in clean and bold, dark and light");
  assert.equal(result.states, 216, "every viewport and tab state must be laid out");
  assert.equal(result.viewports, VIEWPORTS.length);
  assert.ok(result.focusTargets > 0, "the generated screens must expose focus targets");
  assert.ok(result.hoverVariants > 0, "hover variants must be checked");

  if (result.failures.length > 0) {
    const lines = result.failures.slice(0, 80).map((failure) => {
      return `${failure.screen}/${failure.style}/${failure.theme}/${failure.viewport}${failure.tab ? `/${failure.tab}` : ""} ${failure.gate}: ${failure.path} ${failure.detail}`;
    });
    assert.fail(`${result.failures.length} layout quality failures\n${lines.join("\n")}`);
  }
});

/**
 * Offscreen renderer for the real chat surface.
 *
 * The browser panel captures only its visible pane, so it cannot prove layouts at the widths the
 * app actually runs at. This script mounts the same harness the dev browser uses, drives the
 * mission-console states, captures full-size PNGs, and fails when a layout, hit target, contrast or
 * interaction assertion regresses.
 *
 * Run with: npm run render:chat
 */
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");

app.disableHardwareAcceleration();

const OUT = path.join(__dirname, "..", "renders", "chat-harness");
const BASE = process.env.CHAT_HARNESS_URL || "http://127.0.0.1:5179/harness.html";
const THEME_IDS = {
  dark: "studioforge-default",
  light: "studioforge-default",
  classic: "studioforge-classic-gold",
};

const scenarios = [];
for (const width of [1100, 1300, 1600]) {
  for (const theme of ["dark", "light", "classic"]) {
    scenarios.push({
      name: `story-${theme}-${width}`,
      width,
      height: 900,
      state: "story",
      theme,
      appearance: theme === "classic" ? "light" : theme,
      themeId: THEME_IDS[theme],
      setup: "story",
    });
  }
}
for (const width of [1100, 1300, 1600]) {
  for (const theme of ["dark", "light", "classic"]) {
    scenarios.push({
      name: `empty-${theme}-${width}`,
      width,
      height: 900,
      state: "empty",
      theme,
      appearance: theme === "classic" ? "light" : theme,
      themeId: THEME_IDS[theme],
      setup: "empty",
    });
  }
}
// Every interactive state is exercised at every real pane width under every theme, so a narrow-
// only regression cannot hide behind a wide-only pass (or the reverse).
for (const width of [1100, 1300, 1600]) {
  for (const theme of ["dark", "light", "classic"]) {
    for (const setup of ["edit", "context", "find", "draft"]) {
      scenarios.push({
        name: `${setup}-${theme}-${width}`,
        width,
        height: 900,
        state: "story",
        theme,
        appearance: theme === "classic" ? "light" : theme,
        themeId: THEME_IDS[theme],
        setup,
      });
    }
  }
}
// End-to-end chat flows use the scripted transport in harness.tsx. They run once at the real
// workspace width instead of multiplying the visual matrix.
for (const flow of ["send", "stop", "error", "history", "switch", "notice", "forge", "ultracode", "studio"]) {
  scenarios.push({
    name: `flow-${flow}`,
    width: 1600,
    height: 900,
    state: "flow",
    theme: "dark",
    appearance: "dark",
    themeId: THEME_IDS.dark,
    flow,
  });
}
// The model flow has its own light/classic screenshots so the full-page background and the
// Free/On PC/Saved statuses are proven outside the dark theme too.
for (const theme of ["dark", "light", "classic"]) {
  scenarios.push({
    name: theme === "dark" ? "flow-models" : `flow-models-${theme}`,
    width: 1600,
    height: 900,
    state: "flow",
    theme,
    appearance: theme === "classic" ? "light" : theme,
    themeId: THEME_IDS[theme],
    flow: "models",
  });
}
// Ultracode is checked in the light theme too, so its card and switch are proven on both surfaces.
scenarios.push({
  name: "flow-ultracode-light",
  width: 1600,
  height: 900,
  state: "flow",
  theme: "light",
  appearance: "light",
  themeId: THEME_IDS.light,
  flow: "ultracode",
});
// The Studio connection panel is checked in the light theme too, so its status card, diagnostics
// and window chooser are proven on both surfaces.
scenarios.push({
  name: "flow-studio-light",
  width: 1600,
  height: 900,
  state: "flow",
  theme: "light",
  appearance: "light",
  themeId: THEME_IDS.light,
  flow: "studio",
});
const onlyScenario = process.env.CHAT_SCENARIO?.trim();
if (onlyScenario) {
  const match = scenarios.filter((scenario) => scenario.name === onlyScenario);
  if (match.length === 0) throw new Error(`Unknown CHAT_SCENARIO: ${onlyScenario}`);
  scenarios.splice(0, scenarios.length, ...match);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function page(win, expression) {
  return win.webContents.executeJavaScript(expression, true);
}

async function waitFor(win, expression, label, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await page(win, `Boolean(${expression})`)) return;
    } catch {
      // The page may still be navigating.
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function settle(win) {
  await page(win, "document.fonts?.ready ?? Promise.resolve()");
  await page(
    win,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
  );
  await sleep(220);
}

const setInput = (selector, value) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  // Focus first, as a reader does, so a field-level undo history starts on the old value.
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

/** A conservative page-side audit: geometry, hit targets, surfaces and text contrast. */
const PROBE = `(() => {
  const rect = (el) => el ? el.getBoundingClientRect().toJSON() : null;
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const parse = (color) => {
    const rgba = color.match(/rgba?\\(([^)]+)\\)/);
    if (rgba) {
      const parts = rgba[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    }
    // getComputedStyle resolves color-mix() to color(srgb ...), which the first parser misses.
    const srgb = color.match(/color\\(srgb\\s+([^)]+)\\)/);
    if (srgb) {
      const parts = srgb[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [parts[0] * 255, parts[1] * 255, parts[2] * 255, parts.length > 3 ? parts[3] : 1];
    }
    return [0, 0, 0, 0];
  };
  const blend = (fg, bg) => {
    const a = fg[3] + bg[3] * (1 - fg[3]);
    if (a <= 0) return [0, 0, 0, 0];
    return [
      (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
      (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
      (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
      a,
    ];
  };
  const solidBgFor = (el) => {
    let bg = [0, 0, 0, 0];
    for (let n = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) {
        bg = blend(bg, c);
        if (bg[3] >= 0.99) break;
      }
    }
    if (bg[3] < 0.99) bg = blend(bg, [10, 12, 18, 1]);
    return bg;
  };
  const gradientStops = (image) => {
    if (!image || image === \"none\") return [];
    return [...image.matchAll(/rgba?\\\\([^)]*\\\\)|color\\\\(srgb\\\\s+[^)]*\\\\)/g)]
      .map((match) => parse(match[0]))
      .filter((color) => color[3] > 0);
  };
  const lum = (c) => {
    const v = c.slice(0, 3).map((x) => {
      const s = x / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
  };
  const contrast = (el) => {
    if (!visible(el)) return null;
    const fg = parse(getComputedStyle(el).color);
    const solid = solidBgFor(el);
    const backgrounds = [solid];
    // A painted gradient can be lighter or darker than its base colour. Evaluate every stop it
    // can place under the text, not just the ancestor's background-color.
    for (let n = el; n; n = n.parentElement) {
      for (const stop of gradientStops(getComputedStyle(n).backgroundImage)) {
        backgrounds.push(blend(stop, solid));
      }
      if (getComputedStyle(n).backgroundImage.includes("url(")) {
        backgrounds.push(solid);
      }
    }
    return Math.round(Math.min(...backgrounds.map((bg) => {
      const text = blend(fg, bg);
      const a = lum(text), b = lum(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    })) * 100) / 100;
  };
  const controls = [...document.querySelectorAll(
    ".hud-btn, .bubble-action, .find-btn, .find-input, .composer-bar button, .composer-bar select, .plus-btn, .edit-strip-cancel, .edit-strip-confirm, .mission-card"
  )].filter(visible).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      label: el.getAttribute("aria-label") || el.textContent.trim().replace(/\\s+/g, " ").slice(0, 32),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  });
  const surfaces = {};
  for (const sel of [".chat", ".chat-hud", ".composer", ".mission-card", ".ctx-pop"]) {
    const el = document.querySelector(sel);
    if (el && visible(el)) surfaces[sel] = getComputedStyle(el).backgroundColor;
  }
  const contrastSamples = {};
  for (const [name, sel] of Object.entries({
    "hud-title": ".chat-hud-title",
    "hud-kicker": ".chat-hud-kicker",
    "agent-state": ".agent-state-label",
    "mission-detail": ".mission-detail",
    "mission-title": ".mission-title",
    "empty-sub": ".empty-sub",
    "bubble-action": ".bubble-action",
    "composer-placeholder": ".composer-input",
    "find-count": ".find-count",
    "find-input": ".find-input",
    "ctx-title": ".ctx-pop-title",
    "ctx-row": ".ctx-pop-row span",
    "ctx-copy": ".ctx-pop p",
    "turn-usage": ".turn-usage",
    "tool-label": ".run-label",
    "tool-name": ".run-name",
    "tool-time": ".run-time",
    "find-evidence": ".find-evidence p",
    "find-evidence-label": ".find-evidence-label",
    "find-mark": ".find-mark",
    "edit-confirm": ".edit-strip-confirm span",
  })) {
    const el = document.querySelector(sel);
    const c = el ? contrast(el) : null;
    if (c !== null) contrastSamples[name] = c;
  }
  const chat = document.querySelector(".chat");
  const hud = document.querySelector(".chat-hud");
  const composer = document.querySelector(".composer");
  const pop = document.querySelector(".ctx-pop");
  const grid = document.querySelector(".mission-grid");
  const root = document.documentElement;
  const findCount = document.querySelector(".find-count")?.textContent?.trim() ?? null;
  const findCurrentRow = document.querySelector(".turn-row.find-match, .bubble-row.find-match");
  const findEvidence = findCurrentRow?.querySelector(".find-evidence") ?? null;
  return {
    innerWidth, innerHeight, dpr: devicePixelRatio,
    chat: rect(chat), hud: rect(hud), composer: rect(composer), pop: rect(pop),
    documentOverflowX: Math.round(root.scrollWidth - innerWidth),
    hudOverflowX: hud ? Math.round(hud.scrollWidth - hud.clientWidth) : 0,
    controls,
    smallestControl: controls.length ? Math.min(...controls.map((c) => Math.min(c.w, c.h))) : null,
    surfaces,
    contrast: contrastSamples,
    gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length : 0,
    missionCards: document.querySelectorAll(".mission-card").length,
    editing: Boolean(document.querySelector(".composer.editing")),
    editStrip: Boolean(document.querySelector(".edit-strip")),
    editCheckbox: Boolean(document.querySelector(".edit-strip-confirm input")),
    editCheckTarget: (() => { const el = document.querySelector(".edit-strip-confirm"); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
    checkboxSize: (() => { const el = document.querySelector(".edit-strip-confirm input"); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
    userMessages: document.querySelectorAll(".bubble-row.user").length,
    turnRows: document.querySelectorAll(".turn-row").length,
    firstUserText: document.querySelector(".bubble-row.user .bubble")?.textContent?.trim() ?? null,
    sendDisabled: document.querySelector(".composer .send")?.disabled ?? null,
    attachment: Boolean([...document.querySelectorAll(".composer .pill")].find((el) => /cavern-reference/.test(el.textContent))),
    popOpen: Boolean(document.querySelector(".ctx-wrap[open]")),
    ctxWrap: rect(document.querySelector(".ctx-wrap")),
    popBox: document.querySelector(".ctx-pop") ? {
      left: getComputedStyle(document.querySelector(".ctx-pop")).left,
      right: getComputedStyle(document.querySelector(".ctx-pop")).right,
      position: getComputedStyle(document.querySelector(".ctx-pop")).position,
      offsetParent: document.querySelector(".ctx-pop").offsetParent?.className ?? null,
    } : null,
    findOpen: Boolean(document.querySelector(".find-bar")),
    findBar: rect(document.querySelector(".find-bar")),
    findCount,
    findHighlights: document.querySelectorAll(".bubble-row.find-match, .turn-row.find-match").length,
    findHits: document.querySelectorAll(".bubble-row.find-hit, .turn-row.find-hit").length,
    findMarks: [...document.querySelectorAll(".find-mark")].map((el) => el.textContent ?? ""),
    findEvidenceText: findEvidence?.textContent?.trim() ?? null,
    findEvidenceLabel: findEvidence?.querySelector(".find-evidence-label")?.textContent?.trim() ?? null,
    findExpandedRun: Boolean(findCurrentRow?.querySelector(".run-row[aria-expanded='true']")),
    toolRows: document.querySelectorAll(".run").length,
    toolDetailsOpen: document.querySelector(".turn-head")?.getAttribute("aria-expanded") === "true",
    jump: rect(document.querySelector(".jump-btn")),
    classicRadii: [...document.querySelectorAll(".chat-hud, .mission-card, .ctx-pop, .find-btn, .hud-btn, .bubble-action, .edit-strip, .bubble, .composer, .find-bar, .composer .seg")]
      .filter(visible).map((el) => getComputedStyle(el).borderRadius),
    inputValue: document.querySelector(".composer-input")?.value ?? null,
    theme: root.getAttribute("data-theme"),
    themeFamily: root.getAttribute("data-theme-family"),
    themeId: root.getAttribute("data-theme-id"),
    streaming: document.querySelector(".thread")?.getAttribute("aria-busy") === "true",
    workStrip: Boolean(document.querySelector(".work-strip")),
    skeleton: Boolean(document.querySelector(".turn-skeleton")),
    turnText: document.querySelector(".turn-text")?.textContent?.trim() ?? null,
    turnTexts: [...document.querySelectorAll(".turn-text")].map((el) => el.textContent?.trim() ?? ""),
    turnError: document.querySelector(".turn-error-title")?.textContent?.trim() ?? null,
    turnErrorRaw: document.querySelector(".turn-error-body")?.textContent?.trim() ?? null,
    stoppedNote: [...document.querySelectorAll('.turn-row [role="status"]')].map((el) => el.textContent?.trim() ?? "").find((text) => /ended early|still running/i.test(text)) ?? null,
    chatItems: document.querySelectorAll(".chat-item").length,
    activeChat: document.querySelector(".chat-item.on .chat-open")?.textContent?.trim() ?? null,
    sends: window.__chatHarness ? window.__chatHarness.sends.length : 0,
    stops: window.__chatHarness ? window.__chatHarness.stops.length : 0,
  };
})()`;

function inside(inner, outer, pad = 1) {
  if (!inner || !outer) return false;
  return (
    inner.left >= outer.left - pad &&
    inner.right <= outer.right + pad &&
    inner.top >= outer.top - pad &&
    inner.bottom <= outer.bottom + pad
  );
}

function assert(checks, ok, message) {
  checks.push({ ok: Boolean(ok), message });
  if (!ok) process.exitCode = 1;
}

function assertContrast(checks, view, scope = "chat") {
  const low = Object.entries(view.contrast ?? {}).filter(([, value]) => typeof value === "number" && value < 4.5);
  assert(
    checks,
    low.length === 0,
    `${scope} text contrast >= 4.5:1${low.length ? ` (${low.map(([name, value]) => `${name} ${value}`).join(", ")})` : ""}`,
  );
}

async function createWindow(width, height) {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: "#0b0e14",
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: false,
    },
  });
  // Offscreen windows on Windows report one extra content pixel; compensate for exact captures.
  win.setContentSize(Math.max(1, width - 1), Math.max(1, height - 1));
  win.webContents.on("console-message", (_event, level, message) => {
    if (level >= 2) console.log(`  [renderer] ${message}`);
  });
  win.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.log(`  [load failed] ${code} ${description} ${url}`);
  });
  return win;
}

async function runScenario(win, scenario) {
  const url = `${BASE}?state=${scenario.state}&theme=${scenario.appearance ?? scenario.theme}&themeId=${encodeURIComponent(scenario.themeId)}${scenario.flow ? `&flow=${encodeURIComponent(scenario.flow)}` : ""}`;
  try {
    await win.loadURL(url);
  } catch (error) {
    // A destroyed offscreen surface can abort the first navigation; retry once on the live window.
    console.log(`  retrying ${scenario.name} after ${error.code || error.message}`);
    await sleep(250);
    await win.loadURL(url);
  }
  await waitFor(win, "document.querySelector('.composer-input')", "the chat composer");
  await settle(win);
  const checks = [];

  const probe = await page(win, PROBE);
  assert(checks, Math.abs(probe.innerWidth - scenario.width) <= 1, `window content width ${probe.innerWidth} equals ${scenario.width}`);
  assert(checks, probe.chat && probe.chat.width >= 380, `chat pane width ${probe.chat ? Math.round(probe.chat.width) : 0} is usable`);
  assert(checks, probe.documentOverflowX <= 1, `no page-level horizontal overflow (${probe.documentOverflowX}px)`);
  assert(checks, probe.hudOverflowX <= 1, `HUD does not overflow horizontally (${probe.hudOverflowX}px)`);
  assert(checks, probe.composer && probe.composer.bottom <= probe.innerHeight + 1, "composer stays inside the viewport");
  assert(checks, probe.smallestControl === null || probe.smallestControl >= 24, `smallest visible control ${probe.smallestControl}px >= 24px`);
  assertContrast(checks, probe);

  if (scenario.theme === "classic") {
    assert(checks, probe.classicRadii.every((r) => parseFloat(r) <= 4), `classic controls use squared corners (${probe.classicRadii.join(", ")})`);
  }

  if (scenario.flow) return runFlow(win, scenario, checks);

  if (scenario.setup === "empty") {
    assert(checks, probe.missionCards === 4, "starter deck shows four missions");
    assert(checks, probe.gridColumns === 2, `starter deck uses a two-column grid at this width (${probe.gridColumns})`);
    assert(checks, probe.inputValue === "", "empty chat starts with an empty composer");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.mission-card')?.click()");
    await sleep(150);
    const loaded = await page(win, "document.querySelector('.composer-input')?.value ?? ''");
    assert(checks, loaded.length > 20, "clicking a mission loads its brief into the composer");
    return { probe, checks };
  }

  // The long-transcript view: expand the first tool log so step rows are part of the evidence.
  await page(win, "document.querySelector('.turn-head')?.click()");
  await page(win, "document.querySelector('.thread').scrollTop = 0; document.querySelector('.thread').dispatchEvent(new Event('scroll', { bubbles: true }))");
  await waitFor(win, "document.querySelector('.jump-btn')", "the jump-to-latest pill");
  await settle(win);
  let view = await page(win, PROBE);
  assert(checks, view.toolRows >= 6, `tool-heavy transcript renders its step rows (${view.toolRows})`);
  assert(checks, view.toolDetailsOpen, "first tool log opens on interaction");
  assert(checks, !view.jump || (view.jump.bottom <= (view.composer?.top ?? view.innerHeight) && view.jump.right <= view.composer.right + 1 && view.jump.left >= view.composer.left - 1), "jump-to-latest stays in the composer column above it");

  if (scenario.setup === "story") {
    assert(checks, view.jump && view.jump.bottom <= view.composer.top && view.jump.right <= view.composer.right + 1, "story shows a jump pill in the composer column");
    assert(checks, view.controls.filter((c) => c.h >= 24).length === view.controls.length, "story controls all meet the 24px target");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.hud-btn[aria-label=\"Copy conversation\"]')?.click()");
    await waitFor(win, "document.querySelector('.hud-btn[aria-label=\"Conversation copied\"]')", "the conversation copy confirmation");
    assert(checks, true, "copy conversation shows its confirmation through the shared copy hook");
    await page(win, "document.querySelector('.bubble-action[aria-label=\"Copy your message\"]')?.click()");
    await waitFor(win, "document.querySelector('.bubble-action[aria-label=\"Message copied\"]')", "the message copy confirmation");
    assert(checks, true, "copy message shows its confirmation through the shared copy hook");
    return { probe: view, checks };
  }

  if (scenario.setup === "edit") {
    await page(win, "document.querySelector('button[aria-label=\"Edit your message\"]')?.click()");
    await waitFor(win, "document.querySelector('.edit-strip')", "the edit confirmation strip");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.editing, "editing arms the composer");
    assert(checks, view.editStrip, "confirmation strip is visible");
    assert(checks, view.editCheckbox, "Studio-change acknowledgement is offered");
    assertContrast(checks, view, "edit strip");
    assert(checks, view.editCheckTarget && view.editCheckTarget.h >= 24, `acknowledgement label is a real hit target (${view.editCheckTarget?.h}px high)`);
    assert(checks, view.checkboxSize && view.checkboxSize.h >= 16, `acknowledgement checkbox is legible (${view.checkboxSize?.h}px)`);
    assert(checks, view.inputValue?.includes("lava cave"), "the edited prompt is loaded into the composer");
    assert(checks, view.sendDisabled === true, "send is gated until Studio changes are acknowledged");
    assert(checks, view.jump && view.jump.bottom <= (view.composer?.top ?? view.innerHeight), "jump pill moves above the taller edit composer");
    await capture(win, scenario.name);

    // Cancel is the safe escape hatch: the pre-edit draft must come back untouched.
    await page(win, "document.querySelector('.edit-strip-cancel')?.click()");
    await waitFor(win, "!document.querySelector('.edit-strip')", "the edit strip to close");
    const restoredDraft = await page(win, "document.querySelector('.composer-input')?.value ?? ''");
    assert(checks, restoredDraft === "", "cancelling restores the pre-edit draft");

    // Arm the replacement again and drive the confirmation transaction end to end.
    await page(win, "document.querySelector('button[aria-label=\"Edit your message\"]')?.click()");
    await waitFor(win, "document.querySelector('.edit-strip')", "the second edit strip");
    await page(win, "document.querySelector('.edit-strip-confirm input')?.click()");
    await waitFor(win, "!document.querySelector('.composer .send')?.disabled", "the acknowledged send button");
    await page(win, setInput(".composer-input", "Replaced prompt: keep the warning sign readable at spawn."));
    await settle(win);
    await page(win, "document.querySelector('.composer .send')?.click()");
    await waitFor(win, "!document.querySelector('.edit-strip') && !document.querySelector('.composer-input')?.value && document.querySelectorAll('.bubble-row.user').length === 1", "the replacement send to clear the edit and truncate the transcript");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.firstUserText?.includes("Replaced prompt"), "the edited prompt replaces the original user message");
    assert(checks, view.userMessages === 1, `later user messages are removed (${view.userMessages} remains)`);
    assert(checks, view.toolRows === 0, "step records from the replaced reply are gone");
    assert(checks, view.inputValue === "", "the composer clears after the replacement send");
    await capture(win, `${scenario.name}-confirmed`);
    return { probe: view, checks };
  }

  if (scenario.setup === "context") {
    await page(win, setInput(".composer-input", "Add a warm warning light and keep the cave readable."));
    await page(win, "document.querySelector('.ctx-wrap > summary')?.click()");
    await waitFor(win, "document.querySelector('.ctx-wrap[open]')", "the context popover");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.popOpen, "context popover opens");
    assert(checks, view.pop && inside(view.pop, view.chat, 2), "context popover is fully inside the chat pane");
    assert(checks, view.pop.top >= 0 && view.pop.bottom <= view.innerHeight, "context popover stays inside the viewport");
    assertContrast(checks, view, "context popover");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.chat-hud-title')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
    await waitFor(win, "!document.querySelector('.ctx-wrap[open]')", "the context popover to dismiss on an outside click");
    assert(checks, true, "outside pointer input dismisses the context popover");
    await page(win, "document.querySelector('.ctx-wrap > summary')?.click()");
    await waitFor(win, "document.querySelector('.ctx-wrap[open]')", "the context popover to reopen");
    await page(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor(win, "!document.querySelector('.ctx-wrap[open]')", "the context popover to dismiss on Escape");
    assert(checks, true, "Escape dismisses the context popover");
    return { probe: view, checks };
  }

  if (scenario.setup === "find") {
    await page(win, "document.querySelector('button[aria-label=\"Find in conversation\"]')?.click()");
    await waitFor(win, "document.querySelector('.find-input')", "the find bar");
    await page(win, setInput(".find-input", "lava"));
    await sleep(200);
    view = await page(win, PROBE);
    assert(checks, view.findOpen, "find bar opens");
    assert(checks, /\d+ of \d+/.test(view.findCount ?? ""), `find reports a match count (${view.findCount})`);
    assert(checks, view.findHighlights > 0, "find highlights the current transcript match");
    assert(checks, view.findHits >= view.findHighlights && view.findHits >= 2, `find marks the full match set (${view.findHits} hits)`);
    assert(checks, view.findBar && view.findBar.right <= view.chat.right + 1 && view.findBar.left >= view.chat.left - 1, "find bar stays inside the chat pane");
    assertContrast(checks, view, "find bar");
    assert(checks, !view.jump, "find mode clears the jump-to-latest overlay");
    const before = view.findCount;
    let after = before;
    // Step until the current hit is the tool-record match, so the assertion proves find can reveal
    // a match that was hidden before the query rather than only outlining a visible answer.
    let revealedTool = false;
    for (let step = 0; step < 6; step += 1) {
      await page(win, "document.querySelector('.find-actions button:not(.find-prev):not(.find-close)')?.click()");
      await sleep(200);
      after = await page(win, "document.querySelector('.find-count')?.textContent?.trim() ?? ''");
      view = await page(win, PROBE);
      if (view.findExpandedRun && /Read script/i.test(view.findEvidenceLabel ?? "")) {
        revealedTool = true;
        break;
      }
    }
    assert(checks, before !== after, `stepping advances the find position (${before} -> ${after})`);
    assert(checks, view.findMarks.some((text) => /lava/i.test(text)), `find visibly marks the matched term (${view.findMarks.slice(0, 4).join(", ")})`);
    assert(checks, Boolean(view.findEvidenceText && /lava/i.test(view.findEvidenceText)), `find shows an excerpt for a hidden hit (${view.findEvidenceText ?? "none"})`);
    assert(checks, revealedTool, `find reveals the tool step that owns the match (${view.findEvidenceLabel ?? "none"})`);
    assertContrast(checks, view, "expanded find result");
    await capture(win, scenario.name);
    await page(win, "document.querySelector('.find-actions button:not(.find-prev):not(.find-close)')?.focus()");
    await page(win, "document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor(win, "!document.querySelector('.find-bar')", "the find bar to close from a focused stepper");
    assert(checks, true, "Escape closes find from a focused control, not only the input");
    // Focus can leave the strip for the transcript; Escape must still leave find, not only work
    // while focus stays inside the bar.
    await page(win, "document.querySelector('button[aria-label=\"Find in conversation\"]')?.click()");
    await waitFor(win, "document.querySelector('.find-input')", "the find bar to reopen");
    await page(win, setInput(".find-input", "lava"));
    await page(win, "document.querySelector('.turn-text, .bubble-copy')?.click()");
    await page(win, "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor(win, "!document.querySelector('.find-bar')", "the find bar to close from the transcript");
    assert(checks, true, "Escape closes find after focus moves to the transcript");
    return { probe: view, checks };
  }

  if (scenario.setup === "draft") {
    await page(win, setInput(".composer-input", "Keep the glow but make the warning sign readable at spawn."));
    await page(win, "document.querySelector('button[aria-label=\"Attach image\"]')?.click()");
    await waitFor(win, "document.querySelector('.composer .pill img')", "the attachment preview");
    await settle(win);
    view = await page(win, PROBE);
    assert(checks, view.attachment, "attachment preview appears in the composer");
    assert(checks, view.inputValue?.includes("warning sign"), "draft text survives attaching an image");
    assert(checks, view.composer.bottom <= view.innerHeight + 1, "composer with a draft and attachment stays on screen");
    await capture(win, scenario.name);
    return { probe: view, checks };
  }

  return { probe: view, checks };
}

/**
 * Drive the real chat surface through the scripted transport. These flows prove state transitions,
 * not only layout: a send becomes a streaming turn, Stop ends it, an error can be retried, a saved
 * chat survives reload, and two conversations keep separate transcripts and drafts.
 */
async function runFlow(win, scenario, checks) {
  const openChat = (needle) => page(
    win,
    `[...document.querySelectorAll(".chat-open")].find((el) => el.textContent?.includes(${JSON.stringify(needle)}))?.click()`,
  );
  const readValue = () => page(win, "document.querySelector('.composer-input')?.value ?? null");
  const bodyText = () => page(win, "document.body.textContent ?? ''");
  const sendPrompt = async (text) => {
    await page(win, setInput(".composer-input", text));
    await waitFor(win, "!document.querySelector('.composer .send')?.disabled", "the send button");
    await page(win, "document.querySelector('.composer .send')?.click()");
    await waitFor(
      win,
      `[...document.querySelectorAll(".bubble-copy")].some((el) => el.textContent?.includes(${JSON.stringify(text)}))`,
      "the sent message",
    );
  };
  const waitIdle = () => waitFor(
    win,
    "document.querySelector('.thread')?.getAttribute('aria-busy') === 'false'",
    "the reply to finish",
    15_000,
  );
  const waitStored = (needle) => waitFor(
    win,
    `(() => { try { return JSON.parse(localStorage.getItem("sf.chats.v1") || "[]").some((chat) => (chat.messages || []).some((message) => typeof message.content === "string" && message.content.includes(${JSON.stringify(needle)}))); } catch { return false; } })()`,
    "the chat to persist",
    6_000,
  );
  const reload = async () => {
    const url = `${BASE}?state=flow&flow=${encodeURIComponent(scenario.flow)}&theme=dark&themeId=${encodeURIComponent(scenario.themeId)}&keep=1`;
    await win.loadURL(url);
    await waitFor(win, "document.querySelector('.composer-input')", "the reloaded composer");
    await settle(win);
  };
  const openPicker = async () => {
    await page(win, "document.querySelector('.picker-wrap .pill.select')?.click()");
    await waitFor(win, "document.querySelector('.model-picker')", "the model picker");
    await waitFor(
      win,
      "document.querySelector('.model-picker')?.getAttribute('aria-busy') === 'false'",
      "every provider catalogue",
    );
    await settle(win);
  };
  // Scroll to the bottom, hover a row that is out of view, and prove the list stays put.
  const hoverScrollProbe = () => page(win, `(async () => {
    const list = document.querySelector('.model-picker .picker-models');
    const rows = [...document.querySelectorAll('.model-picker .picker-row')];
    if (!list || rows.length < 3) return null;
    list.scrollTop = list.scrollHeight;
    await new Promise((resolve) => setTimeout(resolve, 120));
    const before = list.scrollTop;
    rows[2].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 260));
    const middle = list.scrollTop;
    const cursor = rows[2].classList.contains('cursor');
    rows[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const after = list.scrollTop;
    list.scrollTop = 0;
    return { before, middle, after, cursor };
  })()`);

  if (scenario.flow === "send") {
    // The controlled composer keeps its own undo history, so Ctrl+Z and Ctrl+Y must work.
    await page(win, setInput(".composer-input", "undo this text"));
    await settle(win);
    await page(win, "document.querySelector('.composer-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))");
    await settle(win);
    const undone = await page(win, "document.querySelector('.composer-input')?.value ?? ''");
    assert(checks, undone === "", `Ctrl+Z undoes the typed draft (${JSON.stringify(undone)})`);
    await page(win, "document.querySelector('.composer-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }))");
    await settle(win);
    const redone = await page(win, "document.querySelector('.composer-input')?.value ?? ''");
    assert(checks, redone === "undo this text", `Ctrl+Y redoes the draft (${JSON.stringify(redone)})`);
    await page(win, setInput(".composer-input", ""));
    await settle(win);
    await sendPrompt("Stream a short harness reply");
    await waitFor(win, "document.querySelector('.thread')?.getAttribute('aria-busy') === 'true'", "the streaming state");
    const live = await page(win, PROBE);
    assert(checks, live.streaming, "the thread reports aria-busy while the reply streams");
    assert(checks, live.workStrip, "the working strip is visible while the reply streams");
    assert(checks, live.skeleton || live.turnText, "the pending turn shows a loading or text surface");
    assert(checks, live.sends === 1, `one chat request was sent (${live.sends})`);
    await waitIdle();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Streamed reply from the harness'))", "the streamed answer");
    await waitStored("Streamed reply from the harness");
    // A finished turn folds its work log; open it before counting the recorded step.
    await page(win, "document.querySelector('.turn-head')?.click()");
    await settle(win);
    const done = await page(win, PROBE);
    assert(checks, done.turnTexts.some((text) => text.includes("Streamed reply from the harness")), "the streamed answer is rendered");
    assert(checks, done.chatItems === 1, `the first send created one conversation (${done.chatItems})`);
    assert(checks, done.activeChat?.includes("Stream a short harness reply"), `the sidebar names the new conversation (${done.activeChat})`);
    assert(checks, done.toolRows >= 1, `the completed tool step is rendered (${done.toolRows})`);
    assert(checks, await page(win, "Boolean(document.querySelector('.run.ok'))"), "the completed tool step shows success");
    assert(checks, await page(win, "!document.querySelector('.run.failed')"), "no step is left failed after a successful turn");
    // The app-wide controller must cover ordinary fields too, not only the composer.
    await page(win, "const search = document.querySelector('.chat-search'); search?.focus(); search?.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))");
    await page(win, setInput(".chat-search", "undo search"));
    await settle(win);
    await page(win, "document.querySelector('.chat-search')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))");
    await settle(win);
    const searchUndone = await page(win, "document.querySelector('.chat-search')?.value ?? ''");
    assert(checks, searchUndone === "", `Ctrl+Z works in the chat search field (${JSON.stringify(searchUndone)})`);
    await capture(win, scenario.name);
    return { probe: done, checks };
  }

  if (scenario.flow === "notice") {
    await sendPrompt("Show the substitute notice");
    await waitFor(win, "document.querySelector('.turn-notice')", "the substitute notice");
    await waitIdle();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Streamed reply from the harness'))", "the answer under the notice");
    const notice = await page(win, "document.querySelector('.turn-notice')?.textContent ?? ''");
    assert(checks, notice.includes("BlockRun was busy") && notice.includes("nvidia/nemotron-3-nano"), `the reply names the model that actually answered (${notice})`);
    assert(checks, notice.includes("Retry if you need the selected model"), "the notice tells the reader how to get the selected model");
    await capture(win, scenario.name);
    return { probe: await page(win, PROBE), checks };
  }

  if (scenario.flow === "forge") {
    await sendPrompt("Make a coin pickup");
    await waitFor(win, "document.querySelector('.thread')?.getAttribute('aria-busy') === 'true'", "the Forge streaming state");
    // While the own model thinks, the work strip names Forge V1.0 on this PC, never a provider.
    await waitFor(
      win,
      "/Forge V1\\.0 is thinking on this PC/.test(document.querySelector('.work-strip')?.textContent ?? '')",
      "the Forge thinking status",
    );
    let text = await bodyText();
    assert(checks, !/Waiting for the provider/.test(text), "Forge V1.0 never shows the remote-provider waiting notice");
    await waitFor(win, "document.querySelector('.thought-text')", "the thinking pane to open by itself");
    assert(checks, await page(win, "document.querySelector('.turn-head')?.getAttribute('aria-expanded') === 'true'"), "Forge V1.0 opens its thinking automatically while it works");
    assert(checks, /own student model/.test(await page(win, "document.querySelector('.thought-text')?.textContent ?? ''")), "the live thought names StudioForge's own student model");
    assert(checks, !/Waiting for the provider/.test(await bodyText()), "the live Forge turn never names a provider");
    await capture(win, `${scenario.name}-live`);
    await waitIdle();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Place this server Script'))", "the Forge answer");
    await settle(win);
    const done = await page(win, PROBE);
    // No click here: Forge V1.0 keeps its thinking and steps open on their own after the reply.
    assert(checks, done.toolDetailsOpen, "Forge V1.0 keeps its thinking open after the reply without a click");
    const finishedThought = await page(win, "document.querySelector('.thought-text')?.textContent ?? ''");
    assert(checks, /I put a server Script inside the coin Part/.test(finishedThought), `the finished Forge reply shows its plan (${finishedThought.slice(0, 80)})`);
    assert(checks, /Forge V1\.0 · Worked/.test(await page(win, "document.querySelector('.turn-head')?.textContent ?? ''")), "the Forge turn header names Forge V1.0 and its work");
    text = await bodyText();
    assert(checks, !/Waiting for the provider/.test(text), "the finished Forge turn never names a provider");
    assert(checks, done.turnTexts.some((item) => item.includes("Place this server Script")), "the Forge answer text is rendered");
    await capture(win, scenario.name);
    // A saved Forge chat reopens folded: only the live reply keeps its work log open by itself.
    await waitStored("Place this server Script");
    await reload();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Place this server Script'))", "the restored Forge reply");
    const restored = await page(win, PROBE);
    assert(checks, restored.toolDetailsOpen === false, "a saved Forge chat reopens with its thinking folded");
    assert(checks, await page(win, "!document.querySelector('.thought-text')"), "a saved Forge turn shows its thoughts only after a click");
    assert(checks, restored.chatItems === 1, `the saved Forge conversation was restored (${restored.chatItems})`);
    await capture(win, `${scenario.name}-reloaded`);
    return { probe: restored, checks };
  }

  if (scenario.flow === "ultracode") {
    // Ultracode appears only at Forge V1.0's Ultra level, saves its custom time, and clears
    // from the composer as soon as Forge leaves Ultra.
    const slideThinking = async (value) => {
      await page(win, `(() => {
        const input = document.querySelector('.model-picker .picker-thinking input[type="range"]');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, '${value}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        return true;
      })()`);
    };
    await openPicker();
    const initial = await page(win, `(() => {
      const box = document.querySelector('.model-picker .ultracode');
      const sw = box?.querySelector('[role="switch"]');
      const rect = box?.getBoundingClientRect();
      return {
        exists: Boolean(box),
        checked: sw?.getAttribute('aria-checked') ?? '',
        label: sw?.getAttribute('aria-label') ?? '',
        text: box?.textContent ?? '',
        presets: [...(box?.querySelectorAll('.ultracode-preset') ?? [])].map((el) => el.textContent ?? ''),
        activePreset: box?.querySelector('.ultracode-preset.on')?.textContent ?? '',
        input: box?.querySelector('.ultracode-input')?.value ?? '',
        boxWidth: rect ? Math.round(rect.width) : 0,
        boxHeight: rect ? Math.round(rect.height) : 0,
        composer: document.querySelector('.picker-wrap .pill.select')?.textContent ?? '',
        composerLabel: document.querySelector('.picker-wrap .pill.select')?.getAttribute('aria-label') ?? '',
        level: document.querySelector('.model-picker .picker-thinking .think-slider-value')?.textContent ?? '',
      };
    })()`);
    assert(checks, initial.exists && initial.checked === "true" && initial.label === "Ultracode", `the Ultra level shows the Ultracode switch, on (${initial.checked})`);
    assert(checks, initial.level.includes("Ultra"), `the slider shows the saved Ultra level (${initial.level})`);
    assert(checks, initial.text.includes("Ultracode") && initial.text.includes("Asks no questions") && initial.text.includes("good stopping point"), "the control explains the deadline and that it asks no questions");
    assert(checks, initial.presets.join("|") === "15 min|30 min|1 h|2 h", `the presets cover 15, 30, 60 and 120 minutes (${initial.presets.join("|")})`);
    assert(checks, initial.activePreset === "" && initial.input === "45", `a custom 45-minute time shows in the field (${initial.input})`);
    assert(checks, initial.boxWidth >= 240 && initial.boxHeight >= 60, `the Ultracode card fills the picker column (${initial.boxWidth}x${initial.boxHeight})`);
    assert(checks, initial.composer.includes("Ultracode · 45 min"), `the composer names the active Ultracode time (${initial.composer})`);
    assert(checks, initial.composerLabel.includes("Ultracode on for 45 min"), `the composer control names Ultracode for screen readers (${initial.composerLabel})`);
    assert(checks, await page(win, "getComputedStyle(document.querySelector('.model-picker .ultracode'), '::before').content === 'none'"), "the Ultracode card draws no stray pseudo content");
    await settle(win);
    await capture(win, `${scenario.name}-on`);

    // A preset saves at once and the composer badge follows.
    await page(win, `[...document.querySelectorAll('.model-picker .ultracode-preset')].find((el) => el.textContent?.trim() === '1 h')?.click()`);
    await waitFor(win, "document.querySelector('.model-picker .ultracode-preset.on')?.textContent?.trim() === '1 h'", "the 1 h preset");
    await waitFor(win, "document.querySelector('.picker-wrap .pill.select')?.textContent?.includes('Ultracode · 1 h')", "the composer badge at 1 h");

    // A custom time saves on Enter and is clamped to 1..480 minutes.
    await page(win, setInput(".model-picker .ultracode-input", "17"));
    await page(win, "document.querySelector('.model-picker .ultracode-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
    await waitFor(win, "document.querySelector('.picker-wrap .pill.select')?.textContent?.includes('Ultracode · 17 min')", "the composer badge at the custom 17 min");
    await page(win, setInput(".model-picker .ultracode-input", "999"));
    await page(win, "document.querySelector('.model-picker .ultracode-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
    await waitFor(win, "document.querySelector('.model-picker .ultracode-input')?.value === '480'", "the custom time clamped to 480");
    await waitFor(win, "document.querySelector('.picker-wrap .pill.select')?.textContent?.includes('Ultracode · 8 h')", "the composer badge at 480 minutes");
    const saved = await page(win, "window.__chatHarness?.ultracodeSaves ?? []");
    assert(checks, JSON.stringify(saved.slice(-3)) === JSON.stringify([{ ultracode: true, ultracodeMinutes: 60 }, { ultracode: true, ultracodeMinutes: 17 }, { ultracode: true, ultracodeMinutes: 480 }]), `Ultracode saves the preset, the custom time and the clamped time (${JSON.stringify(saved.slice(-3))})`);

    // Switching it off hides the time options and clears the composer badge.
    await page(win, "document.querySelector('.model-picker .ultracode-switch')?.click()");
    await waitFor(win, "document.querySelector('.model-picker .ultracode-switch')?.getAttribute('aria-checked') === 'false'", "Ultracode off");
    await waitFor(win, "!/Ultracode/.test(document.querySelector('.picker-wrap .pill.select')?.textContent ?? '')", "the composer badge to clear when Ultracode is off");
    assert(checks, await page(win, "!document.querySelector('.model-picker .ultracode-input')"), "the time options hide when Ultracode is off");
    await page(win, "document.querySelector('.model-picker .ultracode-switch')?.click()");
    await waitFor(win, "document.querySelector('.model-picker .ultracode-switch')?.getAttribute('aria-checked') === 'true'", "Ultracode on again");
    await waitFor(win, "document.querySelector('.model-picker .ultracode-input')?.value === '480'", "the custom time is kept across off and on");

    // Leaving Ultra hides the control and switches Ultracode off; returning keeps the time.
    await slideThinking(86);
    await waitFor(win, "!document.querySelector('.model-picker .ultracode')", "the Ultracode control to hide below Ultra");
    await waitFor(win, "document.querySelector('.model-picker .picker-thinking .think-slider-value')?.textContent?.includes('Max')", "the slider at Max");
    await waitFor(win, "!/Ultracode/.test(document.querySelector('.picker-wrap .pill.select')?.textContent ?? '')", "the composer badge to clear below Ultra");
    await slideThinking(100);
    await waitFor(win, "document.querySelector('.model-picker .ultracode-switch')?.getAttribute('aria-checked') === 'false'", "Ultracode to come back off after leaving Ultra");
    assert(checks, await page(win, "!document.querySelector('.model-picker .ultracode-input')"), "Ultracode off at Ultra hides the time options again");
    await page(win, "document.querySelector('.model-picker .ultracode-switch')?.click()");
    await waitFor(win, "document.querySelector('.model-picker .ultracode-switch')?.getAttribute('aria-checked') === 'true'", "Ultracode on again at Ultra");
    await waitFor(win, "document.querySelector('.model-picker .ultracode-input')?.value === '480'", "the custom time to survive leaving Ultra");
    await waitFor(win, "document.querySelector('.picker-wrap .pill.select')?.textContent?.includes('Ultracode · 8 h')", "the composer badge to return at 480 minutes");
    await settle(win);
    await capture(win, `${scenario.name}-back`);
    return { probe: await page(win, PROBE), checks };
  }

  if (scenario.flow === "stop") {
    await sendPrompt("Slow stream please");
    await waitFor(win, "document.querySelector('.thread')?.getAttribute('aria-busy') === 'true'", "the streaming state");
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Partial reply'))", "the first streamed text");
    const live = await page(win, PROBE);
    assert(checks, live.workStrip, "the working strip is visible before Stop");
    assert(checks, live.stops === 0, "no stop has been sent yet");
    await page(win, "document.querySelector('.composer .btn.stop')?.click()");
    await waitIdle();
    const stopped = await page(win, PROBE);
    assert(checks, stopped.stops === 1, `Stop called the main process once (${stopped.stops})`);
    assert(checks, stopped.turnTexts.some((text) => text.includes("Partial reply")), "the received text survives Stop");
    assert(checks, Boolean(stopped.stoppedNote), `the stopped turn explains itself (${stopped.stoppedNote})`);
    assert(checks, !stopped.workStrip, "the working strip is gone after Stop");
    assert(checks, stopped.sends === 1, `no extra request was started by Stop (${stopped.sends})`);
    await capture(win, scenario.name);
    return { probe: stopped, checks };
  }

  if (scenario.flow === "error") {
    await sendPrompt("Fail once then recover");
    await waitFor(win, "document.querySelector('.turn-error-title')", "the provider error");
    await waitIdle();
    const failed = await page(win, PROBE);
    assert(checks, failed.turnError === "Request failed", `the error surface says Request failed (${failed.turnError})`);
    assert(checks, failed.turnErrorRaw?.includes("503"), `the raw provider error is available (${failed.turnErrorRaw})`);
    assert(checks, failed.sends === 1, `the failed attempt was sent once (${failed.sends})`);
    await page(win, "document.querySelector('.turn-error-actions .btn')?.click()");
    await waitFor(win, "window.__chatHarness?.sends.length === 2", "the retry request");
    await waitFor(win, "document.querySelector('.thread')?.getAttribute('aria-busy') === 'true'", "the retry streaming state");
    await waitIdle();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Streamed reply from the harness'))", "the recovered answer");
    const recovered = await page(win, PROBE);
    assert(checks, recovered.sends === 2, `retry sent a second request (${recovered.sends})`);
    assert(checks, !recovered.turnError, "the error card clears after recovery");
    assert(checks, recovered.turnTexts.some((text) => text.includes("Streamed reply from the harness")), "the recovered answer is rendered");
    await capture(win, scenario.name);
    return { probe: recovered, checks };
  }

  if (scenario.flow === "history") {
    await sendPrompt("Remember this across reload");
    await waitIdle();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Streamed reply'))", "the first answer");
    await waitStored("Remember this across reload");
    await reload();
    const restored = await page(win, PROBE);
    assert(checks, restored.sends === 0, `reload did not resend the request (${restored.sends})`);
    assert(checks, restored.userMessages === 1, `the user message was restored (${restored.userMessages})`);
    assert(checks, restored.turnTexts.some((text) => text.includes("Streamed reply from the harness")), "the reply was restored");
    assert(checks, restored.chatItems === 1, `the saved conversation was loaded (${restored.chatItems})`);
    assert(checks, restored.activeChat?.includes("Remember this across reload"), `the restored conversation is active (${restored.activeChat})`);
    await capture(win, `${scenario.name}-reloaded`);
    return { probe: restored, checks };
  }

  if (scenario.flow === "models") {
    await openPicker();
    const first = await page(win, `(() => ({
      groups: [...document.querySelectorAll('.model-picker .picker-group-label')].map((el) => el.textContent ?? ''),
      emptyGroups: [...document.querySelectorAll('.model-picker .picker-group-empty .picker-group-label')].map((el) => el.textContent ?? ''),
      rows: document.querySelectorAll('.model-picker .picker-row').length,
      groupCounts: [...document.querySelectorAll('.model-picker .picker-group-count')].map((el) => el.textContent ?? ''),
      gemmas: [...document.querySelectorAll('.model-picker .picker-row')].filter((el) => /gemma/i.test(el.textContent ?? '')).length,
      fast: document.querySelectorAll('.model-picker .picker-status.picker-fast').length,
      current: document.querySelector('.model-picker .picker-row.on')?.textContent ?? '',
      refresh: Boolean(document.querySelector('.model-picker .picker-refresh')),
      slider: Boolean(document.querySelector('.model-picker .picker-thinking .think-slider')),
      rail: Boolean(document.querySelector('.model-picker .picker-thinking .think-slider-track')),
      thumb: Boolean(document.querySelector('.model-picker .picker-thinking .think-slider-thumb')),
      ticks: document.querySelectorAll('.model-picker .picker-thinking .think-slider-tick').length,
      railStyle: (() => {
        const slider = document.querySelector('.model-picker .picker-thinking .think-slider');
        return slider ? getComputedStyle(slider).getPropertyValue('--think-rail').trim() : '';
      })(),
      accent: (() => {
        const slider = document.querySelector('.model-picker .picker-thinking .think-slider');
        return slider ? getComputedStyle(slider).getPropertyValue('--accent').trim() : '';
      })(),
      composerLabel: document.querySelector('.picker-wrap .pill.select')?.textContent ?? '',
      composerTitle: document.querySelector('.picker-wrap .pill.select')?.getAttribute('title') ?? null,
      text: document.querySelector('.model-picker')?.textContent ?? '',
    }))()`);
    assert(checks, first.rows === 5, `the short free list shows five models (${first.rows})`);
    assert(checks, first.composerLabel.includes("Forge V1.0") && first.composerLabel.includes("Max"), `the composer names Forge V1.0 and its thinking level (${first.composerLabel})`);
    assert(checks, first.composerTitle === null, "the composer model control has no hover tooltip to flicker at the window edge");
    assert(checks, first.text.includes("5 models") && first.text.includes("No paid plans"), "the picker shows the short, no-paid list");
    assert(checks, !first.text.includes("Paid plan") && !first.text.includes("Particle") && !first.text.includes("Flint") && !first.text.includes("Nano") && !first.text.includes("GPT-6 Luna"), "paid, weak, and capped rows never appear");
    assert(checks, first.groups.length >= 1, `the directory has its quality section (${first.groups.length})`);
    assert(checks, first.groupCounts.reduce((sum, count) => sum + Number(count), 0) === 5, `the directory shows 5 models (${first.groupCounts.join("/")})`);
    assert(checks, first.text.includes("Forge V1.0") && first.text.includes("local AI") && first.text.includes("runs on this PC") && !first.text.includes("Ollama") && !first.text.includes("LM Studio"), "Forge V1.0 is listed as local AI on this PC and retired local chat models are not listed");
    assert(checks, first.text.includes("16K context"), "the Forge V1.0 row shows its 16K local request window");
    assert(checks, !first.text.includes("free remote AI") && !first.text.includes("may train on prompts"), "the Forge V1.0 row makes no free remote route or prompt-training claim");
    assert(checks, first.text.includes("Step 5 Preview") && first.text.includes("MiniMax M3.1 Flash") && first.text.includes("DeepSeek V4.1 Flash 1017"), "the top free models are listed");
    assert(checks, first.fast >= 0, `fast badges render without breaking the list (${first.fast})`);
    assert(checks, first.gemmas === 0, `the weak Gemma route is gone (${first.gemmas})`);
    assert(checks, first.groups.some((text) => text.includes("Powerful")), "the strongest free models lead the directory");
    assert(checks, !first.groups.some((text) => text.includes("On this PC")), "retired local providers are not listed as a group");
    assert(checks, first.text.includes("OVHcloud") && first.text.includes("BlockRun"), "the free gateways behind the short list are visible");
    assert(checks, !first.text.includes("another free model"), "the old BlockRun busy-model warning is gone");
    assert(checks, first.emptyGroups.length === 0, "local provider placeholders are not listed");
    assert(checks, !first.text.includes("Ollama") && !first.text.includes("LM Studio"), "local providers are not listed or reported");
    assert(checks, !first.text.includes("Mistral Nemo") && !first.text.includes("No Studio tools"), "chat-only models are not offered");
    assert(checks, first.refresh, "the directory has a Refresh action");
    assert(checks, first.slider && first.text.includes("Free models. No paid plans."), "the picker slider keeps the free, no-paid promise visible");
    assert(checks, first.rail && first.thumb && first.ticks >= 2, `the picker slider draws its rail, thumb and level ticks (${first.ticks} ticks)`);
    const oldRainbow = ["#a855f7", "#7b5cff", "#2f6bff", "#4f8cff"];
    assert(checks, first.railStyle.startsWith("linear-gradient") && oldRainbow.every((color) => !first.railStyle.includes(color)) && (scenario.theme === "classic" || first.railStyle.includes(first.accent)), `the picker rail uses the theme accent, not a rainbow (${first.railStyle})`);
    assert(checks, first.text.includes("Thinking") && first.text.includes("Max"), "the picker shows the current thinking level");
    assert(checks, !first.text.includes("2 requests a minute"), "the old OVHcloud limit is gone");
    assert(checks, !first.text.includes("prototyping only") && !first.text.includes("records prompts"), "the old NVIDIA warning is gone");
    assert(checks, !first.text.includes("use the app's free route") && !first.text.includes("Don't paste secrets"), "the old app route warning is gone");
    assert(checks, first.current.includes("Forge V1.0"), `the saved model is marked current (${first.current})`);

    // Hovering never scrolls the list under the pointer; when the short list fits, it stays still.
    const hoverScroll = await hoverScrollProbe();
    assert(checks, hoverScroll && hoverScroll.middle === hoverScroll.before && hoverScroll.after === hoverScroll.before, `hovering rows does not scroll the list (${hoverScroll?.before} -> ${hoverScroll?.middle} -> ${hoverScroll?.after})`);
    assert(checks, hoverScroll?.cursor === true, "a hovered row becomes the keyboard cursor");

    // The top of the picker is the thinking level slider, and moving it saves the level.
    const pickerThinking = await page(win, `(() => {
      const input = document.querySelector('.model-picker .picker-thinking input[type="range"]');
      return {
        exists: Boolean(input),
        label: input?.getAttribute('aria-valuetext') ?? '',
        max: input?.max ?? '',
        step: input?.step ?? '',
        endsHidden: (() => {
          const ends = document.querySelector('.model-picker .picker-thinking .think-slider-ends');
          return ends ? getComputedStyle(ends).display === 'none' : false;
        })(),
        title: document.querySelector('.model-picker .picker-thinking .think-slider')?.getAttribute('title') ?? '',
      };
    })()`);
    assert(checks, pickerThinking.label.includes("Max"), `the picker slider shows the saved level (${pickerThinking.label})`);
    assert(checks, pickerThinking.endsHidden, "the picker slider keeps its end labels out of the compact rail");
    assert(checks, pickerThinking.max === "100" && pickerThinking.step === "1", `the picker slider has a continuous track (${pickerThinking.max}/${pickerThinking.step})`);
    assert(checks, pickerThinking.title.includes("Forge V1.0"), `the picker slider names its model (${pickerThinking.title})`);
    const slideThinking = async (value) => {
      await page(win, `(() => {
        const input = document.querySelector('.model-picker .picker-thinking input[type="range"]');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, '${value}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        return true;
      })()`);
    };
    await slideThinking(0);
    await waitFor(win, "window.__chatHarness?.thinkingSaves?.includes('none')", "the picker thinking level to save Off");
    await waitFor(win, "document.querySelector('.model-picker .picker-thinking .think-slider-value')?.textContent?.includes('Off')", "the picker slider to show Off");
    await slideThinking(100);
    await waitFor(win, "window.__chatHarness?.thinkingSaves?.includes('ultra')", "the picker thinking level to save Ultra");
    await waitFor(win, "document.querySelector('.model-picker .picker-thinking .think-slider-value')?.textContent?.includes('Ultra')", "the picker slider to show Ultra");
    await waitFor(win, "document.querySelector('.model-picker .picker-thinking input[type=\"range\"]')?.getAttribute('aria-valuetext')?.includes('Ultra')", "the picker slider's accessible value");
    await sleep(350);
    // A thinking save reloads settings and rebuilds the same list. Hover must still not scroll it.
    const hoverAfterThinking = await hoverScrollProbe();
    assert(checks, hoverAfterThinking && hoverAfterThinking.middle === hoverAfterThinking.before && hoverAfterThinking.after === hoverAfterThinking.before, `a settings reload does not arm hover scrolling (${hoverAfterThinking?.before} -> ${hoverAfterThinking?.middle} -> ${hoverAfterThinking?.after})`);
    assert(checks, hoverAfterThinking?.cursor === true, "a hovered row still becomes the cursor after a thinking change");
    await capture(win, `${scenario.name}-picker`);

    // The custom thumb must move continuously, not jump between the saved levels.
    const thumbPositions = await page(win, `(async () => {
      const input = document.querySelector('.model-picker .picker-thinking input[type="range"]');
      const thumb = document.querySelector('.model-picker .picker-thinking .think-slider-thumb');
      if (!input || !thumb) return null;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      const set = (value) => {
        setter?.call(input, String(value));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const read = () => parseFloat(getComputedStyle(thumb).left);
      set(0); await new Promise((resolve) => setTimeout(resolve, 240)); const low = read();
      set(50); await new Promise((resolve) => setTimeout(resolve, 240)); const middle = read();
      const middleLabel = input.getAttribute('aria-valuetext') ?? '';
      set(100); await new Promise((resolve) => setTimeout(resolve, 240)); const high = read();
      return { low, middle, high, middleLabel };
    })()`);
    assert(checks, thumbPositions && thumbPositions.low < thumbPositions.middle && thumbPositions.middle < thumbPositions.high, `the custom thumb moves continuously (${thumbPositions?.low} / ${thumbPositions?.middle} / ${thumbPositions?.high})`);
    assert(checks, thumbPositions && Math.abs(thumbPositions.middle - (thumbPositions.low + thumbPositions.high) / 2) < 2, `the custom thumb reaches the midpoint (${thumbPositions?.middle})`);
    assert(checks, thumbPositions?.middleLabel.includes("High"), `the midpoint snaps to the nearest published level (${thumbPositions?.middleLabel})`);

    // The active model leads the Powerful section; one arrow-down selects the next strongest row.
    await page(win, `(() => {
      const input = document.querySelector('.model-picker .picker-search');
      if (!input) return false;
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      return true;
    })()`);
    await waitFor(
      win,
      "document.querySelectorAll('.model-picker .picker-row')[1]?.classList.contains('cursor')",
      "the picker cursor to move",
    );
    await page(win, `(() => {
      const input = document.querySelector('.model-picker .picker-search');
      if (!input) return false;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return true;
    })()`);
    await waitFor(win, "window.__chatHarness?.selects.length === 1", "the keyboard model selection");
    const keyboard = await page(win, "window.__chatHarness?.selects[0] ?? null");
    assert(checks, keyboard?.providerId === "ovh" && keyboard?.model === "DeepSeek-V4.1-Flash-1017", `arrow + Enter picked the next Powerful model (${keyboard?.providerId}/${keyboard?.model})`);
    assert(checks, await page(win, "Boolean(document.querySelector('.model-picker'))"), "the menu stays open after a pick");
    await waitFor(win, "document.querySelector('.model-picker .picker-row.on')?.textContent?.includes('DeepSeek')", "the picked row to become active");
    await page(win, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await waitFor(win, "!document.querySelector('.model-picker')", "Escape to close the menu after the pick");
    await waitFor(win, "document.activeElement?.classList.contains('select')", "focus to return after the first pick");

    // The level sliders stay in the picker; the composer only has the model button.
    assert(checks, !(await page(win, "Boolean(document.querySelector('.composer .think-slider'))")), "thinking is not duplicated in the composer");

    // Reopening keeps the newly selected model current.
    await openPicker();
    const reopened = await page(win, `(() => ({
      firstGroup: document.querySelector('.model-picker .picker-group-label')?.textContent ?? '',
      current: document.querySelector('.model-picker .picker-row.on')?.textContent ?? '',
      slider: Boolean(document.querySelector('.model-picker .picker-thinking input[type="range"]')),
      composerLabel: document.querySelector('.picker-wrap .pill.select')?.textContent ?? '',
    }))()`);
    assert(checks, reopened.firstGroup.includes("Powerful"), `the Powerful section leads (${reopened.firstGroup})`);
    assert(checks, reopened.current.includes("DeepSeek"), `the selected model is current (${reopened.current})`);
    assert(checks, !reopened.slider, "a model with no published levels shows a static thinking state");
    assert(checks, reopened.composerLabel.includes("DeepSeek"), `the composer names the selected model (${reopened.composerLabel})`);

    // Arrow keys work after focus leaves the search field and lands on a row.
    await page(win, "document.querySelector('.model-picker .picker-row')?.focus()");
    await page(win, `document.querySelector('.model-picker .picker-row')?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))`);
    await waitFor(
      win,
      "document.querySelectorAll('.model-picker .picker-row')[1]?.classList.contains('cursor')",
      "the focused row's arrow movement",
    );

    // Search and pick an always-on reasoning model, then the branded Forge V1.0 row.
    await page(win, setInput(".model-picker .picker-search", "minimax"));
    await waitFor(win, "document.querySelectorAll('.model-picker .picker-row').length === 1", "the MiniMax row");
    const filtered = await page(win, "document.querySelector('.model-picker .picker-row')?.textContent ?? ''");
    assert(checks, filtered.includes("MiniMax M3.1 Flash"), `search found the free MiniMax row (${filtered})`);
    await page(win, "document.querySelector('.model-picker .picker-row')?.click()");
    await waitFor(win, "window.__chatHarness?.selects.length === 2", "the searched model selection");
    const searched = await page(win, "window.__chatHarness?.selects[1] ?? null");
    assert(checks, searched?.providerId === "blockrun" && searched?.model === "nvidia/minimax-m3.1-flash", "the searched row selected MiniMax M3.1 Flash");
    await waitFor(win, "document.querySelector('.model-picker .picker-row.on')?.textContent?.includes('MiniMax M3.1 Flash')", "the searched row to become active");
    await waitFor(win, "document.querySelector('.model-picker .picker-thinking')?.textContent?.includes('Automatic')", "the always-on model shows a static thinking state");
    assert(checks, await page(win, "Boolean(document.querySelector('.model-picker'))"), "the menu stays open after the searched pick");
    assert(checks, await page(win, "!document.querySelector('.model-picker .picker-thinking input[type=\"range\"]')"), "the always-on model has no thinking slider");

    await page(win, setInput(".model-picker .picker-search", "forge"));
    await waitFor(win, "document.querySelectorAll('.model-picker .picker-row').length === 1", "the Forge V1.0 row");
    await page(win, "document.querySelector('.model-picker .picker-row')?.click()");
    await waitFor(win, "window.__chatHarness?.selects.length === 3", "the Forge V1.0 selection");
    const third = await page(win, "window.__chatHarness?.selects[2] ?? null");
    assert(checks, third?.providerId === "forge" && third?.model === "forge-ai-v1.0", "the directory selected Forge V1.0");
    await waitFor(win, "document.querySelector('.model-picker .picker-row.on')?.textContent?.includes('Forge V1.0')", "Forge V1.0 to become active");
    await page(win, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await waitFor(win, "!document.querySelector('.model-picker')", "Escape to close the menu after picking Forge V1.0");
    await waitFor(win, "document.activeElement?.classList.contains('select')", "focus to return to the model button");
    await capture(win, scenario.name);

    // Local runtime names never surface a row.
    await openPicker();
    await page(win, setInput(".model-picker .picker-search", "qwen3:8b"));
    await waitFor(win, "document.querySelectorAll('.model-picker .picker-row').length === 0", "no local model rows");
    assert(checks, await page(win, "document.querySelectorAll('.model-picker .picker-row').length === 0"), "local models are not searchable");
    await page(win, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await waitFor(win, "!document.querySelector('.model-picker')", "the picker to close after the local search");

    // The full-page surface is the same short directory with its own shell and focus trap.
    await openPicker();
    await page(win, `[...document.querySelectorAll('.model-picker .picker-action')].find((el) => el.textContent?.includes("Browse all models"))?.click()`);
    await waitFor(win, "document.querySelector('.model-page .model-picker')", "the full-page model directory");
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "every provider in the full-page directory",
    );
    await settle(win);
    const manageSurface = await page(win, `(() => ({
      groups: [...document.querySelectorAll('.model-page .picker-group-label')].map((el) => el.textContent ?? ''),
      rows: document.querySelectorAll('.model-page .picker-row').length,
      gemmas: [...document.querySelectorAll('.model-page .picker-row')].filter((el) => /gemma/i.test(el.textContent ?? '')).length,
      emptyGroups: [...document.querySelectorAll('.model-page .picker-group-empty .picker-group-label')].map((el) => el.textContent ?? ''),
      manageAction: Boolean(document.querySelector('.model-page .picker-action')),
      current: document.querySelector('.model-page .picker-row.on')?.textContent ?? '',
      activeCursor: document.querySelector('.model-page .picker-row.on')?.classList.contains('cursor') ?? false,
      pageBackground: getComputedStyle(document.querySelector('.model-page')).backgroundColor,
      text: document.querySelector('.model-page')?.textContent ?? '',
    }))()`);
    assert(checks, manageSurface.groups.length >= 1, `the full-page directory keeps its quality section (${manageSurface.groups.length})`);
    assert(checks, manageSurface.rows === 5, `the full-page directory lists the short free list (${manageSurface.rows})`);
    assert(checks, manageSurface.gemmas === 0, `the full-page directory no longer lists Gemma (${manageSurface.gemmas})`);
    assert(checks, manageSurface.emptyGroups.length === 0, "the full-page directory keeps no local provider placeholders");
    assert(checks, !manageSurface.manageAction, "the full-page directory does not link to itself");
    assert(checks, manageSurface.current.includes("Forge V1.0"), `the full-page directory marks the active model (${manageSurface.current})`);
    assert(checks, manageSurface.activeCursor, "the active model owns the keyboard cursor after the sections load");
    assert(checks, manageSurface.pageBackground !== "rgba(0, 0, 0, 0)", `the full-page directory has its own background (${manageSurface.pageBackground})`);
    assert(checks, !manageSurface.text.includes("Mistral Nemo") && !manageSurface.text.includes("No Studio tools"), "the full-page directory hides chat-only models");
    assert(checks, !manageSurface.text.includes("Ollama") && !manageSurface.text.includes("LM Studio"), "the full-page directory hides local providers");
    assert(checks, !manageSurface.text.includes("Nemotron 3.5 Super VL"), "the full-page directory hides the raw backing row");
    await capture(win, `${scenario.name}-manage`);
    // Tab wraps inside the full-page dialog in both directions instead of escaping behind it.
    const trap = await page(win, `(() => {
      const dialog = document.querySelector('.model-page .model-picker');
      if (!dialog) return { forward: false, backward: false };
      const focusable = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return { forward: false, backward: false };
      last.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
      const forward = document.activeElement === first;
      first.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }));
      return { forward, backward: document.activeElement === last };
    })()`);
    assert(checks, trap.forward, "Tab from the last control wraps to the first inside the full-page directory");
    assert(checks, trap.backward, "Shift+Tab from the first control wraps to the last inside the full-page directory");
    await page(win, "document.querySelector('.model-page .picker-search')?.focus()");
    await page(win, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await waitFor(win, "!document.querySelector('.model-page')", "Escape to close the full-page directory");
    await waitFor(win, "document.activeElement?.classList.contains('select')", "focus to return after Escape closes the full-page directory");

    // A provider failure keeps the other free rows and the active Forge V1.0 row visible.
    await openPicker();
    await page(win, `[...document.querySelectorAll('.model-picker .picker-action')].find((el) => el.textContent?.includes("Browse all models"))?.click()`);
    await waitFor(win, "document.querySelector('.model-page .model-picker')", "the reopened full-page model directory");
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "the reopened full-page directory to settle",
    );
    await page(win, "window.__chatHarness.failProvider('llm7')");
    await page(win, "document.querySelector('.model-page .picker-refresh')?.click()");
    await waitFor(
      win,
      "document.querySelector('.model-page .picker-errors')?.textContent?.includes('LLM7 (free): Harness provider is offline.')",
      "the full-page provider failure",
    );
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "the failed refresh to settle",
    );
    const failureState = await page(win, `(() => ({
      rows: document.querySelectorAll('.model-page .picker-row').length,
      current: document.querySelector('.model-page .picker-row.on')?.textContent ?? '',
      text: document.querySelector('.model-page')?.textContent ?? '',
    }))()`);
    assert(checks, failureState.rows === 5, `a failed provider leaves the short free list intact (${failureState.rows})`);
    assert(checks, !failureState.text.includes("GPT OSS 20B"), "the failed provider's row is not silently stale");
    assert(checks, failureState.current.includes("Forge V1.0"), "the active Forge V1.0 row stays visible through the failure");
    await page(win, "window.__chatHarness.failProvider('llm7', false)");
    await page(win, "document.querySelector('.model-page .picker-refresh')?.click()");
    await waitFor(win, "!document.querySelector('.model-page .picker-errors')", "the provider error to clear after Refresh");
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "the recovered refresh to settle",
    );
    const recoveredState = await page(win, `(() => ({
      rows: document.querySelectorAll('.model-page .picker-row').length,
      empties: [...document.querySelectorAll('.model-page .picker-group-empty .picker-group-label')].map((el) => el.textContent ?? ''),
    }))()`);
    assert(checks, recoveredState.rows === 5, `Refresh keeps the short free list (${recoveredState.rows})`);
    assert(checks, recoveredState.empties.length === 0, "no local provider placeholder appears through failure and recovery");

    // Searching in the full-page directory never writes settings; only a pick does.
    const selectsBeforeBrowse = await page(win, "window.__chatHarness?.selects.length ?? 0");
    await page(win, setInput(".model-page .picker-search", "minimax"));
    await waitFor(win, "document.querySelectorAll('.model-page .picker-row').length === 1", "the browsed MiniMax row");
    assert(checks, (await page(win, "window.__chatHarness?.selects.length ?? 0")) === selectsBeforeBrowse, "browsing does not write settings");
    await page(win, "document.querySelector('.model-page .picker-row')?.click()");
    await waitFor(win, "window.__chatHarness?.selects.length === 4", "the full-page model pick");
    const managed = await page(win, "window.__chatHarness?.selects[3] ?? null");
    assert(checks, managed?.providerId === "blockrun" && managed?.model === "nvidia/minimax-m3.1-flash", "the full-page directory selected the model across providers");
    const managedSettings = await page(win, "window.sf.settings.get().then((s) => ({ providerId: s.providerId, model: s.model }))");
    assert(checks, managedSettings.providerId === "blockrun" && managedSettings.model === "nvidia/minimax-m3.1-flash", "the full-page pick wrote the selected model");
    await waitFor(win, "!document.querySelector('.model-page')", "the full-page directory to close after selecting");
    await waitFor(win, "document.activeElement?.classList.contains('select')", "focus to return to the model button after the full-page directory");

    // The saved model must stay visible and honest when its own catalogue fails.
    await openPicker();
    await page(win, `[...document.querySelectorAll('.model-picker .picker-action')].find((el) => el.textContent?.includes("Browse all models"))?.click()`);
    await waitFor(win, "document.querySelector('.model-page .model-picker')", "the full-page directory for the saved fallback");
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "the saved fallback directory to settle",
    );
    await settle(win);
    await page(win, "window.__chatHarness.failProvider('blockrun')");
    await page(win, "document.querySelector('.model-page .picker-refresh')?.click()");
    await waitFor(
      win,
      "document.querySelector('.model-page .picker-errors')?.textContent?.includes('BlockRun')",
      "the saved model's provider failure",
    );
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "the saved fallback to settle",
    );
    const savedFallback = await page(win, `(() => {
      const row = document.querySelector('.model-page .picker-row.on');
      return { text: row?.textContent ?? '', right: row?.querySelector('.picker-right')?.textContent ?? '' };
    })()`);
    assert(checks, savedFallback.text.includes("MiniMax M3.1 Flash"), `the saved model stays visible when its catalogue fails (${savedFallback.text})`);
    assert(checks, savedFallback.text.includes("Saved earlier") && savedFallback.text.includes("free access not confirmed"), "the saved row explains that its free access is unconfirmed");
    assert(checks, savedFallback.right.includes("Saved"), "the saved row carries a Saved marker even while active");
    await capture(win, `${scenario.name}-saved-fallback`);
    await page(win, "window.__chatHarness.failProvider('blockrun', false)");
    await page(win, "document.querySelector('.model-page .picker-refresh')?.click()");
    await waitFor(win, "!document.querySelector('.model-page .picker-errors')", "the saved fallback provider to recover");
    await waitFor(
      win,
      "document.querySelector('.model-page .model-picker')?.getAttribute('aria-busy') === 'false'",
      "the saved fallback recovery to settle",
    );
    await page(win, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await waitFor(win, "!document.querySelector('.model-page')", "the saved fallback directory to close");

    // A rejected selection surfaces its error, keeps the directory open, and changes nothing.
    await openPicker();
    await page(win, "window.__chatHarness.failSettingsSelect(true)");
    await page(win, setInput(".model-picker .picker-search", "forge"));
    await waitFor(win, "document.querySelectorAll('.model-picker .picker-row').length === 1", "the Forge V1.0 row before a rejected pick");
    await page(win, "document.querySelector('.model-picker .picker-row')?.click()");
    await waitFor(win, "document.querySelector('.model-picker .picker-error')?.textContent?.includes('Harness select failed.')", "the rejected selection error");
    assert(checks, await page(win, "Boolean(document.querySelector('.model-picker'))"), "a rejected selection keeps the directory open");
    assert(checks, (await page(win, "window.__chatHarness?.selects.length ?? 0")) === 4, "a rejected selection writes no extra selection");
    await page(win, "window.__chatHarness.failSettingsSelect(false)");
    await page(win, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await waitFor(win, "!document.querySelector('.model-picker')", "the picker to close after the rejected pick");
    await capture(win, scenario.name);
    return { probe: await page(win, PROBE), checks };
  }

  if (scenario.flow === "studio") {
    const text = (selector) => page(win, `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? null`);
    const panelRect = () => page(win, `(() => { const el = document.querySelector('.studio-panel'); if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }; })()`);
    // 1. Before connecting, every entry point offers the connection.
    assert(checks, (await text(".agent-state-label")) === "Chat only", "the HUD pill starts as Chat only");
    assert(checks, (await text(".studio-chip")) === "Connect Studio", "the composer offers Connect Studio");
    assert(checks, (await text(".side-studio")) === "Connect Studio", "the sidebar Studio row offers Connect Studio");
    assert(checks, (await text(".empty-signal"))?.includes("Studio not linked"), "the empty chat names the missing Studio link");

    // 2. The sidebar row opens the connection panel with live diagnostics.
    await page(win, "document.querySelector('.side-studio')?.click()");
    await waitFor(win, "document.querySelector('.studio-panel[role=dialog]')", "the Studio panel");
    await waitFor(win, "document.querySelectorAll('.studio-diag li').length >= 6", "the read-only connection check");
    await settle(win);
    assert(checks, (await text(".studio-status-title")) === "Not connected", "the panel starts Not connected");
    assert(checks, (await text(".studio-panel .btn.primary")) === "Connect Studio", "the panel offers Connect Studio");
    const idle = await panelRect();
    assert(checks, idle && idle.top >= 0 && idle.left >= 0 && idle.bottom <= idle.vh + 1 && idle.right <= idle.vw + 1, `the Studio panel fits in the viewport (${JSON.stringify(idle)})`);
    const smallTargets = await page(win, "[...document.querySelectorAll('.studio-panel button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 24; }).length");
    assert(checks, smallTargets === 0, `every Studio panel control is at least 24px high (${smallTargets} below)`);
    await capture(win, `${scenario.name}-panel-idle`);

    // 3. Connect keeps the bridge waiting until Studio attaches; the HUD, chip and sidebar follow.
    await page(win, "document.querySelector('.studio-panel .btn.primary')?.click()");
    await waitFor(win, "document.querySelector('.studio-status-title')?.textContent?.includes('Waiting for Roblox Studio')", "the waiting state");
    await settle(win);
    assert(checks, (await text(".studio-status-copy"))?.includes("open your place"), "the waiting state explains that Studio connects on its own");
    assert(checks, (await text(".agent-state-label")) === "Waiting for Studio", "the HUD pill shows the wait state");
    assert(checks, (await text(".studio-chip")) === "Waiting for Studio", "the composer chip shows the wait state");
    assert(checks, (await text(".side-studio")) === "Waiting for Studio…", "the sidebar row shows the wait state");
    const waitDiag = await page(win, "[...document.querySelectorAll('.studio-diag li')].map((li) => li.textContent).join(' | ')");
    assert(checks, waitDiag.includes("waiting for Roblox Studio to attach"), "the connection check explains the running bridge");
    await capture(win, `${scenario.name}-panel-wait`);

    // 4. Studio attaches: the panel shows both windows, the tool list and the enabled server check.
    await waitFor(win, "document.querySelector('.studio-status.ok')", "the connected state", 9000);
    await waitFor(win, "document.querySelectorAll('.studio-window').length === 2", "the window chooser");
    await waitFor(win, "document.querySelector('.studio-tools')?.textContent?.includes('Studio tools ready')", "the Studio tool count");
    await waitFor(win, "document.querySelectorAll('.studio-diag li.ok').length >= 6", "the passing connection check");
    await settle(win);
    assert(checks, (await text(".studio-status-title")) === "Connected · 2 Studio windows", "the connected title names both windows");
    assert(checks, (await text(".studio-tools")) === "6 Studio tools ready for chat · 50 tools on the bridge", "the tool count separates chat tools from the full bridge list");
    assert(checks, (await page(win, "document.querySelectorAll('.studio-window[aria-checked=true]').length")) === 1, "exactly one window is selected");
    assert(checks, (await page(win, "document.querySelector('.studio-window[aria-checked=true]')?.textContent"))?.includes("Lava Cavern"), "the first window starts selected");
    await capture(win, `${scenario.name}-panel-connected`);

    // 5. Choosing the other window updates the sidebar and the HUD.
    await page(win, "[...document.querySelectorAll('.studio-window')][1]?.click()");
    await waitFor(win, "document.querySelectorAll('.studio-window')[1]?.getAttribute('aria-checked') === 'true'", "the second window to become active");
    await waitFor(win, "document.querySelector('.side-studio')?.textContent?.includes('Obby Prototype')", "the sidebar to name the active window");
    assert(checks, (await text(".agent-state-label")) === "Studio linked", "the HUD pill shows Studio linked");
    assert(checks, (await text(".studio-status-copy"))?.includes("Obby Prototype"), "the panel names the active window");

    // 6. Escape closes the panel; the composer no longer offers a connection chip.
    await page(win, "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor(win, "!document.querySelector('.studio-panel')", "the Studio panel to close on Escape");
    assert(checks, (await page(win, "Boolean(document.querySelector('.studio-chip'))")) === false, "the composer chip disappears once Studio is linked");
    assert(checks, (await page(win, "Boolean(document.querySelector('.agent-state.as-button.linked'))")) === true, "the HUD pill keeps opening the panel from its linked state");

    // 7. The HUD pill reopens the panel; Disconnect returns every entry point to the idle state.
    await page(win, "document.querySelector('.agent-state.as-button')?.click()");
    await waitFor(win, "document.querySelector('.studio-status.ok')", "the connected panel from the HUD pill");
    await page(win, "[...document.querySelectorAll('.studio-panel .btn')].find((b) => b.textContent?.includes('Disconnect'))?.click()");
    await waitFor(win, "document.querySelector('.studio-status-title')?.textContent === 'Not connected'", "the idle state after Disconnect");
    await waitFor(win, "document.querySelector('.studio-chip')?.textContent?.includes('Connect Studio')", "the composer chip after Disconnect");
    assert(checks, (await text(".agent-state-label")) === "Chat only", "the HUD pill returns to Chat only");
    assert(checks, (await text(".side-studio")) === "Connect Studio", "the sidebar row returns to Connect Studio");
    await page(win, "document.querySelector('.studio-panel .icon-btn')?.click()");
    await waitFor(win, "!document.querySelector('.studio-panel')", "the panel to close from its close button");
    await capture(win, scenario.name);
    return { probe: await page(win, PROBE), checks };
  }

  if (scenario.flow === "switch") {
    const start = await page(win, PROBE);
    assert(checks, start.chatItems === 2, `both conversations are listed (${start.chatItems})`);
    await openChat("Second mission");
    await waitFor(win, "[...document.querySelectorAll('.bubble-copy')].some((el) => el.textContent?.includes('Second mission'))", "the second transcript");
    await page(win, setInput(".composer-input", "draft that belongs to the second chat"));
    await sleep(150);
    await openChat("lava cave");
    await waitFor(win, "[...document.querySelectorAll('.bubble-copy')].some((el) => el.textContent?.includes('lava cave'))", "the first transcript");
    assert(checks, (await readValue()) === "", "the first chat keeps its own empty draft");
    await openChat("Second mission");
    await waitFor(win, "[...document.querySelectorAll('.bubble-copy')].some((el) => el.textContent?.includes('Second mission'))", "the second transcript again");
    assert(checks, (await readValue())?.includes("draft that belongs to the second chat"), "the second chat restores its own draft");
    await page(win, setInput(".composer-input", ""));
    await sendPrompt("Send inside the second chat");
    await waitIdle();
    await waitFor(win, "[...document.querySelectorAll('.turn-text')].some((el) => el.textContent?.includes('Streamed reply from the harness'))", "the second reply");
    await waitStored("Send inside the second chat");
    await openChat("lava cave");
    await waitFor(win, "[...document.querySelectorAll('.bubble-copy')].some((el) => el.textContent?.includes('lava cave'))", "the first transcript after sending in the second");
    const firstView = await page(win, PROBE);
    assert(checks, !(await bodyText()).includes("Send inside the second chat"), "the first conversation did not receive the second chat's message");
    assert(checks, firstView.userMessages === 3, `the first transcript still has its own messages (${firstView.userMessages})`);
    await openChat("Second mission");
    await waitFor(win, "[...document.querySelectorAll('.bubble-copy')].some((el) => el.textContent?.includes('Send inside the second chat'))", "the second transcript after switching back");
    const secondView = await page(win, PROBE);
    assert(checks, (await bodyText()).includes("Streamed reply from the harness"), "the second conversation kept its reply");
    assert(checks, secondView.userMessages === 2, `the second transcript has its own sent message (${secondView.userMessages})`);
    await page(win, "document.querySelector('.side-item.new-chat')?.click()");
    await waitFor(win, "document.querySelector('.empty-title')", "the new-chat empty state");
    assert(checks, (await page(win, PROBE)).chatItems === 2, "New chat keeps the saved conversations");
    await capture(win, scenario.name);
    return { probe: secondView, checks };
  }

  throw new Error(`Unknown flow ${scenario.flow}`);
}

async function capture(win, name) {
  await sleep(100);
  const image = await win.webContents.capturePage();
  const file = path.join(OUT, `${name}.png`);
  await fs.writeFile(file, image.toPNG());
  return file;
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  await app.whenReady();
  const report = [];
  const win = await createWindow(1600, 900);
  const reportPath = path.join(OUT, "render-report.json");
  try {
    for (const scenario of scenarios) {
      if (process.env.CHAT_RENDER_ONLY && !scenario.name.includes(process.env.CHAT_RENDER_ONLY)) continue;
      win.setContentSize(scenario.width - 1, scenario.height - 1);
      try {
        const { probe, checks } = await runScenario(win, scenario);
        report.push({ name: scenario.name, width: scenario.width, height: scenario.height, theme: scenario.theme, probe, checks });
        const failed = checks.filter((c) => !c.ok);
        console.log(`${failed.length ? "FAIL" : "PASS"} ${scenario.name} (${scenario.width}x${scenario.height})`);
        for (const check of failed) console.log(`  - ${check.message}`);
      } catch (error) {
        report.push({ name: scenario.name, error: String(error?.stack || error) });
        console.log(`ERROR ${scenario.name}: ${error?.message || error}`);
        process.exitCode = 1;
      }
      await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
      await sleep(150);
    }
  } finally {
    win.destroy();
  }
  const failures = report.flatMap((r) => (r.checks || []).filter((c) => !c.ok).map((c) => `${r.name}: ${c.message}`));
  console.log(`\n${report.length} renders, ${failures.length} failed checks.`);
  if (failures.length) console.log(failures.join("\n"));
  if (failures.length || process.exitCode) app.exit(1);
  else app.quit();
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});

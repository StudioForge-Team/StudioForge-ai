/*
 * Headless Roblox UI layout validation.
 *
 * The builder emits Luau. This harness executes the builder half of that Luau in a
 * small mocked Roblox environment (Fengari), dumps the resulting instance tree,
 * then resolves the layout itself from the declared Size/Position/AnchorPoint/
 * UIPadding/UISizeConstraint/UIListLayout/UIGridLayout/AutomaticSize rules.
 *
 * No Roblox Studio, no rendering and no live datamodel are involved.
 */
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");
const { buildUiCode } = require("../dist-electron/uiBuilder");

const VIEWPORTS = [
  { id: "360x640", width: 360, height: 640 },
  { id: "1280x720", width: 1280, height: 720 },
  { id: "1920x1080", width: 1920, height: 1080 },
];

const THEME_FALLBACK = {
  dark: [14, 17, 22],
  light: [242, 245, 249],
};

const GUI_CLASSES = new Set(["Frame", "TextLabel", "TextButton", "ScrollingFrame", "ImageLabel", "ImageButton", "CanvasGroup"]);

function isGui(node) {
  return Boolean(node && GUI_CLASSES.has(node.className));
}

function direct(node, className) {
  return (node.children || []).find((child) => child.className === className) || null;
}

function directNamed(node, name) {
  return (node.children || []).find((child) => child.name === name) || null;
}

function findAll(root, predicate) {
  const result = [];
  const walk = (node) => {
    for (const child of node.children || []) {
      if (predicate(child)) result.push(child);
      walk(child);
    }
  };
  walk(root);
  return result;
}

function attr(node, key) {
  return node && node.attrs ? node.attrs[key] : undefined;
}

function colorPart(value) {
  if (!value) return [255, 0, 255];
  return [
    Math.max(0, Math.min(255, Math.round((value.R ?? 0) * 255))),
    Math.max(0, Math.min(255, Math.round((value.G ?? 0) * 255))),
    Math.max(0, Math.min(255, Math.round((value.B ?? 0) * 255))),
  ];
}

function colorHex(rgb) {
  return `#${rgb.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
}

function uDim(value, total) {
  if (!value) return 0;
  return (value.Scale ?? value.scale ?? 0) * total + (value.Offset ?? value.offset ?? 0);
}

function uDim2(value) {
  if (!value) return { xs: 0, xo: 0, ys: 0, yo: 0 };
  return { xs: value.xs ?? value.X?.Scale ?? 0, xo: value.xo ?? value.X?.Offset ?? 0, ys: value.ys ?? value.Y?.Scale ?? 0, yo: value.yo ?? value.Y?.Offset ?? 0 };
}

function vec2(value) {
  if (!value) return { x: 0, y: 0 };
  return { x: value.x ?? value.X ?? 0, y: value.y ?? value.Y ?? 0 };
}

function clone(node) {
  const copy = {
    className: node.className,
    name: node.name,
    props: { ...node.props },
    attrs: { ...node.attrs },
    hasFocus: node.hasFocus,
    hidden: Boolean(node.hidden),
    tabActive: Boolean(node.tabActive),
    rect: null,
    scrollHeight: 0,
    parent: null,
    children: [],
  };
  copy.children = node.children.map(clone);
  for (const child of copy.children) child.parent = copy;
  return copy;
}

function pathOf(node) {
  const parts = [];
  for (let current = node; current; current = current.parent) {
    parts.unshift(current.name || current.className);
    if (current.className === "ScreenGui") break;
  }
  return parts.join("/");
}

function visible(node) {
  for (let current = node; current; current = current.parent) {
    if (current.hidden || current.props.Visible === false) return false;
  }
  return true;
}

function guiChildren(node) {
  return (node.children || []).filter((child) => isGui(child) && visible(child));
}

function paddingAmounts(node, width, height) {
  const pad = direct(node, "UIPadding");
  if (!pad) return { left: 0, right: 0, top: 0, bottom: 0 };
  return {
    left: uDim(pad.props.PaddingLeft, width),
    right: uDim(pad.props.PaddingRight, width),
    top: uDim(pad.props.PaddingTop, height),
    bottom: uDim(pad.props.PaddingBottom, height),
  };
}

function innerRect(node, rect) {
  const pad = paddingAmounts(node, rect.w, rect.h);
  return {
    x: rect.x + pad.left,
    y: rect.y + pad.top,
    w: Math.max(0, rect.w - pad.left - pad.right),
    h: Math.max(0, rect.h - pad.top - pad.bottom),
  };
}

function applyConstraint(node, size) {
  const constraint = direct(node, "UISizeConstraint");
  if (!constraint) return size;
  const min = vec2(constraint.props.MinSize);
  const max = vec2(constraint.props.MaxSize);
  return {
    w: Math.max(min.x, Math.min(max.x, size.w)),
    h: Math.max(min.y, Math.min(max.y, size.h)),
  };
}

/* ------------------------------------------------------------------ */
/* Text measurement (deterministic conservative Gotham approximation)  */
/* ------------------------------------------------------------------ */

function isBold(font) {
  return /Bold|Black/i.test(String(font || ""));
}

function charWidth(character, size, font) {
  if (/\s/.test(character)) return size * 0.28;
  if (/[A-Z]/.test(character)) return size * 0.62;
  if (/[0-9]/.test(character)) return size * 0.56;
  if (/[ilI.,:;'!|]/.test(character)) return size * 0.3;
  if (/[mwMW@]/.test(character)) return size * 0.85;
  if (/[^\x00-\x7f]/.test(character)) return size * 0.9;
  return size * 0.53;
}

function textWidth(text, size, font) {
  let width = 0;
  for (const character of Array.from(String(text ?? ""))) width += charWidth(character, size, font);
  if (isBold(font)) width *= 1.06;
  if (/Black/i.test(String(font || ""))) width *= 1.04;
  return width;
}

function lineHeight(size) {
  return size * 1.2;
}

function wrapLines(text, width, size, font) {
  let lines = 0;
  let overflow = false;
  for (const paragraph of String(text ?? "").split("\n")) {
    if (paragraph === "") {
      lines += 1;
      continue;
    }
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    let emitted = 0;
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (textWidth(candidate, size, font) <= width) {
        line = candidate;
        continue;
      }
      if (line) {
        emitted += 1;
        line = word;
      } else {
        overflow = true;
        line = word;
      }
      if (textWidth(word, size, font) > width) overflow = true;
    }
    if (line) emitted += 1;
    lines += emitted;
  }
  return { lines, overflow };
}

function textMetrics(node, width) {
  const props = node.props;
  const text = String(props.Text ?? "");
  const size = Number(props.TextSize ?? 14);
  const font = props.Font;
  if (!text) return { width: 0, height: 0, lines: 0, overflow: false };
  if (props.TextWrapped === true && width > 0) {
    const wrapped = wrapLines(text, width, size, font);
    return {
      width: Math.min(width, Math.max(...String(text).split("\n").map((line) => textWidth(line, size, font)), 0)),
      height: wrapped.lines * lineHeight(size) + 2,
      lines: wrapped.lines,
      overflow: wrapped.overflow,
    };
  }
  const lines = String(text).split("\n");
  return {
    width: Math.max(...lines.map((line) => textWidth(line, size, font)), 0),
    height: lines.length * lineHeight(size) + 2,
    lines: lines.length,
    overflow: false,
  };
}

/* ------------------------------------------------------------------ */
/* Layout resolver                                                     */
/* ------------------------------------------------------------------ */

function measureNode(node, parentWidth, parentHeight) {
  if (!visible(node) || !isGui(node)) return { w: 0, h: 0 };
  const size = uDim2(node.props.Size);
  let w = size.xs * parentWidth + size.xo;
  let h = size.ys * parentHeight + size.yo;
  const constrained = applyConstraint(node, { w, h });
  w = constrained.w;
  h = constrained.h;
  const automatic = String(node.props.AutomaticSize ?? "None");
  const autoX = automatic.includes("X");
  const autoY = automatic.includes("Y");

  if (autoY && node.className === "TextLabel") {
    h = Math.max(h, textMetrics(node, w).height);
  } else if (autoY) {
    const pad = paddingAmounts(node, w, h);
    const innerW = Math.max(0, w - pad.left - pad.right);
    const innerH = Math.max(0, h - pad.top - pad.bottom);
    const list = direct(node, "UIListLayout");
    const grid = direct(node, "UIGridLayout");
    let contentHeight = 0;
    if (list) {
      const direction = String(list.props.FillDirection || "Vertical");
      const horizontal = direction.includes("Horizontal");
      const gap = uDim(list.props.Padding, horizontal ? innerW : innerH);
      const children = guiChildren(node).sort((a, b) => (a.props.LayoutOrder ?? 0) - (b.props.LayoutOrder ?? 0) || a.name.localeCompare(b.name));
      let total = 0;
      let largest = 0;
      for (const child of children) {
        const childSize = measureNode(child, innerW, innerH);
        if (horizontal) {
          total += childSize.w;
          largest = Math.max(largest, childSize.h);
        } else {
          total += childSize.h;
          largest = Math.max(largest, childSize.w);
        }
      }
      contentHeight = (horizontal ? largest : total) + gap * Math.max(0, children.length - 1);
    } else if (grid) {
      const cell = uDim2(grid.props.CellSize);
      const gap = uDim2(grid.props.CellPadding);
      const cellW = cell.xs * innerW + cell.xo;
      const cellH = cell.ys * innerH + cell.yo;
      const columns = Math.max(1, Math.floor((innerW + uDim({ Scale: gap.xs, Offset: gap.xo }, innerW)) / Math.max(1, cellW + uDim({ Scale: gap.xs, Offset: gap.xo }, innerW))));
      const rows = Math.ceil(guiChildren(node).length / columns);
      contentHeight = rows > 0 ? rows * cellH + (rows - 1) * uDim({ Scale: gap.ys, Offset: gap.yo }, innerH) : 0;
    } else {
      let bottom = 0;
      for (const child of guiChildren(node)) {
        const childSize = measureNode(child, innerW, innerH);
        const position = uDim2(child.props.Position);
        const anchor = vec2(child.props.AnchorPoint);
        const top = position.ys * innerH + position.yo - anchor.y * childSize.h;
        bottom = Math.max(bottom, top + childSize.h);
      }
      contentHeight = bottom;
    }
    h = Math.max(h, pad.top + contentHeight + pad.bottom);
  }

  if (autoX && node.className === "TextLabel") {
    w = Math.max(w, textWidth(node.props.Text, Number(node.props.TextSize ?? 14), node.props.Font) + 4);
  } else if (autoX) {
    const pad = paddingAmounts(node, w, h);
    let right = 0;
    for (const child of guiChildren(node)) {
      const childSize = measureNode(child, w - pad.left - pad.right, h - pad.top - pad.bottom);
      const position = uDim2(child.props.Position);
      const anchor = vec2(child.props.AnchorPoint);
      const left = position.xs * (w - pad.left - pad.right) + position.xo - anchor.x * childSize.w;
      right = Math.max(right, left + childSize.w);
    }
    w = Math.max(w, pad.left + right + pad.right);
  }

  return applyConstraint(node, { w, h });
}

function layoutNodeAt(node, rect) {
  if (!visible(node) || !isGui(node)) {
    node.rect = null;
    return;
  }
  node.rect = rect;
  const content = innerRect(node, rect);
  const list = direct(node, "UIListLayout");
  const grid = direct(node, "UIGridLayout");
  if (list) layoutList(node, content, list);
  else if (grid) layoutGrid(node, content, grid);
  else {
    for (const child of guiChildren(node)) layoutNode(child, content);
  }
}

function layoutNode(node, parentContent) {
  if (!visible(node) || !isGui(node)) {
    node.rect = null;
    return;
  }
  const size = measureNode(node, parentContent.w, parentContent.h);
  const position = uDim2(node.props.Position);
  const anchor = vec2(node.props.AnchorPoint);
  layoutNodeAt(node, {
    x: parentContent.x + position.xs * parentContent.w + position.xo - anchor.x * size.w,
    y: parentContent.y + position.ys * parentContent.h + position.yo - anchor.y * size.h,
    w: size.w,
    h: size.h,
  });
}

function sortLayout(node) {
  return guiChildren(node).sort((a, b) => (a.props.LayoutOrder ?? 0) - (b.props.LayoutOrder ?? 0) || a.name.localeCompare(b.name));
}

function layoutList(node, content, list) {
  const direction = String(list.props.FillDirection || "Vertical");
  const horizontal = direction.includes("Horizontal");
  const children = sortLayout(node);
  if (children.length === 0) {
    node.scrollHeight = 0;
    return;
  }
  const gap = uDim(list.props.Padding, horizontal ? content.w : content.h);
  const footer = node.name === "Footer" && horizontal;
  let footerWidth = 0;
  if (footer) {
    const available = Math.max(1, content.w - gap * (children.length - 1));
    footerWidth = Math.max(48, Math.min(160, available / children.length));
  }
  const measured = children.map((child) => {
    const size = measureNode(child, content.w, content.h);
    if (footer) size.w = footerWidth;
    return { child, size };
  });
  const total = horizontal
    ? measured.reduce((sum, entry) => sum + entry.size.w, 0) + gap * (measured.length - 1)
    : measured.reduce((sum, entry) => sum + entry.size.h, 0) + gap * (measured.length - 1);
  const horizontalAlignment = String(list.props.HorizontalAlignment || "Left");
  const verticalAlignment = String(list.props.VerticalAlignment || "Top");
  let cursor = horizontal
    ? content.x + (horizontalAlignment.includes("Center") ? (content.w - total) / 2 : horizontalAlignment.includes("Right") ? content.w - total : 0)
    : content.y + (verticalAlignment.includes("Center") ? (content.h - total) / 2 : verticalAlignment.includes("Bottom") ? content.h - total : 0);

  for (const { child, size } of measured) {
    if (horizontal) {
      const y = content.y + (verticalAlignment.includes("Center") ? (content.h - size.h) / 2 : verticalAlignment.includes("Bottom") ? content.h - size.h : 0);
      layoutNodeAt(child, { x: cursor, y, w: size.w, h: size.h });
      cursor += size.w + gap;
    } else {
      const x = content.x + (horizontalAlignment.includes("Center") ? (content.w - size.w) / 2 : horizontalAlignment.includes("Right") ? content.w - size.w : 0);
      layoutNodeAt(child, { x, y: cursor, w: size.w, h: size.h });
      cursor += size.h + gap;
    }
  }
  node.scrollHeight = total;
}

function layoutGrid(node, content, grid) {
  const children = sortLayout(node);
  const cell = uDim2(grid.props.CellSize);
  const padding = uDim2(grid.props.CellPadding);
  const cellW = cell.xs * content.w + cell.xo;
  const cellH = cell.ys * content.h + cell.yo;
  const gapX = uDim({ Scale: padding.xs, Offset: padding.xo }, content.w);
  const gapY = uDim({ Scale: padding.ys, Offset: padding.yo }, content.h);
  const columns = Math.max(1, Math.floor((content.w + gapX) / Math.max(1, cellW + gapX)));
  const rows = Math.ceil(children.length / columns);
  for (let index = 0; index < children.length; index += 1) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    layoutNodeAt(children[index], {
      x: content.x + column * (cellW + gapX),
      y: content.y + row * (cellH + gapY),
      w: cellW,
      h: cellH,
    });
  }
  node.scrollHeight = rows > 0 ? rows * cellH + (rows - 1) * gapY : 0;
}

/* ------------------------------------------------------------------ */
/* Accessibility / contrast                                            */
/* ------------------------------------------------------------------ */

function luminance(rgb) {
  const channel = (value) => {
    const normalized = value / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrast(a, b) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function blend(foreground, background, alpha) {
  return [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
  ];
}

function gradientColors(node) {
  const gradient = direct(node, "UIGradient");
  if (!gradient || !gradient.props.Color) return null;
  const points = gradient.props.Color.Points;
  if (!Array.isArray(points) || points.length === 0) return null;
  return points.map(colorPart);
}

function backgroundBehind(node, theme) {
  if (!node || node.className === "ScreenGui") return [THEME_FALLBACK[theme] || THEME_FALLBACK.dark];
  return backgroundCandidates(node.parent, theme);
}

function backgroundCandidates(node, theme) {
  if (!node || node.className === "ScreenGui") return [THEME_FALLBACK[theme] || THEME_FALLBACK.dark];
  if (!isGui(node)) return backgroundCandidates(node.parent, theme);
  if (node.className === "TextButton" && node.props.Text !== undefined) {
    const base = attr(node, "SFBaseColor");
    const hover = attr(node, "SFHoverColor");
    if (base || hover) {
      const below = backgroundBehind(node, theme);
      const colors = [base, hover].filter(Boolean).map(colorPart);
      return colors.flatMap((foreground) => below.map((background) => blend(foreground, background, 1 - Number(node.props.BackgroundTransparency ?? 0))));
    }
  }
  const transparency = Number(node.props.BackgroundTransparency ?? 0);
  const alpha = Math.max(0, Math.min(1, 1 - transparency));
  const below = backgroundBehind(node, theme);
  if (alpha <= 0) return below;
  const colors = gradientColors(node) || [colorPart(node.props.BackgroundColor3)];
  return colors.flatMap((foreground) => below.map((background) => blend(foreground, background, alpha)));
}

function buttonCandidates(node, theme) {
  const tabBar = node.parent && node.parent.name === "TabBar";
  if (tabBar) {
    const active = Boolean(node.tabActive);
    const onAccent = colorPart(node.props.TextColor3);
    const accent = colorPart(attr(node, "SFAccentColor") || node.props.BackgroundColor3);
    if (active) return [accent, accent];
    const rest = attr(node, "SFTabRest");
    const hover = attr(node, "SFTabHover");
    const below = backgroundBehind(node, theme);
    return [rest, hover].filter(Boolean).flatMap((color) => below.map((background) => blend(colorPart(color), background, 1)));
  }
  return backgroundCandidates(node, theme);
}

function textColor(node) {
  const tabBar = node.parent && node.parent.name === "TabBar";
  if (tabBar) {
    return node.tabActive ? colorPart(node.props.TextColor3) : colorPart(attr(node, "SFMutedText") || node.props.TextColor3);
  }
  return colorPart(node.props.TextColor3);
}

function effectiveTextColor(node) {
  const tabBar = node.parent && node.parent.name === "TabBar";
  if (tabBar) return node.tabActive ? colorPart(node.props.TextColor3) : colorPart(attr(node, "SFMutedText") || node.props.TextColor3);
  return colorPart(node.props.TextColor3);
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function inside(child, parent, tolerance = 0.75) {
  return (
    child.x >= parent.x - tolerance &&
    child.y >= parent.y - tolerance &&
    child.x + child.w <= parent.x + parent.w + tolerance &&
    child.y + child.h <= parent.y + parent.h + tolerance
  );
}

function overlapArea(a, b) {
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return width > 1 && height > 1 ? width * height : 0;
}

function everyVisible(root, callback) {
  for (const node of root.children || []) {
    if (isGui(node) && visible(node)) callback(node);
    everyVisible(node, callback);
  }
}

function collect(root, predicate) {
  const result = [];
  everyVisible(root, (node) => {
    if (predicate(node)) result.push(node);
  });
  return result;
}

function isInteractive(node) {
  return (node.className === "TextButton" || node.className === "ImageButton") && node.props.Selectable !== false && visible(node);
}

function isButtonControl(node) {
  return (node.className === "TextButton" || node.className === "ImageButton") && visible(node);
}

function isDisabledControl(node) {
  return isButtonControl(node) && attr(node, "SFDisabled") === true;
}

function sameColor(a, b) {
  if (!a || !b) return false;
  return Math.abs((a.R ?? 0) - (b.R ?? 0)) < 0.01 && Math.abs((a.G ?? 0) - (b.G ?? 0)) < 0.01 && Math.abs((a.B ?? 0) - (b.B ?? 0)) < 0.01;
}

function validate(root, screen, viewport, options, failures, state) {
  const theme = options.theme === "light" ? "light" : "dark";
  const push = (gate, node, detail) => failures.push({ screen: state.screen, style: state.style, theme: state.theme, viewport: viewport.id, tab: state.tab, gate, path: node ? pathOf(node) : "/", detail });

  everyVisible(root, (node) => {
    if (!node.rect) return;
    if (node.className === "Scrim" || node.className === "Backdrop" || node.className === "PanelShadow" || node.className === "Toast") return;
    if (!node.parent || !node.parent.rect || !isGui(node.parent)) return;
    const parentContent = innerRect(node.parent, node.parent.rect);
    if (!inside(node.rect, parentContent)) {
      const scrollableY = node.parent.className === "ScrollingFrame" && node.parent.props.ClipsDescendants === true;
      const xOk = node.rect.x >= parentContent.x - 0.75 && node.rect.x + node.rect.w <= parentContent.x + parentContent.w + 0.75;
      const yOk = node.rect.y >= parentContent.y - 0.75 && node.rect.y + node.rect.h <= parentContent.y + parentContent.h + 0.75;
      if (!(scrollableY && xOk) && !(xOk && yOk)) {
        push("overflow", node, `${node.rect.w.toFixed(1)}x${node.rect.h.toFixed(1)} at ${node.rect.x.toFixed(1)},${node.rect.y.toFixed(1)} outside ${parentContent.w.toFixed(1)}x${parentContent.h.toFixed(1)} at ${parentContent.x.toFixed(1)},${parentContent.y.toFixed(1)}`);
      }
    }
  });

  for (const parent of [root, ...collect(root, () => true)]) {
    const kids = guiChildren(parent);
    for (let i = 0; i < kids.length; i += 1) {
      for (let j = i + 1; j < kids.length; j += 1) {
        const a = kids[i];
        const b = kids[j];
        if (!a.rect || !b.rect) continue;
        if (overlapArea(a.rect, b.rect) === 0) continue;
        const intentional = ["Scrim", "Backdrop", "PanelShadow", "Toast", "Knob"].includes(a.name) || ["Scrim", "Backdrop", "PanelShadow", "Toast", "Knob"].includes(b.name);
        if (!intentional) push("sibling-overlap", a, `${a.name} overlaps ${b.name}`);
      }
    }
  }

  const controls = collect(root, isButtonControl);
  const interactive = collect(root, isInteractive);
  const disabled = collect(root, isDisabledControl);
  const allButtons = findAll(root, (node) => node.className === "TextButton" || node.className === "ImageButton");
  for (const node of allButtons) {
    if (!visible(node) && node.props.Selectable !== false) push("focus-hidden", node, "hidden control remains focusable");
  }
  for (const node of controls) {
    if (node.rect.w + 0.01 < 44 || node.rect.h + 0.01 < 44) {
      push("hit-target", node, `${node.rect.w.toFixed(1)}x${node.rect.h.toFixed(1)} < 44x44`);
    }
  }
  for (const node of interactive) {
    if (!node.hasFocus) push("focus-ring", node, "no SelectionImageObject");
    if (!node.rect) continue;
  }
  for (const node of disabled) {
    if (node.props.Selectable !== false) push("disabled-focus", node, "disabled control is still selectable");
    if (node.hasFocus) push("disabled-focus", node, "disabled control still owns a focus ring");
    if (!attr(node, "SFDisabledFill") || !attr(node, "SFDisabledBorder") || !attr(node, "SFDisabledInk") || !attr(node, "SFDisabledGlyph")) {
      push("disabled-style", node, "disabled palette attributes are missing");
      continue;
    }
    const fill = attr(node, "SFDisabledFill");
    const border = attr(node, "SFDisabledBorder");
    const ink = attr(node, "SFDisabledInk");
    const glyphInk = attr(node, "SFDisabledGlyph");
    const isSlider = attr(node, "SFControl") === "slider";
    if (isSlider) {
      const track = directNamed(node, "Track");
      const fillBar = track && directNamed(track, "Fill");
      const trackStroke = track && direct(track, "UIStroke");
      const knob = directNamed(node, "Knob") || (track && directNamed(track, "Knob"));
      if (!track || !sameColor(track.props.BackgroundColor3, fill)) push("disabled-style", node, "slider track does not use disabled fill");
      if (!fillBar || !sameColor(fillBar.props.BackgroundColor3, border)) push("disabled-style", node, "slider fill does not use disabled border");
      if (!trackStroke || !sameColor(trackStroke.props.Color, border)) push("disabled-style", node, "slider track has no disabled border stroke");
      if (!knob || !sameColor(knob.props.BackgroundColor3, ink)) push("disabled-style", node, "slider knob does not use disabled ink");
    } else {
      if (Number(node.props.BackgroundTransparency ?? 0) > 0.01) push("disabled-style", node, "disabled fill is transparent");
      if (!sameColor(node.props.BackgroundColor3, fill)) push("disabled-style", node, "button does not use disabled fill");
      const outline = direct(node, "UIStroke");
      if (!outline || !sameColor(outline.props.Color, border)) push("disabled-style", node, "button does not use disabled border");
      if (String(node.props.Text ?? "").length > 0 && !sameColor(node.props.TextColor3, ink)) push("disabled-style", node, "button text does not use disabled ink");
    }
    const glyph = directNamed(node, "Glyph");
    if (glyph && !sameColor(glyph.props.TextColor3, glyphInk)) push("disabled-style", node, "disabled glyph does not use glyph ink");
    const row = node.parent;
    const value = row && directNamed(row, "Value");
    if (value && !sameColor(value.props.TextColor3, ink)) push("disabled-style", node, "disabled value label does not use disabled ink");
  }
  for (let i = 0; i < controls.length; i += 1) {
    for (let j = i + 1; j < controls.length; j += 1) {
      const a = controls[i];
      const b = controls[j];
      if (!a.rect || !b.rect) continue;
      const expanded = { x: a.rect.x - 8, y: a.rect.y - 8, w: a.rect.w + 16, h: a.rect.h + 16 };
      if (overlapArea(expanded, b.rect) > 0) {
        const gapX = Math.max(a.rect.x - (b.rect.x + b.rect.w), b.rect.x - (a.rect.x + a.rect.w));
        const gapY = Math.max(a.rect.y - (b.rect.y + b.rect.h), b.rect.y - (a.rect.y + a.rect.h));
        if (Math.max(gapX, gapY) < 8) push("target-spacing", a, `${a.name} to ${b.name} gap ${Math.max(gapX, gapY).toFixed(1)}px < 8px`);
      }
    }
  }

  const textNodes = collect(root, (node) => (node.className === "TextLabel" || node.className === "TextButton") && String(node.props.Text ?? "").length > 0 && Number(node.props.TextTransparency ?? 0) < 1);
  const disabledRatios = [];
  for (const node of textNodes) {
    if (!node.rect) continue;
    const width = node.rect.w;
    const height = node.rect.h;
    const size = Number(node.props.TextSize ?? 14);
    const font = node.props.Font;
    const text = String(node.props.Text ?? "");
    const truncating = String(node.props.TextTruncate || "None") !== "None";
    const glyph = directNamed(node, "Glyph");
    const available = Math.max(0, width - (glyph ? 60 : 0));
    const metrics = textMetrics(node, available);
    if (truncating) {
      if (metrics.height > height + 2 && node.props.TextWrapped === true) push("text-fit", node, `wrapped height ${metrics.height.toFixed(1)} > ${height.toFixed(1)} despite truncation`);
      continue;
    }
    if (metrics.width > available + 1) push("text-fit", node, `"${text}" width ${metrics.width.toFixed(1)} > ${available.toFixed(1)}`);
    if (metrics.height > height + 2) push("text-fit", node, `"${text}" height ${metrics.height.toFixed(1)} > ${height.toFixed(1)}`);
  }

  const tabBar = findAll(root, (node) => node.className === "Frame" && node.name === "TabBar")[0];
  if (tabBar) {
    const tabs = guiChildren(tabBar).filter((node) => attr(node, "SFTab"));
    if (tabs.length < 2 || tabs.length > 5) push("tab-count", tabBar, `${tabs.length} tabs outside 2..5`);
    const tabContent = innerRect(tabBar, tabBar.rect);
    for (const tab of tabs) {
      if (!inside(tab.rect, tabContent)) push("tab-fit", tab, `${tab.rect.w.toFixed(1)}x${tab.rect.h.toFixed(1)} outside strip`);
      if (tab.rect.h + 0.01 < 44 || tab.rect.w + 0.01 < 44) push("tab-fit", tab, `${tab.rect.w.toFixed(1)}x${tab.rect.h.toFixed(1)} < 44x44`);
    }
    for (let i = 1; i < tabs.length; i += 1) {
      const gap = tabs[i].rect.x - (tabs[i - 1].rect.x + tabs[i - 1].rect.w);
      if (gap < 7.9) push("tab-fit", tabs[i], `gap ${gap.toFixed(1)}px < 8px`);
    }
    const rowsWithTabs = findAll(root, (node) => attr(node, "SFTab") && node.parent && node.parent.className === "ScrollingFrame");
    const active = state.tab;
    if (active) {
      for (const row of rowsWithTabs) {
        const expected = attr(row, "SFTab") === active;
        if (visible(row) !== expected) push("tab-visibility", row, `active ${active}: visible=${visible(row)}, expected=${expected}`);
      }
      for (const tab of tabs) {
        if (attr(tab, "SFTab") === active && !tab.tabActive) push("tab-active", tab, "active tab is not styled active");
      }
      for (const tabLabel of [state.tab]) {
        const rowCount = rowsWithTabs.filter((row) => attr(row, "SFTab") === tabLabel).length;
        if (rowCount === 0) push("tab-content", tabBar, `tab ${tabLabel} has no rows`);
      }
    }
  }

  if (Array.isArray(options.items) && options.items.length === 0) {
    const empty = findAll(root, (node) => node.name === "EmptyState")[0];
    if (!empty || !visible(empty)) push("empty-state", empty || root, "empty item set did not render an EmptyState");
  }

  for (const node of textNodes) {
    if (!node.rect) continue;
    const size = Number(node.props.TextSize ?? 14);
    const large = size >= 24 || (size >= 18.66 && isBold(node.props.Font));
    const threshold = large ? 3 : 4.5;
    const tabBar = node.parent && node.parent.name === "TabBar";
    const background = tabBar ? buttonCandidates(node, theme) : backgroundCandidates(node, theme);
    const foreground = effectiveTextColor(node);
    const ratios = background.map((candidate) => contrast(foreground, candidate));
    const worst = Math.min(...ratios);
    const disabledOwned = isDisabledControl(node) || (node.parent && (isDisabledControl(node.parent) || node.parent.children.some(isDisabledControl)));
    if (disabledOwned) disabledRatios.push({ ratio: worst, path: pathOf(node), threshold });
    if (worst + 0.01 < threshold) {
      push("contrast", node, `${colorHex(foreground)} on ${background.map(colorHex).join(", ")} = ${worst.toFixed(2)}:1 < ${threshold}:1`);
    }
  }

  const pool = interactive.filter((node) => node.props.Selectable !== false);
  if (pool.length > 0) {
    for (let index = 0; index < pool.length; index += 1) {
      pool[index].next = pool[(index + 1) % pool.length];
      pool[index].previous = pool[(index - 1 + pool.length) % pool.length];
    }
    const seen = new Set();
    const walk = (start) => {
      let current = start;
      for (let step = 0; step < pool.length; step += 1) {
        if (!current || !visible(current)) break;
        seen.add(current);
        current = current.next;
        if (current === start) break;
      }
    };
    walk(pool[0]);
    for (const node of pool) if (!seen.has(node)) push("focus-reachability", node, "not reachable from the first focus target");
  }

  return {
    interactive: interactive.length,
    textNodes: textNodes.length,
    focusTargets: pool.length,
    hoverVariants: allButtons.filter((node) => attr(node, "SFDisabled") !== true && (attr(node, "SFHoverColor") || attr(node, "SFTabHover"))).length,
    disabledVariants: disabled.length,
    disabledContrastMin: disabledRatios.length > 0 ? Math.min(...disabledRatios.map((entry) => entry.ratio)) : null,
    disabledContrastSamples: disabledRatios.length,
  };
}

/* ------------------------------------------------------------------ */
/* Mock Roblox environment + Luau execution                            */
/* ------------------------------------------------------------------ */

const PRELUDE = String.raw`
local __instances = {}
local Color3 = {}
local Color3MT = {}
Color3MT.__index = Color3MT
function Color3MT:Lerp(other, alpha)
    return Color3.new(self.R + (other.R - self.R) * alpha, self.G + (other.G - self.G) * alpha, self.B + (other.B - self.B) * alpha)
end
function Color3.new(r, g, b)
    return setmetatable({ __type = "Color3", R = r or 0, G = g or 0, B = b or 0 }, Color3MT)
end
function Color3.fromRGB(r, g, b)
    return Color3.new((r or 0) / 255, (g or 0) / 255, (b or 0) / 255)
end
local UDim2 = {}
local UDim2MT = {}
function UDim2MT.__add(a, b)
    return UDim2.new(a.xs + b.xs, a.xo + b.xo, a.ys + b.ys, a.yo + b.yo)
end
function UDim2.new(xs, xo, ys, yo)
    return setmetatable({ __type = "UDim2", xs = xs or 0, xo = xo or 0, ys = ys or 0, yo = yo or 0 }, UDim2MT)
end
function UDim2.fromScale(x, y) return UDim2.new(x or 0, 0, y or 0, 0) end
function UDim2.fromOffset(x, y) return UDim2.new(0, x or 0, 0, y or 0) end
local UDim = {}
function UDim.new(scale, offset) return { __type = "UDim", Scale = scale or 0, Offset = offset or 0 } end
local Vector2 = {}
function Vector2.new(x, y) return { __type = "Vector2", X = x or 0, Y = y or 0 } end
local ColorSequence = {}
function ColorSequence.new(a, b) return { __type = "ColorSequence", Points = b and { a, b } or { a } } end
local ColorSequenceKeypoint = {}
function ColorSequenceKeypoint.new(time, color) return { __type = "ColorSequenceKeypoint", Time = time, Value = color } end
local NumberSequence = {}
function NumberSequence.new(a) return { __type = "NumberSequence", Points = type(a) == "table" and a or { a } } end
local NumberSequenceKeypoint = {}
function NumberSequenceKeypoint.new(time, value) return { __type = "NumberSequenceKeypoint", Time = time, Value = value } end
math.clamp = function(value, minimum, maximum) return math.max(minimum, math.min(maximum, value)) end
local function enumGroup(name)
    return setmetatable({}, { __index = function(_, key) return name .. "." .. key end })
end
Enum = setmetatable({}, { __index = function(_, name) return enumGroup(name) end })
local methods = {}
function methods:SetAttribute(key, value) self.__attributes[key] = value end
function methods:GetAttribute(key) return self.__attributes[key] end
function methods:Destroy() self.Parent = nil end
function methods:FindFirstChild(name)
    for _, instance in ipairs(__instances) do
        if instance.Parent == self and instance.Name == name then return instance end
    end
    return nil
end
function methods:FindFirstChildOfClass(className)
    for _, instance in ipairs(__instances) do
        if instance.Parent == self and instance.ClassName == className then return instance end
    end
    return nil
end
function methods:GetChildren()
    local result = {}
    for _, instance in ipairs(__instances) do if instance.Parent == self then table.insert(result, instance) end end
    return result
end
function methods:GetDescendants()
    local result = {}
    for _, instance in ipairs(__instances) do
        local cursor = instance.Parent
        while cursor do
            if cursor == self then table.insert(result, instance); break end
            cursor = cursor.Parent
        end
    end
    return result
end
function methods:IsA(className) return self.ClassName == className end
local instanceMT = { __index = methods }
local defaults = {
    Size = UDim2.new(0, 0, 0, 0),
    Position = UDim2.new(0, 0, 0, 0),
    AnchorPoint = Vector2.new(0, 0),
    Visible = true,
    Selectable = false,
    BackgroundTransparency = 0,
    BackgroundColor3 = Color3.new(1, 1, 1),
    BorderSizePixel = 1,
    ClipsDescendants = false,
    ZIndex = 1,
    LayoutOrder = 0,
    Rotation = 0,
    Text = "",
    TextSize = 14,
    TextColor3 = Color3.new(0, 0, 0),
    TextTransparency = 0,
    TextWrapped = false,
    TextTruncate = "None",
    TextXAlignment = "Center",
    TextYAlignment = "Center",
    Font = "Gotham",
    AutomaticSize = "None",
    AutoButtonColor = true,
    CanvasSize = UDim2.new(0, 0, 0, 0),
    ScrollingDirection = "Y",
    ScrollingEnabled = true,
    ScrollBarThickness = 12,
    CornerRadius = UDim.new(0, 0),
    PaddingTop = UDim.new(0, 0),
    PaddingBottom = UDim.new(0, 0),
    PaddingLeft = UDim.new(0, 0),
    PaddingRight = UDim.new(0, 0),
    CellSize = UDim2.fromOffset(100, 100),
    CellPadding = UDim2.fromOffset(0, 0),
    FillDirection = "Vertical",
    FillDirectionMaxCells = 0,
    HorizontalAlignment = "Left",
    VerticalAlignment = "Top",
    SortOrder = "LayoutOrder",
    MinSize = Vector2.new(0, 0),
    MaxSize = Vector2.new(100000, 100000),
    Scale = 1,
    Thickness = 1,
    Transparency = 0.5,
    Color = Color3.new(1, 1, 1),
    Source = "",
    Enabled = true,
    ResetOnSpawn = true,
    IgnoreGuiInset = false,
    DisplayOrder = 0,
    ScreenInsets = "None",
}
Instance = {}
function Instance.new(className)
    local instance = setmetatable({ ClassName = className, Name = className, __attributes = {} }, instanceMT)
    for key, value in pairs(defaults) do instance[key] = value end
    instance.ClassName = className
    instance.Name = className
    if className == "TextButton" or className == "ImageButton" then instance.Selectable = true end
    table.insert(__instances, instance)
    return instance
end
StarterGui = setmetatable({ ClassName = "StarterGui", Name = "StarterGui", __attributes = {} }, { __index = methods })
local Selection = { Set = function() end }
local TweenService = {}
game = {
    GetService = function(_, name)
        if name == "StarterGui" then return StarterGui end
        if name == "Selection" then return Selection end
        return TweenService
    end,
}
local function escapeJson(value)
    value = tostring(value)
    value = value:gsub("\\", "\\\\")
    value = value:gsub('"', '\\"')
    value = value:gsub("\n", "\\n")
    value = value:gsub("\r", "\\r")
    value = value:gsub("\t", "\\t")
    return value
end
local function isInstance(value)
    return type(value) == "table" and value.ClassName ~= nil
end
local function encode(value)
    local valueType = type(value)
    if valueType == "nil" then return "null" end
    if valueType == "boolean" or valueType == "number" then return tostring(value) end
    if valueType == "string" then return '"' .. escapeJson(value) .. '"' end
    if valueType ~= "table" then return '"' .. escapeJson(valueType) .. '"' end
    if value.__type then
        local parts = {}
        for key, entry in pairs(value) do
            if key ~= "__type" and type(entry) ~= "function" and not isInstance(entry) then
                parts[#parts + 1] = '"' .. escapeJson(key) .. '":' .. encode(entry)
            end
        end
        parts[#parts + 1] = '"_type":"' .. escapeJson(value.__type) .. '"'
        return "{" .. table.concat(parts, ",") .. "}"
    end
    if isInstance(value) then
        local parts = { '"_className":"' .. escapeJson(value.ClassName) .. '"' }
        for key, entry in pairs(value) do
            if key ~= "Parent" and key ~= "Source" and key ~= "SelectionImageObject" and key ~= "__attributes" and key ~= "ClassName" and not isInstance(entry) and type(entry) ~= "function" then
                parts[#parts + 1] = '"' .. escapeJson(key) .. '":' .. encode(entry)
            end
        end
        local attributeParts = {}
        for key, entry in pairs(value.__attributes or {}) do
            if type(entry) ~= "function" and not isInstance(entry) then
                attributeParts[#attributeParts + 1] = '"' .. escapeJson(key) .. '":' .. encode(entry)
            end
        end
        parts[#parts + 1] = '"_attributes":{' .. table.concat(attributeParts, ",") .. '}'
        parts[#parts + 1] = '"_hasSelectionImage":' .. (value.SelectionImageObject and "true" or "false")
        local children = {}
        for _, child in ipairs(__instances) do
            if child.Parent == value and child ~= value.SelectionImageObject then
                children[#children + 1] = encode(child)
            end
        end
        parts[#parts + 1] = '"_children":[' .. table.concat(children, ",") .. ']'
        return "{" .. table.concat(parts, ",") .. "}"
    end
    local array = true
    local count = 0
    for key in pairs(value) do
        count = count + 1
        if type(key) ~= "number" then array = false end
    end
    for index = 1, count do if value[index] == nil then array = false; break end end
    if array and count > 0 then
        local entries = {}
        for index = 1, count do entries[index] = encode(value[index]) end
        return "[" .. table.concat(entries, ",") .. "]"
    end
    local parts = {}
    for key, entry in pairs(value) do
        if type(entry) ~= "function" then
            parts[#parts + 1] = '"' .. escapeJson(key) .. '":' .. encode(entry)
        end
    end
    return "{" .. table.concat(parts, ",") .. "}"
end
function __dumpTree() return encode(StarterGui) end
`;

function luaError(state, prefix) {
  const message = lua.lua_tojsstring(state, -1);
  throw new Error(`${prefix}: ${message}`);
}

function instantiate(options) {
  const result = buildUiCode(options);
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  const code = result.code.replace(/index \+= 1/g, "index = index + 1");
  const source = `${PRELUDE}\n${code}`;
  try {
    let status = lauxlib.luaL_loadstring(state, to_luastring(source));
    if (status !== lua.LUA_OK) luaError(state, "Luau load failed");
    status = lua.lua_pcall(state, 0, 0, 0);
    if (status !== lua.LUA_OK) luaError(state, "Luau execution failed");
    status = lauxlib.luaL_loadstring(state, to_luastring("return __dumpTree()"));
    if (status !== lua.LUA_OK) luaError(state, "dump load failed");
    status = lua.lua_pcall(state, 0, 1, 0);
    if (status !== lua.LUA_OK) luaError(state, "dump failed");
    const json = lua.lua_tojsstring(state, -1);
    return JSON.parse(json);
  } finally {
    lua.lua_close(state);
  }
}

function normalize(raw, parent = null) {
  const props = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!key.startsWith("_")) props[key] = value;
  }
  const node = {
    className: raw._className,
    name: raw.Name || raw._className,
    props,
    attrs: raw._attributes || {},
    hasFocus: raw._hasSelectionImage === true,
    hidden: false,
    tabActive: false,
    rect: null,
    scrollHeight: 0,
    parent,
    children: [],
  };
  node.children = (raw._children || []).map((child) => normalize(child, node));
  return node;
}

function prepareScreen(options) {
  const raw = instantiate(options);
  const root = normalize(raw);
  const screen = (root.children || []).find((child) => child.className === "ScreenGui");
  if (!screen) throw new Error("builder did not create a ScreenGui");
  const tabs = findAll(screen, (node) => node.className === "TextButton" && attr(node, "SFTab") && node.parent && node.parent.name === "TabBar");
  return { screen, tabs };
}

function applyTabState(screen, activeTab) {
  if (activeTab) {
    const tabs = findAll(screen, (node) => node.className === "TextButton" && attr(node, "SFTab") && node.parent && node.parent.name === "TabBar");
    for (const tab of tabs) tab.tabActive = attr(tab, "SFTab") === activeTab;
    const onAccent = colorPart(attr(screen, "SFOnAccent"));
    const muted = colorPart(attr(screen, "SFMuted"));
    const accent = colorPart(attr(screen, "SFAccent"));
    for (const tab of tabs) {
      tab.attrs.SFMutedText = { __type: "Color3", R: muted[0] / 255, G: muted[1] / 255, B: muted[2] / 255 };
      tab.attrs.SFAccentColor = { __type: "Color3", R: accent[0] / 255, G: accent[1] / 255, B: accent[2] / 255 };
      if (tab.tabActive) tab.props.TextColor3 = { __type: "Color3", R: onAccent[0] / 255, G: onAccent[1] / 255, B: onAccent[2] / 255 };
    }
    for (const row of findAll(screen, (node) => attr(node, "SFTab") && node.parent && node.parent.name !== "TabBar")) {
      row.hidden = attr(row, "SFTab") !== activeTab;
      for (const button of findAll(row, (node) => node.className === "TextButton" || node.className === "ImageButton")) {
        button.props.Selectable = !row.hidden && attr(button, "SFDisabled") !== true;
      }
    }
  }
}

function layoutScreen(screen, options, state, viewport) {
  const tabs = findAll(screen, (node) => node.className === "TextButton" && attr(node, "SFTab") && node.parent && node.parent.name === "TabBar");
  const root = (screen.children || []).find((child) => child.className === "Frame" && child.name === "Root");
  if (!root) throw new Error("builder did not create Root");
  for (const child of screen.children || []) if (isGui(child) && child.name !== "Root") layoutNode(child, { x: 0, y: 0, w: viewport.width, h: viewport.height });
  layoutNode(root, { x: 0, y: 0, w: viewport.width, h: viewport.height });
  const failures = [];
  const stats = validate(root, screen, viewport, options, failures, { ...state, tabs: tabs.length });
  return { failures, stats, root, tabs };
}

function resolvePrepared(prepared, options, state, viewport) {
  const screen = clone(prepared.screen);
  applyTabState(screen, state.tab);
  return layoutScreen(screen, options, state, viewport);
}

function resolveAndValidate(options, state, viewport) {
  return resolvePrepared(prepareScreen(options), options, state, viewport);
}

const CASES = [
  {
    name: "menu",
    options: {
      kind: "menu",
      title: "Skyfall",
      subtitle: "Choose your next run",
      message: "Season 4 is live. Jump into a run, check the pass, or tune your controls.",
      items: [{ label: "Season 4", detail: "Battle pass", value: "72%", icon: "✦", progress: 72 }],
      actions: ["Play", "Season Pass", "Settings", "Credits"],
    },
  },
  {
    name: "shop",
    options: {
      kind: "shop",
      title: "Armory",
      subtitle: "Season 4",
      tabs: ["Featured", "Weapons", "Cosmetics", "Pets", "Bundles"],
      items: [
        { label: "Nova Blade", detail: "Epic · Limited", value: "2,400", icon: "⚔", rarity: "epic", progress: 72, tab: "Weapons", disabled: true, disabledReason: "Not enough" },
        { label: "Aurora Wings", detail: "Legendary · Equipped", value: "Equipped", icon: "✦", rarity: "legendary", tab: "Cosmetics" },
        { label: "Starter Crate", detail: "Rare · One per day", value: "250", icon: "★", rarity: "rare", progress: 35, tab: "Featured" },
        { label: "Comet Trail", detail: "Uncommon · Animated", value: "800", icon: "◆", rarity: "uncommon", tab: "Cosmetics" },
        { label: "Cloud Fox", detail: "Epic companion", value: "4,800", icon: "✦", rarity: "epic", tab: "Pets" },
        { label: "Starter Bundle", detail: "Three useful upgrades", value: "1,200", icon: "◈", progress: 60, tab: "Bundles" },
      ],
      actions: ["Claim Daily", "Close"],
    },
  },
  {
    name: "inventory",
    options: {
      kind: "inventory",
      title: "Gear",
      tabs: ["All", "Weapons", "Wings"],
      items: [
        { label: "Iron Sword", detail: "Rare · +12 damage", value: "Equipped", icon: "⚔", rarity: "rare", tab: "Weapons" },
        { label: "Cloud Wings", detail: "Epic · +8 speed", value: "Ready", icon: "✦", rarity: "epic", tab: "Wings" },
        { label: "Oak Shield", detail: "Common · Blocks 8", value: "Ready", icon: "◆", rarity: "common", tab: "All" },
        { label: "Health Potion", detail: "Restores 50 health", value: "x3", icon: "✚", rarity: "common", tab: "All", disabled: true, disabledReason: "Locked" },
        { label: "Nova Blade", detail: "Legendary · +24 damage", value: "Equipped", icon: "⚔", rarity: "legendary", tab: "Weapons" },
        { label: "Aurora Wings", detail: "Epic · +12 speed", value: "Ready", icon: "✦", rarity: "epic", tab: "Wings" },
      ],
      actions: ["Equip", "Close"],
    },
  },
  {
    name: "settings",
    options: {
      kind: "settings",
      title: "Options",
      tabs: ["Audio", "Controls"],
      items: [
        { label: "Music", detail: "Background soundtrack", value: "On", control: "toggle", icon: "♫", tab: "Audio" },
        { label: "Sound effects", detail: "Combat and UI feedback", value: "Off", control: "toggle", icon: "♪", tab: "Audio", disabled: true, disabledReason: "Locked" },
        { label: "Sensitivity", detail: "Camera response", value: "65%", control: "slider", icon: "◎", tab: "Controls" },
        { label: "Field of view", detail: "Wider camera", value: "80%", control: "slider", icon: "◌", tab: "Controls", disabled: true, disabledReason: "Locked" },
      ],
      actions: ["Done"],
    },
  },
  {
    name: "leaderboard",
    options: {
      kind: "leaderboard",
      title: "Top pilots",
      tabs: ["Global", "Friends"],
      items: [
        { label: "Nova", detail: "Level 42", value: "12,480", progress: 88, tab: "Global" },
        { label: "Rook", detail: "Level 39", value: "10,920", tab: "Global" },
        { label: "Mika", detail: "Level 37", value: "9,640", tab: "Global" },
        { label: "Echo", detail: "Level 35", value: "8,900", tab: "Friends" },
        { label: "Juno", detail: "Level 31", value: "7,420", tab: "Friends" },
      ],
      actions: ["Invite", "Close"],
      disabledActions: ["Invite"],
    },
  },
  {
    name: "hud",
    options: {
      kind: "hud",
      title: "Nova",
      subtitle: "Level 42",
      items: [
        { label: "Health", value: "82%" },
        { label: "Energy", value: "64%" },
        { label: "Experience", value: "37%" },
      ],
      actions: ["Dash", "Strike", "Heal", "Ultimate"],
    },
  },
  {
    name: "dialog",
    options: {
      kind: "dialog",
      title: "Guide",
      message: "The gate only opens for those who bring the shard. The mountain path is not safe, but I can show you another way.",
      actions: ["Accept quest", "Ask about the bridge", "Leave"],
      disabledActions: ["Leave"],
    },
  },
  {
    name: "panel",
    options: {
      kind: "panel",
      title: "Season 4",
      subtitle: "Battle pass",
      message: "Earn rewards by completing missions. Progress is shared across your squad.",
      items: [
        { label: "Tier 12", detail: "Next: 2,400 XP", value: "72%", progress: 72 },
        { label: "Weekly missions", detail: "3 of 5 complete", value: "60%", progress: 60 },
      ],
      actions: ["View rewards", "Close"],
    },
  },
  {
    name: "empty-shop",
    options: { kind: "shop", title: "Empty shop", items: [], actions: ["Close"] },
  },
  {
    name: "empty-inventory",
    options: { kind: "inventory", title: "Empty gear", items: [], actions: ["Close"] },
  },
];

function runMatrix() {
  const failures = [];
  let screens = 0;
  let states = 0;
  let focusTargets = 0;
  let hoverVariants = 0;
  let disabledVariants = 0;
  let disabledContrastMin = null;
  let disabledContrastSamples = 0;
  for (const testCase of CASES) {
    for (const style of ["clean", "bold"]) {
      for (const theme of ["dark", "light"]) {
        const options = { ...testCase.options, style, theme };
        const prepared = prepareScreen(options);
        const tabLabels = prepared.tabs.map((node) => attr(node, "SFTab"));
        const tabStates = tabLabels.length > 0 ? tabLabels : [null];
        screens += 1;
        for (const viewport of VIEWPORTS) {
          for (const tab of tabStates) {
            const state = { screen: testCase.name, style, theme, tab };
            const { failures: next, stats } = resolvePrepared(prepared, options, state, viewport);
            states += 1;
            focusTargets += stats.focusTargets;
            hoverVariants += stats.hoverVariants;
            disabledVariants += stats.disabledVariants;
            disabledContrastSamples += stats.disabledContrastSamples;
            if (stats.disabledContrastMin !== null) disabledContrastMin = disabledContrastMin === null ? stats.disabledContrastMin : Math.min(disabledContrastMin, stats.disabledContrastMin);
            for (const failure of next) failures.push({ ...failure, stats });
          }
        }
      }
    }
  }
  return { failures, screens, states, viewports: VIEWPORTS.length, focusTargets, hoverVariants, disabledVariants, disabledContrastMin, disabledContrastSamples };
}

/**
 * Deliberately break a solved layout/colour on a clone and confirm the gate sees it.
 * The committed builder is never modified, so the restored state is the shipped state.
 */
function runNegativeControl(kind = "footer-overflow") {
  const testCase = CASES.find((entry) => entry.name === "shop");
  const options = { ...testCase.options, style: "clean", theme: "dark" };
  const prepared = prepareScreen(options);
  const screen = clone(prepared.screen);
  const state = { screen: "negative-control", style: "clean", theme: "dark", tab: "Weapons" };
  applyTabState(screen, state.tab);

  if (kind === "footer-overflow") {
    const footer = findAll(screen, (node) => node.name === "Footer")[0];
    if (!footer) throw new Error("negative control could not find Footer");
    footer.props.Position = { xs: 0, xo: 0, ys: 0, yo: 0 };
  } else if (kind === "disabled-contrast") {
    const disabled = findAll(screen, (node) => attr(node, "SFDisabled") === true)[0];
    if (!disabled) throw new Error("negative control could not find a disabled control");
    disabled.props.TextColor3 = { __type: "Color3", R: 0.38, G: 0.4, B: 0.43 };
  } else {
    throw new Error(`unknown negative control ${kind}`);
  }

  return layoutScreen(screen, options, state, VIEWPORTS[0]);
}

module.exports = { VIEWPORTS, CASES, instantiate, normalize, runMatrix, runNegativeControl, resolveAndValidate, backgroundCandidates, textMetrics };

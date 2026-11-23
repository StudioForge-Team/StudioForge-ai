import { useEffect, useMemo, useRef } from "react";

type Props = {
  /** The current stage sentence from the main process. */
  message: string;
  /** 0 to 100; drives how much of the dot volume has resolved. */
  progress: number;
  engine: "local" | "offline";
};

type Dot = {
  x: number;
  y: number;
  z: number;
  /** 0 at the platform, 1 at the top; the volume fills in this order. */
  order: number;
  /** Varies brightness so the cloud does not read as a uniform mesh. */
  weight: number;
};

type OrbitDot = { angle: number; radius: number; y: number; weight: number };

const TAU = Math.PI * 2;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

type Rgb = [number, number, number];

/** Custom properties are hex colours in every preset; keep a safe fallback for a missing theme. */
function readColor(value: string, fallback: Rgb): Rgb {
  const hex = value.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(hex)) return fallback;
  const full = hex.length === 3 ? hex.split("").map((part) => part + part).join("") : hex;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function blend(from: Rgb, to: Rgb, amount: number): Rgb {
  const mix = clamp(amount, 0, 1);
  return [
    Math.round(from[0] + (to[0] - from[0]) * mix),
    Math.round(from[1] + (to[1] - from[1]) * mix),
    Math.round(from[2] + (to[2] - from[2]) * mix),
  ];
}

/** Deterministic randomness: the cloud looks the same each time the panel opens. */
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Points on a rounded-box shell, standing on the platform. It is deliberately generic: it
 * marks the volume the model will occupy before its actual shape is known, like the scan
 * bed of a 3D printer.
 */
function buildCloud(): Dot[] {
  const random = mulberry(0x9e3779b9);
  const dots: Dot[] = [];
  const count = 210;
  const EX = 0.62;
  for (let i = 0; i < count; i += 1) {
    const u = random() * 2 - 1;
    const phi = random() * TAU;
    const ring = Math.sqrt(1 - u * u);
    const nx = ring * Math.cos(phi);
    const ny = u;
    const nz = ring * Math.sin(phi);
    const sx = Math.sign(nx) * Math.pow(Math.abs(nx), EX);
    const sy = Math.sign(ny) * Math.pow(Math.abs(ny), EX);
    const sz = Math.sign(nz) * Math.pow(Math.abs(nz), EX);
    // Most points sit near the surface so the silhouette is legible.
    const inward = 0.86 + Math.pow(random(), 0.5) * 0.14;
    const y = sy * 1.12 * inward + 1.18;
    dots.push({
      x: sx * 1.02 * inward,
      y,
      z: sz * 1.02 * inward,
      order: clamp((y - 0.06) / 2.2, 0, 1) * 0.82 + random() * 0.18,
      weight: 0.55 + random() * 0.45,
    });
  }
  return dots;
}

/** A slow halo of dots orbiting the build volume, so the scene keeps moving. */
function buildHalo(): OrbitDot[] {
  const random = mulberry(0x85ebca6b);
  const dots: OrbitDot[] = [];
  for (let i = 0; i < 26; i += 1) {
    dots.push({
      angle: random() * TAU,
      radius: 1.35 + random() * 0.72,
      y: 0.35 + random() * 1.9,
      weight: 0.35 + random() * 0.5,
    });
  }
  return dots;
}

/**
 * The waiting room for the 3D generator. It draws the build volume as a field of dots:
 * a dotted platform, a shell that resolves from the bottom up as the design progresses, and
 * a scan band that keeps passing through the cloud. No WebGL is needed, so it also runs on
 * weak integrated graphics.
 */
export function GeneratorAwait({ message, progress, engine }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const live = useRef({ progress, message });
  const cloud = useMemo(buildCloud, []);
  const halo = useMemo(buildHalo, []);
  const percent = Math.round(clamp(progress, 0, 100));

  // The canvas loop reads this instead of restarting whenever a progress event arrives.
  useEffect(() => {
    live.current = { progress, message };
  }, [progress, message]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let disposed = false;
    let drawnAt = 0;
    let elapsed = reduced ? 3.4 : 0;
    let width = 0;
    let height = 0;
    let focused = document.hasFocus();
    let paletteKey = "";
    let palette: { ink: Rgb; bright: Rgb; floor: Rgb } = {
      ink: [128, 166, 255],
      bright: [206, 224, 255],
      floor: [62, 82, 116],
    };

    const readThemePalette = () => {
      const root = document.documentElement;
      const key = `${root.dataset.themeId ?? ""}|${root.dataset.theme ?? ""}`;
      if (key === paletteKey) return palette;
      paletteKey = key;
      const styles = getComputedStyle(root);
      const accent = readColor(styles.getPropertyValue("--accent"), [128, 166, 255]);
      const text = readColor(styles.getPropertyValue("--text"), [206, 224, 255]);
      const background = readColor(styles.getPropertyValue("--bg"), [9, 12, 17]);
      const muted = readColor(styles.getPropertyValue("--muted"), [62, 82, 116]);
      palette = {
        ink: accent,
        bright: blend(accent, text, 0.55),
        floor: blend(muted, background, 0.35),
      };
      return palette;
    };

    const resize = () => {
      const ratio = Math.min(1.5, window.devicePixelRatio || 1);
      const nextWidth = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const nextHeight = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      }
      width = canvas.clientWidth;
      height = canvas.clientHeight;
    };

    const schedule = () => {
      if (!disposed && focused && !frame) frame = requestAnimationFrame(draw);
    };

    const draw = (now: number) => {
      frame = 0;
      if (disposed || !focused) return;
      resize();
      if (now - drawnAt < 33) {
        schedule();
        return;
      }
      const delta = drawnAt ? Math.min(80, now - drawnAt) : 16;
      drawnAt = now;
      if (!reduced) elapsed += delta / 1000;

      const t = elapsed;
      const light = document.documentElement.dataset.theme === "light";
      const { ink, bright, floor } = readThemePalette();

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const ratio = canvas.width / Math.max(1, width);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      const cx = width / 2;
      const cy = height * 0.56;
      const scale = Math.min(width, height) * 0.36;
      const pitch = 0.29;
      const yaw = reduced ? 0.5 : Math.sin(t * 0.24) * 0.32 + t * 0.1;
      const twistCos = Math.cos(yaw);
      const twistSin = Math.sin(yaw);
      const pitchCos = Math.cos(pitch);
      const pitchSin = Math.sin(pitch);
      const camera = 7.2;
      const focal = 5.4;

      const project = (x: number, y: number, z: number) => {
        const rx = x * twistCos + z * twistSin;
        const rz = -x * twistSin + z * twistCos;
        const ry = y - 1.1;
        const py = ry * pitchCos - rz * pitchSin;
        const pz = ry * pitchSin + rz * pitchCos + camera;
        const depth = focal / pz;
        return { x: cx + rx * scale * depth, y: cy - py * scale * depth, depth };
      };

      // A soft pool of light where the model will stand.
      const glow = ctx.createRadialGradient(cx, cy + scale * 0.2, 0, cx, cy + scale * 0.2, scale * 1.35);
      glow.addColorStop(0, `rgba(${ink[0]}, ${ink[1]}, ${ink[2]}, ${light ? 0.1 : 0.16})`);
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Platform: concentric dotted rings, denser toward the centre.
      ctx.lineWidth = 1;
      for (let ring = 1; ring <= 4; ring += 1) {
        const radius = ring * 0.46;
        ctx.beginPath();
        for (let step = 0; step < 56; step += 1) {
          const angle = (step / 56) * TAU;
          const point = project(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
          if (step === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        }
        ctx.strokeStyle = `rgba(${floor[0]}, ${floor[1]}, ${floor[2]}, ${0.55 - ring * 0.09})`;
        ctx.setLineDash(ring === 1 ? [2, 5] : [1, 9]);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const reveal = clamp(0.16 + (live.current.progress / 100) * 1.1, 0, 1);
      const scan = (t * 0.19) % 1;
      const scanY = -0.15 + scan * 2.65;
      const scanBand = 0.24;

      type Rendered = { x: number; y: number; depth: number; size: number; alpha: number; color: number[] };
      const rendered: Rendered[] = [];

      for (const dot of cloud) {
        const point = project(dot.x, dot.y, dot.z);
        const resolved = clamp((reveal - dot.order) * 4.4, 0, 1);
        const scanned = clamp(1 - Math.abs(dot.y - scanY) / scanBand, 0, 1);
        const ghost = 0.2 + scanned * 0.35;
        const alpha = clamp(ghost + resolved * (0.42 + dot.weight * 0.4) + scanned * 0.3, 0, 1);
        const size = (0.85 + dot.weight * 0.55 + scanned * 0.9 + resolved * 0.25) * clamp(point.depth * 1.6, 0.55, 1.35);
        rendered.push({
          x: point.x,
          y: point.y,
          depth: point.depth,
          size,
          alpha,
          color: scanned > 0.45 || resolved > 0.65 ? bright : ink,
        });
      }

      for (const dot of halo) {
        const angle = dot.angle + t * 0.055;
        const point = project(Math.cos(angle) * dot.radius, dot.y, Math.sin(angle) * dot.radius);
        rendered.push({
          x: point.x,
          y: point.y,
          depth: point.depth,
          size: 0.8 + dot.weight,
          alpha: 0.18 + dot.weight * 0.24,
          color: ink,
        });
      }

      rendered.sort((a, b) => a.y - b.y);
      for (const item of rendered) {
        ctx.beginPath();
        ctx.arc(item.x, item.y, item.size, 0, TAU);
        ctx.fillStyle = `rgba(${item.color[0]}, ${item.color[1]}, ${item.color[2]}, ${clamp(item.alpha, 0, 1).toFixed(3)})`;
        ctx.fill();
      }

      // A faint frame around the volume, so "where it will go" is unmistakable.
      const frameCorners: Array<[number, number, number]> = [
        [-1.02, 0.06, -1.02], [1.02, 0.06, -1.02], [1.02, 0.06, 1.02], [-1.02, 0.06, 1.02],
        [-1.02, 2.3, -1.02], [1.02, 2.3, -1.02], [1.02, 2.3, 1.02], [-1.02, 2.3, 1.02],
      ];
      const edges: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
      ctx.strokeStyle = `rgba(${ink[0]}, ${ink[1]}, ${ink[2]}, ${light ? 0.14 : 0.16})`;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 7]);
      for (const [from, to] of edges) {
        const a = project(...frameCorners[from]);
        const b = project(...frameCorners[to]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // The travelling scan band.
      const band = project(0, scanY, 0);
      ctx.beginPath();
      ctx.ellipse(band.x, band.y, scale * 0.92 * band.depth, scale * 0.24 * band.depth, 0, 0, TAU);
      ctx.strokeStyle = `rgba(${bright[0]}, ${bright[1]}, ${bright[2]}, 0.3)`;
      ctx.lineWidth = 1;
      ctx.stroke();

      if (!reduced) schedule();
    };

    resize();
    schedule();

    // This is decorative motion. Once the window is in the background it does not need to
    // compete with the local build, the compositor, or another app for CPU/GPU time.
    const pause = () => {
      if (!focused) return;
      focused = false;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const resume = () => {
      if (focused || document.hidden) return;
      focused = true;
      drawnAt = 0;
      schedule();
    };
    const onVisibility = () => {
      if (document.hidden) pause();
      else if (document.hasFocus()) resume();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", resume);
    window.addEventListener("blur", pause);

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", resume);
      window.removeEventListener("blur", pause);
    };
  }, [cloud, halo]);

  return (
    <div className="mesh-viewport generator-await">
      <canvas
        ref={canvasRef}
        className="generator-await-canvas"
        role="img"
        aria-label={`${message} ${percent}% complete`}
      />
      <div className="mesh-viewport-top">
        <span className="mesh-chip live">Designing</span>
        <span className="mesh-chip quiet">{engine === "local" ? "Roblox sculptor" : "Free AI text-to-3D"}</span>
      </div>
      <div className="generator-await-copy">
        <span className="generator-await-eyebrow">Dots mark the volume your model will fill</span>
        <span className="generator-await-message" role="status" aria-live="polite">{message}</span>
      </div>
      <div className="generator-await-foot">
        <span className="generator-await-track" aria-hidden="true">
          <span style={{ width: `${clamp(percent, 3, 97)}%` }} />
        </span>
        <span className="generator-await-pct">{percent}%</span>
      </div>
    </div>
  );
}

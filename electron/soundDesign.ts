/**
 * Offline sound design.
 *
 * This is a real synthesizer and effects chain, not a lookup table of beeps. It renders layered
 * transients, pitched bodies, filtered noise, metallic partials and a stereo reverb into a
 * game-ready 48 kHz / 16-bit stereo WAV. Everything is deterministic for the same prompt and seed,
 * and nothing is uploaded or sent to a service.
 */

export const SOUND_KINDS = [
  "auto",
  "ui-click",
  "ui-hover",
  "ui-confirm",
  "ui-error",
  "ui-reward",
  "notification",
  "sword-swing",
  "sword-hit",
  "punch",
  "impact",
  "explosion",
  "gunshot",
  "laser",
  "magic",
  "whoosh",
  "coin",
  "powerup",
  "footstep",
  "jump",
  "land",
  "wind",
  "rain",
  "fire",
  "water",
  "cave",
  "ambience",
  "engine",
  "engine-start",
  "skid",
  "horn",
  "growl",
  "roar",
  "music-loop",
] as const;

export type SoundKind = (typeof SOUND_KINDS)[number];
export type ConcreteSoundKind = Exclude<SoundKind, "auto">;

export const SOUND_STYLES = ["clean", "punchy", "cinematic", "retro", "organic", "sci-fi"] as const;
export type SoundStyle = (typeof SOUND_STYLES)[number];

export type SoundOptions = {
  prompt: string;
  kind?: string;
  style?: string;
  duration?: number;
  loop?: boolean;
  seed?: number;
};

export type SoundDesign = {
  wav: Buffer;
  sampleRate: number;
  channels: 2;
  duration: number;
  kind: ConcreteSoundKind;
  style: SoundStyle;
  loop: boolean;
  seed: number;
  layers: string[];
  peakDb: number;
  rmsDb: number;
};

const SAMPLE_RATE = 48_000;
const TAU = Math.PI * 2;

const DEFAULT_DURATION: Record<ConcreteSoundKind, number> = {
  "ui-click": 0.28,
  "ui-hover": 0.14,
  "ui-confirm": 0.55,
  "ui-error": 0.48,
  "ui-reward": 0.95,
  notification: 0.62,
  "sword-swing": 0.48,
  "sword-hit": 0.62,
  punch: 0.36,
  impact: 0.5,
  explosion: 2.1,
  gunshot: 0.72,
  laser: 0.48,
  magic: 1.2,
  whoosh: 0.55,
  coin: 0.5,
  powerup: 1.1,
  footstep: 0.26,
  jump: 0.42,
  land: 0.38,
  wind: 8,
  rain: 8,
  fire: 8,
  water: 8,
  cave: 10,
  ambience: 8,
  engine: 8,
  "engine-start": 2.4,
  skid: 1.3,
  horn: 0.8,
  growl: 1.2,
  roar: 2.0,
  "music-loop": 8,
};

const LIMITS: Record<"ui" | "impact" | "ambience" | "music" | "creature" | "loop", [number, number]> = {
  ui: [0.08, 1.5],
  impact: [0.15, 3.5],
  ambience: [2, 12],
  music: [4, 12],
  creature: [0.45, 4],
  loop: [0.5, 4],
};

const LOOPING = new Set<ConcreteSoundKind>(["wind", "rain", "fire", "water", "cave", "ambience", "engine", "music-loop"]);

const KIND_LABEL: Record<ConcreteSoundKind, string> = {
  "ui-click": "UI click",
  "ui-hover": "UI hover",
  "ui-confirm": "UI confirmation",
  "ui-error": "UI error",
  "ui-reward": "reward chime",
  notification: "notification",
  "sword-swing": "sword swing",
  "sword-hit": "sword impact",
  punch: "punch",
  impact: "impact",
  explosion: "explosion",
  gunshot: "gunshot",
  laser: "laser",
  magic: "magic cast",
  whoosh: "whoosh",
  coin: "coin pickup",
  powerup: "power-up",
  footstep: "footstep",
  jump: "jump",
  land: "landing",
  wind: "wind ambience",
  rain: "rain ambience",
  fire: "fire ambience",
  water: "water ambience",
  cave: "cave ambience",
  ambience: "atmospheric ambience",
  engine: "engine loop",
  "engine-start": "engine start",
  skid: "tire skid",
  horn: "horn",
  growl: "creature growl",
  roar: "creature roar",
  "music-loop": "instrumental music loop",
};

export function soundKindLabel(kind: ConcreteSoundKind): string {
  return KIND_LABEL[kind];
}

export function hashSeed(text: string): number {
  let hash = 2_166_136_261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

/** The closest real recipe for a prompt. Explicit tool arguments still win. */
export function inferSoundKind(prompt: string): ConcreteSoundKind {
  const text = prompt.toLowerCase();
  const rules: Array<[RegExp, ConcreteSoundKind]> = [
    // Laser comes before the generic blast rule: "laser blast" is a laser, not an explosion.
    [/\b(laser|plasma|blaster|ray ?gun|zap)\b/, "laser"],
    [/\b(explosion|explode|boom|blast|grenade|detonat\w*)\b/, "explosion"],
    [/\b(gunshot|gun ?shot|gunfire|rifle|pistol|shotgun|firearm|shoot|fire a gun)\b/, "gunshot"],
    [/\b(sword|katana|blade|parry|clang|slash)\b.*\b(hit|impact|clang|parry)\b|\b(hit|impact|clang|parry)\b.*\b(sword|katana|blade)\b/, "sword-hit"],
    [/\b(sword|katana|blade|slash|sword swing)\b/, "sword-swing"],
    [/\b(magic|spell|enchant|portal|cast|arcane|wand)\b/, "magic"],
    [/\b(punch|smash|thud|strike|hit|impact)\b/, "punch"],
    [/\b(whoosh|swoosh|dash|air ?swing|whip)\b/, "whoosh"],
    [/\b(coin|collect|pickup|gem|treasure)\b/, "coin"],
    [/\b(power ?up|upgrade|buff|level ?up)\b/, "powerup"],
    [/\b(footstep|foot step|walking|walk|step)\b/, "footstep"],
    [/\b(jump|leap)\b/, "jump"],
    [/\b(landing|land)\b/, "land"],
    [/\b(rain|storm)\b/, "rain"],
    [/\b(fire|campfire|flame|torch)\b/, "fire"],
    [/\b(wind|breeze|gust)\b/, "wind"],
    [/\b(water|ocean|river|waves|splash)\b/, "water"],
    [/\b(cave|cavern|underground|drone)\b/, "cave"],
    [/\b(engine start|start.*engine|ignition)\b/, "engine-start"],
    [/\b(engine|motor)\b/, "engine"],
    [/\b(skid|tire|drift)\b/, "skid"],
    [/\b(horn|siren)\b/, "horn"],
    [/\b(roar|dragon)\b/, "roar"],
    [/\b(growl|monster|creature|beast)\b/, "growl"],
    [/\b(music|soundtrack|melody|song|theme)\b/, "music-loop"],
    [/\b(error|fail|denied|wrong|invalid)\b/, "ui-error"],
    [/\b(success|confirm|complete|accept|correct)\b/, "ui-confirm"],
    [/\b(reward|achiev\w*|unlock|victory|win)\b/, "ui-reward"],
    [/\b(notification|notify|message|ping|alert)\b/, "notification"],
    [/\b(hover|rollover)\b/, "ui-hover"],
    [/\b(ui|interface|click|tap|press|button|menu|toggle)\b/, "ui-click"],
    [/\b(ambien\w*|atmos\w*|background)\b/, "ambience"],
  ];
  return rules.find(([pattern]) => pattern.test(text))?.[1] ?? "impact";
}

export function normalizeSoundKind(value: unknown, prompt: string): ConcreteSoundKind {
  if (typeof value === "string" && value !== "auto" && (SOUND_KINDS as readonly string[]).includes(value)) {
    return value as ConcreteSoundKind;
  }
  return inferSoundKind(prompt);
}

export function inferSoundStyle(prompt: string): SoundStyle {
  const text = prompt.toLowerCase();
  const rules: Array<[RegExp, SoundStyle]> = [
    [/\b(retro|8.?bit|chiptune|pixel|arcade)\b/, "retro"],
    [/\b(cinematic|epic|trailer|movie|dramatic|orchestral)\b/, "cinematic"],
    [/\b(sci.?fi|futuristic|robot|cyber|space|electronic|synth)\b/, "sci-fi"],
    [/\b(organic|natural|acoustic|wooden|earthy|realistic)\b/, "organic"],
    [/\b(punchy|snappy|tight|aggressive|impactful)\b/, "punchy"],
  ];
  return rules.find(([pattern]) => pattern.test(text))?.[1] ?? "clean";
}

export function normalizeSoundStyle(value: unknown, prompt: string): SoundStyle {
  if (typeof value === "string" && (SOUND_STYLES as readonly string[]).includes(value)) {
    return value as SoundStyle;
  }
  return inferSoundStyle(prompt);
}

function durationBand(kind: ConcreteSoundKind): keyof typeof LIMITS {
  if (kind.startsWith("ui-") || kind === "notification") return "ui";
  if (kind === "wind" || kind === "rain" || kind === "fire" || kind === "water" || kind === "cave" || kind === "ambience") return "ambience";
  if (kind === "music-loop") return "music";
  if (kind === "growl" || kind === "roar") return "creature";
  if (kind === "engine" || kind === "engine-start" || kind === "skid" || kind === "horn") return "loop";
  return "impact";
}

export function normalizeSoundDuration(kind: ConcreteSoundKind, value: unknown): number {
  const band = LIMITS[durationBand(kind)];
  const requested = typeof value === "number" ? value : Number(value);
  const raw = Number.isFinite(requested) && requested > 0 ? requested : DEFAULT_DURATION[kind];
  return Math.round(Math.min(band[1], Math.max(band[0], raw)) * 100) / 100;
}

class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = (seed >>> 0) || 0x9e3779b9;
  }

  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x1_0000_0000;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  sign(): number {
    return this.next() < 0.5 ? -1 : 1;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function panGains(pan: number): [number, number] {
  const p = clamp(pan, -1, 1);
  const angle = ((p + 1) * Math.PI) / 4;
  return [Math.cos(angle) * Math.SQRT2, Math.sin(angle) * Math.SQRT2];
}

function envelope(t: number, dur: number, attack: number, decay: number): number {
  const rise = attack > 0 ? Math.min(1, t / attack) : 1;
  const fall = decay > 0 ? Math.exp(-Math.max(0, t - attack) / decay) : 1;
  const tail = Math.min(1, Math.max(0, (dur - t) / Math.min(0.025, dur * 0.2)));
  return rise * fall * tail;
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

function oscillator(wave: "sine" | "triangle" | "saw" | "square" | "soft", phase: number, dt: number): number {
  switch (wave) {
    case "triangle":
      return 1 - 4 * Math.abs(phase - 0.5);
    case "saw":
      return 2 * phase - 1 - polyBlep(phase, dt);
    case "square": {
      let value = phase < 0.5 ? 1 : -1;
      value += polyBlep(phase, dt);
      value -= polyBlep((phase + 0.5) % 1, dt);
      return clamp(value, -1.4, 1.4);
    }
    case "soft":
      return Math.tanh(2.4 * Math.sin(TAU * phase));
    default:
      return Math.sin(TAU * phase);
  }
}

/** A transparent state-variable filter used for noise sweeps and body shaping. */
class Svf {
  private low = 0;
  private band = 0;

  constructor(private readonly sr: number) {}

  process(input: number, cutoff: number, q = 0.9): { low: number; high: number; band: number } {
    const f = Math.tan((Math.PI * clamp(cutoff, 20, this.sr * 0.45)) / this.sr);
    const k = 1 / Math.max(0.35, q);
    const a1 = 1 / (1 + f * (f + k));
    const a2 = f * a1;
    const a3 = f * a2;
    const v3 = input - this.low;
    const v1 = a1 * this.band + a2 * v3;
    const v2 = this.low + a2 * this.band + a3 * v3;
    this.band = 2 * v1 - this.band;
    this.low = 2 * v2 - this.low;
    return { low: v2, band: v1, high: input - k * v1 - v2 };
  }
}

type NoiseColor = "white" | "pink" | "brown";

class ColoredNoise {
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private b3 = 0;
  private b4 = 0;
  private b5 = 0;
  private b6 = 0;
  private brown = 0;

  constructor(private readonly rng: Rng) {}

  next(color: NoiseColor): number {
    const white = this.rng.next() * 2 - 1;
    if (color === "white") return white;
    if (color === "brown") {
      this.brown = (this.brown + 0.018 * white) / 1.018;
      return clamp(this.brown * 4.2, -1, 1);
    }
    // Paul Kellet's economical pink-noise filter.
    this.b0 = 0.99886 * this.b0 + white * 0.0555179;
    this.b1 = 0.99332 * this.b1 + white * 0.0750759;
    this.b2 = 0.969 * this.b2 + white * 0.153852;
    this.b3 = 0.8665 * this.b3 + white * 0.3104856;
    this.b4 = 0.55 * this.b4 + white * 0.5329522;
    this.b5 = -0.7616 * this.b5 - white * 0.016898;
    const pink = this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + white * 0.5362;
    this.b6 = white * 0.115926;
    return clamp(pink * 0.16, -1, 1);
  }
}

type ToneOptions = {
  at?: number;
  dur: number;
  from: number;
  to?: number;
  wave?: "sine" | "triangle" | "saw" | "square" | "soft";
  gain?: number;
  pan?: number;
  panTo?: number;
  attack?: number;
  decay?: number;
  phase?: number;
  vibrato?: number;
  vibratoRate?: number;
  fm?: { ratio: number; index: number; decay: number };
};

type NoiseOptions = {
  at?: number;
  dur: number;
  gain?: number;
  pan?: number;
  panTo?: number;
  color?: NoiseColor;
  filter?: "lowpass" | "highpass" | "bandpass";
  cutoff?: number;
  cutoffTo?: number;
  q?: number;
  attack?: number;
  decay?: number;
  width?: number;
  lfoRate?: number;
  lfoDepth?: number;
};

class StereoMix {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly rng: Rng;

  constructor(
    readonly frames: number,
    readonly sampleRate: number,
    seed: number,
  ) {
    this.left = new Float32Array(frames);
    this.right = new Float32Array(frames);
    this.rng = new Rng(seed);
  }

  tone(options: ToneOptions): void {
    const at = Math.max(0, Math.round((options.at ?? 0) * this.sampleRate));
    const count = Math.max(1, Math.round(options.dur * this.sampleRate));
    const gain = options.gain ?? 0.3;
    const attack = options.attack ?? 0.003;
    const decay = options.decay ?? options.dur * 0.35;
    const from = Math.max(12, options.from);
    const to = Math.max(12, options.to ?? from);
    const pan = options.pan ?? 0;
    const panTo = options.panTo ?? pan;
    let phase = options.phase ?? 0;
    let modPhase = 0;
    for (let i = 0; i < count; i++) {
      const index = at + i;
      if (index >= this.frames) break;
      const t = i / this.sampleRate;
      const progress = count <= 1 ? 0 : i / (count - 1);
      let freq = from * Math.pow(to / from, progress);
      if (options.vibrato && options.vibratoRate) {
        freq *= 1 + options.vibrato * Math.sin(TAU * options.vibratoRate * t);
      }
      const dt = Math.min(0.45, freq / this.sampleRate);
      phase += dt;
      if (phase >= 1) phase -= 1;
      let modulation = 0;
      if (options.fm) {
        modPhase += (freq * options.fm.ratio) / this.sampleRate;
        if (modPhase >= 1) modPhase -= 1;
        modulation = Math.sin(TAU * modPhase) * options.fm.index * Math.exp(-t * options.fm.decay);
      }
      const sample = oscillator(options.wave ?? "sine", (phase + modulation + 10) % 1, dt);
      const env = envelope(t, options.dur, attack, decay);
      const [lg, rg] = panGains(pan + (panTo - pan) * progress);
      this.left[index] += sample * gain * env * lg;
      this.right[index] += sample * gain * env * rg;
    }
  }

  noise(options: NoiseOptions): void {
    const at = Math.max(0, Math.round((options.at ?? 0) * this.sampleRate));
    const count = Math.max(1, Math.round(options.dur * this.sampleRate));
    const gain = options.gain ?? 0.2;
    const attack = options.attack ?? 0.002;
    const decay = options.decay ?? options.dur * 0.25;
    const pan = options.pan ?? 0;
    const panTo = options.panTo ?? pan;
    const width = clamp(options.width ?? 0.25, 0, 1);
    const color = options.color ?? "white";
    const filter = options.filter ?? "lowpass";
    const cutoff = options.cutoff ?? 8_000;
    const cutoffTo = options.cutoffTo ?? cutoff;
    const q = options.q ?? 0.9;
    const noiseL = new ColoredNoise(this.rng);
    const noiseR = new ColoredNoise(this.rng);
    const filterL = new Svf(this.sampleRate);
    const filterR = new Svf(this.sampleRate);
    for (let i = 0; i < count; i++) {
      const index = at + i;
      if (index >= this.frames) break;
      const t = i / this.sampleRate;
      const progress = count <= 1 ? 0 : i / (count - 1);
      const fc = cutoff * Math.pow(cutoffTo / cutoff, progress);
      let rawL = noiseL.next(color);
      let rawR = noiseR.next(color);
      const mono = (rawL + rawR) * 0.5;
      rawL = mono * (1 - width) + rawL * width;
      rawR = mono * (1 - width) + rawR * width;
      const shapedL = filterL.process(rawL, fc, q);
      const shapedR = filterR.process(rawR, fc, q);
      const valueL = filter === "highpass" ? shapedL.high : filter === "bandpass" ? shapedL.band * 1.6 : shapedL.low;
      const valueR = filter === "highpass" ? shapedR.high : filter === "bandpass" ? shapedR.band * 1.6 : shapedR.low;
      let env = envelope(t, options.dur, attack, decay);
      if (options.lfoRate && options.lfoDepth) {
        env *= 1 - options.lfoDepth + options.lfoDepth * (0.5 + 0.5 * Math.sin(TAU * options.lfoRate * t));
      }
      const [lg, rg] = panGains(pan + (panTo - pan) * progress);
      this.left[index] += valueL * gain * env * lg;
      this.right[index] += valueR * gain * env * rg;
    }
  }

  click(at: number, gain = 0.5, pan = 0): void {
    this.noise({ at, dur: 0.012, gain, pan, color: "white", filter: "highpass", cutoff: 3_200, cutoffTo: 7_000, attack: 0.0004, decay: 0.0035, width: 0.15 });
    this.tone({ at, dur: 0.018, from: 2_700, to: 1_400, wave: "sine", gain: gain * 0.35, pan, attack: 0.0003, decay: 0.004 });
  }

  thump(at: number, gain = 0.55, from = 110, to = 42, dur = 0.3, pan = 0): void {
    this.tone({ at, dur, from, to, wave: "sine", gain, pan, attack: 0.002, decay: dur * 0.32 });
  }

  metal(at: number, base: number, gain = 0.25, dur = 0.4, pan = 0): void {
    const ratios = [1, 2.76, 5.4, 8.93, 13.34];
    for (let i = 0; i < ratios.length; i++) {
      const freq = base * ratios[i];
      if (freq > 18_000) continue;
      this.tone({
        at: at + i * 0.001,
        dur: dur * (1 - i * 0.12),
        from: freq,
        to: freq * 0.985,
        wave: "sine",
        gain: gain * (0.78 - i * 0.12),
        pan: pan + (i % 2 === 0 ? -0.12 : 0.12),
        attack: 0.001,
        decay: dur * (0.42 - i * 0.055),
      });
    }
  }

  bell(at: number, base: number, gain = 0.25, dur = 0.6, pan = 0): void {
    const ratios = [1, 2.01, 3.93, 5.4, 8.1];
    for (let i = 0; i < ratios.length; i++) {
      this.tone({
        at,
        dur: dur * (1 - i * 0.09),
        from: base * ratios[i],
        to: base * ratios[i] * 0.999,
        wave: "sine",
        gain: gain * (0.7 - i * 0.12),
        pan: pan + (i % 2 === 0 ? -0.08 : 0.08),
        attack: 0.0015,
        decay: dur * (0.5 - i * 0.06),
      });
    }
  }
}

function addReverb(mix: StereoMix, amount: number, decay = 0.78, damping = 0.32): void {
  if (amount <= 0) return;
  const { left, right } = mix;
  const n = mix.frames;
  const sr = mix.sampleRate;
  const scale = sr / 44_100;
  const combs = [1_116, 1_188, 1_277, 1_356, 1_422, 1_491].map((value) => Math.max(8, Math.round(value * scale)));
  const stereoSpread = [0, 17, 31, 47, 59, 71];
  const allpass = [556, 441, 341].map((value) => Math.max(4, Math.round(value * scale)));
  const buffersL = combs.map((length) => new Float32Array(length));
  const buffersR = combs.map((length) => new Float32Array(length));
  const indicesL = new Array(combs.length).fill(0);
  const indicesR = new Array(combs.length).fill(0);
  const damperL = new Array(combs.length).fill(0);
  const damperR = new Array(combs.length).fill(0);
  const apBuffersL = allpass.map((length) => new Float32Array(length));
  const apBuffersR = allpass.map((length) => new Float32Array(length));
  const apIndicesL = new Array(allpass.length).fill(0);
  const apIndicesR = new Array(allpass.length).fill(0);
  const feedback = clamp(decay, 0.55, 0.9);
  const wetL = new Float32Array(n);
  const wetR = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const input = (left[i] + right[i]) * 0.25;
    let outL = 0;
    let outR = 0;
    for (let c = 0; c < combs.length; c++) {
      const iL = indicesL[c];
      const iR = indicesR[c];
      const sampleL = buffersL[c][iL];
      const sampleR = buffersR[c][iR];
      damperL[c] = sampleL * (1 - damping) + damperL[c] * damping;
      damperR[c] = sampleR * (1 - damping) + damperR[c] * damping;
      buffersL[c][iL] = input + damperL[c] * feedback;
      buffersR[c][iR] = input + damperR[c] * feedback;
      indicesL[c] = (iL + 1) % buffersL[c].length;
      indicesR[c] = (iR + 1) % buffersR[c].length;
      outL += sampleL * (1 - stereoSpread[c] / 190);
      outR += sampleR * (1 - stereoSpread[c] / 190);
    }
    outL /= combs.length;
    outR /= combs.length;
    for (let a = 0; a < allpass.length; a++) {
      const iL = apIndicesL[a];
      const iR = apIndicesR[a];
      const delayedL = apBuffersL[a][iL];
      const delayedR = apBuffersR[a][iR];
      apBuffersL[a][iL] = outL + delayedL * 0.5;
      apBuffersR[a][iR] = outR + delayedR * 0.5;
      outL = delayedL - outL * 0.5;
      outR = delayedR - outR * 0.5;
      apIndicesL[a] = (iL + 1) % apBuffersL[a].length;
      apIndicesR[a] = (iR + 1) % apBuffersR[a].length;
    }
    wetL[i] = outL;
    wetR[i] = outR;
  }

  const wet = clamp(amount, 0, 0.5);
  for (let i = 0; i < n; i++) {
    left[i] += wetL[i] * wet;
    right[i] += wetR[i] * wet;
  }
}

function removeDc(values: Float32Array): void {
  let previousInput = 0;
  let previousOutput = 0;
  for (let i = 0; i < values.length; i++) {
    const input = values[i];
    const output = input - previousInput + 0.995 * previousOutput;
    previousInput = input;
    previousOutput = output;
    values[i] = output;
  }
}

function seamLoop(left: Float32Array, right: Float32Array, actualFrames: number, fadeFrames: number): void {
  const overlap = Math.min(fadeFrames, Math.max(1, left.length - actualFrames));
  for (let i = 0; i < overlap; i++) {
    const mix = i / overlap;
    const tailL = left[actualFrames + i] ?? left[actualFrames - 1] ?? 0;
    const tailR = right[actualFrames + i] ?? right[actualFrames - 1] ?? 0;
    left[i] = left[i] * mix + tailL * (1 - mix);
    right[i] = right[i] * mix + tailR * (1 - mix);
  }
}

function finalize(
  mix: StereoMix,
  actualFrames: number,
  loop: boolean,
  style: SoundStyle,
): { left: Float32Array; right: Float32Array; peakDb: number; rmsDb: number } {
  const left = mix.left;
  const right = mix.right;
  if (loop) seamLoop(left, right, actualFrames, Math.round(mix.sampleRate * 0.14));
  else {
    const fadeIn = Math.max(1, Math.round(mix.sampleRate * 0.003));
    const fadeOut = Math.max(1, Math.round(mix.sampleRate * 0.012));
    for (let i = 0; i < fadeIn; i++) {
      const gain = i / fadeIn;
      left[i] *= gain;
      right[i] *= gain;
    }
    for (let i = 0; i < fadeOut; i++) {
      const index = actualFrames - 1 - i;
      if (index < 0) break;
      const gain = i / fadeOut;
      left[index] *= gain;
      right[index] *= gain;
    }
  }

  const outL = left.subarray(0, actualFrames);
  const outR = right.subarray(0, actualFrames);
  removeDc(outL);
  removeDc(outR);

  let peak = 0;
  for (let i = 0; i < actualFrames; i++) peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
  if (!Number.isFinite(peak) || peak < 1e-7) throw new Error("The sound recipe produced silence.");

  const target = 0.891; // -1 dBFS
  const drive = style === "punchy" ? 1.2 : style === "cinematic" ? 1.06 : 1.02;
  for (let i = 0; i < actualFrames; i++) {
    outL[i] = Math.tanh((outL[i] / peak) * target * drive);
    outR[i] = Math.tanh((outR[i] / peak) * target * drive);
  }

  peak = 0;
  let sum = 0;
  for (let i = 0; i < actualFrames; i++) {
    peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
    sum += outL[i] * outL[i] + outR[i] * outR[i];
  }
  const normal = 0.891 / Math.max(1e-7, peak);
  for (let i = 0; i < actualFrames; i++) {
    outL[i] = clamp(outL[i] * normal, -1, 1);
    outR[i] = clamp(outR[i] * normal, -1, 1);
  }
  const db = (value: number) => 20 * Math.log10(Math.max(1e-9, value));
  return {
    left: outL,
    right: outR,
    peakDb: db(0.891),
    rmsDb: db(Math.sqrt(sum / Math.max(1, actualFrames * 2)) * normal),
  };
}

export function encodeWavStereo16(left: Float32Array, right: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
  if (left.length !== right.length) throw new Error("Stereo channels must have the same length.");
  const frames = left.length;
  const dataBytes = frames * 4;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    const l = clamp(left[i], -1, 1);
    const r = clamp(right[i], -1, 1);
    wav.writeInt16LE(Math.round(l * (l < 0 ? 32768 : 32767)), offset);
    wav.writeInt16LE(Math.round(r * (r < 0 ? 32768 : 32767)), offset + 2);
    offset += 4;
  }
  return wav;
}

function renderUiClick(mix: StereoMix, kind: ConcreteSoundKind, style: SoundStyle): string[] {
  const heavy = style === "cinematic" || style === "punchy";
  const base = (heavy ? 1_050 : 1_320) * (style === "retro" ? 0.82 : 1);
  mix.click(0, 0.42);
  mix.tone({ dur: 0.11, from: base, to: base * 0.56, wave: style === "retro" ? "square" : "triangle", gain: 0.4, attack: 0.001, decay: 0.032 });
  mix.tone({ dur: 0.14, from: base * 1.52, to: base * 0.9, wave: "sine", gain: 0.18, attack: 0.001, decay: 0.045, pan: 0.08 });
  if (kind === "ui-hover") {
    mix.noise({ dur: 0.045, gain: 0.035, filter: "highpass", cutoff: 3_000, decay: 0.012, width: 0.4 });
  }
  return ["transient", "tonal click", "air"];
}

function renderUiConfirm(mix: StereoMix): string[] {
  const notes = [523.25, 659.25, 783.99, 1_046.5];
  notes.forEach((note, index) => {
    mix.bell(index * 0.07, note, index === 3 ? 0.2 : 0.16, 0.52 - index * 0.04, index % 2 === 0 ? -0.1 : 0.1);
  });
  mix.noise({ dur: 0.24, gain: 0.025, filter: "highpass", cutoff: 5_000, decay: 0.07, width: 0.65 });
  return ["four-note bell", "sparkle"];
}

function renderUiError(mix: StereoMix): string[] {
  mix.tone({ dur: 0.18, from: 232, to: 190, wave: "square", gain: 0.2, attack: 0.002, decay: 0.3 });
  mix.tone({ at: 0.17, dur: 0.24, from: 190, to: 124, wave: "triangle", gain: 0.25, attack: 0.002, decay: 0.3 });
  mix.noise({ dur: 0.34, gain: 0.045, filter: "lowpass", cutoff: 1_500, decay: 0.16, width: 0.05 });
  return ["descending buzz", "soft noise"];
}

function renderUiReward(mix: StereoMix): string[] {
  const notes = [523.25, 659.25, 783.99, 1_046.5, 1_318.5];
  notes.forEach((note, index) => {
    mix.bell(index * 0.055, note, index === notes.length - 1 ? 0.2 : 0.14, 0.55 - index * 0.035, index % 2 === 0 ? -0.18 : 0.18);
  });
  mix.tone({ at: 0.24, dur: 0.5, from: 1_046.5, to: 1_567.98, wave: "sine", gain: 0.08, attack: 0.015, decay: 0.25, pan: 0.1 });
  mix.noise({ dur: 0.34, gain: 0.025, filter: "highpass", cutoff: 5_500, attack: 0.02, decay: 0.12, width: 0.85 });
  return ["five-note reward chime", "rising sparkle", "air"];
}

function renderNotification(mix: StereoMix): string[] {
  mix.bell(0, 880, 0.2, 0.62, -0.18);
  mix.bell(0.11, 1_320, 0.16, 0.52, 0.2);
  mix.noise({ dur: 0.2, gain: 0.018, filter: "highpass", cutoff: 6_000, decay: 0.05, width: 0.8 });
  return ["two-note bell", "sparkle"];
}

function renderSwordSwing(mix: StereoMix): string[] {
  mix.noise({ dur: 0.24, gain: 0.34, pan: -0.68, panTo: 0.62, filter: "bandpass", cutoff: 480, cutoffTo: 2_600, q: 1.5, attack: 0.015, decay: 0.2, width: 0.8 });
  mix.noise({ at: 0.16, dur: 0.3, gain: 0.22, pan: 0.34, panTo: -0.34, filter: "bandpass", cutoff: 2_500, cutoffTo: 520, q: 1.2, attack: 0.01, decay: 0.18, width: 0.8 });
  mix.tone({ dur: 0.16, from: 260, to: 140, wave: "sine", gain: 0.1, attack: 0.018, decay: 0.08 });
  return ["band-passed swing", "counter-swing", "low body"];
}

function renderSwordHit(mix: StereoMix): string[] {
  mix.click(0, 0.38);
  mix.thump(0, 0.34, 130, 52, 0.32);
  mix.metal(0.006, 1_180, 0.24, 0.58, -0.08);
  mix.noise({ dur: 0.3, gain: 0.2, filter: "bandpass", cutoff: 1_900, cutoffTo: 700, q: 0.9, attack: 0.001, decay: 0.11, width: 0.65 });
  return ["metal partials", "impact thump", "ring"];
}

function renderPunch(mix: StereoMix, style: SoundStyle): string[] {
  mix.click(0, style === "punchy" ? 0.5 : 0.3);
  mix.thump(0, 0.65, style === "organic" ? 92 : 120, 42, 0.34);
  mix.noise({ dur: 0.2, gain: 0.22, filter: "bandpass", cutoff: 1_000, cutoffTo: 300, q: 0.8, attack: 0.001, decay: 0.075, width: 0.5 });
  if (style === "organic") mix.noise({ at: 0.01, dur: 0.13, gain: 0.12, filter: "lowpass", cutoff: 1_100, decay: 0.05, width: 0.15 });
  return ["transient", "low body", "flesh/air"];
}

function renderExplosion(mix: StereoMix, duration: number, style: SoundStyle): string[] {
  const tail = Math.min(duration * 0.88, 2.5);
  mix.thump(0, 0.9, 82, 27, tail);
  mix.noise({ dur: tail, gain: 0.7, color: "brown", filter: "lowpass", cutoff: 1_900, cutoffTo: 90, attack: 0.004, decay: tail * 0.46, width: 0.7 });
  mix.noise({ dur: tail * 0.7, gain: 0.28, color: "pink", filter: "bandpass", cutoff: 2_400, cutoffTo: 320, q: 0.55, attack: 0.002, decay: tail * 0.28, width: 0.9 });
  for (let i = 0; i < 16; i++) {
    const at = mix.rng.range(0.015, Math.min(0.8, duration * 0.5));
    mix.noise({ at, dur: 0.045, gain: mix.rng.range(0.025, 0.09), pan: mix.rng.range(-0.8, 0.8), filter: "highpass", cutoff: mix.rng.range(900, 4_000), decay: 0.012, width: 0.8 });
  }
  if (style === "cinematic") mix.metal(0.02, 86, 0.08, 1.7, 0);
  return ["sub drop", "brown-noise blast", "debris crackle", "tail"];
}

function renderGunshot(mix: StereoMix): string[] {
  mix.click(0, 0.66);
  mix.thump(0, 0.55, 120, 44, 0.25);
  mix.noise({ dur: 0.24, gain: 0.5, filter: "highpass", cutoff: 120, cutoffTo: 480, decay: 0.055, width: 0.45 });
  mix.noise({ dur: 0.42, gain: 0.18, color: "pink", filter: "bandpass", cutoff: 1_400, cutoffTo: 400, q: 0.7, attack: 0.003, decay: 0.18, width: 0.7 });
  mix.tone({ at: 0.19, dur: 0.06, from: 2_200, to: 1_700, wave: "square", gain: 0.055, attack: 0.0005, decay: 0.015, pan: 0.12 });
  return ["muzzle crack", "body", "mechanical action"];
}

function renderLaser(mix: StereoMix, style: SoundStyle): string[] {
  mix.tone({ dur: 0.3, from: style === "retro" ? 1_400 : 2_200, to: 230, wave: "saw", gain: 0.24, attack: 0.001, decay: 0.16, fm: { ratio: 1.47, index: 2.8, decay: 11 } });
  mix.tone({ at: 0.11, dur: 0.25, from: 1_560, to: 180, wave: "triangle", gain: 0.14, pan: 0.42, attack: 0.001, decay: 0.12 });
  mix.noise({ dur: 0.12, gain: 0.06, filter: "highpass", cutoff: 3_500, decay: 0.04, width: 0.5 });
  return ["FM zap", "echo", "air"];
}

function renderMagic(mix: StereoMix): string[] {
  const notes = [261.63, 329.63, 392, 523.25, 659.25];
  notes.forEach((note, index) => {
    mix.tone({ at: index * 0.085, dur: 0.65 - index * 0.06, from: note, to: note * 1.5, wave: "sine", gain: 0.14, pan: index % 2 === 0 ? -0.35 : 0.35, attack: 0.03, decay: 0.3, vibrato: 0.008, vibratoRate: 5 + index });
  });
  mix.noise({ dur: 0.8, gain: 0.12, filter: "bandpass", cutoff: 700, cutoffTo: 5_000, q: 1.5, attack: 0.06, decay: 0.4, width: 0.9 });
  mix.bell(0.3, 1_046.5, 0.12, 0.8, 0.1);
  return ["rising arpeggio", "shimmer", "sweep"];
}

function renderWhoosh(mix: StereoMix): string[] {
  mix.noise({ dur: 0.46, gain: 0.34, pan: -0.8, panTo: 0.8, filter: "bandpass", cutoff: 260, cutoffTo: 2_800, q: 1.1, attack: 0.08, decay: 0.34, width: 1 });
  mix.noise({ at: 0.1, dur: 0.3, gain: 0.12, color: "brown", filter: "lowpass", cutoff: 900, cutoffTo: 250, attack: 0.03, decay: 0.2, width: 0.35 });
  return ["stereo air sweep", "low body"];
}

function renderCoin(mix: StereoMix): string[] {
  [1_046.5, 1_318.5, 1_568].forEach((note, index) => mix.bell(index * 0.045, note, 0.14 - index * 0.025, 0.42, index === 0 ? -0.2 : 0.2));
  mix.noise({ dur: 0.12, gain: 0.02, filter: "highpass", cutoff: 7_000, decay: 0.03, width: 0.8 });
  return ["three-note sparkle", "airy tail"];
}

function renderPowerup(mix: StereoMix): string[] {
  [392, 523.25, 659.25, 783.99, 1_046.5].forEach((note, index) => {
    mix.tone({ at: index * 0.11, dur: 0.5, from: note, to: note * 1.01, wave: "triangle", gain: 0.16, attack: 0.008, decay: 0.22, pan: index % 2 === 0 ? -0.25 : 0.25 });
    mix.bell(index * 0.11 + 0.02, note * 2, 0.06, 0.35, 0.1);
  });
  mix.noise({ dur: 0.9, gain: 0.08, filter: "bandpass", cutoff: 500, cutoffTo: 4_500, q: 1.3, attack: 0.08, decay: 0.45, width: 0.7 });
  return ["rising chord", "bell layer", "shimmer sweep"];
}

function renderFootstep(mix: StereoMix): string[] {
  mix.thump(0, 0.24, 106, 58, 0.2);
  mix.noise({ dur: 0.15, gain: 0.11, filter: "bandpass", cutoff: 1_300, cutoffTo: 500, q: 0.8, attack: 0.002, decay: 0.05, width: 0.35 });
  return ["heel thump", "ground scuff"];
}

function renderJump(mix: StereoMix): string[] {
  mix.tone({ dur: 0.3, from: 220, to: 520, wave: "triangle", gain: 0.14, attack: 0.015, decay: 0.16 });
  mix.noise({ dur: 0.34, gain: 0.16, filter: "bandpass", cutoff: 400, cutoffTo: 1_800, q: 1, attack: 0.03, decay: 0.2, width: 0.5 });
  return ["rising body", "cloth/air"];
}

function renderLand(mix: StereoMix): string[] {
  mix.thump(0, 0.5, 95, 38, 0.3);
  mix.noise({ dur: 0.2, gain: 0.16, filter: "lowpass", cutoff: 900, cutoffTo: 260, attack: 0.002, decay: 0.06, width: 0.5 });
  return ["landing thump", "dust"];
}

function renderWind(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.noise({ dur, gain: 0.2, color: "brown", filter: "lowpass", cutoff: 520, cutoffTo: 280, attack: 0.8, decay: 0, width: 0.9, lfoRate: 0.09, lfoDepth: 0.4 });
  mix.noise({ dur, gain: 0.075, color: "pink", filter: "bandpass", cutoff: 1_100, cutoffTo: 750, q: 0.7, attack: 1.2, decay: 0, width: 1, lfoRate: 0.14, lfoDepth: 0.55 });
  mix.tone({ dur, from: 55, to: 48, wave: "sine", gain: 0.035, attack: 1.3, decay: 0, vibrato: 0.02, vibratoRate: 0.12 });
  return ["brown-noise wind", "filtered air", "low rumble"];
}

function renderRain(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.noise({ dur, gain: 0.16, color: "pink", filter: "highpass", cutoff: 1_400, attack: 0.4, decay: 0, width: 1, lfoRate: 0.08, lfoDepth: 0.12 });
  for (let i = 0; i < 54; i++) {
    const at = mix.rng.range(0.02, Math.max(0.05, duration - 0.1));
    mix.noise({ at, dur: mix.rng.range(0.015, 0.045), gain: mix.rng.range(0.012, 0.05), pan: mix.rng.range(-0.95, 0.95), filter: "highpass", cutoff: mix.rng.range(1_800, 5_500), decay: 0.012, width: 0.8 });
  }
  mix.tone({ dur, from: 48, to: 45, wave: "sine", gain: 0.02, attack: 1, decay: 0, vibrato: 0.03, vibratoRate: 0.08 });
  return ["rain wash", "droplets", "low body"];
}

function renderFire(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.noise({ dur, gain: 0.16, color: "brown", filter: "lowpass", cutoff: 950, cutoffTo: 500, attack: 0.35, decay: 0, width: 0.7, lfoRate: 0.17, lfoDepth: 0.35 });
  mix.noise({ dur, gain: 0.075, color: "pink", filter: "bandpass", cutoff: 700, cutoffTo: 1_600, q: 0.8, attack: 0.5, decay: 0, width: 1, lfoRate: 0.11, lfoDepth: 0.5 });
  for (let i = 0; i < 34; i++) {
    const at = mix.rng.range(0.03, Math.max(0.1, duration - 0.1));
    mix.noise({ at, dur: mix.rng.range(0.015, 0.06), gain: mix.rng.range(0.02, 0.08), pan: mix.rng.range(-0.85, 0.85), filter: "bandpass", cutoff: mix.rng.range(700, 2_500), q: 1.3, decay: 0.016, width: 0.8 });
  }
  return ["fire body", "hiss", "crackles"];
}

function renderWater(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.noise({ dur, gain: 0.18, color: "pink", filter: "bandpass", cutoff: 450, cutoffTo: 950, q: 0.55, attack: 0.8, decay: 0, width: 1, lfoRate: 0.12, lfoDepth: 0.45 });
  mix.noise({ dur, gain: 0.075, color: "brown", filter: "lowpass", cutoff: 700, attack: 1, decay: 0, width: 0.8, lfoRate: 0.07, lfoDepth: 0.3 });
  for (let i = 0; i < 20; i++) {
    const at = mix.rng.range(0.08, Math.max(0.2, duration - 0.2));
    const note = mix.rng.range(350, 950);
    mix.tone({ at, dur: 0.13, from: note, to: note * 1.8, wave: "sine", gain: mix.rng.range(0.018, 0.055), pan: mix.rng.range(-0.8, 0.8), attack: 0.01, decay: 0.04 });
  }
  return ["water body", "slow surge", "bubbles"];
}

function renderCave(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.tone({ dur, from: 55, to: 53, wave: "sine", gain: 0.09, attack: 1.5, decay: 0 });
  mix.tone({ dur, from: 82.4, to: 79, wave: "triangle", gain: 0.045, attack: 2, decay: 0, pan: 0.2 });
  mix.noise({ dur, gain: 0.09, color: "brown", filter: "lowpass", cutoff: 340, attack: 1.4, decay: 0, width: 0.8 });
  mix.noise({ dur, gain: 0.04, color: "pink", filter: "bandpass", cutoff: 700, cutoffTo: 1_400, attack: 1.2, decay: 0, width: 1, lfoRate: 0.05, lfoDepth: 0.5 });
  return ["low drone", "cavern air", "distant texture"];
}

function renderAmbience(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.noise({ dur, gain: 0.17, color: "brown", filter: "lowpass", cutoff: 420, cutoffTo: 700, attack: 1.2, decay: 0, width: 0.85, lfoRate: 0.06, lfoDepth: 0.28 });
  mix.tone({ dur, from: 65, to: 60, wave: "sine", gain: 0.04, attack: 1.5, decay: 0 });
  mix.noise({ dur, gain: 0.035, color: "pink", filter: "bandpass", cutoff: 1_200, cutoffTo: 650, q: 0.7, attack: 1, decay: 0, width: 1, lfoRate: 0.09, lfoDepth: 0.6 });
  return ["air bed", "low pulse", "high air"];
}

function renderEngine(mix: StereoMix, duration: number, start: boolean): string[] {
  const span = start ? Math.min(1.8, duration * 0.7) : duration;
  const base = start ? 28 : 54;
  const top = start ? 112 : 62;
  mix.tone({ dur: span, from: base, to: top, wave: "saw", gain: 0.12, attack: start ? 0.18 : 0.5, decay: 0.1, vibrato: 0.004, vibratoRate: 8 });
  for (let i = 1; i <= 4; i++) {
    mix.tone({ dur: span, from: base * (i + 1), to: top * (i + 1), wave: "saw", gain: 0.055 / i, attack: start ? 0.2 : 0.6, decay: 0.12, pan: i % 2 === 0 ? -0.22 : 0.22, vibrato: 0.006, vibratoRate: 6 + i });
  }
  mix.noise({ dur: duration, gain: 0.055, color: "brown", filter: "lowpass", cutoff: 900, cutoffTo: 1_400, attack: 0.2, decay: 0, width: 0.4, lfoRate: 5.5, lfoDepth: 0.25 });
  if (start) {
    mix.noise({ at: 0, dur: 0.14, gain: 0.22, filter: "highpass", cutoff: 900, decay: 0.035, width: 0.6 });
    mix.thump(0.02, 0.25, 70, 35, 0.2);
  }
  return start ? ["ignition", "rpm rise", "engine harmonics"] : ["engine harmonics", "low noise", "combustion texture"];
}

function renderSkid(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  mix.noise({ dur, gain: 0.17, color: "pink", filter: "bandpass", cutoff: 1_100, cutoffTo: 780, q: 1.2, attack: 0.03, decay: 0.25, width: 0.8, lfoRate: 3.2, lfoDepth: 0.3 });
  mix.noise({ dur, gain: 0.06, color: "white", filter: "highpass", cutoff: 2_800, attack: 0.02, decay: 0.2, width: 0.7 });
  mix.tone({ dur: 0.18, from: 160, to: 80, wave: "sine", gain: 0.08, attack: 0.003, decay: 0.05 });
  return ["tire squeal", "road hiss", "initial grip"];
}

function renderHorn(mix: StereoMix): string[] {
  mix.tone({ dur: 0.72, from: 220, to: 218, wave: "saw", gain: 0.14, attack: 0.02, decay: 0.4, pan: -0.18 });
  mix.tone({ dur: 0.72, from: 277.18, to: 275, wave: "saw", gain: 0.1, attack: 0.02, decay: 0.4, pan: 0.18 });
  mix.noise({ dur: 0.08, gain: 0.05, filter: "highpass", cutoff: 1_400, decay: 0.02, width: 0.4 });
  return ["dual saw horn", "reed noise"];
}

function renderGrowl(mix: StereoMix, duration: number, roar: boolean): string[] {
  const dur = duration;
  const start = roar ? 52 : 68;
  const end = roar ? 38 : 58;
  mix.tone({ dur, from: start, to: end, wave: "saw", gain: 0.16, attack: 0.06, decay: duration * 0.5, pan: -0.15, vibrato: 0.018, vibratoRate: roar ? 3.2 : 7.5 });
  mix.tone({ dur, from: start * 1.5, to: end * 1.4, wave: "square", gain: 0.055, attack: 0.08, decay: duration * 0.4, pan: 0.2, vibrato: 0.025, vibratoRate: 4.5 });
  mix.noise({ dur, gain: 0.16, color: "brown", filter: "bandpass", cutoff: roar ? 480 : 700, cutoffTo: roar ? 280 : 520, q: 1.4, attack: 0.05, decay: duration * 0.4, width: 0.8, lfoRate: roar ? 2.3 : 5.2, lfoDepth: 0.65 });
  if (roar) {
    mix.noise({ at: 0.04, dur: duration * 0.9, gain: 0.09, color: "pink", filter: "highpass", cutoff: 1_200, attack: 0.1, decay: duration * 0.3, width: 1 });
  }
  return roar ? ["low roar", "rasp", "breath"] : ["growl body", "rasp", "throat noise"];
}

function renderMusicLoop(mix: StereoMix, duration: number): string[] {
  const dur = duration;
  const beat = 0.5; // 120 BPM
  const bar = beat * 4;
  const progression = [
    { root: 110, third: 130.81, fifth: 164.81 },
    { root: 87.31, third: 110, fifth: 130.81 },
    { root: 130.81, third: 164.81, fifth: 196 },
    { root: 98, third: 123.47, fifth: 146.83 },
  ];
  const bars = Math.max(2, Math.round(duration / bar));
  for (let b = 0; b < bars; b++) {
    const chord = progression[b % progression.length];
    const at = b * bar;
    for (const note of [chord.root, chord.third, chord.fifth]) {
      mix.tone({ at, dur: Math.min(bar * 1.4, duration - at), from: note, to: note, wave: "saw", gain: 0.045, attack: 0.35, decay: 0.9, pan: note === chord.third ? 0.2 : -0.2 });
      mix.tone({ at, dur: Math.min(bar * 1.4, duration - at), from: note * 2.003, to: note * 2.003, wave: "triangle", gain: 0.022, attack: 0.4, decay: 1.1, pan: note === chord.fifth ? 0.35 : -0.35 });
    }
    for (let step = 0; step < 8; step++) {
      const note = [chord.root * 2, chord.third * 2, chord.fifth * 2, chord.third * 2][step % 4];
      mix.tone({ at: at + step * (bar / 8), dur: 0.22, from: note, to: note, wave: "triangle", gain: 0.038, attack: 0.004, decay: 0.09, pan: step % 2 === 0 ? -0.22 : 0.22 });
    }
    for (let step = 0; step < 4; step++) {
      mix.tone({ at: at + step * beat, dur: 0.16, from: 68, to: 42, wave: "sine", gain: 0.14, attack: 0.002, decay: 0.07 });
      mix.noise({ at: at + step * beat + 0.02, dur: 0.035, gain: 0.025, filter: "highpass", cutoff: 6_500, decay: 0.01, width: 0.6, pan: 0.2 });
    }
    for (const step of [1, 3]) {
      mix.noise({ at: at + step * beat, dur: 0.13, gain: 0.055, color: "pink", filter: "bandpass", cutoff: 1_600, q: 0.7, attack: 0.002, decay: 0.06, width: 0.7 });
    }
  }
  mix.noise({ dur, gain: 0.012, color: "pink", filter: "highpass", cutoff: 5_500, attack: 0.5, decay: 0, width: 1 });
  return ["chord pads", "arpeggio", "kick", "snare", "air"];
}

function renderRecipe(kind: ConcreteSoundKind, mix: StereoMix, duration: number, style: SoundStyle): string[] {
  switch (kind) {
    case "ui-click":
    case "ui-hover":
      return renderUiClick(mix, kind, style);
    case "ui-confirm":
      return renderUiConfirm(mix);
    case "ui-error":
      return renderUiError(mix);
    case "ui-reward":
      return renderUiReward(mix);
    case "notification":
      return renderNotification(mix);
    case "sword-swing":
      return renderSwordSwing(mix);
    case "sword-hit":
      return renderSwordHit(mix);
    case "punch":
    case "impact":
      return renderPunch(mix, style);
    case "explosion":
      return renderExplosion(mix, duration, style);
    case "gunshot":
      return renderGunshot(mix);
    case "laser":
      return renderLaser(mix, style);
    case "magic":
      return renderMagic(mix);
    case "whoosh":
      return renderWhoosh(mix);
    case "coin":
      return renderCoin(mix);
    case "powerup":
      return renderPowerup(mix);
    case "footstep":
      return renderFootstep(mix);
    case "jump":
      return renderJump(mix);
    case "land":
      return renderLand(mix);
    case "wind":
      return renderWind(mix, duration);
    case "rain":
      return renderRain(mix, duration);
    case "fire":
      return renderFire(mix, duration);
    case "water":
      return renderWater(mix, duration);
    case "cave":
      return renderCave(mix, duration);
    case "ambience":
      return renderAmbience(mix, duration);
    case "engine":
      return renderEngine(mix, duration, false);
    case "engine-start":
      return renderEngine(mix, duration, true);
    case "skid":
      return renderSkid(mix, duration);
    case "horn":
      return renderHorn(mix);
    case "growl":
      return renderGrowl(mix, duration, false);
    case "roar":
      return renderGrowl(mix, duration, true);
    case "music-loop":
      return renderMusicLoop(mix, duration);
  }
}

function reverbFor(kind: ConcreteSoundKind, style: SoundStyle): { amount: number; decay: number; damping: number } {
  const cinematic = style === "cinematic";
  if (kind.startsWith("ui-") || kind === "notification" || kind === "coin" || kind === "footstep") {
    return { amount: 0.06, decay: 0.62, damping: 0.5 };
  }
  if (kind === "explosion" || kind === "roar" || kind === "magic") {
    return { amount: cinematic ? 0.36 : 0.24, decay: cinematic ? 0.88 : 0.8, damping: 0.32 };
  }
  if (kind === "wind" || kind === "rain" || kind === "fire" || kind === "water" || kind === "cave" || kind === "ambience") {
    return { amount: 0.2, decay: 0.78, damping: 0.42 };
  }
  if (kind === "music-loop") return { amount: 0.16, decay: 0.76, damping: 0.4 };
  return { amount: 0.12, decay: 0.72, damping: 0.38 };
}

export function designSound(options: SoundOptions): SoundDesign {
  const prompt = typeof options.prompt === "string" ? options.prompt.trim() : "";
  if (!prompt) throw new Error("Describe the sound you want to create.");
  if (prompt.length > 600) throw new Error("Sound descriptions must be 600 characters or shorter.");
  if (/\b(voice|vocal|singing|singer|speech|spoken|text to speech|tts)\b/i.test(prompt)) {
    throw new Error("The offline sound designer makes effects, ambience and short instrumental loops; it cannot synthesize speech or singing.");
  }

  const kind = normalizeSoundKind(options.kind, prompt);
  const style = normalizeSoundStyle(options.style, prompt);
  const duration = normalizeSoundDuration(kind, options.duration);
  const loop = typeof options.loop === "boolean" ? options.loop : LOOPING.has(kind);
  const seed = Number.isFinite(options.seed) ? (Number(options.seed) >>> 0) : hashSeed(`${prompt}|${kind}|${style}|${duration}|${loop}`);
  const actualFrames = Math.round(duration * SAMPLE_RATE);
  const fadeFrames = loop ? Math.round(SAMPLE_RATE * 0.14) : 0;
  const mix = new StereoMix(actualFrames + fadeFrames, SAMPLE_RATE, seed);
  const layers = renderRecipe(kind, mix, duration, style);
  const reverb = reverbFor(kind, style);
  addReverb(mix, reverb.amount, reverb.decay, reverb.damping);
  const finished = finalize(mix, actualFrames, loop, style);
  return {
    wav: encodeWavStereo16(finished.left, finished.right, SAMPLE_RATE),
    sampleRate: SAMPLE_RATE,
    channels: 2,
    duration: Math.round((finished.left.length / SAMPLE_RATE) * 1000) / 1000,
    kind,
    style,
    loop,
    seed,
    layers,
    peakDb: finished.peakDb,
    rmsDb: finished.rmsDb,
  };
}

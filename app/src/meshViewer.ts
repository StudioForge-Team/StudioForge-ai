/**
 * The in-app viewport for generated meshes: a small WebGL renderer with no 3D library.
 *
 * It draws each primitive of a parsed GLB with its own PBR colour, lights it with one key
 * light plus a rim, and plays a build reveal: a glowing scan front sweeps up from the floor
 * and each part pops into place as the front clears it, like a model being printed. Once the
 * front leaves the top the model keeps turning slowly, and the reader can
 * drag to orbit or scroll to zoom.
 */

import type { PreviewMesh, PreviewPrimitive } from "./glb";
import { deriveTriplanarTint } from "../electron/triplanarTint";

export type ViewerStatus = { building: boolean; progress: number };

export type MeshViewer = {
  setMesh: (mesh: PreviewMesh) => void;
  /** Supplies decoded textures for the current mesh, in the mesh's image order. */
  setTextures: (images: Array<TexImageSource | null>, wraps?: Array<{ wrapS?: number; wrapT?: number }>) => void;
  /** Switches between the baked UV atlas and the seamless procedural triplanar material preview. */
  setPreviewMode: (mode: "uv" | "triplanar") => void;
  replay: () => void;
  resetView: () => void;
  orbit: (dx: number, dy: number) => void;
  zoom: (delta: number) => void;
  /** Returns the UV under a client-space point in the last rendered frame. */
  pickUv: (clientX: number, clientY: number) => { u: number; v: number } | null;
  dispose: () => void;
};

type Vec3 = [number, number, number];

const VERTEX_SHADER = `
attribute vec3 aPos;
attribute vec3 aNor;
attribute vec3 aCol;
attribute vec2 aUv;
attribute vec4 aTan;
uniform mat4 uMvp;
uniform vec3 uOffset;
uniform vec3 uPivot;
uniform float uScale;
uniform float uSpin;
varying vec3 vNor;
varying vec3 vWorld;
varying vec3 vCol;
varying vec2 vUv;
varying vec4 vTangent;
void main() {
  // Each part turns and grows around its own centre, so it settles into place instead of
  // appearing there; the scan front still hides everything that has not been built yet.
  vec3 local = (aPos - uPivot) * uScale;
  float c = cos(uSpin);
  float s = sin(uSpin);
  vec3 turned = vec3(local.x * c + local.z * s, local.y, -local.x * s + local.z * c);
  vec3 p = turned + uPivot + uOffset;
  vWorld = p;
  vNor = aNor;
  vCol = aCol;
  vUv = aUv;
  vTangent = aTan;
  gl_Position = uMvp * vec4(p, 1.0);
}`;

// The precision token is replaced at link time with the best one this driver reports. ANGLE
// drivers commonly report medium precision as half float, which quantises UVs and bands the
// smooth shading gradients; a desktop GPU has full float to spare.
const FRAGMENT_SHADER = `
precision mediump float;
varying vec3 vNor;
varying vec3 vWorld;
varying vec3 vCol;
varying vec2 vUv;
varying vec4 vTangent;
uniform vec3 uColor;
uniform vec3 uEmissive;
uniform float uHasCol;
uniform vec3 uEye;
uniform float uFlat;
uniform sampler2D uTex;
uniform sampler2D uNormalTex;
uniform sampler2D uAoTex;
uniform sampler2D uEmissiveTex;
uniform sampler2D uMrTex;
uniform float uHasTex;
uniform float uHasNormal;
uniform float uHasAo;
uniform float uHasEmissive;
uniform float uHasMr;
uniform float uNormalScale;
uniform float uOcclusionStrength;
uniform float uMetallic;
uniform float uRoughness;
uniform float uTriplanar;
uniform vec3 uTriTint;
uniform float uHasTriTint;
uniform float uFront;
uniform float uEdge;
uniform float uHot;

vec3 srgbToLinear(vec3 c) {
  vec3 low = c / 12.92;
  vec3 high = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(low, high, step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 c) {
  vec3 low = c * 12.92;
  vec3 high = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), c));
}
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  // Nothing above the build front exists yet: the model is printed upwards. The front waves
  // a little, so the edge reads as layers being printed instead of a razor cut.
  float jitter = sin(vWorld.x * 4.3) * cos(vWorld.z * 3.1) * uEdge * 0.34 * uHot;
  if (vWorld.y > uFront + jitter) discard;
  vec3 n = normalize(vNor);
  vec3 light = normalize(vec3(0.38, 0.88, 0.36));
  // A rear fill keeps the far side readable while orbiting. Without it the key light leaves
  // the back at 30% brightness, and a detailed rear texture looks like a flat black panel.
  vec3 fillLight = normalize(vec3(-0.55, 0.28, -0.78));
  vec3 viewDir = normalize(uEye - vWorld);

  // The base map is sRGB and multiplies the authored vertex material. COLOR_0 is also sRGB;
  // converting both to linear before lighting is what stopped the old preview washing out
  // the knight's steel and the fox's orange fur.
  vec3 detail = uHasTex > 0.5 ? srgbToLinear(texture2D(uTex, vUv).rgb) : vec3(1.0);
  vec3 tinted = uHasTex > 0.5 ? detail * uColor : (uHasCol > 0.5 ? srgbToLinear(vCol) : uColor);
  if (uHasTex > 0.5 && uHasCol > 0.5) tinted *= srgbToLinear(vCol);

  // Triplanar preview: material detail is evaluated in object space from all three axes, so
  // the diagnostic has no chart borders, no seam lines and no stretched pole texels. It is a
  // separate preview mode; the exported GLB always carries the baked UV atlas below.
  if (uTriplanar > 0.5) {
    // The atlas's average surface colour is the most faithful tint available without UVs.
    // Vertex colour is white on these generated meshes, so using it alone made the wood
    // diagnostic read as a blue-grey clay model under the viewport's cool fill light.
    vec3 baseTint = uHasTriTint > 0.5 ? min(vec3(1.0), uTriTint * 1.18) : (uHasCol > 0.5 ? srgbToLinear(vCol) : uColor);
    // Grain is sampled along the model's height on every projection, not only on the top face;
    // a door's vertical panel would otherwise show a flat fill in triplanar mode.
    float grain = 0.80 + 0.20 * sin(vWorld.y * 24.0 + sin(vWorld.x * 7.0 + vWorld.z * 8.0) * 2.2);
    float pores = 0.94 + 0.06 * sin(vWorld.x * 61.0 + vWorld.z * 43.0 + vWorld.y * 17.0);
    vec3 xDetail = vec3(grain * pores);
    vec3 yDetail = vec3(0.86 + 0.14 * sin(vWorld.x * 20.0 + vWorld.z * 18.0));
    vec3 zDetail = vec3(grain * (0.97 + 0.03 * pores));
    vec3 weights = pow(abs(normalize(n)), vec3(4.0));
    weights /= max(0.0001, weights.x + weights.y + weights.z);
    tinted = baseTint * (xDetail * weights.x + yDetail * weights.y + zDetail * weights.z);
    n = normalize(vNor);
  }

  if (uTriplanar < 0.5 && uHasNormal > 0.5) {
    vec3 tangent = normalize(vTangent.xyz - n * dot(n, vTangent.xyz));
    vec3 bitangent = cross(n, tangent) * vTangent.w;
    vec3 nm = texture2D(uNormalTex, vUv).xyz * 2.0 - 1.0;
    nm.xy *= uNormalScale;
    n = normalize(tangent * nm.x + bitangent * nm.y + n * nm.z);
  }

  float ao = 1.0;
  if (uTriplanar < 0.5 && uHasAo > 0.5) ao = mix(1.0, texture2D(uAoTex, vUv).r, uOcclusionStrength);
  float metal = uMetallic;
  float rough = uRoughness;
  if (uTriplanar < 0.5 && uHasMr > 0.5) {
    vec3 mr = texture2D(uMrTex, vUv).rgb;
    metal = clamp(uMetallic * mr.b, 0.0, 1.0);
    rough = clamp(uRoughness * mr.g, 0.06, 1.0);
  }
  rough = clamp(rough, 0.06, 1.0);

  float diff = max(dot(n, light), 0.0);
  float fill = max(dot(n, fillLight), 0.0);
  float sky = max(n.y, 0.0) * 0.24;
  vec3 halfDir = normalize(light + viewDir);
  float specPower = mix(140.0, 8.0, rough);
  float spec = pow(max(dot(n, halfDir), 0.0), specPower) * (0.2 + 0.8 * (1.0 - rough));
  vec3 f0 = mix(vec3(0.04), tinted, metal);
  vec3 diffuse = tinted * (1.0 - metal);
  // The triplanar diagnostic has no baked AO or normal map to carry the read, so it gets a
  // higher ambient term; otherwise the unlit side of a door turns into a black silhouette.
  float ambient = mix(0.40, 0.72, uTriplanar);
  vec3 color = diffuse * (ambient + 0.64 * diff * ao + sky * ao + 0.28 * fill * ao);
  color += f0 * spec * (0.7 + 0.3 * ao);
  // Metal without a baked environment map otherwise reads as black; a fake sky reflection
  // restores the polished bronze and steel highlights the PBR side viewer showed.
  vec3 reflected = reflect(-viewDir, n);
  vec3 env = mix(vec3(0.05, 0.07, 0.11), vec3(0.56, 0.68, 0.9), max(reflected.y, 0.0));
  color += f0 * env * (0.32 + 0.68 * (1.0 - rough)) * (0.6 + 0.4 * ao);
  float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
  color += vec3(0.34, 0.62, 1.0) * rim * 0.16;
  // The triplanar view is a material inspection mode. Keep a readable, mostly unlit colour so
  // the far side of a model does not become a black silhouette while orbiting.
  if (uTriplanar > 0.5) color = tinted * (0.82 + 0.24 * diff);

  if (uTriplanar < 0.5 && uHasEmissive > 0.5) {
    color += srgbToLinear(texture2D(uEmissiveTex, vUv).rgb) * uEmissive;
  } else {
    color += uEmissive;
  }

  // The freshly printed band glows, so the sweep reads as a build and not just a clipping plane.
  float nearFront = 1.0 - clamp((uFront - vWorld.y) / max(0.001, uEdge), 0.0, 1.0);
  color += vec3(0.34, 0.66, 1.0) * nearFront * nearFront * 0.34 * uHot;
  vec3 mapped = uFlat > 0.5 ? tinted : linearToSrgb(aces(color * 1.08));
  gl_FragColor = vec4(mapped, 1.0);
}`;

const LINE_VERTEX_SHADER = `
attribute vec3 aPos;
uniform mat4 uMvp;
void main() { gl_Position = uMvp * vec4(aPos, 1.0); }`;

const LINE_FRAGMENT_SHADER = `
precision mediump float;
uniform vec4 uColor;
void main() { gl_FragColor = uColor; }`;

// Picking renders the model's UVs into an offscreen pixel. Eight bits per axis is enough for
// placing a patch marker, and it keeps this pass independent of textures and lighting.
const PICK_VERTEX_SHADER = `
attribute vec3 aPos;
attribute vec2 aUv;
uniform mat4 uMvp;
varying vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = uMvp * vec4(aPos, 1.0);
}`;

const PICK_FRAGMENT_SHADER = `
precision mediump float;
varying vec2 vUv;
void main() { gl_FragColor = vec4(vUv, 0.0, 1.0); }`;

function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function lookAt(eye: Vec3, target: Vec3, up: Vec3): Float32Array {
  const z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

const dot = (a: Vec3 | number[], b: Vec3 | number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3 | number[], b: Vec3 | number[]): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function normalize(v: Vec3 | number[]): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

type UploadedPart = {
  color: PreviewPrimitive["color"];
  emissive: PreviewPrimitive["emissive"];
  indexCount: number;
  texture?: number;
  normalTexture?: number;
  occlusionTexture?: number;
  emissiveTexture?: number;
  metallicRoughnessTexture?: number;
  normalScale: number;
  occlusionStrength: number;
  metallic: number;
  roughness: number;
  uvBuffer?: WebGLBuffer;
  colorBuffer?: WebGLBuffer;
  tangentBuffer?: WebGLBuffer;
  positionBuffer: WebGLBuffer;
  normalBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  /** Vertical band this part occupies, used to reveal it as the build front passes. */
  minY: number;
  maxY: number;
  /** Centre of the part, so it can grow from its own middle instead of the world origin. */
  pivot: Vec3;
  indexType: number;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;


export type MeshViewerOptions = {
  /** Keep the display orbit still for texture work. Drag still orbits manually. */
  autoRotate?: boolean;
  initialYaw?: number;
  initialPitch?: number;
};

export function createMeshViewer(canvas: HTMLCanvasElement, onStatus?: (status: ViewerStatus) => void, options: MeshViewerOptions = {}): MeshViewer | null {
  const gl2 = canvas.getContext("webgl2", { antialias: true, alpha: true });
  const gl = (gl2 ?? canvas.getContext("webgl", { antialias: true, alpha: true })) as WebGLRenderingContext | null;
  if (!gl) return null;

  // The viewport used to render every machine at 1.5× device pixels and 30 fps, which made the
  // preview the softest step in the pipeline: a 1024 px map minified through one bilinear tap on
  // a panel that had pixels to spare. The render scale and refresh now follow the machine, and
  // a weak laptop keeps the old floor.
  const cores = navigator.hardwareConcurrency ?? 4;
  const render = gl2 && cores >= 8
    ? { floor: 1.5, cap: 2, fps: 60, anisotropy: 8 }
    : cores >= 6
      ? { floor: 1.25, cap: 1.6, fps: 45, anisotropy: 4 }
      : { floor: 1, cap: 1.25, fps: 30, anisotropy: 1 };
  const fragmentPrecision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision
    ? "highp"
    : "mediump";

  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Could not create a shader for the viewport.");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? "unknown shader error";
      gl.deleteShader(shader);
      throw new Error(log);
    }
    return shader;
  };

  const link = (vertex: string, fragment: string): WebGLProgram => {
    const program = gl.createProgram();
    if (!program) throw new Error("Could not create a program for the viewport.");
    const vs = compile(gl.VERTEX_SHADER, vertex);
    const fs = compile(gl.FRAGMENT_SHADER, fragment.replace("precision mediump float;", `precision ${fragmentPrecision} float;`));
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "unknown link error";
      gl.deleteProgram(program);
      throw new Error(log);
    }
    return program;
  };

  const program = link(VERTEX_SHADER, FRAGMENT_SHADER);
  const uniforms = {
    mvp: gl.getUniformLocation(program, "uMvp"),
    offset: gl.getUniformLocation(program, "uOffset"),
    pivot: gl.getUniformLocation(program, "uPivot"),
    scale: gl.getUniformLocation(program, "uScale"),
    spin: gl.getUniformLocation(program, "uSpin"),
    color: gl.getUniformLocation(program, "uColor"),
    emissive: gl.getUniformLocation(program, "uEmissive"),
    eye: gl.getUniformLocation(program, "uEye"),
    flat: gl.getUniformLocation(program, "uFlat"),
    front: gl.getUniformLocation(program, "uFront"),
    edge: gl.getUniformLocation(program, "uEdge"),
    hot: gl.getUniformLocation(program, "uHot"),
    tex: gl.getUniformLocation(program, "uTex"),
    normalTex: gl.getUniformLocation(program, "uNormalTex"),
    aoTex: gl.getUniformLocation(program, "uAoTex"),
    emissiveTex: gl.getUniformLocation(program, "uEmissiveTex"),
    mrTex: gl.getUniformLocation(program, "uMrTex"),
    hasTex: gl.getUniformLocation(program, "uHasTex"),
    hasNormal: gl.getUniformLocation(program, "uHasNormal"),
    hasAo: gl.getUniformLocation(program, "uHasAo"),
    hasEmissive: gl.getUniformLocation(program, "uHasEmissive"),
    hasMr: gl.getUniformLocation(program, "uHasMr"),
    normalScale: gl.getUniformLocation(program, "uNormalScale"),
    occlusionStrength: gl.getUniformLocation(program, "uOcclusionStrength"),
    metallic: gl.getUniformLocation(program, "uMetallic"),
    roughness: gl.getUniformLocation(program, "uRoughness"),
    triplanar: gl.getUniformLocation(program, "uTriplanar"),
    triTint: gl.getUniformLocation(program, "uTriTint"),
    hasTriTint: gl.getUniformLocation(program, "uHasTriTint"),
    hasCol: gl.getUniformLocation(program, "uHasCol"),
  };
  const attributes = {
    position: gl.getAttribLocation(program, "aPos"),
    normal: gl.getAttribLocation(program, "aNor"),
    color: gl.getAttribLocation(program, "aCol"),
    uv: gl.getAttribLocation(program, "aUv"),
    tangent: gl.getAttribLocation(program, "aTan"),
  };
  const lineProgram = link(LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
  const lineUniforms = {
    mvp: gl.getUniformLocation(lineProgram, "uMvp"),
    color: gl.getUniformLocation(lineProgram, "uColor"),
  };
  const linePosition = gl.getAttribLocation(lineProgram, "aPos");
  const pickProgram = link(PICK_VERTEX_SHADER, PICK_FRAGMENT_SHADER);
  const pickMvp = gl.getUniformLocation(pickProgram, "uMvp");
  const pickPosition = gl.getAttribLocation(pickProgram, "aPos");
  const pickUvAttribute = gl.getAttribLocation(pickProgram, "aUv");

  const circleBuffer = gl.createBuffer();
  let circleCount = 0;
  const writeCircles = (radius: number) => {
    const points: number[] = [];
    for (let i = 0; i < 96; i += 1) {
      const a0 = (i / 96) * Math.PI * 2;
      const a1 = ((i + 1) / 96) * Math.PI * 2;
      for (const inner of [1, 1.45]) {
        points.push(Math.cos(a0) * radius * inner, 0, Math.sin(a0) * radius * inner);
        points.push(Math.cos(a1) * radius * inner, 0, Math.sin(a1) * radius * inner);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, circleBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    circleCount = points.length / 3;
  };

  let parts: UploadedPart[] = [];
  let size: Vec3 = [1, 1, 1];
  let center: Vec3 = [0, 0, 0];
  const autoRotate = options.autoRotate ?? true;
  const homeYaw = options.initialYaw ?? 0.7;
  const homePitch = options.initialPitch ?? 0.32;
  let yaw = homeYaw;
  let pitch = homePitch;
  let zoom = 1;
  let buildStart = 0;
  let building = false;
  let buildDuration = 1.6;
  let builtTop = 0;
  let builtBottom = 0;
  let disposed = false;
  let frame = 0;
  let last = performance.now();
  let lastRender = -Infinity;
  let intersecting = true;
  let focused = document.hasFocus();
  let pausedAt: number | null = null;
  let reported = -1;
  let lastMvp: Float32Array | null = null;
  let lastWidth = 0;
  let lastHeight = 0;

  let textures: Array<WebGLTexture | null> = [];
  let previewMode: "uv" | "triplanar" = "uv";
  /** Linear-space average of the baked albedo, used to tint the UV-free triplanar preview. */
  let triTint: [number, number, number] = [1, 1, 1];
  let triTintReady = false;

  const sampleTriTint = (source: TexImageSource | null | undefined): void => {
    triTintReady = false;
    triTint = [1, 1, 1];
    if (!source) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return;
      context.drawImage(source as CanvasImageSource, 0, 0, 64, 64);
      const derived = deriveTriplanarTint(context.getImageData(0, 0, 64, 64).data);
      if (!derived) return;
      triTint = derived;
      triTintReady = true;
    } catch {
      // A texture source that cannot be sampled still previews correctly with the default tint.
    }
  };

  const freeParts = () => {
    for (const part of parts) {
      gl.deleteBuffer(part.positionBuffer);
      gl.deleteBuffer(part.normalBuffer);
      gl.deleteBuffer(part.indexBuffer);
      if (part.uvBuffer) gl.deleteBuffer(part.uvBuffer);
      if (part.colorBuffer) gl.deleteBuffer(part.colorBuffer);
      if (part.tangentBuffer) gl.deleteBuffer(part.tangentBuffer);
    }
    parts = [];
  };

  const freeTextures = () => {
    for (const texture of textures) if (texture) gl.deleteTexture(texture);
    textures = [];
  };

  // WebGL2 supports 32-bit indices natively; WebGL1 requires the extension.
  const supportsUintIndices = Boolean(gl2) || gl.getExtension("OES_element_index_uint") !== null;
  // Grazing angles are most of what the orbit shows, and an unfiltered mipped map smears there.
  const anisotropyExtension = gl.getExtension("EXT_texture_filter_anisotropic")
    ?? gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic")
    ?? gl.getExtension("MOZ_EXT_texture_filter_anisotropic");
  const maxAnisotropy = anisotropyExtension && render.anisotropy > 1
    ? Math.min(render.anisotropy, Number(gl.getParameter(anisotropyExtension.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1)
    : 1;
  const upload = (primitive: PreviewPrimitive): UploadedPart | null => {
    let indices: Uint32Array | Uint16Array = primitive.indices;
    let indexType: number = gl.UNSIGNED_INT;
    if (!supportsUintIndices) {
      let max = 0;
      for (let i = 0; i < primitive.indices.length; i += 1) max = Math.max(max, primitive.indices[i]);
      if (max > 65535) throw new Error("This mesh needs 32-bit indices, which this graphics device does not support.");
      indices = Uint16Array.from(primitive.indices);
      indexType = gl.UNSIGNED_SHORT;
    }
    const positionBuffer = gl.createBuffer();
    const normalBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    if (!positionBuffer || !normalBuffer || !indexBuffer) {
      if (positionBuffer) gl.deleteBuffer(positionBuffer);
      if (normalBuffer) gl.deleteBuffer(normalBuffer);
      if (indexBuffer) gl.deleteBuffer(indexBuffer);
      throw new Error("Not enough graphics memory to display this mesh.");
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, primitive.positions, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, primitive.normals, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    // Vertex colours are optional: a sculpted GLB has them, a primitive does not.
    let colorBuffer: WebGLBuffer | undefined;
    if (primitive.colors && primitive.colors.length === primitive.positions.length) {
      colorBuffer = gl.createBuffer() ?? undefined;
      if (colorBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, primitive.colors, gl.STATIC_DRAW);
      }
    }
    // UVs are optional: a part without a texture still draws with its plain colour.
    let uvBuffer: WebGLBuffer | undefined;
    if (primitive.uvs && primitive.uvs.length === (primitive.positions.length / 3) * 2) {
      uvBuffer = gl.createBuffer() ?? undefined;
      if (uvBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, primitive.uvs, gl.STATIC_DRAW);
      }
    }
    // Tangents are generated by the GLB reader; without them a normal map cannot be oriented.
    let tangentBuffer: WebGLBuffer | undefined;
    if (primitive.tangents && primitive.tangents.length === (primitive.positions.length / 3) * 4) {
      tangentBuffer = gl.createBuffer() ?? undefined;
      if (tangentBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, tangentBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, primitive.tangents, gl.STATIC_DRAW);
      }
    }
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < primitive.positions.length; i += 3) {
      minX = Math.min(minX, primitive.positions[i]);
      maxX = Math.max(maxX, primitive.positions[i]);
      minY = Math.min(minY, primitive.positions[i + 1]);
      maxY = Math.max(maxY, primitive.positions[i + 1]);
      minZ = Math.min(minZ, primitive.positions[i + 2]);
      maxZ = Math.max(maxZ, primitive.positions[i + 2]);
    }
    const pivot: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
    // Once uploaded, keep only material and draw metadata, not a second CPU copy of the mesh.
    return {
      color: primitive.color,
      emissive: primitive.emissive,
      indexCount: indices.length,
      positionBuffer,
      normalBuffer,
      indexBuffer,
      uvBuffer,
      colorBuffer,
      tangentBuffer,
      texture: primitive.texture,
      normalTexture: primitive.normalTexture?.image,
      occlusionTexture: primitive.occlusionTexture?.image,
      emissiveTexture: primitive.emissiveTexture?.image,
      metallicRoughnessTexture: primitive.metallicRoughnessTexture?.image,
      normalScale: primitive.normalTexture?.strength ?? 1,
      occlusionStrength: primitive.occlusionTexture?.strength ?? 1,
      metallic: primitive.metallic,
      roughness: primitive.roughness,
      minY,
      maxY,
      pivot,
      indexType,
    };
  };

  const setMesh = (mesh: PreviewMesh) => {
    freeParts();
    const uploaded: UploadedPart[] = [];
    try {
      for (const primitive of mesh.primitives) {
        const part = upload(primitive);
        if (part) uploaded.push(part);
      }
    } catch (error) {
      for (const part of uploaded) {
        gl.deleteBuffer(part.positionBuffer);
        gl.deleteBuffer(part.normalBuffer);
        gl.deleteBuffer(part.indexBuffer);
        if (part.uvBuffer) gl.deleteBuffer(part.uvBuffer);
        if (part.colorBuffer) gl.deleteBuffer(part.colorBuffer);
        if (part.tangentBuffer) gl.deleteBuffer(part.tangentBuffer);
      }
      throw error;
    }
    // Ground first: the reveal should read as the prop being assembled upwards.
    parts = uploaded.sort((a, b) => a.minY - b.minY);
    size = [Math.max(0.1, mesh.max[0] - mesh.min[0]), Math.max(0.1, mesh.max[1] - mesh.min[1]), Math.max(0.1, mesh.max[2] - mesh.min[2])];
    center = [(mesh.min[0] + mesh.max[0]) / 2, (mesh.min[1] + mesh.max[1]) / 2, (mesh.min[2] + mesh.max[2]) / 2];
    builtBottom = mesh.min[1];
    builtTop = mesh.max[1];
    // Tall props take a little longer to assemble, but never so long that the panel feels stuck.
    buildDuration = clamp(1.35 + size[1] * 0.07, 1.5, 2.8);
    writeCircles(Math.max(size[0], size[2]) * 0.62);
    replay();
  };

  /** Uploads decoded images; the mesh's UVs and material indices were already read from the GLB. */
  const setTextures = (sources: Array<TexImageSource | null>, wraps: Array<{ wrapS?: number; wrapT?: number }> = []) => {
    freeTextures();
    sampleTriTint(sources[0]);
    for (const [index, source] of sources.entries()) {
      const texture = source ? gl.createTexture() : null;
      if (!source || !texture) {
        textures.push(null);
        continue;
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      // Tiled detail maps repeat around the cylinder; front-projected reference atlases clamp
      // so their edge pixels do not wrap onto the opposite side. WebGL1 also requires a
      // power-of-two image before it will accept REPEAT.
      const width = Number((source as { width?: number }).width) || 1;
      const height = Number((source as { height?: number }).height) || 1;
      const pot = (value: number) => (value & (value - 1)) === 0;
      const repeat = Boolean(gl2) || (pot(width) && pot(height));
      const wrapS = wraps[index]?.wrapS === gl.CLAMP_TO_EDGE || !repeat ? gl.CLAMP_TO_EDGE : gl.REPEAT;
      const wrapT = wraps[index]?.wrapT === gl.CLAMP_TO_EDGE || !repeat ? gl.CLAMP_TO_EDGE : gl.REPEAT;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      // Mipmaps keep a 1024 px map from shimmering once the model is small on screen. Without
      // them the grain, weave and normal detail alias into noise at a distance, which is most of
      // why the preview read as muddy next to the baked maps. WebGL1 needs a power-of-two image
      // before it will build them.
      const mipmapped = Boolean(gl2) || (pot(width) && pot(height));
      if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      if (mipmapped && anisotropyExtension && maxAnisotropy > 1) {
        gl.texParameterf(gl.TEXTURE_2D, anisotropyExtension.TEXTURE_MAX_ANISOTROPY_EXT, maxAnisotropy);
      }
      textures.push(texture);
    }
    lastRender = -Infinity;
    schedule();
  };

  const replay = () => {
    buildStart = performance.now();
    if (pausedAt !== null) pausedAt = buildStart;
    building = true;
    reported = -1;
  };

  const resize = () => {
    // Render above the panel's own resolution so a 1× display still gets supersampled edges, and
    // above 1× device pixels on a high-DPI panel so the baked detail is not thrown away. The cap
    // keeps a maximised window from asking a modest GPU for tens of megapixels.
    const ratio = Math.min(render.cap, Math.max(render.floor, window.devicePixelRatio || 1));
    let width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    let height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    const budget = 4_000_000;
    if (width * height > budget) {
      const shrink = Math.sqrt(budget / (width * height));
      width = Math.max(1, Math.round(width * shrink));
      height = Math.max(1, Math.round(height * shrink));
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  };

  const schedule = () => {
    if (!disposed && !frame && intersecting && focused && !document.hidden) frame = requestAnimationFrame(draw);
  };
  const refreshVisibility = () => {
    const now = performance.now();
    if (document.hidden || !intersecting || !focused) {
      if (pausedAt === null) pausedAt = now;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    } else {
      if (pausedAt !== null && building) buildStart += now - pausedAt;
      pausedAt = null;
      last = now;
      lastRender = -Infinity;
      schedule();
    }
  };

  const draw = (now: number) => {
    frame = 0;
    if (disposed || document.hidden || !intersecting || !focused) return;
    schedule();
    // Draw at the machine's refresh instead of a flat 30 fps: the orbit and the build reveal are
    // the first thing anyone sees, and a slow preview reads as a slow generator.
    if (now - lastRender < 1000 / render.fps - 0.1) return;
    lastRender = now;
    const delta = Math.min(0.1, (now - last) / 1000);
    last = now;
    resize();

    // Fit the real bounding sphere, against the narrower of the two field of view angles.
    // Using the largest axis instead cropped the corners of wide props such as a cottage.
    const sphere = 0.5 * Math.hypot(size[0], size[1], size[2]);
    const aspect = canvas.width / Math.max(1, canvas.height);
    const halfV = (30 * Math.PI) / 360;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    // A little extra room: the orbit is pitched, so a tall prop's top would otherwise
    // graze the crop even though its centre sphere technically fits.
    const distance = (sphere / Math.sin(Math.min(halfV, halfH))) * 1.12 / zoom;
    // The model turns faster while it is being built, then settles into a slow display orbit.
    if (autoRotate) yaw += delta * (building ? 0.55 : 0.32);
    const eye: Vec3 = [
      center[0] + Math.sin(yaw) * Math.cos(pitch) * distance,
      center[1] + Math.sin(pitch) * distance,
      center[2] + Math.cos(yaw) * Math.cos(pitch) * distance,
    ];
    const eyeTarget: Vec3 = [center[0], center[1], center[2]];
    const projection = perspective((30 * Math.PI) / 180, aspect, distance * 0.02, distance * 12);
    const view = lookAt(eye, eyeTarget, [0, 1, 0]);
    const mvp = multiply(projection, view);
    lastMvp = mvp;
    lastWidth = canvas.width;
    lastHeight = canvas.height;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    // Pedestal rings sit on the floor and give the model a place to stand.
    gl.useProgram(lineProgram);
    gl.uniformMatrix4fv(lineUniforms.mvp, false, mvp);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, circleBuffer);
    gl.enableVertexAttribArray(linePosition);
    gl.vertexAttribPointer(linePosition, 3, gl.FLOAT, false, 0, 0);
    gl.uniform4f(lineUniforms.color, 0.42, 0.62, 0.95, 0.22);
    gl.drawArrays(gl.LINES, 0, circleCount);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // The build front sweeps from just under the floor to just above the tallest part, so
    // the prop is printed from the ground up and the last frame always shows the whole model.
    const elapsed = (now - buildStart) / 1000;
    const timeline = building ? clamp(elapsed / buildDuration, 0, 1) : 1;
    const sweep = easeInOutCubic(timeline);
    const bandEdge = Math.max(0.3, (builtTop - builtBottom) * 0.1);
    const front = building ? lerp(builtBottom, builtTop + bandEdge, sweep) : builtTop + bandEdge * 2;

    gl.useProgram(program);
    gl.uniformMatrix4fv(uniforms.mvp, false, mvp);
    gl.uniform3f(uniforms.eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(uniforms.front, front);
    gl.uniform1f(uniforms.edge, bandEdge);
    gl.uniform1f(uniforms.hot, building ? 1 : 0);
    gl.uniform1f(uniforms.triplanar, previewMode === "triplanar" ? 1 : 0);
    gl.uniform3f(uniforms.triTint, triTint[0], triTint[1], triTint[2]);
    gl.uniform1f(uniforms.hasTriTint, triTintReady ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(uniforms.tex, 0);
    gl.uniform1i(uniforms.normalTex, 1);
    gl.uniform1i(uniforms.aoTex, 2);
    gl.uniform1i(uniforms.emissiveTex, 3);
    gl.uniform1i(uniforms.mrTex, 4);

    let settled = 0;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      // A part settles as the front clears its own band: it grows from 94% and drops the last
      // few tenths of a stud into place, instead of flying in from somewhere else entirely.
      const ownBand = Math.max(0.35, part.maxY - part.minY);
      const progress = building ? clamp((front - part.minY) / ownBand, 0, 1) : 1;
      if (progress >= 1) settled += 1;
      const eased = easeOutCubic(progress);
      // A part arrives small and turned, slides up as it grows, and spins square into its slot.
      const settle = (1 - eased) * (0.4 + Math.min(0.9, ownBand * 0.5));
      const lift = -settle;
      const scale = 0.55 + 0.45 * eased;
      const spin = (1 - eased) * Math.PI * 0.6;

      gl.bindBuffer(gl.ARRAY_BUFFER, part.positionBuffer);
      gl.enableVertexAttribArray(attributes.position);
      gl.vertexAttribPointer(attributes.position, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.normalBuffer);
      gl.enableVertexAttribArray(attributes.normal);
      gl.vertexAttribPointer(attributes.normal, 3, gl.FLOAT, false, 0, 0);
      if (part.colorBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.colorBuffer);
        gl.enableVertexAttribArray(attributes.color);
        gl.vertexAttribPointer(attributes.color, 3, gl.FLOAT, false, 0, 0);
        gl.uniform1f(uniforms.hasCol, 1);
      } else {
        gl.disableVertexAttribArray(attributes.color);
        gl.uniform1f(uniforms.hasCol, 0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.indexBuffer);

      if (part.uvBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.uvBuffer);
        gl.enableVertexAttribArray(attributes.uv);
        gl.vertexAttribPointer(attributes.uv, 2, gl.FLOAT, false, 0, 0);
      } else {
        gl.disableVertexAttribArray(attributes.uv);
      }
      if (part.tangentBuffer && part.uvBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.tangentBuffer);
        gl.enableVertexAttribArray(attributes.tangent);
        gl.vertexAttribPointer(attributes.tangent, 4, gl.FLOAT, false, 0, 0);
      } else {
        gl.disableVertexAttribArray(attributes.tangent);
      }

      // Each material can carry a base, normal, AO, emissive and metallic-roughness map. They
      // share the same UV set; the original viewer only sampled one of them, which is why the
      // in-app render stayed flat while the side viewer showed the normal and glow maps.
      const useTexture = (unit: number, image: number | undefined, location: WebGLUniformLocation | null): boolean => {
        const texture = image !== undefined ? textures[image] : null;
        gl.activeTexture(gl.TEXTURE0 + unit);
        if (texture) gl.bindTexture(gl.TEXTURE_2D, texture);
        if (location) gl.uniform1f(location, texture ? 1 : 0);
        return Boolean(texture);
      };
      if (part.uvBuffer) useTexture(0, part.texture, uniforms.hasTex);
      else gl.uniform1f(uniforms.hasTex, 0);
      const hasNormal = Boolean(part.uvBuffer && part.tangentBuffer) && useTexture(1, part.normalTexture, uniforms.hasNormal);
      useTexture(2, part.occlusionTexture, uniforms.hasAo);
      useTexture(3, part.emissiveTexture, uniforms.hasEmissive);
      useTexture(4, part.metallicRoughnessTexture, uniforms.hasMr);

      gl.uniform3f(uniforms.offset, 0, lift, 0);
      gl.uniform3f(uniforms.pivot, part.pivot[0], part.pivot[1], part.pivot[2]);
      gl.uniform1f(uniforms.scale, scale);
      gl.uniform1f(uniforms.spin, spin);
      gl.uniform3f(uniforms.color, part.color[0], part.color[1], part.color[2]);
      gl.uniform3f(uniforms.emissive, part.emissive[0], part.emissive[1], part.emissive[2]);
      gl.uniform1f(uniforms.hasNormal, hasNormal ? 1 : 0);
      gl.uniform1f(uniforms.normalScale, part.normalScale);
      gl.uniform1f(uniforms.occlusionStrength, part.occlusionStrength);
      gl.uniform1f(uniforms.metallic, part.metallic);
      gl.uniform1f(uniforms.roughness, part.roughness);
      gl.uniform1f(uniforms.flat, 0);
      gl.drawElements(gl.TRIANGLES, part.indexCount, part.indexType, 0);
    }

    if (onStatus) {
      const bucket = Math.round(timeline * 50) / 50;
      if (bucket !== reported) {
        reported = bucket;
        onStatus({ building: building && timeline < 1, progress: timeline });
      }
    }
    if (building && (timeline >= 1 || settled === parts.length)) building = false;
  };

  const pickUv = (clientX: number, clientY: number): { u: number; v: number } | null => {
    if (!lastMvp || lastWidth < 1 || lastHeight < 1) return null;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    const depth = gl.createRenderbuffer();
    if (!texture || !framebuffer || !depth) {
      if (texture) gl.deleteTexture(texture);
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      if (depth) gl.deleteRenderbuffer(depth);
      return null;
    }
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, lastWidth, lastHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, lastWidth, lastHeight);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;

      gl.viewport(0, 0, lastWidth, lastHeight);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.useProgram(pickProgram);
      gl.uniformMatrix4fv(pickMvp, false, lastMvp);
      for (const part of parts) {
        if (!part.uvBuffer) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, part.positionBuffer);
        gl.enableVertexAttribArray(pickPosition);
        gl.vertexAttribPointer(pickPosition, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, part.uvBuffer);
        gl.enableVertexAttribArray(pickUvAttribute);
        gl.vertexAttribPointer(pickUvAttribute, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.indexBuffer);
        gl.drawElements(gl.TRIANGLES, part.indexCount, part.indexType, 0);
      }

      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(lastWidth - 1, Math.floor(((clientX - rect.left) / Math.max(1, rect.width)) * lastWidth)));
      const y = Math.max(0, Math.min(lastHeight - 1, Math.floor(((rect.bottom - clientY) / Math.max(1, rect.height)) * lastHeight)));
      const pixel = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (pixel[3] === 0) return null;
      return { u: pixel[0] / 255, v: pixel[1] / 255 };
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteRenderbuffer(depth);
      gl.deleteTexture(texture);
      gl.viewport(0, 0, canvas.width, canvas.height);
      lastRender = -Infinity;
      schedule();
    }
  };

  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => resize()) : null;
  observer?.observe(canvas);
  const visibilityObserver = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    intersecting = entry.isIntersecting;
    refreshVisibility();
  }) : null;
  visibilityObserver?.observe(canvas);
  const onVisibility = () => {
    focused = !document.hidden && document.hasFocus();
    refreshVisibility();
  };
  const onFocus = () => {
    focused = true;
    refreshVisibility();
  };
  const onBlur = () => {
    focused = false;
    refreshVisibility();
  };
  document.addEventListener("visibilitychange", onVisibility);
  // The orbit is a preview, not part of a build. Pause it when the app is behind another
  // window so it does not compete with the foreground app or the local 3D process for GPU/CPU.
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  refreshVisibility();

  return {
    setMesh,
    setTextures,
    setPreviewMode: (mode) => { previewMode = mode; },
    replay,
    resetView: () => { yaw = homeYaw; pitch = homePitch; zoom = 1; },
    orbit: (dx: number, dy: number) => {
      yaw -= dx * 0.008;
      pitch = clamp(pitch + dy * 0.006, -0.2, 1.25);
    },
    zoom: (delta: number) => {
      zoom = clamp(zoom * Math.exp(-delta * 0.0015), 0.45, 3.2);
    },
    pickUv,
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      visibilityObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      freeParts();
      freeTextures();
      gl.deleteBuffer(circleBuffer);
      gl.deleteProgram(program);
      gl.deleteProgram(lineProgram);
      gl.deleteProgram(pickProgram);
    },
  };
}

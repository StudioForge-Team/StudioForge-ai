/**
 * Message types shared by the Electron main process and the disposable mesh CPU process.
 *
 * Shape inference, the xatlas unwrap and the multi-megapixel surface bake are pure CPU work. They
 * used to run on the main process, which cannot answer window messages while they run, so Windows
 * reported the app as "Not Responding". They now travel over this protocol to a utility process.
 */
import type { ModelStyle, OwnModel } from "./ownVoxelModel";
import type { MakerResult } from "./meshMaker";
import type { StudyApplication } from "./subjectStudy";
import type { RgbaImage, Texture360Views } from "./meshTexture";
import type { SurfaceTextureOptions, SurfaceTextureResult } from "./surfaceTexture";
import type { TextureMapInspection, TextureQualityReport } from "./meshTextureQa";
import type { TextureModelOptions, TextureModelResult } from "./textureModel";
import type { AtlasUnwrapOptions, AtlasUnwrapResult } from "./meshAtlas";

export type MeshShapeJob = {
  type: "shape";
  model: OwnModel;
  prompt: string;
  detail: string;
  style: ModelStyle;
  silhouette?: ArrayLike<number>;
  imageTint?: [number, number, number] | null;
  textureInput?: ArrayLike<number>;
  hull?: ArrayLike<number>;
  imageInput?: ArrayLike<number>;
  study?: StudyApplication | null;
  variationSeed?: number;
  /** True for an uploaded image: trace its silhouette instead of a prompt archetype. */
  referencePriority?: boolean;
  /** A higher-resolution front mask for the silhouette volume. */
  shapeSilhouette?: ArrayLike<number>;
  shapeSilhouetteSize?: number;
  /** Trace a painted text reference instead of letting the plan own the shape. */
  preferReferenceShape?: boolean;
  /** A generated text reference exists; a recognised plan owns composition. */
  preferPlan?: boolean;
  /** Prompt shape prior for generated/text references; uploaded images keep their exact path. */
  applyCoarse?: boolean;
  /** Optional monocular-depth relief aligned to the higher-resolution shape silhouette. */
  relief?: ArrayLike<number>;
};

export type MeshTextureJob = {
  type: "texture";
  glb: Uint8Array;
  prompt: string;
  options: SurfaceTextureOptions;
};

export type MeshTextureModelJob = {
  type: "textureModel";
  glb: Uint8Array;
  prompt: string;
  options: TextureModelOptions;
};

/** The QA pass reads the written GLB and its maps; it belongs beside the bake, not on the UI thread. */
export type MeshTextureQaJob = {
  type: "verifyTexture";
  glb: Uint8Array;
  size?: number;
};

/** xatlas is CPU-only and can take tens of seconds, so it must not run on the window thread. */
export type MeshAtlasJob = {
  type: "atlas";
  glb: Uint8Array;
  options: AtlasUnwrapOptions;
};

export type MeshCpuJob = MeshShapeJob | MeshTextureJob | MeshTextureModelJob | MeshTextureQaJob | MeshAtlasJob;
export type MeshCpuRequest = MeshCpuJob & { id: number };

export type ShapePayload = Omit<MakerResult, "glb"> & { glb: Uint8Array };
export type TexturePayload = Omit<SurfaceTextureResult, "glb"> & { glb: Uint8Array };
export type TextureModelPayload = Omit<TextureModelResult, "glb" | "baseGlb"> & {
  glb: Uint8Array;
  baseGlb: Uint8Array;
};
export type TextureQaPayload = {
  report: TextureQualityReport;
  diagnostic: string | null;
  maps: TextureMapInspection;
  /** Base64 of the albedo map embedded in the GLB, for the result panel. */
  preview: string | null;
};
export type AtlasPayload = Omit<AtlasUnwrapResult, "glb"> & { glb: Uint8Array };

export type MeshCpuResponse =
  | { id: number; ok: true; kind: "shape"; result: ShapePayload }
  | { id: number; ok: true; kind: "texture"; result: TexturePayload }
  | { id: number; ok: true; kind: "textureModel"; result: TextureModelPayload }
  | { id: number; ok: true; kind: "verifyTexture"; result: TextureQaPayload }
  | { id: number; ok: true; kind: "atlas"; result: AtlasPayload }
  | { id: number; ok: false; message: string };

/** Structured-clone-safe copies of the image inputs used by the texture bake. */
export type SerializableTextureOptions = Omit<
  SurfaceTextureOptions,
  "views360" | "reference"
> & {
  views360?: Texture360Views;
  reference?: RgbaImage;
};

export type { ModelStyle, OwnModel, StudyApplication, Texture360Views, RgbaImage };

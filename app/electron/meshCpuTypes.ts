/**
 * Message types shared by the Electron main process and the disposable mesh CPU process.
 *
 * Shape inference and the multi-megapixel surface bake are pure CPU work. They used to run on the
 * main process, which cannot answer window messages while they run, so Windows reported the app
 * as "Not Responding". They now travel over this protocol to a utility process instead.
 */
import type { ModelStyle, OwnModel } from "./ownVoxelModel";
import type { MakerResult } from "./meshMaker";
import type { StudyApplication } from "./subjectStudy";
import type { RgbaImage, Texture360Views } from "./meshTexture";
import type { SurfaceTextureOptions, SurfaceTextureResult } from "./surfaceTexture";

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
};

export type MeshTextureJob = {
  type: "texture";
  glb: Uint8Array;
  prompt: string;
  options: SurfaceTextureOptions;
};

export type MeshCpuJob = MeshShapeJob | MeshTextureJob;
export type MeshCpuRequest = MeshCpuJob & { id: number };

export type ShapePayload = Omit<MakerResult, "glb"> & { glb: Uint8Array };
export type TexturePayload = Omit<SurfaceTextureResult, "glb"> & { glb: Uint8Array };

export type MeshCpuResponse =
  | { id: number; ok: true; kind: "shape"; result: ShapePayload }
  | { id: number; ok: true; kind: "texture"; result: TexturePayload }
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

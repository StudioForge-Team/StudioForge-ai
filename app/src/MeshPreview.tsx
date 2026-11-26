import { useEffect, useRef, useState } from "react";
import { decodeBase64, parseGlb } from "./glb";
import { Icon } from "./icons";
import { createMeshViewer, type MeshViewer } from "./meshViewer";

type Props = {
  /** Base64 GLB payload from the main process. */
  glb: string;
  /** Changes for every new build, so the assembly animation replays. */
  buildKey: number;
  size?: { x: number; y: number; z: number };
};

/**
 * The generator's viewport: draws the model that was just built and plays the assembly
 * animation. It owns no application state — give it new bytes and it rebuilds the scene.
 */
export function MeshPreview({ glb, buildKey, size }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<MeshViewer | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"mounting" | "building" | "ready">("mounting");
  const [progress, setProgress] = useState(0);
  const [previewMode, setPreviewMode] = useState<"uv" | "triplanar">("uv");

  useEffect(() => {
    viewerRef.current?.setPreviewMode(previewMode);
  }, [previewMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let viewer: MeshViewer | null = null;
    try {
      viewer = createMeshViewer(canvas, (status) => {
        setPhase(status.building ? "building" : "ready");
        setProgress(status.progress);
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The viewport could not start.");
      return;
    }
    if (!viewer) {
      setError("This window cannot draw 3D: WebGL is unavailable.");
      return;
    }
    viewerRef.current = viewer;
    return () => {
      viewer?.dispose();
      viewerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    let active = true;
    let mesh: ReturnType<typeof parseGlb>;
    try {
      mesh = parseGlb(decodeBase64(glb));
      viewer.setTextures([]);
      viewer.setMesh(mesh);
      // A compact, inspectable record of which maps the app actually loaded. This is what the
      // visual verification harness reads; it is not a substitute for drawing them.
      const maps = mesh.primitives.reduce(
        (total, primitive) => ({
          base: total.base + (primitive.texture !== undefined ? 1 : 0),
          normal: total.normal + (primitive.normalTexture ? 1 : 0),
          ao: total.ao + (primitive.occlusionTexture ? 1 : 0),
          emissive: total.emissive + (primitive.emissiveTexture ? 1 : 0),
        }),
        { base: 0, normal: 0, ao: 0, emissive: 0 },
      );
      if (canvasRef.current) {
        canvasRef.current.dataset.pbr = `base:${maps.base},normal:${maps.normal},ao:${maps.ao},emissive:${maps.emissive},images:${mesh.images.length}`;
      }
      setError("");
      setPhase("building");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That mesh could not be shown.");
      return;
    }
    // Detail textures are decoded in the background so the model appears immediately.
    if (mesh.images.length > 0) {
      void Promise.all(mesh.images.map((image) =>
        createImageBitmap(new Blob([image.bytes.slice().buffer as ArrayBuffer], { type: image.mimeType })).catch(() => null),
      )).then((bitmaps) => {
        if (!active || !viewerRef.current) {
          for (const bitmap of bitmaps) bitmap?.close();
          return;
        }
        viewerRef.current.setTextures(bitmaps, mesh.images);
        if (canvasRef.current) canvasRef.current.dataset.textures = `ready:${bitmaps.filter(Boolean).length}/${bitmaps.length}`;
      });
    }
    return () => {
      active = false;
    };
    // buildKey is part of the dependency list so rebuilding the same prompt replays the reveal.
  }, [glb, buildKey]);

  if (error) {
    return (
      <div className="mesh-viewport mesh-viewport-error" role="status">
        <span>Preview unavailable</span>
        <p className="muted small">{error}</p>
      </div>
    );
  }

  return (
    <div className="mesh-viewport">
      <canvas
        ref={canvasRef}
        className="mesh-canvas"
        aria-label={`3D preview of the generated model${size ? `, ${size.x} by ${size.y} by ${size.z} studs` : ""}`}
        onPointerDown={(event) => {
          drag.current = {
            x: event.clientX,
            y: event.clientY,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current) return;
          const dx = event.clientX - current.x;
          const dy = event.clientY - current.y;
          current.x = event.clientX;
          current.y = event.clientY;
          viewerRef.current?.orbit(dx, dy);
        }}
        onPointerUp={(event) => {
          drag.current = null;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onWheel={(event) => {
          event.preventDefault();
          viewerRef.current?.zoom(event.deltaY);
        }}
      />
      <div className="mesh-viewport-top">
        <span className={`mesh-chip ${phase === "building" ? "live" : ""}`}>
          {phase === "building" ? "Assembling" : phase === "ready" ? "Preview" : "Loading"}
        </span>
      </div>
      <div className="mesh-viewport-actions">
        <button
          type="button"
          className={previewMode === "triplanar" ? "on" : ""}
          aria-pressed={previewMode === "triplanar"}
          title="Preview the material in world space without UV seams; exports keep the baked atlas"
          onClick={() => setPreviewMode((mode) => mode === "uv" ? "triplanar" : "uv")}
        ><Icon name="sparkles" size={12} />{previewMode === "triplanar" ? "Triplanar preview" : "UV preview"}</button>
        <button type="button" onClick={() => viewerRef.current?.replay()} disabled={phase === "mounting"}><Icon name="play" size={12} />Replay build</button>
        <button type="button" onClick={() => viewerRef.current?.resetView()} disabled={phase === "mounting"}><Icon name="refresh" size={12} />Reset view</button>
      </div>
      {phase === "building" && (
        <div className="mesh-build-track" aria-hidden="true">
          <span style={{ width: `${Math.max(3, Math.round(progress * 100))}%` }} />
        </div>
      )}
      <div className="mesh-viewport-foot">
        <span className="muted small">Drag to orbit · scroll to zoom</span>
        {size && (
          <span className="mesh-size">
            {size.x.toFixed(1)} × {size.y.toFixed(1)} × {size.z.toFixed(1)} studs
          </span>
        )}
      </div>
    </div>
  );
}

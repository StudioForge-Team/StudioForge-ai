import assert from "node:assert/strict";
import test from "node:test";
import { isGpuRuntimeError, loadOrtModule, sdxsSupported } from "../dist-electron/ortRuntime.js";

test("SDXS and its ONNX runtime are gated to Windows", () => {
  assert.equal(sdxsSupported("win32"), true);
  assert.equal(sdxsSupported("darwin"), false);
  assert.equal(sdxsSupported("linux"), false);
  // Importing the main process on macOS must not require the Darwin ONNX binary that the
  // macOS installer deliberately excludes.
  assert.equal(loadOrtModule("darwin"), null);
  assert.equal(loadOrtModule("linux"), null);
});

test("recognizes the WebGPU device-loss error that happens while downloading a result", () => {
  const message = "onnxruntime::webgpu::BufferManager::Download map_async_result.status == "
    + "wgpu::MapAsyncStatus::Success was false, status value: 4, message: [Device] is lost.";
  assert.equal(isGpuRuntimeError(new Error(message)), true);
  assert.equal(isGpuRuntimeError(new Error("wgpu::MapAsyncStatus::Success was false")), true);
});

test("does not retry ordinary model errors on the CPU", () => {
  assert.equal(isGpuRuntimeError(new Error("The model file is missing.")), false);
  assert.equal(isGpuRuntimeError("The local model returned an empty surface."), false);
});

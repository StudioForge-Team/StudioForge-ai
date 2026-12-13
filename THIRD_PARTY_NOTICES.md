# Third-party assets in StudioForge AI

## SDXS-512-DreamShaper (ONNX export)
Source: https://huggingface.co/blinkfy/CVClass-SDXS-ONNX
License: CreativeML Open RAIL++-M. The license text is included in LICENSE-SDXS.txt.
The model is used locally for back-view and texture generation. It is redistributed with the
installer under the terms of that license; use-based restrictions still apply.

## U²-Net-p
Source: https://huggingface.co/edgetools/u2netp
License: Apache License 2.0. The license text is included in LICENSE-APACHE-2.0.txt.

## Training corpus cache
The bundled scenes cache is derived from Cap3D (licensed under the Open Data Commons
Attribution License 1.0), Objaverse, and Amazon Berkeley Objects (CC BY 4.0). Attribution and
license links:
- Cap3D: https://github.com/crockwell/Cap3D
- Objaverse: https://objaverse.allenai.org/
- Amazon Berkeley Objects: https://amazon-berkeley-objects.s3.amazonaws.com/index.html
The cache is provided for local training only. Individual source objects keep their own licenses.

## luau-parser
Source: https://github.com/Uav3537/luau-parser
License: ISC. It is used by the app and the benchmark for Luau syntax checks.

## @luau-rs/luau
Source: https://github.com/luau-rs/luau
License: MIT. It is a development/test dependency used by the recipe runtime harness; it is not
shipped in the installer.

## rbx-dom
Source: https://github.com/rojo-rbx/rbx-dom and https://github.com/Unreal-Works/rbx-dom-napi
License: MIT. The Node bindings are used locally to read Roblox place and toolbox files for
Forge AI training data. No Roblox file is sent off the PC.

## Models included
The installer contains only StudioForge's own trained model and its redistributable 2D texture
and matte support files.

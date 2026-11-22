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

## Models included
The installer contains only StudioForge's own trained model and its redistributable 2D texture
and matte support files.

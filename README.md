# StudioForge AI 0.1.2

Private Windows installer for StudioForge AI.

## Download

Open the **Releases** page and download:

- `StudioForge.AI.Setup.0.1.2.exe` — Windows x64 installer, **1,086,270,894 bytes**
- `StudioForge.AI.Setup.0.1.2.exe.blockmap` — update blockmap
- `latest.yml` — update metadata
- `THIRD_PARTY_NOTICES.md` — bundled asset notices

SHA-256 for the installer is in `SHA256SUMS.txt`.

## What is included

The installer contains the StudioForge-owned 35,666-step 3D model, the portable Python/PyTorch runtime, the SDXS-512 texture pack, u2netp, the training corpus cache and own-unet checkpoint, and the license/notice files. It does not contain Hunyuan3D, TripoSR/TripoSG, a Pollinations mesh path, or an AI part designer.

The production update feed is unset in this build. `latest.yml` and the blockmap are included so a private update feed can be configured later without rebuilding the installer.

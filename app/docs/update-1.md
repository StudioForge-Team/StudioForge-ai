> **Security notice:** these are historical 0.1.16 notes. The installer links are the old owner-key build; do not publish or download them. The secure relay installer is not posted yet.

**StudioForge is an AI game maker for Roblox Studio.** Describe the game, system, interface or asset you want. StudioForge plans it, writes the Luau, builds it in Studio, generates assets locally, and verifies the result — inside the place you already have open.

## Update 1

Version 0.1.16 adds cloud saves, light appearances, Aurora, the new save dialog and a calmer reading surface. It ships for **Windows and macOS**; both builds are attached to this release.

### What's new

- **Cloud saves.** Chats and settings restore through an email-code sign-in, with a progress dialog while the save uploads.
- **Light appearances.** Every preset got its own light palette instead of one shared grey mode.
- **Aurora.** A turquoise-over-black preset, redeemable by signing in.
- **Save dialog.** Paper editorial styling, with the upload built into the flow.
- **Reading surface.** Assistant replies became prose instead of boxed bubbles, with real code and table styling.

### Install on Windows

1. Download **StudioForge.Installer.exe** below.
2. Run the installer and launch **StudioForge AI** from the Start menu or desktop shortcut.
3. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

The installer is unsigned, so Windows SmartScreen may warn on first run. Choose **More info → Run anyway**. The installer is self-contained: the 3D model, texture model, portable runtime and training cache install with the app.

### Install on macOS

1. Download the build for your Mac: **StudioForge-0.1.16-arm64.dmg** for Apple Silicon or **StudioForge-0.1.16-x64.dmg** for Intel.
2. Open the `.dmg` and drag **StudioForge AI** into **Applications**.
3. macOS blocks the first launch because the build is unsigned. In Finder, right-click (or Control-click) **StudioForge AI**, choose **Open**, then confirm **Open**. You only need to do this once per install.
4. Open Roblox Studio, enable the MCP bridge, and connect from StudioForge.

Without an Apple Developer ID certificate and notarization, Squirrel.Mac refuses to apply an update, so a new version means downloading the new `.dmg` and replacing the app in Applications; chats, settings and cloud saves stay in place. Local training needs the bundled Windows Python runtime; the packaged SDXS reference-texture model stays Windows-only, and Forge 3D local training is Windows x64 only; mesh building, procedural texture painting, image and sound generation work on macOS. The Studio bridge, Luau editing, playtests, interface building and cloud saves also work on macOS.

### Requirements

- Windows 10 or 11 (64-bit), or macOS on Apple Silicon or Intel
- Roblox Studio with the MCP bridge enabled
- A model-provider API key, entered in StudioForge Settings and encrypted in the OS keychain (DPAPI on Windows, Keychain on macOS)

### Files in this release

- **Windows:** `StudioForge.Installer.exe` (1,087,074,356 bytes) — SHA-256 `93f4249de4dc3ca5bdaa8efaa48046188f8be472d20659936d6fd72d1b1f1966`
- **macOS:** `StudioForge-0.1.16-arm64.dmg` (244,302,055 bytes) and `StudioForge-0.1.16-x64.dmg` (248,378,136 bytes), plus matching `.zip` files for Squirrel.Mac
- **Checksums:** `SHA256SUMS.txt` covers the Windows installer; `latest.yml` and `latest-mac.yml` carry sha512 hashes for every file they list

Both the Windows and macOS builds are attached below.

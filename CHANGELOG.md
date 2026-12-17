# Changelog

## 0.1.29 — 2026-12-17

### Restored and fixed

- Restored the full Forge 3D modeler copy and notes that had been shortened in 0.1.28: the header explanation, reference upload guidance, multi-view description, model style and texture hints, topology details, output and footer text, result notes, and API-blocked and stale-preview messages.
- Restored the full Settings copy, including the model subtitle, popup tips, AI tool descriptions, rigging notes, and footer.
- Changed `npm test` to discover every `test/*.test.{cjs,mjs,js}` file automatically. This adds the five test files that the hand-maintained list had missed: `chatMode`, `chatRequest`, `forgeChatLearn`, `thinkingPolicy`, and `toolCallText`.
- Rewrote `KEY_SYSTEMS.md` for the keyless architecture. It no longer gives owner-key or BYOK setup steps; it documents keyless providers, optional relay secrets, privacy notes, and key safety.
- Guarded both release workflows so manual dispatch runs are build-only and cannot overwrite published release assets.
- Recorded the Windows app bundle ZIP in the release details and checksums alongside the installer, portable zip, macOS builds, and update manifests.

## 0.1.28 — 2026-12-17

### Restored and improved

- Restored the **Add-ons** tab in Settings with the Forge 3D card, Local Reference card, and 3D model import card.
- Restored the 3D model picker, pinned-model selection, Automatic mode, model import/remove/reveal actions, and live `model:changed` updates across windows.
- Restored auto-save controls, **Save now**, and the progress-save dialog.
- Restored donation totals, donation history, and the sponsor card in the Donations view, with their light-mode styles.
- Restored theme unlock notes in theme tooltips and the **Need inspiration?** prompt examples and **Pipeline and limits** details in the 3D modeler.
- Restored the 3D modeler and settings copy that had been shortened or removed.

### Models and training

- Forge 3D is the single 3D modeler target; Forge chat is a separate local training target learned from finished chats.
- Forge chat now uses only lessons learned from finished chats. Built-in patterns and game files never enter its index or prompt.
- Added trained-data publishing, manifest validation, and periodic sync. Models update only when a newer revision or a verified held-out score improvement passes validation.
- Added 32³ feature-teacher exports with prompt residual scale validation (`textFeat`, `coarseScale`).
- Kept manual model imports pinned while allowing quality-checked upgrades from the same source and automatic mode for newer exports.

### Repository and release

- Fixed the CI `npm ci` peer-dependency conflict by adding `app/.npmrc` with `legacy-peer-deps=true`.
- Updated the Windows release workflow so it builds keyless when the shared relay variables are not set, instead of failing the tag run.
- Made optional workflow artifact uploads non-blocking, and allowed manual Windows release dispatches, so a full Actions artifact quota cannot block release asset uploads.
- Removed old owner-key macOS and Windows assets from the rolling release and replaced them with keyless 0.1.28 DMG, ZIP, installer, portable zip, and update manifests.
- Refreshed release notes, README, checksums, and templates.
- Added contributing guidelines, issue and pull-request templates, Dependabot configuration, and this changelog.
- Fixed link casing and stale release values in the README.

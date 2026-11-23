# Releasing StudioForge AI

One rolling GitHub release, `studioforge`, holds every platform's installer plus the update
feeds. It stays a draft until you publish it.

## What each platform needs

| Platform | Where it is built | Why |
| --- | --- | --- |
| Windows | This repository's Windows machine (`npm run package`) | The installer bundles the bundled Python trainer runtime and the Contribute launcher, which are not committed. |
| macOS | GitHub Actions, `.github/workflows/macos-release.yml` on `macos-15` | macOS binaries cannot be cross-built from Windows. |

## Cutting a version

```bash
npm run release:prepare          # patch bump, commit, tag, push
npm run release:prepare -- minor # or a minor/major bump
```

The pushed tag starts the macOS workflow. It builds `x64` and `arm64` targets, then attaches
`StudioForge-<version>-<arch>.dmg`, the matching `.zip` (the auto-updater consumes the zip) and
`latest-mac.yml` to the `studioforge` release.

On Windows, build the installer with `npm run package`. Electron-builder now writes
`latest.yml` next to the installer because the GitHub publish target is configured. Upload
`StudioForge.Installer.exe` and `latest.yml` to the same release.

Use `macos-15`, not `macos-14`: on this account every `macos-14` job was cancelled a couple of
seconds in with no runner assigned, while `macos-15` provisioned immediately. A job that is
cancelled before any step runs is a runner-provisioning problem, not a workflow error.

`SHA256SUMS.txt` on the release still lists only the Windows installer. Update it by hand if
you want checksums for the macOS files too; the auto-update feeds carry their own sha512 hashes.

## Update feeds

The first macOS build (0.1.16, 2026-11-23) attached `StudioForge-0.1.16-{x64,arm64}.dmg`,
the matching `.zip` files and `latest-mac.yml` to the draft release, so both platforms now ship
from that one release.

`electron-updater` reads a feed per platform:

| File | Platform |
| --- | --- |
| `latest.yml` | Windows (NSIS) |
| `latest-mac.yml` | macOS (zip inside the release) |

The app decides whether an update is offered by comparing the version string. If you rebuild
without bumping the version, nobody is prompted — that is deliberate and is why
`release:prepare` bumps first.

## macOS caveats

- **Unsigned.** `electron-builder.mac.yml` sets `identity: null`, so Gatekeeper blocks the
  first launch. Users have to right-click the app and choose Open, or clear the quarantine
  attribute. Signing needs an Apple Developer certificate plus notarization credentials.
- **Auto-update on macOS needs that signature.** Squirrel.Mac refuses to apply an unsigned
  update, so until signing is in place macOS users update by downloading the new `.dmg`.
- **No trainer.** The macOS bundle deliberately excludes the bundled Python trainer runtime and
  the Contribute launcher, so training stays Windows-only. Everything else — the Studio bridge,
  the local 3D builder and cloud saves — is cross-platform.

## Publishing

The release is a draft on purpose. When the draft's assets look right, publish it in the GitHub
UI (or `gh release edit studioforge --draft=false`). Publishing makes the site's download links
and both update feeds live at once.

# Contributing to StudioForge

Thanks for helping improve StudioForge AI. This repository is maintained by StudioForge-Team.

## Report a problem

- Search existing issues first.
- Use the bug report or feature request templates.
- Do not open a public issue for a security problem. Follow [SECURITY.md](SECURITY.md).
- Never include API keys, session tokens, or private place contents in an issue, screenshot, or log.

## Development setup

Requirements: Node.js 22 or newer, npm, and Python 3 with `numpy` and `torch` for the trainer reference tests.

```bash
cd app
npm ci
npm run typecheck
npm test
npm run build
```

`npm ci` reads `app/.npmrc`, which sets `legacy-peer-deps=true`. The test suite uses Node's built-in test runner.

Windows packaging needs the local trainer runtime under `app/trainer/runtime/` and the private bundled assets. Contributors on macOS or Linux can run the typecheck, tests, renderer build, and `forge:pack:self-test`.

## Pull requests

1. Make one focused change per pull request.
2. Keep commits small and describe why the change is needed.
3. Run the smallest useful check before opening the pull request, normally `npm run typecheck` and the focused tests. Run `npm test` for shared logic.
4. Update documentation when behavior, commands, or public APIs change.
5. Do not commit generated builds, logs, screenshots, local model weights created by tests, or files ignored by `.gitignore`.

## Code style

- TypeScript is strict. Keep renderer code compatible with the existing React function-component style.
- Main-process code must not block the Electron main thread for long work; use the existing worker or child-process paths.
- Do not add telemetry or send user data off the PC without explicit user action.
- Keep owner keys and relay tokens out of source, commits, logs, and packaged releases. Public builds must be keyless or use the shared relay configuration.

## License

StudioForge is proprietary software. See [LICENSE](LICENSE). By contributing, you agree that your contribution may be used and distributed as part of StudioForge.

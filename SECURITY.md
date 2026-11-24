# Security policy

StudioForge AI is a local-first desktop app for Roblox Studio. Provider keys and session tokens
are stored on the user's machine, and the app sends no telemetry.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability
reporting:

https://github.com/j9smilesss-spec/StudioForge-ai/security/advisories/new

Include the StudioForge AI version, the platform, the steps to reproduce, and the impact. Reports
are read by the maintainer, and a fix is prepared before any public disclosure.

## Scope

- The StudioForge AI desktop app, its Electron main process and renderer, and the packaged helpers.
- The installers and update artifacts published from this repository.

Roblox Studio, model-provider APIs, and third-party dependencies are out of scope; report those to
the upstream project. Do not include API keys, access tokens, or private place contents in a report.

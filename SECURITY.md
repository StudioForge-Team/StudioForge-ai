# Security policy

StudioForge AI is a local-first desktop app for Roblox Studio. Provider keys and session tokens
are stored on the user's machine, and the app sends no telemetry.

## Protections in the app

- The window runs sandboxed with context isolation, no Node.js access and a strict content policy.
  Only the app's own page can load in the main frame; links open in the browser.
- Every IPC action checks the sender page. Only the app's own renderer (or the local dev server
  while developing) can call the app's actions; any other frame is refused.
- Only clipboard access is granted to the page. Camera, microphone, notifications and other
  permissions are denied.
- Account sessions are encrypted with the operating system's keystore (Electron safeStorage).
- Owner API keys and mailer settings are never packed into public installers. The pack check fails
  the build if they appear.
- Forge V1.0 chat (StudioForge's own student model) and the Local AI teacher (Qwen2.5 Coder
  1.5B, teacher-only) run only on loopback addresses (`127.0.0.1`, ports 11435 and 11436). Both
  local servers require a per-user key made from 32 random bytes in
  `%LOCALAPPDATA%\StudioForge\local-engine.key`. The app passes the key by environment, not the
  command line: `STUDIOFORGE_ENGINE_KEY` for the own-model student server, and `LLAMA_API_KEY`
  for llama-server. Web pages and programs that do not have the key cannot use either server. A
  program running as your Windows user can read the key file, as the app does; keep your Windows
  account and PC secure. Before the app reuses a server on port 11435 or 11436, it checks that it
  refuses a request with no key, accepts this key and lists the expected model (`forge-own-v1` on
  11435; the Qwen teacher alias on 11436). An older keyless engine, a Qwen reply on the chat port
  or another program on the port is refused with a clear error. If the key file cannot be written,
  the server does not start. Delete the key file to make a new key when the app is closed.
- The shared relay keeps provider keys in Cloudflare secrets. It refuses requests without the
  relay token, limits the request body size, rate-limits each IP to 60 requests a minute (the
  `RATE_LIMITER` binding in `relay-worker/wrangler.toml`; it takes effect after the next
  `wrangler deploy`), and removes its key from upstream error text.

## If you run your own cloud server

- Never open ports 11435 or 11436 to the internet. Keep them on `127.0.0.1`. Do not share the
  `local-engine.key` file with a cloud server; give the server its own key.
- Put one public HTTPS address in front of your service, with a login or API key and a per-user
  rate limit. A secure tunnel or reverse proxy can do this.
- Run the service as a standard user, not an administrator, and keep Windows and llama.cpp
  updated.
- Use a hosted payment page (for example Stripe or PayPal) so card data never touches your
  server. Check the payment on your server before you unlock access, and give each buyer a limit.
- Keep secrets in environment variables or local secret files, never in the repository or logs.
  Do not share your `local-engine.key`, `freeKeys.local`, `auth-mailer.env` or `relay.local.json`.

## Reporting a vulnerability

This repository is private, so GitHub's private vulnerability reporting form is not available.
Please do not open a public issue for a security problem. Send the report directly to the
maintainer through the private channel you used to get access to this repository.

Include the StudioForge AI version, the platform, the steps to reproduce, and the impact. Reports
are read by the maintainer, and a fix is prepared before any public disclosure.

If this repository is made public later, enable private vulnerability reporting and use the
Security tab's "Report a vulnerability" form instead.

## Scope

- The StudioForge AI desktop app, its Electron main process and renderer, and the packaged helpers.
- The installers and update artifacts published from this repository.

Roblox Studio, model-provider APIs, and third-party dependencies are out of scope; report those to
the upstream project. Do not include API keys, access tokens, or private place contents in a report.

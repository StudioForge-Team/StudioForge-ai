# StudioForge AI website

Static site for the desktop app: `index.html`, `styles.css`, `main.js`, `img/` and `fonts/`.
`node serve.mjs` previews it at `http://127.0.0.1:4173`.

## Hosting

The site is published as a Freebuff Site named **StudioForge AI**.

| Item | Value |
| --- | --- |
| Site ID | `d70fccb3-1d05-456e-a9dd-6ce30b0f3c9d` |
| Production URL | https://studioforge-ai-opcu6x.freebuff.site |
| Preview URL | https://studioforge-ai-opcu6x-preview.freebuff.site |

## Deploy

1. Stage the build folder (it is ignored by git):

   ```bash
   node app/site/build-deploy.mjs
   ```

   The script tests that the site inputs exist, then copies `index.html`, `styles.css`,
   `main.js`, `img/` and `fonts/` into `app/site/deploy-build/assets/` and writes
   `worker.mjs` and `manifest.json` beside that folder. `worker.mjs` only calls
   `env.ASSETS.fetch(request)`; `manifest.json` names it as the `esm` entrypoint and sets
   `assetsDirectory` to `assets` with `spa: false`.

2. Deploy `app/site/deploy-build/manifest.json` to the **preview** environment, check the
   preview URL, then deploy the same folder to **production** and publish it.

`deploy-build/` must stay inside the workspace and must not start with a dot, and the assets
folder must not contain hidden files, source maps or keys.

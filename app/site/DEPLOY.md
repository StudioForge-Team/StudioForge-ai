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

1. Copy the public files into a build folder:

   ```bash
   cd app/site
   rm -rf deploy-build && mkdir -p deploy-build/assets
   cp index.html styles.css main.js deploy-build/assets/
   cp -r img fonts deploy-build/assets/
   ```

2. Write `deploy-build/worker.mjs`:

   ```js
   export default {
     async fetch(request, env) {
       return env.ASSETS.fetch(request);
     },
   };
   ```

3. Write `deploy-build/manifest.json`:

   ```json
   {
     "entrypoint": "worker.mjs",
     "compatibilityDate": "2026-12-28",
     "modules": [{ "name": "worker.mjs", "type": "esm", "path": "worker.mjs" }],
     "assetsDirectory": "assets",
     "spa": false
   }
   ```

4. Deploy the build folder to the **preview** environment with `app/site/deploy-build/manifest.json`
   as the manifest, check the preview URL, then deploy the same folder to **production** and
   publish it.

`deploy-build/` is ignored by git. It must stay inside the workspace and must not start with a
dot, and the assets folder must not contain hidden files, source maps or keys.

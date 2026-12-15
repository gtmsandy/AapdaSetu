/// <reference types="vitest" />
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import cesium from 'vite-plugin-cesium';

// cesium may be hoisted to the workspace root; resolve its real location so the
// plugin can serve/copy Build/Cesium regardless of where node_modules lives.
const require = createRequire(import.meta.url);
const cesiumRoot = path.dirname(require.resolve('cesium/package.json'));
const cesiumBuildRootPath = path.join(cesiumRoot, 'Build');
const cesiumBuildPath = path.join(cesiumBuildRootPath, 'Cesium/');
const backendTarget = process.env.BACKEND_INTERNAL_URL ?? 'http://localhost:4000';

// Dev server only: when the container passes API_URL / WHEP_URL (non-default host
// ports), serve /config.js from them, mirroring docker-entrypoint.sh in the nginx
// image. Without those env vars the static public/config.js is served as before.
const runtimeConfig: Plugin = {
  name: 'runtime-config-from-env',
  apply: 'serve',
  configureServer(server) {
    const env = process.env;
    if (!env.API_URL && !env.WHEP_URL) return;
    const cfg = {
      apiUrl: env.API_URL ?? 'http://localhost:4000',
      whepUrl: env.WHEP_URL ?? 'http://localhost:8889',
      orgId: env.ORG_ID ?? 'flytbase',
      mapTiles: env.MAP_TILES ?? 'google',
      mapTerrain: env.MAP_TERRAIN ?? 'world',
      ionToken: env.CESIUM_ION_TOKEN ?? '',
    };
    server.middlewares.use('/config.js', (_req, res) => {
      res.setHeader('content-type', 'application/javascript');
      res.end(`window.__config = ${JSON.stringify(cfg)};\n`);
    });
  },
};

// Production build only: vite-plugin-cesium injects a blocking 6 MB <script src="/cesium/Cesium.js">
// into every page. Remove it; src/aapda/live/load-cesium.ts loads it when a map is first shown.
const lazyCesium: Plugin = {
  name: 'aapda-lazy-cesium',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => html.replace(/\s*<script src="\/cesium\/Cesium\.js"><\/script>/, ''),
  },
};

export default defineConfig({
  plugins: [runtimeConfig, react(), cesium({ cesiumBuildRootPath, cesiumBuildPath }), lazyCesium],
  server: {
    port: 5173,
    // Same-origin API for AapdaSetu: session cookies stay HttpOnly + SameSite=Strict
    // with no CORS credentials. In Docker the target is the backend service.
    proxy: {
      '/api': { target: backendTarget, changeOrigin: false, xfwd: true },
      '/socket.io': { target: backendTarget, ws: true, changeOrigin: false, xfwd: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
  },
});

/**
 * The 3D map engine (Cesium, about 6 MB) is loaded only when a map is shown, not on every
 * page: a person opening an invite link on a phone gets the join form without it.
 * Dev server: Vite serves `cesium` as a module, so there is nothing to load here.
 * Production build: vite.config.ts removes the eager <script>; this injects it on demand.
 */
let loading: Promise<void> | null = null;

export function loadCesium(): Promise<void> {
  const w = window as unknown as { Cesium?: unknown; CESIUM_BASE_URL?: string };
  if (!import.meta.env.PROD || w.Cesium) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    w.CESIUM_BASE_URL = '/cesium/';
    const s = document.createElement('script');
    s.src = '/cesium/Cesium.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading = null;
      reject(new Error('The map could not be loaded. Check the connection and reload.'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

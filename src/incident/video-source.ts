/**
 * Server-side view of each drone's video source (Phase 4, NFR-8.1b).
 *
 * Once a second the backend asks MediaMTX which paths exist, whether a publisher
 * is attached, and how many bytes have arrived. Viewers get this as an
 * independent signal next to what their own player sees, so the UI can say
 * "the drone stopped sending" rather than only "my picture is frozen".
 *
 * The same poll recovers from a video-service restart: MediaMTX forgets paths
 * added through its API, so any enabled path that is missing is re-added.
 */
import type { VideoSourceDTO } from '@cockpit/protocol';
import type { VideoController } from '../control/video.js';

const POLL_MS = 1000;
const RECONCILE_EVERY = 3; // polls

interface PathItem {
  name: string;
  ready?: boolean;
  bytesReceived?: number;
}

export class VideoSourceMonitor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private prev = new Map<string, { bytes: number; at: number }>();
  /** Enabled sources whose path is missing. */
  private gone = new Set<string>();
  private n = 0;
  private busy = false;

  constructor(
    private o: {
      videoApiUrl: string;
      video: Pick<VideoController, 'isEnabled' | 'reconcile' | 'pathName'>;
      onSample: (v: VideoSourceDTO) => void;
      now?: () => number;
      fetch?: typeof fetch;
      log?: (m: string) => void;
    }
  ) {}

  /** One poll. Exported for tests. */
  async poll(): Promise<VideoSourceDTO[]> {
    const f = this.o.fetch ?? fetch;
    const now = this.o.now?.() ?? Date.now();
    let items: PathItem[];
    try {
      const res = await f(`${this.o.videoApiUrl}/v3/paths/list?itemsPerPage=1000`);
      if (!res.ok) throw new Error(String(res.status));
      items = ((await res.json()) as { items?: PathItem[] }).items ?? [];
    } catch {
      // Video service unreachable: report every known source as not ready.
      items = [];
    }
    const out: VideoSourceDTO[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      seen.add(it.name);
      const bytes = it.bytesReceived ?? 0;
      const p = this.prev.get(it.name);
      // A smaller counter means the path was re-created: start a new baseline.
      const inBps = p && bytes >= p.bytes && now > p.at ? Math.round(((bytes - p.bytes) * 1000) / (now - p.at)) : null;
      this.prev.set(it.name, { bytes, at: now });
      out.push({ deviceId: it.name, ready: !!it.ready, inBps, at: new Date(now).toISOString() });
    }
    // Paths that vanished (fault pause, service restart): say so on every poll while the
    // stream is still meant to be on, so viewers keep a fresh "source stopped" signal.
    for (const name of [...this.prev.keys(), ...this.gone]) {
      if (seen.has(name)) {
        this.gone.delete(name);
        continue;
      }
      this.prev.delete(name);
      if (!this.o.video.isEnabled(name)) {
        this.gone.delete(name);
        continue;
      }
      if (out.some((v) => v.deviceId === name)) continue;
      this.gone.add(name);
      out.push({ deviceId: name, ready: false, inBps: 0, at: new Date(now).toISOString() });
    }
    if (++this.n % RECONCILE_EVERY === 0) {
      const fixed = await this.o.video.reconcile(seen);
      if (fixed.length) this.o.log?.(`[video] re-added missing path(s) after video service restart: ${fixed.join(', ')}`);
    }
    for (const v of out) this.o.onSample(v);
    return out;
  }

  start(): void {
    this.timer ??= setInterval(() => {
      if (this.busy) return;
      this.busy = true;
      void this.poll().finally(() => (this.busy = false));
    }, POLL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

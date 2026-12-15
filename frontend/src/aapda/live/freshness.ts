/**
 * The five freshness states. Thresholds and rules: docs/freshness-policy.md.
 * Pure functions: the UI calls them on a 1 s clock, so a state changes even
 * when no data arrives (a silent feed turns DELAYED, then STALE).
 */
export type Freshness = 'LIVE' | 'DELAYED' | 'STALE' | 'DISCONNECTED' | 'UNAVAILABLE';

export interface FreshnessInput {
  /** Current time, ms, on the same clock as receivedAt (the viewer's clock). */
  now: number;
  /** When the latest valid value was received, ms, on the same clock as `now`. null: never. */
  receivedAt: number | null;
  /** Device time to server receipt for that value, ms, when the source has a timestamp. */
  sourceLagMs?: number | null;
  /** Expected update interval of this source, ms. */
  intervalMs: number;
  /** Is this viewer connected to the live channel? */
  viewerConnected: boolean;
  /** Does the source itself report being connected (heartbeat)? undefined: unknown. */
  sourceConnected?: boolean;
}

export interface FreshnessResult {
  state: Freshness;
  /** Age of the last valid value, ms; null when there is none. */
  ageMs: number | null;
  /** Plain-English reason, shown on hover and read by screen readers. */
  reason: string;
}

/** Source lag (device time to server receipt) above this is DELAYED even if updates keep coming. */
export const MAX_SOURCE_LAG_MS = 2000;

export const staleAfter = (intervalMs: number) => Math.max(5000, 5 * intervalMs);
export const delayedAfter = (intervalMs: number) => 2.5 * intervalMs;

export function freshness(i: FreshnessInput): FreshnessResult {
  const ageMs = i.receivedAt === null ? null : Math.max(0, i.now - i.receivedAt);
  if (!i.viewerConnected) return { state: 'DISCONNECTED', ageMs, reason: 'You are not connected; showing the last known value.' };
  if (i.sourceConnected === false) return { state: 'DISCONNECTED', ageMs, reason: 'The source reports it is disconnected.' };
  if (ageMs === null) return { state: 'UNAVAILABLE', ageMs, reason: 'No value has been received.' };
  if (ageMs > staleAfter(i.intervalMs)) return { state: 'STALE', ageMs, reason: `No update for ${fmtAge(ageMs)} (expected every ${fmtAge(i.intervalMs)}).` };
  if (ageMs > delayedAfter(i.intervalMs)) return { state: 'DELAYED', ageMs, reason: `Updates are behind schedule (last ${fmtAge(ageMs)} ago).` };
  if (i.sourceLagMs != null && i.sourceLagMs > MAX_SOURCE_LAG_MS) {
    return { state: 'DELAYED', ageMs, reason: `Data arrives ${fmtAge(i.sourceLagMs)} after it was measured.` };
  }
  return { state: 'LIVE', ageMs, reason: 'Updating as expected.' };
}

export function fmtAge(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
}

/** Video freshness thresholds (docs/freshness-policy.md). */
export const VIDEO_DELAYED_MS = 2000;
export const VIDEO_STALE_MS = 3000;
/** Server source samples older than this are ignored (the sample itself is not fresh). */
export const SOURCE_SAMPLE_MAX_AGE_MS = 3500;

/**
 * Video: several independent signals, because no single one is enough.
 * - decoded frames (the picture really advances) — primary;
 * - bytes arriving on this viewer's WebRTC session (network vs decoder);
 * - the server's view of the drone's source (MediaMTX path ready, bytes in) — source vs viewer;
 * - a pixel-change sampler, used only to explain a still scene, never to call it frozen.
 */
export interface VideoFreshnessInput {
  enabled: boolean;
  viewerConnected: boolean;
  /** Peer connection established. */
  sessionUp: boolean;
  /** Local time of the last newly decoded frame, ms; null: none yet. */
  lastFrameAt: number | null;
  /** Decoded frames per second over the last window. */
  fps: number | null;
  nominalFps: number;
  now: number;
  /** Local time bytes last increased on this viewer's session; null: unknown or none. */
  lastBytesAt?: number | null;
  /** Server view of the source; null/undefined: no information. ageMs: how old the sample is. */
  source?: { ready: boolean; inBps: number | null; ageMs: number } | null;
  /** How long the picture content has not changed while frames keep arriving, ms. */
  stillForMs?: number | null;
}

export function videoFreshness(v: VideoFreshnessInput): FreshnessResult {
  const ageMs = v.lastFrameAt === null ? null : Math.max(0, v.now - v.lastFrameAt);
  if (!v.enabled) return { state: 'UNAVAILABLE', ageMs, reason: 'This drone has no video right now.' };
  const framesRecent = ageMs !== null && ageMs <= 1000;
  // Video has its own connection (WebRTC). If it is still decoding new frames while the live
  // channel is down, the picture is genuinely live; saying DISCONNECTED would be wrong too.
  if (!v.viewerConnected && !(framesRecent && v.sessionUp)) return { state: 'DISCONNECTED', ageMs, reason: 'You are not connected; the picture is the last frame received.' };

  const src = v.source && v.source.ageMs <= SOURCE_SAMPLE_MAX_AGE_MS ? v.source : null;
  const sourceSilent = !!src && (!src.ready || src.inBps === 0);
  // A picture that is really moving, not one stray frame (e.g. the player re-attaching).
  const framesFlowing = framesRecent && (v.fps === null || v.fps >= 0.4 * v.nominalFps);
  // Source stopped at the drone side (server receives nothing) and our picture is not moving.
  if (sourceSilent && !framesFlowing) {
    return { state: 'DISCONNECTED', ageMs, reason: `The drone's video stopped at the source: the server receives nothing${ageMs !== null ? `; last new frame ${fmtAge(ageMs)} ago` : ''}.` };
  }
  if (!v.sessionUp && ageMs === null) return { state: 'DISCONNECTED', ageMs, reason: 'Video connection not established.' };
  if (ageMs === null) return { state: 'UNAVAILABLE', ageMs, reason: 'No frame received yet.' };

  if (ageMs > VIDEO_DELAYED_MS) {
    const bytesAge = v.lastBytesAt == null ? null : Math.max(0, v.now - v.lastBytesAt);
    const cause = !v.sessionUp
      ? 'the video connection is being re-established'
      : bytesAge !== null && bytesAge < 1500
        ? 'data still arrives but no new picture is decoded'
        : src && !sourceSilent
          ? 'the drone is sending, but your connection is not receiving it'
          : 'no new picture is arriving';
    if (ageMs > VIDEO_STALE_MS) return { state: 'STALE', ageMs, reason: `Picture frozen: ${cause} (last new frame ${fmtAge(ageMs)} ago).` };
    return { state: 'DELAYED', ageMs, reason: `Frames are late: ${cause}.` };
  }
  if (v.fps !== null && v.fps < 0.4 * v.nominalFps) return { state: 'DELAYED', ageMs, reason: `Stuttering: ${v.fps.toFixed(1)} fps of ${v.nominalFps}.` };
  if (!v.sessionUp) return { state: 'DISCONNECTED', ageMs, reason: 'Video connection lost; showing the last frame.' };
  const still = v.stillForMs != null && v.stillForMs >= 5000 ? ` The scene has not changed for ${fmtAge(v.stillForMs)}, but frames keep arriving: a still view, not a freeze.` : '';
  const relink = v.viewerConnected ? '' : ' Your live channel is reconnecting; video uses its own connection and is still arriving.';
  return { state: 'LIVE', ageMs, reason: `New frames are arriving.${still}${relink}` };
}

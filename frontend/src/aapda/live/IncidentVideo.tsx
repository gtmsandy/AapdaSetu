/**
 * One drone's video (FR-2.3, Phase 4). Freshness combines several signals
 * (see videoFreshness): decoded frames, bytes on this viewer's WebRTC session,
 * the server's view of the source, and a pixel sampler that only explains a
 * still scene. A frozen picture on a healthy connection is never LIVE.
 */
import { mutant } from '../mutations';
import { useEffect, useRef, useState } from 'react';
import type { MediaGrantDTO } from '@cockpit/protocol';
import { api, ApiError } from '../api';
import { playWhep, WhepAuthError, type WhepState } from '../../components/whep';
import { useNow } from '../ui';
import { FreshPill } from './FreshPill';
import { videoFreshness } from './freshness';
import { useLive } from './live-store';
import { useLowData } from './low-data';

/** The bundled sample clips are 25 fps (docs/00-repository-audit.md). */
const NOMINAL_FPS = 25;
/** Mean per-pixel luminance change (0–255) below which two samples count as the same picture. */
const STILL_DIFF = 1.5;

async function grant(incidentId: string, droneId: string): Promise<MediaGrantDTO> {
  try {
    return await api.post<MediaGrantDTO>(`/api/incidents/${incidentId}/media/${encodeURIComponent(droneId)}`);
  } catch (e) {
    if (e instanceof ApiError && [401, 403, 404, 409].includes(e.status)) throw new WhepAuthError(e.message);
    throw e;
  }
}

interface RtpSample {
  bytes: number;
  ssrc: number | null;
  width: number | null;
  height: number | null;
}

async function rtpSample(pc: RTCPeerConnection): Promise<RtpSample | null> {
  let out: RtpSample | null = null;
  (await pc.getStats()).forEach((r: any) => {
    if (r.type === 'inbound-rtp' && r.kind === 'video') out = { bytes: r.bytesReceived ?? 0, ssrc: r.ssrc ?? null, width: r.frameWidth ?? null, height: r.frameHeight ?? null };
  });
  return out;
}

let stickyDrone: string | null = null;

export function IncidentVideo({ incidentId, droneId: selectedDrone, enabled, viewerConnected }: { incidentId: string; droneId: string; enabled: boolean; viewerConnected: boolean }) {
  stickyDrone ??= selectedDrone;
  const droneId = mutant('wrong-video') ? stickyDrone : selectedDrone;
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<WhepState>('connecting');
  const [sessionUp, setSessionUp] = useState(false);
  const frames = useRef<number[]>([]);
  const [lastFrameAt, setLastFrameAt] = useState<number | null>(null);
  const [lastBytesAt, setLastBytesAt] = useState<number | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [restartedAt, setRestartedAt] = useState<number | null>(null);
  const [stillSince, setStillSince] = useState<number | null>(null);
  const now = useNow(500);
  const src = useLive((x) => x.videoSource[droneId]);
  const lowData = useLowData((x) => x.on);
  const [watchAnyway, setWatchAnyway] = useState(false);
  const play = enabled && (!lowData || watchAnyway);

  useEffect(() => {
    const el = ref.current;
    if (!play || !el) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    frames.current = [];
    setLastFrameAt(null);
    setLastBytesAt(null);
    setStillSince(null);
    void grant(incidentId, droneId).then(
      (g) => {
        if (cancelled) return;
        let first: string | null = g.token;
        stop = playWhep(
          g.whepUrl,
          el,
          setState,
          async () => {
            if (first) {
              const t = first;
              first = null;
              return t;
            }
            return (await grant(incidentId, droneId)).token;
          },
          (p) => {
            pc = p;
            setSessionUp(!!p);
          }
        );
      },
      () => setState('unauthorized')
    );
    // 1) Decoded frames: the stream's real progress. (Painted-frame callbacks are throttled in hidden tabs.)
    let last = -1;
    const poll = setInterval(() => {
      const n = el.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
      if (last >= 0 && n > last) {
        const t = Date.now();
        for (let i = 0; i < n - last; i++) frames.current.push(t);
        if (frames.current.length > 400) frames.current.splice(0, 200);
        setLastFrameAt(t);
      }
      last = n < last ? 0 : n; // a new session resets the counter
    }, 200);
    // 2) WebRTC stats: bytes arriving (network vs decoder), picture size, and stream identity.
    let prev: RtpSample | null = null;
    const stats = setInterval(async () => {
      if (!pc) return;
      const s = await rtpSample(pc).catch(() => null);
      if (!s) return;
      if (prev && s.ssrc !== null && prev.ssrc !== null && s.ssrc !== prev.ssrc) setRestartedAt(Date.now());
      if (!prev || s.bytes > prev.bytes || s.ssrc !== prev.ssrc) setLastBytesAt(Date.now());
      if (s.width && s.height) setSize({ w: s.width, h: s.height });
      prev = s;
    }, 1000);
    // 3) Pixel sampler: a tiny grey thumbnail once a second. Only explains a still scene.
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 18;
    const g = c.getContext('2d', { willReadFrequently: true });
    let before: Uint8ClampedArray | null = null;
    const sample = setInterval(() => {
      if (!g || el.readyState < 2) return;
      try {
        g.drawImage(el, 0, 0, 32, 18);
        const px = g.getImageData(0, 0, 32, 18).data;
        if (before) {
          let d = 0;
          for (let i = 0; i < px.length; i += 4) d += Math.abs(px[i] + px[i + 1] + px[i + 2] - before[i] - before[i + 1] - before[i + 2]) / 3;
          const still = d / (px.length / 4) < STILL_DIFF;
          setStillSince((t) => (still ? (t ?? Date.now()) : null));
        }
        before = px;
      } catch {
        /* drawing not allowed: no stillness hint */
      }
    }, 1000);
    return () => {
      cancelled = true;
      stop?.();
      clearInterval(poll);
      clearInterval(stats);
      clearInterval(sample);
      setSessionUp(false);
    };
  }, [incidentId, droneId, play]);

  const recent = frames.current.filter((t) => now - t < 2000).length;
  const fps = lastFrameAt === null ? null : recent / 2;
  const f = play
    ? videoFreshness({
        enabled,
        viewerConnected,
        sessionUp: sessionUp && state === 'playing',
        lastFrameAt,
        fps,
        nominalFps: NOMINAL_FPS,
        now,
        lastBytesAt,
        source: src ? { ready: src.v.ready, inBps: src.v.inBps, ageMs: now - src.at } : null,
        stillForMs: stillSince === null ? null : now - stillSince,
      })
    : enabled
      ? ({ state: 'UNAVAILABLE', ageMs: null, reason: 'Video paused to save data (low-data mode).' } as const)
      : videoFreshness({ enabled, viewerConnected, sessionUp: false, lastFrameAt: null, fps: null, nominalFps: NOMINAL_FPS, now });
  if (mutant('frozen-live') && sessionUp) Object.assign(f, { state: 'LIVE', reason: 'New frames are arriving.' });
  const lowQ = size && size.w < 640;

  return (
    <figure className="as-video" data-testid="drone-video" data-device-id={selectedDrone} data-freshness={f.state} data-fps={fps ?? ''} data-source-ready={src ? String(src.v.ready) : ''} style={{ margin: 0 }}>
      <figcaption className="as-video__bar">
        <span className="as-label">Video · {selectedDrone}</span>
        {play && size && <span className={`as-label${lowQ ? ' as-warnText' : ''}`} title={lowQ ? 'The stream is in low quality' : ''} data-testid="video-size">{size.w}×{size.h}{lowQ ? ' · low quality' : ''}</span>}
        <FreshPill f={f} testId="video-freshness" />
      </figcaption>
      {enabled && !play ? (
        <div className="as-video__frame as-video__frame--off">
          <span>Video paused to save data.</span>{' '}
          <button className="as-btn as-btn--sm" onClick={() => setWatchAnyway(true)} data-testid="video-watch-anyway">
            Watch anyway
          </button>
        </div>
      ) : enabled ? (
        <div className="as-video__frame" data-state={state}>
          <video ref={ref} autoPlay muted playsInline aria-label={`Live video from ${droneId}`} />
          {state === 'unauthorized' && <div className="as-video__overlay">You do not have access to this video.</div>}
          {f.state === 'STALE' && state !== 'unauthorized' && <div className="as-video__overlay">FROZEN · last new frame {Math.round((f.ageMs ?? 0) / 1000)} s ago</div>}
          {f.state === 'DISCONNECTED' && <div className="as-video__overlay">{!viewerConnected ? 'DISCONNECTED · showing the last frame' : f.reason.startsWith("The drone's video stopped") ? 'SOURCE STOPPED · showing the last frame' : 'NOT CONNECTED'}</div>}
          {restartedAt !== null && now - restartedAt < 8000 && <div className="as-video__note">Stream restarted {Math.round((now - restartedAt) / 1000)} s ago</div>}
        </div>
      ) : (
        <div className="as-video__frame as-video__frame--off">No video from {droneId} right now</div>
      )}
    </figure>
  );
}

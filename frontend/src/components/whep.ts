export type WhepState = 'connecting' | 'playing' | 'reconnecting' | 'unauthorized';

/** Error thrown by a token getter when the viewer has no right to the stream. */
export class WhepAuthError extends Error {}

const RETRY_MS = 1500;
const STALL_MS = 4000;

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 3000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

async function openSession(url: string, video: HTMLVideoElement, onPlaying: () => void, token: string | null): Promise<RTCPeerConnection> {
  const pc = new RTCPeerConnection({ iceServers: [] });
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.ontrack = (e) => {
    video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    void video.play().catch(() => undefined);
    onPlaying();
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceGathering(pc);
  const res = await fetch(url, {
    method: 'POST',
    // Video access is authorized per viewer (MediaMTX asks the backend): short-lived grant as a Bearer token.
    headers: token ? { 'content-type': 'application/sdp', authorization: `Bearer ${token}` } : { 'content-type': 'application/sdp' },
    body: pc.localDescription?.sdp ?? offer.sdp,
  });
  if (!res.ok) {
    pc.close();
    throw new Error(`WHEP ${res.status}`);
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
  return pc;
}

/**
 * Plays a WHEP stream and keeps it alive: any failure (path missing, peer
 * connection dropped, frames stalled) triggers a reconnect after a short pause,
 * forever, until the returned cleanup runs. That is what makes video faults
 * injected from the dashboard recover on their own.
 */
export function playWhep(
  url: string,
  video: HTMLVideoElement,
  onState: (s: WhepState) => void,
  /** Fetches a fresh grant before every (re)connect. Throw WhepAuthError when access is denied. */
  getToken?: () => Promise<string>,
  /** Called with the new peer connection (stats) and null when it closes. */
  onPeer?: (pc: RTCPeerConnection | null) => void
): () => void {
  let pc: RTCPeerConnection | null = null;
  let cancelled = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setInterval> | null = null;
  let lastTime = -1;
  let lastProgress = Date.now();
  let first = true;

  const closePc = () => {
    if (stallTimer) clearInterval(stallTimer);
    stallTimer = null;
    pc?.close();
    pc = null;
    onPeer?.(null);
  };

  const scheduleRetry = () => {
    if (cancelled || retryTimer) return;
    closePc();
    onState('reconnecting');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, RETRY_MS);
  };

  const watchStall = () => {
    lastTime = -1;
    lastProgress = Date.now();
    stallTimer = setInterval(() => {
      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        lastProgress = Date.now();
      } else if (Date.now() - lastProgress > STALL_MS) {
        scheduleRetry();
      }
    }, 1000);
  };

  const connect = async () => {
    if (cancelled) return;
    onState(first ? 'connecting' : 'reconnecting');
    first = false;
    try {
      const token = getToken ? await getToken() : null;
      const next = await openSession(
        url,
        video,
        () => {
          onState('playing');
          watchStall();
        },
        token
      );
      if (cancelled) {
        next.close();
        return;
      }
      pc = next;
      onPeer?.(pc);
      pc.onconnectionstatechange = () => {
        if (pc && ['failed', 'disconnected', 'closed'].includes(pc.connectionState)) scheduleRetry();
      };
    } catch (e) {
      // No access: retry slowly (access may be granted, e.g. after signing in) but say so.
      if (e instanceof WhepAuthError) {
        onState('unauthorized');
        if (!cancelled && !retryTimer) retryTimer = setTimeout(() => ((retryTimer = null), void connect()), 10_000);
        return;
      }
      scheduleRetry();
    }
  };

  void connect();

  return () => {
    cancelled = true;
    if (retryTimer) clearTimeout(retryTimer);
    closePc();
    video.srcObject = null;
  };
}

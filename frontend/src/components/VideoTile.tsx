import { useEffect, useRef, useState } from 'react';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import { playWhep, WhepAuthError, type WhepState } from './whep';

/** The starter cockpit plays video with the signed-in operator's grant (sign in at /owner). */
async function operatorToken(deviceId: string): Promise<string> {
  const res = await fetch(`/api/media/operator/${encodeURIComponent(deviceId)}`, { method: 'POST', headers: { 'x-aapda-csrf': '1' } });
  if (res.status === 401 || res.status === 403) throw new WhepAuthError('operator sign-in required');
  if (!res.ok) throw new Error(`grant ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

export function VideoTile() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const video = useTelemetryStore((s) => (droneId ? s.data[droneId]?.video : undefined));
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<WhepState>('connecting');

  const enabled = video?.enabled === true && !!video.url;

  useEffect(() => {
    const el = videoRef.current;
    if (!enabled || !el || !video?.url) return;
    const id = droneId!;
    return playWhep(video.url, el, setState, () => operatorToken(id));
  }, [enabled, video?.url, droneId]);

  const label = !enabled ? 'off' : state === 'playing' ? 'live' : state === 'unauthorized' ? 'sign in at /owner' : state;

  return (
    <div className="video-tile">
      <div className="video-header">
        <span>FPV {device?.name ? `· ${device.name}` : ''}</span>
        <span className={`muted video-state video-state-${label}`} data-testid={TESTIDS.videoState}>
          {label}
        </span>
      </div>
      {enabled ? (
        <video
          data-testid={TESTIDS.videoPlayer}
          data-state={state}
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="video-player"
        />
      ) : (
        <div className="video-placeholder" data-testid={TESTIDS.videoPlayer} data-state="off">
          Video off
        </div>
      )}
    </div>
  );
}

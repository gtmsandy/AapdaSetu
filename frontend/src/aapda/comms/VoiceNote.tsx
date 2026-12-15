/**
 * Voice notes in chat. Hands busy, gloves on: tap, speak, tap, send.
 *
 * Recorded with the browser's MediaRecorder (Opus in WebM on Chrome/Firefox/Android,
 * AAC in MP4 on Safari/iOS), uploaded as an attachment, then sent as an ordinary
 * message through the outbox, so retries never duplicate it and its delivery and
 * acknowledgement states are the same as for text.
 */
import { useEffect, useRef, useState } from 'react';
import type { VoiceNoteDTO } from '@cockpit/protocol';
import { upload } from './media';

export const VOICE_MAX_MS = 120_000;
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** The container type the server accepts, without codec parameters. */
export const baseType = (t: string) => t.split(';')[0].trim().toLowerCase();

export const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export interface RecordedVoice {
  blob: Blob;
  durationMs: number;
  url: string;
}

export function VoiceRecorder({ incidentId, disabled, onSend }: { incidentId: string; disabled?: boolean; onSend: (voice: { attachmentId: string; durationMs: number }) => void }) {
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [take, setTake] = useState<RecordedVoice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const chunks = useRef<Blob[]>([]);
  const uploaded = useRef<{ blob: Blob; attachmentId: string } | null>(null);

  useEffect(() => {
    if (startedAt === null) return;
    const t = setInterval(() => {
      const e = Date.now() - startedAt;
      setElapsed(e);
      if (e >= VOICE_MAX_MS) rec?.stop();
    }, 200);
    return () => clearInterval(t);
  }, [startedAt, rec]);

  useEffect(() => () => {
    if (take) URL.revokeObjectURL(take.url);
  }, [take]);

  const start = async () => {
    setErr(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return setErr('This browser cannot record audio.');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return setErr('Microphone access was refused. Allow it in the browser to send voice notes.');
    }
    const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    // Low bitrate: speech stays clear and a minute is about 200 KB.
    const r = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 24_000 });
    chunks.current = [];
    const t0 = Date.now();
    r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const durationMs = Date.now() - t0;
      const blob = new Blob(chunks.current, { type: baseType(r.mimeType || mimeType || 'audio/webm') });
      setRec(null);
      setStartedAt(null);
      if (durationMs < 500 || !blob.size) return setErr('Too short. Tap the microphone, speak, then tap stop.');
      setTake({ blob, durationMs, url: URL.createObjectURL(blob) });
    };
    r.start(1000);
    setRec(r);
    setStartedAt(t0);
    setElapsed(0);
  };

  const send = async () => {
    if (!take) return;
    setErr(null);
    try {
      // Re-sending after a failed send does not upload the same take again.
      let id = uploaded.current?.blob === take.blob ? uploaded.current.attachmentId : null;
      if (!id) {
        setBusy('Uploading…');
        const a = await upload(incidentId, take.blob, (f) => setBusy(`Uploading ${Math.round(f * 100)}%`));
        id = a.id;
        uploaded.current = { blob: take.blob, attachmentId: id };
      }
      onSend({ attachmentId: id, durationMs: Math.round(take.durationMs) });
      setTake(null);
    } catch (e) {
      setErr(`${(e as Error).message}. Your recording is kept; try Send again.`);
    }
    setBusy(null);
  };

  if (rec)
    return (
      <div className="as-voice as-voice--rec" role="status" data-testid="voice-recording">
        <span className="as-voice__dot" aria-hidden /> Recording {fmtDuration(elapsed)} / {fmtDuration(VOICE_MAX_MS)}
        <button type="button" className="as-btn as-btn--sm as-btn--primary" onClick={() => rec.stop()} data-testid="voice-stop">
          ■ Stop
        </button>
      </div>
    );
  if (take)
    return (
      <div className="as-voice" data-testid="voice-take">
        <audio src={take.url} controls preload="metadata" aria-label="Your voice note" />
        <span className="as-small">{fmtDuration(take.durationMs)}</span>
        <button type="button" className="as-btn as-btn--sm as-btn--primary" disabled={!!busy || disabled} onClick={() => void send()} data-testid="voice-send">
          {busy ?? 'Send voice note'}
        </button>
        <button type="button" className="as-linkbtn" disabled={!!busy} onClick={() => setTake(null)}>
          Discard
        </button>
        {err && <span className="as-error as-small" role="alert">{err}</span>}
      </div>
    );
  return (
    <>
      <button type="button" className="as-btn as-btn--sm as-voice__mic" disabled={disabled} onClick={() => void start()} aria-label="Record a voice note" title="Record a voice note (up to 2 min)" data-testid="voice-record">
        🎤 Voice
      </button>
      {err && <span className="as-error as-small" role="alert" data-testid="voice-error">{err}</span>}
    </>
  );
}

/** Player for a received voice note; nothing is downloaded until play is pressed. */
export function VoicePlayer({ v }: { v: VoiceNoteDTO }) {
  return (
    <div className="as-voice" data-testid="msg-voice">
      <span aria-hidden>🎤</span>
      <audio src={v.url} controls preload="none" aria-label={`Voice note, ${fmtDuration(v.durationMs)}`} />
      <span className="as-small">
        {fmtDuration(v.durationMs)} · {Math.max(1, Math.round(v.sizeBytes / 1024))} KB
      </span>
    </div>
  );
}

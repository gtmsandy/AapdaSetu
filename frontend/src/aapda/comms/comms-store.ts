/**
 * Client side of communications (FR-4.2): the outbox and honest send states.
 *
 * A message is "pending" in this browser until the server answers. If the network
 * fails it becomes "failed" and keeps its clientId, so a retry can never create a
 * duplicate (the server returns the original). Once the server answers it becomes
 * "accepted" and leaves the outbox; from then on its state is the recipients'
 * receipts (delivered/acknowledged), which only their devices can set.
 */
import { create } from 'zustand';
import type { MessageDTO, SendMessageInput } from '@cockpit/protocol';
import { api, ApiError } from '../api';
import { useIncident } from '../incident-store';

export type OutState = 'pending' | 'failed';
export interface Outgoing {
  clientId: string;
  incidentId: string;
  input: Omit<SendMessageInput, 'clientId'>;
  state: OutState;
  /** Retriable (network/server) or final (refused: fix and resend). */
  retriable: boolean;
  error: string | null;
  attempts: number;
  queuedAt: string;
}

const KEY = 'aapda.outbox';
const load = (): Outgoing[] => {
  try {
    // A message that was mid-flight when the page closed is shown as failed (we do not know), with retry.
    return (JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as Outgoing[]).map((o) => ({ ...o, state: 'failed' as const, error: o.error ?? 'Not confirmed before the page was closed' }));
  } catch {
    return [];
  }
};
const save = (o: Outgoing[]) => sessionStorage.setItem(KEY, JSON.stringify(o));

export const newClientId = () => crypto.randomUUID().replace(/-/g, '');

interface CommsState {
  outbox: Outgoing[];
  sound: boolean;
  send: (incidentId: string, input: Omit<SendMessageInput, 'clientId'>) => Promise<void>;
  retry: (clientId: string) => Promise<void>;
  discard: (clientId: string) => void;
  /** Retry everything retriable (called when the connection returns). */
  flush: (incidentId: string) => void;
  setSound: (on: boolean) => void;
}

export const useComms = create<CommsState>((set, get) => {
  const patch = (clientId: string, p: Partial<Outgoing>) => {
    const outbox = get().outbox.map((o) => (o.clientId === clientId ? { ...o, ...p } : o));
    set({ outbox });
    save(outbox);
  };
  const remove = (clientId: string) => {
    const outbox = get().outbox.filter((o) => o.clientId !== clientId);
    set({ outbox });
    save(outbox);
  };
  const attempt = async (o: Outgoing) => {
    patch(o.clientId, { state: 'pending', error: null, attempts: o.attempts + 1 });
    try {
      const m = await api.post<MessageDTO>(`/api/incidents/${o.incidentId}/messages`, { ...o.input, clientId: o.clientId });
      useIncident.getState().upsertMessage(m);
      remove(o.clientId);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      // 4xx (except 408/429) means the server refused this message as written; retrying the same thing will not help.
      const retriable = status === 0 || status >= 500 || status === 408 || status === 429;
      const error = status === 0 || (status >= 500 && e instanceof ApiError && e.code === 'error') ? 'The server cannot be reached right now. It will be resent when the connection returns' : (e as Error).message;
      patch(o.clientId, { state: 'failed', retriable, error });
    }
  };

  return {
    outbox: load(),
    sound: localStorage.getItem('aapda.sound') === 'on',

    send: async (incidentId, input) => {
      const o: Outgoing = { clientId: newClientId(), incidentId, input, state: 'pending', retriable: true, error: null, attempts: 0, queuedAt: new Date().toISOString() };
      const outbox = [...get().outbox, o];
      set({ outbox });
      save(outbox);
      await attempt(o);
    },
    retry: async (clientId) => {
      const o = get().outbox.find((x) => x.clientId === clientId);
      if (o && o.state !== 'pending') await attempt(o);
    },
    discard: remove,
    flush: (incidentId) => {
      for (const o of get().outbox) if (o.incidentId === incidentId && o.state === 'failed' && o.retriable) void attempt(o);
    },
    setSound: (on) => {
      localStorage.setItem('aapda.sound', on ? 'on' : 'off');
      set({ sound: on });
      if (on) beep('test');
    },
  };
});

let audio: AudioContext | null = null;
/** Short warning tone. Browsers allow audio only after a user gesture, which turning sound on provides. */
export function beep(kind: 'alert' | 'order' | 'test' = 'alert') {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    const tones = kind === 'alert' ? [880, 660, 880, 660] : kind === 'order' ? [660, 880] : [740];
    tones.forEach((f, i) => {
      const o = audio!.createOscillator();
      const g = audio!.createGain();
      o.frequency.value = f;
      o.type = 'square';
      g.gain.setValueAtTime(0.08, t + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.connect(g).connect(audio!.destination);
      o.start(t + i * 0.18);
      o.stop(t + i * 0.18 + 0.17);
    });
  } catch {
    /* no audio available: the visual alert still shows */
  }
}

/** Map point picking shared by the observation and request forms. */
interface PickState {
  purpose: string | null;
  resolve: ((p: { latitude: number; longitude: number } | null) => void) | null;
  pick: (purpose: string) => Promise<{ latitude: number; longitude: number } | null>;
  done: (p: { latitude: number; longitude: number } | null) => void;
}
export const usePick = create<PickState>((set, get) => ({
  purpose: null,
  resolve: null,
  pick: (purpose) =>
    new Promise((resolve) => {
      get().resolve?.(null);
      set({ purpose, resolve });
    }),
  done: (p) => {
    get().resolve?.(p);
    set({ purpose: null, resolve: null });
  },
}));

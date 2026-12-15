/**
 * Low-data mode (NFR-8.3a/c). On a weak link the things that matter most are
 * orders, acknowledgements, positions and hazards; those are small. Video and
 * photos are large, so in this mode they load only when the user asks.
 *
 * Turned on by the user, or suggested when the browser reports Save-Data or a
 * 2G-class connection, or when the live channel's round trip stays slow.
 */
import { create } from 'zustand';

interface NetInfo {
  saveData?: boolean;
  effectiveType?: string;
}
const conn = (): NetInfo | undefined => (navigator as Navigator & { connection?: NetInfo }).connection;

/** Why the browser itself suggests saving data, or null. */
export function browserSuggestsLowData(n: NetInfo | undefined = conn()): string | null {
  if (!n) return null;
  if (n.saveData) return 'Your browser has Data Saver on.';
  if (n.effectiveType === 'slow-2g' || n.effectiveType === '2g') return `Your connection looks like ${n.effectiveType.toUpperCase()}.`;
  return null;
}

/** Round trips above this, sustained, suggest low-data mode. */
export const SLOW_RTT_MS = 1500;

interface LowDataState {
  on: boolean;
  /** A reason to suggest turning it on (not acted on until the user agrees). */
  suggestion: string | null;
  set: (on: boolean) => void;
  suggest: (why: string | null) => void;
}

const KEY = 'aapda.lowData';
const saved = localStorage.getItem(KEY);

export const useLowData = create<LowDataState>((set) => ({
  // Default: follow the browser's own Save-Data signal; afterwards, the user's choice.
  on: saved ? saved === 'on' : !!conn()?.saveData,
  suggestion: saved ? null : browserSuggestsLowData(),
  set: (on) => {
    localStorage.setItem(KEY, on ? 'on' : 'off');
    set({ on, suggestion: null });
  },
  suggest: (why) => set((s) => (s.on || localStorage.getItem(KEY) === 'off' ? s : { ...s, suggestion: why })),
}));

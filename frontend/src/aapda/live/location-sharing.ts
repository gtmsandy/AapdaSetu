/**
 * FR-2.2: share my position. Two explicit modes, never silent:
 *  - gps: the browser asks for permission (consent); fixes are sent every 5 s.
 *  - simulated: a walk around the incident location for demos and tests,
 *    labelled SIMULATED everywhere it is shown.
 * Reports repeat every 5 s even when standing still, so "not moving" is
 * never confused with "not reporting".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocationReport } from '@cockpit/protocol';
import { api } from '../api';
import { useIncident } from '../incident-store';

export type ShareMode = 'off' | 'gps' | 'simulated';
export const REPORT_INTERVAL_MS = 5000;

export interface SharingStatus {
  mode: ShareMode;
  lastSentAt: number | null;
  error: string | null;
}

const key = (incidentId: string) => `aapda.share.${incidentId}`;
const M_PER_DEG = 111_320;

/** Deterministic-enough start point 60–160 m from the incident centre. */
function simStart(lat: number, lon: number): [number, number] {
  const angle = Math.random() * 2 * Math.PI;
  const r = 60 + Math.random() * 100;
  return [lat + (r * Math.sin(angle)) / M_PER_DEG, lon + (r * Math.cos(angle)) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180))];
}

export function useLocationSharing(incidentId: string, centre: { latitude: number; longitude: number }, enabled: boolean) {
  const report = useIncident((s) => s.reportLocation);
  const [status, setStatus] = useState<SharingStatus>(() => ({ mode: (sessionStorage.getItem(key(incidentId)) as ShareMode) || 'off', lastSentAt: null, error: null }));
  const fix = useRef<LocationReport | null>(null);
  const sim = useRef<[number, number] | null>(null);
  const [walking, setWalking] = useState(true);

  const setMode = useCallback(
    (mode: ShareMode) => {
      sessionStorage.setItem(key(incidentId), mode);
      fix.current = null;
      setStatus({ mode, lastSentAt: null, error: null });
    },
    [incidentId]
  );

  // Tell everyone about the choice, so "stopped sharing" is not mistaken for a lost signal.
  // The server records only real changes, so repeating this (reload, retry) is harmless.
  useEffect(() => {
    if (!enabled) return;
    let done = false;
    const send = () =>
      api.post(`/api/incidents/${incidentId}/location/sharing`, { sharing: status.mode !== 'off' }).then(
        () => (done = true),
        () => undefined
      );
    void send();
    const t = setInterval(() => !done && void send(), 10_000);
    return () => clearInterval(t);
  }, [enabled, incidentId, status.mode]);

  // GPS watch (permission prompt happens here, only after the user chose GPS).
  useEffect(() => {
    if (!enabled || status.mode !== 'gps') return;
    if (!('geolocation' in navigator)) {
      setStatus((s) => ({ ...s, error: 'This browser has no location service.' }));
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        fix.current = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: p.coords.accuracy, source: 'gps', capturedAt: new Date(p.timestamp).toISOString() };
        setStatus((s) => (s.error ? { ...s, error: null } : s));
      },
      (e) => setStatus((s) => ({ ...s, error: e.code === e.PERMISSION_DENIED ? 'Location permission was denied. Allow it in the browser, or use a simulated position.' : 'Could not get a location fix.' })),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20_000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled, status.mode]);

  // Reporter loop (both modes).
  useEffect(() => {
    if (!enabled || status.mode === 'off') return;
    const tick = async () => {
      if (status.mode === 'simulated') {
        sim.current ??= simStart(centre.latitude, centre.longitude);
        if (walking) {
          const [lat, lon] = sim.current;
          sim.current = [lat + ((Math.random() - 0.5) * 8) / M_PER_DEG, lon + ((Math.random() - 0.5) * 8) / M_PER_DEG];
        }
        fix.current = { latitude: sim.current[0], longitude: sim.current[1], accuracyM: null, source: 'simulated', capturedAt: new Date().toISOString() };
      }
      const f = fix.current;
      if (!f) return;
      // A GPS fix older than the report interval is resent with its true capture time, never restamped.
      const r = await report(f);
      setStatus((s) => (r.ok ? { ...s, lastSentAt: Date.now(), error: null } : { ...s, error: r.error === 'offline' ? 'Not connected; your position will be sent when the connection returns.' : `Position not accepted (${r.error}).` }));
    };
    void tick();
    const t = setInterval(() => void tick(), REPORT_INTERVAL_MS);
    return () => clearInterval(t);
  }, [enabled, status.mode, walking, report, centre.latitude, centre.longitude]);

  return { status, setMode, walking, setWalking };
}

import { useEffect, useState } from 'react';
import type { DeviceInfo } from '@cockpit/protocol';
import { api } from '../api';

/** FR-3.1: the owner brings simulator drones into (or out of) the incident while it runs. */
export function AttachDrones({ incidentId, attached }: { incidentId: string; attached: string[] }) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api.get<{ devices: DeviceInfo[] }>('/api/devices').then((r) => setDevices(r.devices.filter((d) => d.type === 'drone')), (e) => setErr(e.message));
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, []);
  const set = (deviceId: string, on: boolean) => api.post(`/api/incidents/${incidentId}/drones`, { deviceId, attached: on }).catch((e) => setErr(e.message));
  if (!devices) return null;
  return (
    <details className="as-card as-card--flat" data-spine="muted" data-testid="attach-drones">
      <summary className="as-label">Simulator drones ({devices.length})</summary>
      <ul className="as-list">
        {devices.map((d) => {
          const on = attached.includes(d.id);
          return (
            <li key={d.id}>
              <span className="as-mono" style={{ flex: 1 }}>{d.id}</span>
              <button className="as-btn as-btn--sm" onClick={() => set(d.id, !on)} data-testid={`attach-${d.id}`}>
                {on ? 'Detach' : 'Attach'}
              </button>
            </li>
          );
        })}
      </ul>
      {err && <p className="as-error">{err}</p>}
    </details>
  );
}

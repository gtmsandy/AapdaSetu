/**
 * FR-3.2 / FR-3.3: everything about one drone in one place, each part with its own
 * freshness. Field list is generic: unknown attributes and fields are shown too,
 * and expected ones that never arrived say UNAVAILABLE.
 */
import type { ReactNode } from 'react';
import { formatClock } from '../ui';
import type { DroneView } from './derive';
import { FreshPill } from './FreshPill';
import type { DroneLive } from './live-store';
import { IncidentVideo } from './IncidentVideo';

const fmt = (v: number | null | undefined, unit: string, digits = 0) => (v === null || v === undefined ? '—' : `${v.toFixed(digits)} ${unit}`);
const STATUS_TEXT: Record<string, string> = { standby: 'On the ground', taking_off: 'Taking off', in_flight: 'In flight', landing: 'Landing' };
const KNOWN = new Set(['global_position', 'attitude', 'battery', 'flight_status', 'heartbeat', 'video']);

function Row({ name, value, f, testId }: { name: string; value: ReactNode; f: DroneView['f'][keyof DroneView['f']]; testId: string }) {
  return (
    <>
      <dt>{name}</dt>
      <dd className="as-row" style={{ justifyContent: 'space-between', gap: 8 }} data-testid={testId} data-freshness={f.state}>
        <span className="as-mono">{value}</span>
        <FreshPill f={f} compact />
      </dd>
    </>
  );
}

function flatten(o: unknown, prefix = ''): [string, string][] {
  if (o === null || typeof o !== 'object') return [[prefix || 'value', String(o)]];
  return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, Array.isArray(v) ? JSON.stringify(v) : String(v)]]));
}

export function DronePanel({
  incidentId,
  drones,
  live,
  selectedId,
  onSelect,
  viewerConnected,
}: {
  incidentId: string;
  drones: DroneView[];
  live: Record<string, DroneLive>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  viewerConnected: boolean;
}) {
  const d = drones.find((x) => x.id === selectedId) ?? null;
  const raw = d ? live[d.id] : undefined;
  const pos = raw?.attrs.global_position?.payload as any;

  return (
    <section aria-labelledby="drones-title" data-testid="drone-panel">
      <div className="as-section-head">
        <h2 id="drones-title" className="as-h3">
          Drones
        </h2>
        <span className="as-label">{drones.length} in this incident</span>
      </div>
      {drones.length === 0 && <p className="as-muted">No drones attached. The owner can attach simulator drones.</p>}
      <div className="as-droneTabs" role="tablist" aria-label="Choose a drone">
        {drones.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={x.id === selectedId}
            className="as-droneTab"
            onClick={() => onSelect(x.id)}
            data-testid="drone-tab"
            data-device-id={x.id}
            data-freshness={x.f.position.state}
          >
            <span className="as-mono">{x.id}</span>
            <FreshPill f={x.f.position} compact />
          </button>
        ))}
      </div>

      {d && (
        <div className="as-card as-card--flat" data-spine="accent" data-testid="drone-detail" data-device-id={d.id} style={{ marginTop: 12 }}>
          <IncidentVideo incidentId={incidentId} droneId={d.id} enabled={d.videoEnabled} viewerConnected={viewerConnected} />
          <dl className="as-kv" style={{ marginTop: 14 }}>
            <Row name="Status" value={d.flightStatus ? STATUS_TEXT[d.flightStatus] ?? d.flightStatus : '—'} f={d.f.flight_status} testId="drone-status" />
            <Row name="Battery" value={fmt(d.battery, '%')} f={d.f.battery} testId="drone-battery" />
            <Row name="Height" value={fmt(d.heightM, 'm')} f={d.f.position} testId="drone-height" />
            <Row name="Speed" value={fmt(pos?.speed?.horizontal, 'm/s', 1)} f={d.f.position} testId="drone-speed" />
            <Row name="Heading" value={fmt(d.headingDeg, '°')} f={d.f.attitude} testId="drone-heading" />
            <Row name="Position" value={d.lat !== null && d.lon !== null ? `${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}` : '—'} f={d.f.position} testId="drone-position" />
            <Row name="Link" value={d.f.heartbeat.state === 'UNAVAILABLE' ? 'No heartbeat yet' : (raw?.attrs.heartbeat?.payload as any)?.connected === false ? 'Drone reports disconnected' : 'Heartbeat'} f={d.f.heartbeat} testId="drone-heartbeat" />
          </dl>

          <h3 className="as-label" style={{ marginTop: 16 }}>
            Warnings
          </h3>
          {raw?.alerts.length ? (
            <ul className="as-list" data-testid="drone-warnings">
              {raw.alerts.slice(0, 6).map((a, i) => (
                <li key={i} data-level={a.payload.level}>
                  <span className={`as-pill as-pill--${a.payload.level === 'error' ? 'danger' : a.payload.level === 'warning' ? 'warn' : 'muted'}`}>{a.payload.level.toUpperCase()}</span>
                  <span style={{ flex: 1 }}>{a.payload.message}</span>
                  <span className="as-label">{formatClock(new Date(a.receivedAt).toISOString())}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="as-hint" data-testid="drone-warnings-none">
              No warnings received{d.f.heartbeat.state === 'LIVE' ? ' (link is live)' : ' — but the link is not live, so warnings may be missing'}.
            </p>
          )}

          <details style={{ marginTop: 12 }}>
            <summary className="as-label">All telemetry fields</summary>
            <table className="as-table" data-testid="drone-fields">
              <tbody>
                {Object.entries(raw?.attrs ?? {})
                  .sort(([a], [b]) => Number(KNOWN.has(b)) - Number(KNOWN.has(a)) || a.localeCompare(b))
                  .flatMap(([attr, sample]) =>
                    flatten(sample.payload).map(([k, v]) => (
                      <tr key={`${attr}.${k}`} data-field={`${attr}.${k}`} data-known={KNOWN.has(attr)}>
                        <th scope="row" className="as-mono">
                          {attr}.{k}
                        </th>
                        <td className="as-mono">{v}</td>
                      </tr>
                    ))
                  )}
                {[...KNOWN].filter((k) => !raw?.attrs[k]).map((k) => (
                  <tr key={k} data-field={k} data-freshness="UNAVAILABLE">
                    <th scope="row" className="as-mono">{k}</th>
                    <td className="as-muted">UNAVAILABLE · never received</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {Object.entries(raw?.rejected ?? {}).map(([attr, r]) => (
              <p key={attr} className="as-hint" data-testid="drone-rejected" data-attr={attr}>
                Ignored a {attr} update at {formatClock(new Date(r.at).toISOString())}: {r.reason}. Showing the last valid value.
              </p>
            ))}
          </details>
        </div>
      )}
    </section>
  );
}

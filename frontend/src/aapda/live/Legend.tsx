const FRESH = [
  ['LIVE', 'Updating as expected', 'ok'],
  ['DELAYED', 'Updates behind schedule', 'warn'],
  ['STALE', 'No recent valid update', 'danger'],
  ['DISCONNECTED', 'You or the source lost connection', 'danger'],
  ['UNAVAILABLE', 'Never received / not provided', 'muted'],
] as const;

export function Legend() {
  return (
    <details className="as-card as-card--flat" data-spine="muted" data-testid="legend">
      <summary className="as-label">Legend and freshness</summary>
      <ul className="as-legend">
        <li><span className="as-swatch" style={{ background: 'rgb(var(--ultramarine))' }} /> ✈ Drone (blue when live, grey when not). The cone shows roughly where its camera points (approximate, from heading and height).</li>
        <li><span className="as-swatch" style={{ background: 'rgb(var(--moss))' }} /> Person. “(SIM)” means a simulated position. A faint circle is GPS accuracy.</li>
        <li><span className="as-swatch" style={{ background: 'rgb(var(--rust))' }} /> ◆ Incident location · ⚠ Hazard · dashed red line: no-go line · red circle</li>
        <li><span className="as-swatch" style={{ background: 'rgb(var(--moss))' }} /> ✚ Staging point</li>
        <li><span className="as-swatch" style={{ background: 'rgb(var(--ochre))' }} /> ▱ Area</li>
        <li><span className="as-swatch" style={{ background: 'rgb(var(--ultramarine))' }} /> ⌕ Search area (→ assigned group)</li>
        <li><span className="as-swatch" style={{ background: 'rgb(var(--magenta))' }} /> ▢ Incident boundary. “v3” means the item was changed twice; history keeps every version.</li>
      </ul>
      <dl className="as-kv">
        {FRESH.map(([s, text, tone]) => (
          <div key={s} style={{ display: 'contents' }}>
            <dt className={`as-pill--${tone}`}>{s}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

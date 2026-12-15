/**
 * Map-first workspace: tools, filters, the map, the text list of map items,
 * and the selected item's card (edit, redraw, delete, version history).
 */
import { Suspense, useCallback, useEffect, useState } from 'react';
import type { AnnotationDTO, AnnotationKind, AnnotationProps, AnnotationVersionDTO, GroupDTO, IncidentDTO, LonLat, MemberDTO, ObservationDTO, UnitStatus, UnitType, ViewRequestDTO } from '@cockpit/protocol';
import { UNIT_STATUSES, UNIT_TYPES } from '@cockpit/protocol';
import { UNIT_STATUS_INFO, UNIT_TYPE_INFO } from './units';
import { api, ApiError } from '../api';
import { Dialog, formatClock } from '../ui';
import type { DroneView, PersonView } from './derive';
import { KIND_GLYPH, LAYERS, type Draft, type Layer, type RenderedItem } from './map-meta';
import { IncidentMap } from './LazyIncidentMap';
import { distanceM } from './live-store';
import { usePick } from '../comms/comms-store';

const TOOLS: { kind: AnnotationKind; label: string; zone?: boolean; how: string }[] = [
  { kind: 'unit', label: 'Responder unit', how: 'Click the map where the unit is: police car, fire engine, ambulance, utility crew…' },
  { kind: 'hazard', label: 'Hazard', how: 'Click the map where the hazard is.' },
  { kind: 'marker', label: 'Marker', how: 'Click the map to place a marker.' },
  { kind: 'staging', label: 'Staging point', how: 'Click where crews or ambulances should stage.' },
  { kind: 'line', label: 'No-go line', how: 'Click points along the line. Double-click or press Finish.' },
  { kind: 'circle', label: 'Circle', how: 'Click the centre, then click the edge.' },
  { kind: 'polygon', label: 'Area', how: 'Click the corners. Double-click or press Finish.' },
  { kind: 'search_area', label: 'Search area', zone: true, how: 'Click the corners of the area to search. Double-click or press Finish.' },
  { kind: 'boundary', label: 'Incident boundary', zone: true, how: 'Click the corners of the boundary. Double-click or press Finish.' },
];
const POINT_KINDS: AnnotationKind[] = ['hazard', 'marker', 'staging', 'unit'];
export const KIND_LABEL = Object.fromEntries(TOOLS.map((t) => [t.kind, t.label])) as Record<AnnotationKind, string>;

function geometryFor(d: Draft): AnnotationDTO['geometry'] | null {
  if (POINT_KINDS.includes(d.kind) || d.kind === 'circle') return d.points[0] ? { type: 'Point', coordinates: d.points[0] } : null;
  if (d.kind === 'line') return d.points.length >= 2 ? { type: 'LineString', coordinates: d.points } : null;
  return d.points.length >= 3 ? { type: 'Polygon', coordinates: [[...d.points, d.points[0]]] } : null;
}

interface Props {
  incident: IncidentDTO;
  me: MemberDTO;
  members: MemberDTO[];
  groups: GroupDTO[];
  annotations: AnnotationDTO[];
  drones: DroneView[];
  people: PersonView[];
  observations: ObservationDTO[];
  viewRequests: ViewRequestDTO[];
  selectedDroneId: string | null;
  onSelectDrone: (id: string) => void;
}

export function MapWorkspace(p: Props) {
  const [layers, setLayers] = useState<Record<Layer, boolean>>(() => Object.fromEntries(LAYERS.map((l) => [l.id, true])) as Record<Layer, boolean>);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** When redrawing an existing item: its id and the version the edit is based on. */
  const [redraw, setRedraw] = useState<{ id: string; baseVersion: number } | null>(null);
  const [form, setForm] = useState<{ geometry: AnnotationDTO['geometry']; kind: AnnotationKind; props: AnnotationProps; editing: AnnotationDTO | null } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rendered, setRendered] = useState<RenderedItem[]>([]);
  const [home, setHome] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);

  const isLead = p.me.role === 'owner' || p.me.role === 'commander';
  const live = p.incident.status === 'active';
  const selected = p.annotations.find((a) => a.id === selectedId) ?? null;
  const groupName = useCallback((id: string | null | undefined) => p.groups.find((g) => g.id === id)?.name ?? null, [p.groups]);
  const canEdit = (a: AnnotationDTO) => live && (isLead || a.createdBy === p.me.id);

  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  const startTool = (kind: AnnotationKind) => {
    setMsg(null);
    setRedraw(null);
    setDraft({ kind, points: [] });
  };
  const cancelDraft = () => {
    setDraft(null);
    setRedraw(null);
  };

  const finish = (d: Draft) => {
    const g = geometryFor(d);
    if (!g) return setMsg(d.kind === 'line' ? 'A line needs at least two points.' : 'An area needs at least three corners.');
    if (redraw) {
      void save(() => api.patch(`/api/incidents/${p.incident.id}/annotations/${redraw.id}`, { baseVersion: redraw.baseVersion, geometry: g, ...(d.radiusM ? { props: { radiusM: d.radiusM } } : {}) }));
      setDraft(null);
      setRedraw(null);
      return;
    }
    setForm({ geometry: g, kind: d.kind, props: d.radiusM ? { radiusM: Math.round(d.radiusM) } : {}, editing: null });
    setDraft(null);
  };

  const picking = usePick((x) => x.purpose);
  const donePick = usePick((x) => x.done);
  const onMapClick = (pt: LonLat) => {
    // A form elsewhere asked for a point (field report or drone request).
    if (picking) return donePick({ latitude: pt[1], longitude: pt[0] });
    if (!draft) return;
    const next = { ...draft, points: [...draft.points, pt] };
    if (POINT_KINDS.includes(draft.kind)) return finish(next);
    if (draft.kind === 'circle') {
      if (draft.points.length === 0) return setDraft(next);
      const [c] = draft.points;
      return finish({ ...draft, radiusM: Math.max(5, distanceM(c[1], c[0], pt[1], pt[0])) });
    }
    setDraft(next);
  };

  const save = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      await fn();
      return true;
    } catch (e) {
      // A conflict means someone changed it first: never overwrite silently.
      setMsg(e instanceof ApiError && e.code === 'version_conflict' ? `${e.message} Your change was not saved.` : (e as Error).message);
      return false;
    }
  };

  const tool = draft ? TOOLS.find((t) => t.kind === draft.kind) : null;

  return (
    <section aria-labelledby="map-title" className="as-mapws">
      <div className="as-section-head">
        <h2 id="map-title" className="as-h3">
          {live ? "Live map" : "Map (from the record)"}
        </h2>
        <button className="as-btn as-btn--sm as-btn--ghost" onClick={() => setHome((n) => n + 1)}>
          ◎ Re-centre
        </button>
      </div>

      {live && (
        <div className="as-toolbar" role="toolbar" aria-label="Add to the map">
          {TOOLS.filter((t) => !t.zone || isLead).map((t) => (
            <button key={t.kind} className="as-btn as-btn--sm" aria-pressed={draft?.kind === t.kind && !redraw} onClick={() => startTool(t.kind)} data-testid={`tool-${t.kind}`}>
              <span aria-hidden="true">{KIND_GLYPH[t.kind]}</span> {t.label}
            </button>
          ))}
        </div>
      )}

      {draft && (
        <div className="as-banner" role="status" data-testid="draw-status">
          <strong>{redraw ? 'Redrawing' : 'Drawing'}: {tool?.label}.</strong> <span>{tool?.how}</span>
          <span className="as-label">{draft.points.length} point(s)</span>
          {!POINT_KINDS.includes(draft.kind) && draft.kind !== 'circle' && (
            <button className="as-btn as-btn--sm as-btn--primary" onClick={() => finish(draft)} data-testid="draw-finish">
              Finish
            </button>
          )}
          <button className="as-btn as-btn--sm" onClick={cancelDraft} data-testid="draw-cancel">
            Cancel
          </button>
        </div>
      )}
      {msg && (
        <p className="as-error" role="alert" data-testid="map-message">
          {msg}
        </p>
      )}

      {picking && (
        <div className="as-banner as-banner--warn" role="status" data-testid="pick-banner">
          <strong>{picking}</strong>
          <button className="as-btn as-btn--sm" onClick={() => donePick(null)}>
            Cancel
          </button>
        </div>
      )}
      <fieldset className="as-filters">
        <legend className="as-label">Show on map</legend>
        {LAYERS.map((l) => (
          <label key={l.id} className="as-filter">
            <input type="checkbox" checked={layers[l.id]} onChange={(e) => setLayers({ ...layers, [l.id]: e.target.checked })} data-testid={`layer-${l.id}`} /> {l.label}
          </label>
        ))}
      </fieldset>

      <Suspense fallback={<div className="as-map as-map--loading" data-testid="map-loading" role="status">Loading the map…</div>}>
        <IncidentMap
        incident={p.incident}
        drones={p.drones}
        people={p.people}
        observations={p.observations}
        viewRequests={p.viewRequests}
        picking={!!picking}
        annotations={p.annotations}
        layers={layers}
        selectedDroneId={p.selectedDroneId}
        selectedAnnotationId={selectedId}
        groupName={groupName}
        draft={draft}
        onSelectDrone={p.onSelectDrone}
        onSelectAnnotation={setSelectedId}
        onMapClick={onMapClick}
        onMapDoubleClick={() => draft && finish(draft)}
        onRendered={setRendered}
        homeSignal={home}
      />
      </Suspense>

      <details className="as-mapitems">
        <summary className="as-label">Everything on the map, as a list ({rendered.length})</summary>
        <ul className="as-list" data-testid="map-items">
          {rendered.map((r) => (
            <li key={r.id} data-testid="map-item" data-entity-id={r.id} data-kind={r.kind} data-lat={r.lat.toFixed(6)} data-lon={r.lon.toFixed(6)} data-freshness={r.state ?? ''}>
              <span className="as-mono" style={{ minWidth: 90 }}>{r.kind}</span>
              {r.id.startsWith('ann:') ? (
                <button className="as-linkbtn" onClick={() => setSelectedId(r.id.slice(4))}>
                  {r.label}
                </button>
              ) : (
                <span>{r.label}</span>
              )}
              <span className="as-mono as-muted">
                {r.lat.toFixed(5)}, {r.lon.toFixed(5)}
              </span>
              {r.state && <span className="as-label">{r.state}</span>}
            </li>
          ))}
        </ul>
      </details>

      {selected && (
        <SelectedAnnotation
          a={selected}
          incidentId={p.incident.id}
          members={p.members}
          groupName={groupName}
          canEdit={canEdit(selected)}
          onClose={() => setSelectedId(null)}
          onEdit={() => setForm({ geometry: selected.geometry, kind: selected.kind, props: selected.props, editing: selected })}
          onRedraw={() => {
            setRedraw({ id: selected.id, baseVersion: selected.version });
            setDraft({ kind: selected.kind, points: [] });
          }}
          onDelete={() => save(() => api.del(`/api/incidents/${p.incident.id}/annotations/${selected.id}?baseVersion=${selected.version}`))}
          onSetStatus={(unitStatus) => save(() => api.patch(`/api/incidents/${p.incident.id}/annotations/${selected.id}`, { baseVersion: selected.version, props: { unitStatus } }))}
        />
      )}

      {form && (
        <AnnotationForm
          initial={form}
          editing={form.editing}
          groups={p.groups}
          onCancel={() => setForm(null)}
          onSave={async (props) => {
            const editing = form.editing;
            const ok = await save(() =>
              editing
                ? api.patch(`/api/incidents/${p.incident.id}/annotations/${editing.id}`, { baseVersion: editing.version, props })
                : api.post<AnnotationDTO>(`/api/incidents/${p.incident.id}/annotations`, { kind: form.kind, geometry: form.geometry, props }).then((a) => setSelectedId(a.id))
            );
            if (ok) setForm(null);
          }}
        />
      )}
    </section>
  );
}

function AnnotationForm({
  initial,
  editing,
  groups,
  onSave,
  onCancel,
}: {
  initial: { kind: AnnotationKind; props: AnnotationProps };
  editing: AnnotationDTO | null;
  groups: GroupDTO[];
  onSave: (props: AnnotationProps) => Promise<void>;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState(initial.props.label ?? '');
  const [note, setNote] = useState(initial.props.note ?? '');
  const [severity, setSeverity] = useState(initial.props.severity ?? 'high');
  const [groupId, setGroupId] = useState(initial.props.groupId ?? '');
  const [radius, setRadius] = useState(initial.props.radiusM ?? 0);
  const [unitType, setUnitType] = useState<UnitType>(initial.props.unitType ?? 'police');
  const [unitStatus, setUnitStatus] = useState<UnitStatus>(initial.props.unitStatus ?? 'on_scene');
  const [busy, setBusy] = useState(false);
  const k = initial.kind;
  return (
    <Dialog title={`${editing ? 'Edit' : 'New'} ${KIND_LABEL[k].toLowerCase()}`} onClose={onCancel}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await onSave({
            label: label.trim() || undefined,
            note: note.trim() || undefined,
            ...(k === 'hazard' ? { severity } : {}),
            ...(k === 'search_area' ? { groupId: groupId || null } : {}),
            ...(k === 'circle' ? { radiusM: radius } : {}),
            ...(k === 'unit' ? { unitType, unitStatus } : {}),
          });
          setBusy(false);
        }}
        className="as-form"
      >
        {k === 'unit' && (
          <div className="as-grid-2">
            <label className="as-field">
              <span className="as-label">Unit type</span>
              <select className="as-input" value={unitType} onChange={(e) => setUnitType(e.target.value as UnitType)} data-testid="unit-type-select">
                {UNIT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {UNIT_TYPE_INFO[t].glyph} {UNIT_TYPE_INFO[t].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="as-field">
              <span className="as-label">Status</span>
              <select className="as-input" value={unitStatus} onChange={(e) => setUnitStatus(e.target.value as UnitStatus)} data-testid="unit-status-select">
                {UNIT_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {UNIT_STATUS_INFO[st].label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <label className="as-field">
          <span className="as-label">{k === 'unit' ? 'Name or call sign (optional)' : 'Label (what everyone sees on the map)'}</span>
          <input className="as-input" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} autoFocus data-testid="ann-label" placeholder={k === 'hazard' ? 'e.g. Tank 3 leaking ammonia' : k === 'unit' ? 'e.g. PCR van 12, Engine 3' : ''} />
        </label>
        <label className="as-field">
          <span className="as-label">Note (optional)</span>
          <textarea className="as-input" value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} data-testid="ann-note" />
        </label>
        {k === 'hazard' && (
          <label className="as-field">
            <span className="as-label">Severity</span>
            <select className="as-input" value={severity} onChange={(e) => setSeverity(e.target.value as 'low' | 'medium' | 'high')} data-testid="ann-severity">
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
        )}
        {k === 'search_area' && (
          <label className="as-field">
            <span className="as-label">Assigned to group</span>
            <select className="as-input" value={groupId} onChange={(e) => setGroupId(e.target.value)} data-testid="ann-group">
              <option value="">Not assigned yet</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {k === 'circle' && (
          <label className="as-field">
            <span className="as-label">Radius (m)</span>
            <input className="as-input" type="number" min={5} max={50000} value={radius} onChange={(e) => setRadius(Number(e.target.value))} />
          </label>
        )}
        <div className="as-row">
          <button className="as-btn as-btn--primary" disabled={busy} data-testid="ann-save">
            {busy ? 'Saving…' : editing ? `Save as version ${editing.version + 1}` : 'Add to map'}
          </button>
          <button type="button" className="as-btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function SelectedAnnotation({
  a,
  incidentId,
  members,
  groupName,
  canEdit,
  onClose,
  onEdit,
  onRedraw,
  onDelete,
  onSetStatus,
}: {
  a: AnnotationDTO;
  incidentId: string;
  members: MemberDTO[];
  groupName: (id: string | null | undefined) => string | null;
  canEdit: boolean;
  onClose: () => void;
  onEdit: () => void;
  onRedraw: () => void;
  onDelete: () => Promise<boolean>;
  onSetStatus: (s: UnitStatus) => Promise<boolean>;
}) {
  const [history, setHistory] = useState<AnnotationVersionDTO[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const who = (id: string) => members.find((m) => m.id === id)?.displayName ?? 'Someone';
  useEffect(() => setHistory(null), [a.id, a.version]);
  return (
    <div className="as-card as-card--flat" data-spine={a.kind === 'hazard' ? 'danger' : 'accent'} data-testid="annotation-card" data-annotation-id={a.id} data-version={a.version}>
      <div className="as-section-head">
        <span className="as-label">
          {KIND_GLYPH[a.kind]} {KIND_LABEL[a.kind]} · version {a.version}
        </span>
        <button className="as-btn as-btn--sm as-btn--ghost" onClick={onClose} aria-label="Close item details">
          ✕
        </button>
      </div>
      <h3 className="as-card__title" data-testid="annotation-title">
        {a.props.label || KIND_LABEL[a.kind]}
      </h3>
      {a.props.note && <p>{a.props.note}</p>}
      <dl className="as-kv">
        {a.kind === 'unit' && (
          <>
            <dt>Unit</dt>
            <dd data-testid="unit-type">{UNIT_TYPE_INFO[a.props.unitType ?? 'other'].glyph} {UNIT_TYPE_INFO[a.props.unitType ?? 'other'].label}</dd>
            <dt>Status</dt>
            <dd data-testid="unit-status" data-status={a.props.unitStatus}>{a.props.unitStatus ? UNIT_STATUS_INFO[a.props.unitStatus].label : '—'}</dd>
          </>
        )}
        {a.props.severity && (
          <>
            <dt>Severity</dt>
            <dd>{a.props.severity}</dd>
          </>
        )}
        {a.kind === 'search_area' && (
          <>
            <dt>Assigned to</dt>
            <dd data-testid="annotation-group">{groupName(a.props.groupId) ?? 'Not assigned'}</dd>
          </>
        )}
        {a.props.radiusM && (
          <>
            <dt>Radius</dt>
            <dd>{a.props.radiusM} m</dd>
          </>
        )}
        <dt>Added by</dt>
        <dd>
          {who(a.createdBy)} · {formatClock(a.createdAt)}
        </dd>
        {a.version > 1 && (
          <>
            <dt>Last change</dt>
            <dd>
              {who(a.updatedBy)} · {formatClock(a.updatedAt)}
            </dd>
          </>
        )}
      </dl>
      {a.kind === 'unit' && canEdit && (
        <div className="as-row as-row--tight" role="group" aria-label="Update unit status" style={{ marginTop: 10 }}>
          {UNIT_STATUSES.filter((st) => st !== a.props.unitStatus).map((st) => (
            <button key={st} className="as-btn as-btn--sm" onClick={() => void onSetStatus(st)} data-testid={`unit-set-${st}`}>
              Mark {UNIT_STATUS_INFO[st].label.toLowerCase()}
            </button>
          ))}
        </div>
      )}
      <div className="as-row" style={{ marginTop: 12 }}>
        {canEdit && (
          <>
            <button className="as-btn as-btn--sm" onClick={onEdit} data-testid="annotation-edit">
              Edit details
            </button>
            <button className="as-btn as-btn--sm" onClick={onRedraw} data-testid="annotation-redraw">
              Redraw shape
            </button>
            <button className="as-btn as-btn--sm as-btn--danger" onClick={() => setConfirm(true)} data-testid="annotation-delete">
              Remove
            </button>
          </>
        )}
        <button
          className="as-btn as-btn--sm as-btn--ghost"
          onClick={async () => setHistory((await api.get<{ versions: AnnotationVersionDTO[] }>(`/api/incidents/${incidentId}/annotations/${a.id}/versions`)).versions)}
          data-testid="annotation-history-open"
        >
          History
        </button>
      </div>
      {history && (
        <ol className="as-list" data-testid="annotation-history" style={{ marginTop: 10 }}>
          {[...history].reverse().map((v) => (
            <li key={v.version} data-version={v.version} data-current={v.version === a.version}>
              <span className="as-mono">v{v.version}</span>
              <span style={{ flex: 1 }}>
                {v.props.label || '—'} · {v.geometry.type === 'Point' ? `${v.geometry.coordinates[1].toFixed(5)}, ${v.geometry.coordinates[0].toFixed(5)}` : `${v.geometry.type === 'Polygon' ? v.geometry.coordinates[0].length - 1 : v.geometry.coordinates.length} points`}
              </span>
              <span className="as-label">
                {who(v.authorMemberId)} · {formatClock(v.createdAt)} · {v.version === a.version ? 'current' : 'superseded'}
              </span>
            </li>
          ))}
        </ol>
      )}
      {confirm && (
        <Dialog title="Remove from the map?" onClose={() => setConfirm(false)}>
          <p>Everyone stops seeing it. The record keeps every version, including who removed it.</p>
          <div className="as-row">
            <button className="as-btn as-btn--danger" onClick={async () => (await onDelete()) && setConfirm(false)} data-testid="annotation-delete-confirm">
              Remove
            </button>
            <button className="as-btn" onClick={() => setConfirm(false)}>
              Keep it
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

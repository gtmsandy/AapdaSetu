import { useMemo, useState } from 'react';
import type { GroupDTO, IncidentEventDTO, MemberDTO } from '@cockpit/protocol';
import { categoryOf, describeEvent, isPresence, type EventCategory } from '../event-text';
import { formatClock } from '../ui';

const CATS: [EventCategory | 'all', string][] = [
  ['all', 'All'],
  ['comms', 'Messages & reports'],
  ['map', 'Map'],
  ['people', 'People'],
  ['drones', 'Drones'],
  ['requests', 'Requests'],
  ['incident', 'Incident'],
];

/**
 * The record as a timeline (FR-5.2, S-6.8.1). Search matches the plain-English text, so
 * "first sighting" style questions ("casualty", "Tank 3") work without knowing event types.
 * onPick (review): clicking a row moves the replay to that moment.
 */
export function ActivityFeed({
  events,
  members,
  groups,
  title = 'Activity',
  searchable = true,
  onPick,
  pickedSeq,
}: {
  events: IncidentEventDTO[];
  members: MemberDTO[];
  groups: GroupDTO[];
  title?: string;
  searchable?: boolean;
  onPick?: (e: IncidentEventDTO) => void;
  pickedSeq?: number | null;
}) {
  const [showPresence, setShowPresence] = useState(false);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<EventCategory | 'all'>('all');
  const [who, setWho] = useState('');
  const rows = useMemo(() => events.map((e) => ({ e, text: describeEvent(e, members, groups) })), [events, members, groups]);
  const needle = q.trim().toLowerCase();
  const shown = rows
    .filter(({ e }) => showPresence || !isPresence(e))
    .filter(({ e }) => cat === 'all' || categoryOf(e.type) === cat)
    .filter(({ e }) => !who || e.actorMemberId === who)
    .filter(({ text, e }) => !needle || text.toLowerCase().includes(needle) || e.type.includes(needle))
    .reverse();
  const filtered = needle || cat !== 'all' || who;
  return (
    <section aria-labelledby="feed-title" data-testid="activity-feed">
      <div className="as-section-head">
        <h2 id="feed-title" className="as-h3">
          {title}
        </h2>
        <label className="as-label" style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={showPresence} onChange={(e) => setShowPresence(e.target.checked)} /> Show connections &amp; receipts
        </label>
      </div>
      {searchable && (
        <div className="as-feedfilter" role="search">
          <input className="as-input as-input--sm" type="search" placeholder="Search the record… (e.g. casualty, Tank 3)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the timeline" data-testid="feed-search" />
          <select className="as-select as-select--sm" value={cat} onChange={(e) => setCat(e.target.value as EventCategory | 'all')} aria-label="Kind of activity" data-testid="feed-category">
            {CATS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <select className="as-select as-select--sm" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Who" data-testid="feed-actor">
            <option value="">Anyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
          {filtered && (
            <span className="as-small" role="status" data-testid="feed-count">
              {shown.length} match{shown.length === 1 ? '' : 'es'}
            </span>
          )}
        </div>
      )}
      <ol className="as-feed" aria-live={onPick ? 'off' : 'polite'} aria-relevant="additions">
        {shown.map(({ e, text }) => (
          <li key={e.seq} data-testid="feed-item" data-seq={e.seq} data-type={e.type} className={pickedSeq === e.seq ? 'as-feed__picked' : undefined}>
            <time dateTime={e.recordedAt} title={`#${e.seq} · recorded ${e.recordedAt}${e.occurredAt && e.occurredAt !== e.recordedAt ? ` · happened ${e.occurredAt}` : ''}`}>
              {formatClock(e.recordedAt)}
            </time>
            {onPick ? (
              <button type="button" className="as-linkbtn as-feed__pick" onClick={() => onPick(e)} title="Show the map at this moment">
                {text}
              </button>
            ) : (
              <span>{text}</span>
            )}
          </li>
        ))}
        {shown.length === 0 && <li className="as-muted">{filtered ? 'Nothing matches.' : 'Nothing yet.'}</li>}
      </ol>
    </section>
  );
}

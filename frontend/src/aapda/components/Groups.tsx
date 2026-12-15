import { useState } from 'react';
import type { GroupDTO, MemberDTO } from '@cockpit/protocol';
import { api } from '../api';
import { Dialog } from '../ui';

export function Groups({ groups, members, canManage, incidentId }: { groups: GroupDTO[]; members: MemberDTO[]; canManage: boolean; incidentId: string }) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<GroupDTO | null>(null);
  const name = (id: string) => members.find((m) => m.id === id)?.displayName ?? '?';
  const active = members.filter((m) => !m.leftAt && m.role !== 'reviewer');

  return (
    <section aria-labelledby="groups-title" data-testid="groups">
      <div className="as-section-head">
        <h2 id="groups-title" className="as-h3">
          Groups
        </h2>
        {canManage && (
          <button className="as-btn as-btn--sm" onClick={() => setCreating(true)} data-testid="group-create-open">
            + New group
          </button>
        )}
      </div>
      <ul className="as-list">
        {groups.map((g) => (
          <li key={g.id} data-testid="group" data-group-name={g.name} style={{ alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontFamily: 'var(--f-head)' }}>
                {g.name} <span className="as-label">· {g.kind === 'suggested' ? 'suggested' : 'custom'}</span>
              </div>
              <div className="as-muted as-small">{g.memberIds.length ? g.memberIds.map(name).join(', ') : 'No one yet'}</div>
            </div>
            {canManage && (
              <button className="as-btn as-btn--sm as-btn--ghost" onClick={() => setEditing(g)} aria-label={`Edit members of ${g.name}`}>
                Edit
              </button>
            )}
          </li>
        ))}
      </ul>
      {creating && <CreateGroup members={active} incidentId={incidentId} onClose={() => setCreating(false)} />}
      {editing && <EditGroup group={groups.find((g) => g.id === editing.id) ?? editing} members={active} incidentId={incidentId} onClose={() => setEditing(null)} />}
    </section>
  );
}

function CreateGroup({ members, incidentId, onClose }: { members: MemberDTO[]; incidentId: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    try {
      await api.post(`/api/incidents/${incidentId}/groups`, { name, memberIds: picked });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Dialog title="New group" onClose={onClose}>
      <div className="as-stack">
        <div className="as-field">
          <label className="as-label" htmlFor="group-name">
            Name
          </label>
          <input id="group-name" className="as-input" placeholder="Crews near the tanks" value={name} onChange={(e) => setName(e.target.value)} data-testid="group-name" />
        </div>
        <MemberPicker members={members} picked={picked} onToggle={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))} />
        {err && <p className="as-error">{err}</p>}
        <div className="as-row">
          <button className="as-btn as-btn--primary" disabled={name.trim().length < 2} onClick={submit} data-testid="group-create">
            Create group
          </button>
          <button className="as-btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function EditGroup({ group, members, incidentId, onClose }: { group: GroupDTO; members: MemberDTO[]; incidentId: string; onClose: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const toggle = async (id: string) => {
    try {
      const path = `/api/incidents/${incidentId}/groups/${group.id}/members/${id}`;
      if (group.memberIds.includes(id)) await api.del(path);
      else await api.put(path);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Dialog title={`Members of ${group.name}`} onClose={onClose}>
      <MemberPicker members={members} picked={group.memberIds} onToggle={toggle} />
      {err && <p className="as-error">{err}</p>}
      <button className="as-btn" style={{ marginTop: 12 }} onClick={onClose}>
        Done
      </button>
    </Dialog>
  );
}

function MemberPicker({ members, picked, onToggle }: { members: MemberDTO[]; picked: string[]; onToggle: (id: string) => void }) {
  return (
    <div className="as-chips" role="group" aria-label="Members">
      {members.map((m) => (
        <button key={m.id} type="button" className="as-chip" role="checkbox" aria-checked={picked.includes(m.id)} onClick={() => onToggle(m.id)}>
          <span className="as-chip__glyph" aria-hidden="true">
            {picked.includes(m.id) ? '■' : '□'}
          </span>
          {m.displayName}
        </button>
      ))}
    </div>
  );
}

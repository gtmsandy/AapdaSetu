import { useState } from 'react';
import { useIncident } from '../incident-store';
import { Messages, useNeedsAck } from './Messages';
import { Observations } from './Observations';
import { Requests } from './Requests';

type Tab = 'messages' | 'reports' | 'requests';

/** Messages, field reports and drone view requests in one tabbed panel. */
export function CommsPanel({ incidentId }: { incidentId: string }) {
  const s = useIncident((x) => x.snapshot);
  const [tab, setTab] = useState<Tab>('messages');
  const needAck = useNeedsAck().length;
  if (!s) return null;
  const canSend = s.incident.status === 'active' && s.me.role !== 'reviewer';
  const openReq = s.viewRequests.filter((r) => ['open', 'assigned', 'accepted', 'in_progress'].includes(r.status)).length;
  const tabs: [Tab, string, number][] = [
    ['messages', 'Messages', needAck],
    ['reports', 'Field reports', s.observations.length],
    ['requests', 'Drone requests', openReq],
  ];
  return (
    <section className="as-comms" aria-label="Communications" data-testid="comms">
      <div className="as-tabs" role="tablist">
        {tabs.map(([id, label, n]) => (
          <button key={id} role="tab" id={`tab-${id}`} aria-selected={tab === id} aria-controls={`panel-${id}`} className="as-tab" onClick={() => setTab(id)} data-testid={`comms-tab-${id}`}>
            {label}
            {n > 0 && <span className={`as-count${id === 'messages' ? ' as-count--alert' : ''}`}>{n}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="as-comms__body">
        {tab === 'messages' && <Messages s={s} incidentId={incidentId} canSend={canSend} />}
        {tab === 'reports' && <Observations s={s} incidentId={incidentId} canSend={canSend} />}
        {tab === 'requests' && <Requests s={s} incidentId={incidentId} canSend={canSend} />}
      </div>
    </section>
  );
}

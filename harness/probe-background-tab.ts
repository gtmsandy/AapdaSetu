/**
 * Reproduces "the owner gets disconnected after 1-2 minutes": the owner's tab is frozen the way a
 * browser freezes a background tab (CDP Page.setWebLifecycleState), while a crew member watches
 * the roster. Then the owner's tab comes back and we measure how long until the crew sees the
 * owner online again. Usage: npx tsx harness/probe-background-tab.ts [freezeSeconds]
 */
import { World, within } from '../src/actors.js';
import { Evidence } from '../src/evidence.js';

const freezeS = Number(process.argv[2] ?? 75);
const mode = process.argv[3] ?? 'freeze'; // freeze | offline
const w = new World(new Evidence());
await w.start();
try {
  const { owner, incidentId } = await w.ownerCreates({ title: `bg-tab probe ${Date.now() % 10000}`, drones: [], via: 'api' });
  const snap = await owner.call('GET', `/api/incidents/${incidentId}/snapshot`);
  const ownerId = snap.body?.me?.id;
  const link = await w.invite(owner, incidentId);
  const { actor: crew } = await w.join('Crew watcher', link);
  const ownerRow = crew.page.locator(`[data-testid="roster-member"][data-member-id="${ownerId}"]`);
  const online = async () => (await ownerRow.getAttribute('data-online')) === 'true';
  console.log('owner online on crew screen before freeze:', await online());

  const cdp = await owner.ctx.newCDPSession(owner.page);
  if (mode === 'freeze') await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  else await owner.ctx.setOffline(true);
  const t0 = Date.now();
  const off = await within(freezeS * 1000, async () => !(await online()));
  console.log(`owner tab frozen: crew sees owner offline ${off === null ? `NOT within ${freezeS}s` : `after ${((Date.now() - t0) / 1000).toFixed(0)} s`}`);
  const rest = freezeS * 1000 - (Date.now() - t0);
  if (rest > 0) await new Promise((r) => setTimeout(r, rest));

  if (mode === 'freeze') await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  else await owner.ctx.setOffline(false);
  await owner.page.bringToFront();
  const t1 = Date.now();
  const back = await within(60_000, async () => await online());
  console.log(`owner tab active again: crew sees owner online ${back === null ? 'NOT within 60 s' : `after ${Date.now() - t1} ms`}`);
  const ownerLink = await owner.page.getByTestId('link-state').textContent().catch(() => null);
  console.log('owner own link indicator:', ownerLink);
} finally {
  await w.close?.();
  process.exit(0);
}

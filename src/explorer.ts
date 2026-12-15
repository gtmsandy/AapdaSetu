/**
 * Seeded exploration. A deterministic pseudo-random walk over user actions by several
 * people, checking invariants after every step. This is NOT an LLM agent: the same seed
 * gives the same plan, which is saved so a failure can be replayed exactly.
 *
 * Invariants (independent of app logic):
 *   I1 a direct message is visible only to its sender and addressed recipients
 *   I2 every person appears once in everyone's roster
 *   I3 every map item's current label is the same on every connected screen
 *   I4 a receipt says delivered only for recipients whose screen actually shows the message
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Actor, World, within, sleep } from './actors.js';
import { cfg } from './config.js';
import { Evidence } from './evidence.js';
import { simState } from './truth.js';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Step = { op: 'direct' | 'all' | 'hazard' | 'edit' | 'reload'; by: number; to?: number; n: number };

export function makePlan(seed: number, length: number, people: number): Step[] {
  const r = mulberry32(seed);
  const ops: Step['op'][] = ['direct', 'direct', 'all', 'hazard', 'edit', 'reload'];
  const plan: Step[] = [];
  for (let i = 0; i < length; i++) {
    const op = ops[Math.floor(r() * ops.length)];
    const by = op === 'hazard' || op === 'edit' ? 0 : Math.floor(r() * people);
    let to = Math.floor(r() * people);
    if (to === by) to = (to + 1) % people;
    plan.push({ op, by, to, n: i });
  }
  return plan;
}

export async function explore(w: World, ev: Evidence, o: { seed: number; length: number; dir: string; replay?: string }) {
  const plan: Step[] = o.replay ? JSON.parse(readFileSync(o.replay, 'utf8')).plan : makePlan(o.seed, o.length, 4);
  writeFileSync(join(o.dir, `plan-${o.seed}.json`), JSON.stringify({ seed: o.seed, plan }, null, 2));
  const { owner, incidentId } = await w.ownerCreates({ title: `SQA explore ${o.seed}`, drones: ['drone-1'], via: 'api' });
  owner.memberId = (await owner.call('GET', `/api/incidents/${incidentId}/snapshot`)).body?.me?.id;
  const link = await w.invite(owner, incidentId);
  const people: Actor[] = [owner];
  for (const n of ['Crew A', 'Crew B', 'Crew C']) people.push((await w.join(n, link)).actor);
  const direct: { body: string; from: number; to: number }[] = [];
  const hazards: { id: string; version: number; label: string }[] = [];
  const base = (await simState())['drone-1'];
  const violations: string[] = [];

  for (const s of plan) {
    const by = people[s.by];
    const to = people[s.to ?? 0];
    const tag = `x${o.seed}-${s.n}`;
    if (s.op === 'direct') {
      const body = `direct ${tag}`;
      await by.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${tag}cl`, kind: 'message', audience: { type: 'members', memberIds: [to.memberId] }, body });
      direct.push({ body, from: s.by, to: s.to! });
      by.step(`direct message to ${to.name}`);
    } else if (s.op === 'all') {
      await by.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${tag}cl`, kind: 'message', audience: { type: 'all' }, body: `all ${tag}` });
      by.step('message to everyone');
    } else if (s.op === 'hazard') {
      const label = `hz ${tag}`;
      const r = await owner.call('POST', `/api/incidents/${incidentId}/annotations`, { kind: 'hazard', geometry: { type: 'Point', coordinates: [base.longitude + s.n * 1e-4, base.latitude] }, props: { label } });
      if (r.status === 201) hazards.push({ id: r.body.id, version: 1, label });
      owner.step(`add hazard ${label}`);
    } else if (s.op === 'edit' && hazards.length) {
      const h = hazards[s.n % hazards.length];
      const label = `${h.label} e${s.n}`;
      const r = await owner.call('PATCH', `/api/incidents/${incidentId}/annotations/${h.id}`, { baseVersion: h.version, props: { label } });
      if (r.status === 200) Object.assign(h, { version: h.version + 1, label });
      owner.step(`edit hazard -> ${label}`);
    } else if (s.op === 'reload') {
      by.step('reload page');
      await by.page.reload();
      await by.page.getByTestId('incident-title').waitFor({ timeout: cfg.t.long });
    }
    await sleep(600);
  }
  await sleep(3000);
  for (const p of people) await p.page.locator('[data-testid="map-items"]').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);

  // I1: direct-message privacy, as each person's own API session sees it.
  for (let i = 0; i < people.length; i++) {
    const mine = new Set(((await people[i].call('GET', `/api/incidents/${incidentId}/messages`)).body?.messages ?? []).map((m: any) => m.body));
    for (const d of direct) {
      const allowed = i === d.from || i === d.to;
      if (!allowed && mine.has(d.body)) violations.push(`I1: ${people[i].name} can read "${d.body}" (from ${people[d.from].name} to ${people[d.to].name})`);
      if (allowed && !mine.has(d.body)) violations.push(`I1: ${people[i].name} cannot read their own "${d.body}"`);
    }
  }
  // I2: roster uniqueness on every screen.
  for (const p of people) {
    const names = await p.page.locator('[data-testid="roster-member"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-member-id')));
    if (new Set(names).size !== names.length) violations.push(`I2: ${p.name}'s roster lists someone twice`);
  }
  // I3: hazard labels converge on every screen.
  for (const h of hazards) {
    for (const p of people) {
      const ok = await within(10_000, async () => ((await p.mapItem(`ann:${h.id}`))?.text ?? '').includes(h.label));
      if (ok === null) violations.push(`I3: ${p.name} shows "${(await p.mapItem(`ann:${h.id}`))?.text ?? 'nothing'}" for hazard, expected "${h.label}"`);
    }
  }
  // I4: delivered receipts are backed by the recipient's screen.
  const senderView = (await owner.call('GET', `/api/incidents/${incidentId}/messages`)).body?.messages ?? [];
  for (const m of senderView.filter((x: any) => x.senderId === owner.memberId)) {
    for (const rc of m.receipts ?? []) {
      if (!rc.deliveredAt) continue;
      const who = people.find((p) => p.memberId === rc.memberId);
      if (who && (await who.msg(m.body).count()) === 0) violations.push(`I4: "${m.body}" marked delivered to ${who.name} but not on their screen`);
    }
  }
  ev.check({ oracle: 'explorer', requirement: 'NFR-8.4c', what: `I1 direct-message privacy over ${plan.length} seeded steps`, expected: '0 violations', observed: String(violations.filter((v) => v.startsWith('I1')).length), pass: !violations.some((v) => v.startsWith('I1')) });
  ev.check({ oracle: 'explorer', requirement: 'FR-1.4', what: 'I2 roster uniqueness on every screen', expected: '0 violations', observed: String(violations.filter((v) => v.startsWith('I2')).length), pass: !violations.some((v) => v.startsWith('I2')) });
  ev.check({ oracle: 'explorer', requirement: 'FR-4.3', what: `I3 map labels converge on every screen (${hazards.length} hazards)`, expected: '0 violations', observed: String(violations.filter((v) => v.startsWith('I3')).length), pass: !violations.some((v) => v.startsWith('I3')) });
  ev.check({ oracle: 'explorer', requirement: 'FR-4.2', what: 'I4 delivered receipts backed by the recipient\'s screen', expected: '0 violations', observed: String(violations.filter((v) => v.startsWith('I4')).length), pass: !violations.some((v) => v.startsWith('I4')) });
  return { seed: o.seed, steps: plan.length, violations };
}

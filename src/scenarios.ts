/**
 * Scenarios. Each one plays a §6 operational moment with several people, then asks
 * oracles whether what each person SEES matches independent truth:
 *   map/telemetry  -> simulator control state      video -> the starter's fault controls
 *   messaging      -> who the test really addressed / who was really connected
 *   history        -> the test's own action ledger
 * Expected values are computed from those sources, never from the application's code.
 */
import AxeBuilder from '@axe-core/playwright';
import { Actor, World, within, sleep } from './actors.js';
import { cfg } from './config.js';
import { Evidence } from './evidence.js';
import type { Category } from './registry.js';
import { clearFaults, command, fault, metres, simState, simTelemetry } from './truth.js';

export interface Scenario {
  id: string;
  title: string;
  /** demo: the fixed two-scenario suite used live in the video (map truth + video honesty). */
  suites: ('smoke' | 'regression' | 'demo' | 'perf')[];
  requirements: string[];
  categories: Category[];
  moments: string[];
  run(w: World, ev: Evidence): Promise<void>;
}

const uid = () => Math.random().toString(36).slice(2, 8);
const DRONE_A = 'drone-1';
const DRONE_B = 'drone-2';

/** Common opening: owner creates an incident with two drones, a responder (phone) and an operator (desktop) join. */
async function opening(w: World, ev: Evidence, o: { drones?: string[]; via?: 'ui' | 'api' } = {}) {
  const { owner, incidentId, ms } = await w.ownerCreates({ title: `SQA ${uid()} ammonia leak`, drones: o.drones ?? [DRONE_A, DRONE_B], via: o.via ?? 'api' });
  ev.metric('incident_create_ms', ms, 'ms');
  const snap = await owner.call('GET', `/api/incidents/${incidentId}/snapshot`);
  owner.memberId = snap.body?.me?.id ?? null;
  const link = await w.invite(owner, incidentId);
  const r = await w.join('Ravi (crew)', link, { viewport: { width: 390, height: 844 }, mobile: true });
  ev.metric('join_ms_mobile', r.ms, 'ms');
  const p = await w.join('Priya (drone op)', link);
  ev.metric('join_ms_desktop', p.ms, 'ms');
  return { owner, incidentId, link, responder: r.actor, operator: p.actor };
}

async function receiptState(sender: Actor, incidentId: string, body: string, memberId: string) {
  const r = await sender.call('GET', `/api/incidents/${incidentId}/messages`);
  const m = (r.body?.messages ?? []).find((x: any) => x.body === body);
  const rc = m?.receipts?.find((x: any) => x.memberId === memberId);
  return { msg: m, state: !rc ? 'none' : rc.acknowledgedAt ? 'acknowledged' : rc.deliveredAt ? 'delivered' : 'accepted' };
}

/** On a phone the chat is a tab; make sure it is showing. */
async function showChat(a: Actor) {
  const t = a.page.getByTestId('mtab-chat');
  if (await t.isVisible().catch(() => false)) await t.click();
}
async function showTab(a: Actor, tab: string) {
  const t = a.page.getByTestId(`mtab-${tab}`);
  if (await t.isVisible().catch(() => false)) await t.click();
}

export const SCENARIOS: Scenario[] = [
  // ------------------------------------------------------------------ onboarding
  {
    id: 'SQ-01-onboarding',
    title: 'Owner starts an incident in the UI, crews join from a link on a phone and a laptop, everyone is counted once',
    suites: ['smoke', 'regression'],
    requirements: ['FR-1.1', 'FR-1.2', 'FR-1.3', 'FR-1.4', 'FR-2.1', 'NFR-8.2', 'NFR-8.4a'],
    categories: ['L1-functional', 'L1-e2e', 'L1-responsive', 'L3-realtime', 'L3-performance'],
    moments: ['S-6.1.2', 'S-6.7.1'],
    async run(w, ev) {
      const { owner, incidentId, link, responder, operator } = await opening(w, ev, { via: 'ui' });
      // FR-1.1: the owner started it through the UI and is inside a live incident.
      const own = await owner.call('GET', `/api/incidents/${incidentId}/snapshot`);
      const onPage = owner.page.url().includes(`/i/${incidentId}`);
      ev.check({ oracle: 'ui', requirement: 'FR-1.1', what: 'owner starts an incident from the UI and is taken into it', expected: 'incident page open, status active, owner role', observed: `page ${onPage ? 'open' : owner.page.url()}, status ${own.body?.incident?.status}, role ${own.body?.me?.role}`, pass: onPage && own.body?.incident?.status === 'active' && own.body?.me?.role === 'owner' });
      // FR-1.2: one shareable link with an unguessable token brought both people in.
      const token = link.split('/join/')[1] ?? '';
      const ins = [responder.page.url(), operator.page.url()].filter((u) => u.includes(`/i/${incidentId}`)).length;
      ev.check({ oracle: 'security', requirement: 'FR-1.2', what: 'the invite link has an unguessable token and brings people into this incident', expected: 'token >= 43 base64url chars (256 bit); 2 of 2 joiners inside', observed: `token ${token.length} chars, ${ins} of 2 inside`, pass: /^[A-Za-z0-9_-]{43,}$/.test(token) && ins === 2 });
      // Roster on the owner's screen: both joiners, online, once each.
      const t = await within(cfg.t.normal, async () => {
        const n = await owner.page.locator('[data-testid="roster-member"][data-online="true"]').count();
        return n >= 3;
      });
      ev.check({ oracle: 'multi-user', requirement: 'FR-1.4', what: 'owner sees both joiners online', expected: '3 online (owner + 2)', observed: t === null ? 'not within 15 s' : `after ${t} ms`, pass: t !== null, actors: ['owner'] });
      if (t !== null) ev.metric('roster_propagation_ms', t, 'ms');

      // Incident status and running clock are visible to a joiner.
      const clock = ((await responder.page.getByTestId('incident-elapsed').textContent()) ?? '').trim();
      ev.check({ oracle: 'ui', requirement: 'FR-2.1', what: 'joiner sees the incident title and a running clock', expected: 'title + h:mm:ss clock', observed: `clock "${clock}"`, pass: /\d+:\d{2}/.test(clock) && (await responder.page.getByTestId('incident-title').count()) > 0 });
      const guess = await responder.call('GET', `/api/join/${'A'.repeat(43)}`);
      ev.check({ oracle: 'security', requirement: 'NFR-8.4a', what: 'a guessed invite link is refused', expected: '404/410', observed: String(guess.status), pass: [404, 410].includes(guess.status) });
      // A second tap on the same link from the same phone (bad signal, retry) must not create a second person.
      responder.step('opens the same invite link again and taps Join again (retry)');
      await responder.page.goto(`${cfg.base}${link}`);
      await responder.page.getByTestId('join-name').fill('Ravi (crew)');
      await responder.page.locator('[data-testid^="join-profile-"]').first().click();
      await responder.page.getByTestId('join-submit').click();
      await responder.page.waitForURL(/\/i\//, { timeout: cfg.t.normal }).catch(() => undefined);
      await sleep(2000);
      const names = await owner.page.locator('[data-testid="roster-member"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-member-name')));
      const ravis = names.filter((n) => n === 'Ravi (crew)').length;
      ev.check({ oracle: 'multi-user', requirement: 'FR-1.4', what: 'join retry from the same device does not duplicate the person', expected: '1 "Ravi (crew)" in roster', observed: `${ravis}`, pass: ravis === 1, actors: ['owner', 'responder'] });
      const api = await owner.call('GET', `/api/incidents/${incidentId}/snapshot`);
      const live = (api.body?.members ?? []).filter((m: any) => !m.leftAt).length;
      ev.check({ oracle: 'api', requirement: 'FR-1.4', what: 'member count in the owner\'s snapshot', expected: '3', observed: String(live), pass: live === 3 });

      // Mobile: no horizontal scroll, chat reachable, primary targets big enough.
      const overflow = await responder.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ev.check({ oracle: 'ui', requirement: 'NFR-8.2', what: 'phone layout has no horizontal overflow', expected: '<= 0 px', observed: `${overflow} px`, pass: overflow <= 0 });
      await showChat(responder);
      const send = await responder.page.getByTestId('compose-send').boundingBox();
      ev.check({ oracle: 'ui', requirement: 'NFR-8.2', what: 'Send button is a usable touch target on a phone', expected: '>= 36 px tall', observed: `${send?.height ?? 0} px`, pass: (send?.height ?? 0) >= 36 });
      void operator;
    },
  },

  // ------------------------------------------------------------------ map truth
  {
    id: 'SQ-02-map-telemetry-truth',
    title: 'Drone position and battery on screen match the simulator; a crew position appears for the pilot',
    suites: ['smoke', 'regression', 'demo'],
    requirements: ['FR-2.3', 'FR-3.1', 'FR-3.2', 'FR-2.2', 'NFR-8.1a'],
    categories: ['L2-map', 'L2-telemetry', 'L3-realtime'],
    moments: ['S-6.1.1', 'S-6.1.4'],
    async run(w, ev) {
      const { incidentId, responder, operator } = await opening(w, ev);
      await command(DRONE_A, 'takeoff');
      operator.step(`watch ${DRONE_A} on the map list`);
      await operator.page.locator('[data-testid="map-items"]').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
      const seen = await within(cfg.t.long, async () => (await operator.mapItem(`drone:${DRONE_A}`)) !== null);
      ev.check({ oracle: 'map', requirement: 'FR-3.1', what: `${DRONE_A} is on the operator's map`, expected: 'present', observed: seen === null ? 'absent' : 'present', pass: seen !== null });
      // Compare rendered position with simulator truth several times while it flies.
      let worst = 0;
      const errs: number[] = [];
      for (let i = 0; i < 6; i++) {
        const before = (await simState())[DRONE_A];
        const ui = await operator.mapItem(`drone:${DRONE_A}`);
        const after = (await simState())[DRONE_A];
        if (!ui || !before || !after) continue;
        // The UI may show any position between the two truth reads, plus one telemetry period of motion.
        const d = Math.min(metres(ui.lat, ui.lon, before.latitude, before.longitude), metres(ui.lat, ui.lon, after.latitude, after.longitude));
        errs.push(Math.round(d));
        worst = Math.max(worst, d);
        await sleep(1500);
      }
      ev.check({ oracle: 'map', requirement: 'FR-2.3', what: `rendered ${DRONE_A} position vs simulator truth (6 samples)`, expected: 'every sample within 30 m', observed: `errors m: ${errs.join(', ') || 'no samples'}`, pass: errs.length >= 4 && worst <= 30, actors: ['operator'] });
      ev.metric('drone_position_error_max_m', worst, 'm');

      // Battery on the drone panel vs truth.
      const panelBattery = async () => Number(((await operator.page.getByTestId('drone-battery').textContent()) ?? '').match(/(\d+(?:\.\d+)?)\s*%/)?.[1] ?? NaN);
      const truthB = (await simState())[DRONE_A].battery;
      const uiB = await panelBattery();
      ev.check({ oracle: 'telemetry', requirement: 'FR-3.2', what: 'battery shown vs simulator battery', expected: `${truthB}% ±2`, observed: `${uiB}%`, pass: Math.abs(uiB - truthB) <= 2 });
      const bf = await operator.page.getByTestId('drone-battery').getAttribute('data-freshness');
      ev.check({ oracle: 'telemetry', requirement: 'NFR-8.1a', what: 'battery freshness while telemetry flows', expected: 'LIVE', observed: bf ?? 'none', pass: bf === 'LIVE' });

      // Where is the drone looking: heading shown vs simulator heading.
      const hTruth = (await simState())[DRONE_A].heading;
      const hUi = Number(((await operator.page.getByTestId('drone-heading').textContent()) ?? '').match(/(-?\d+(?:\.\d+)?)\s*°/)?.[1] ?? NaN);
      const hErr = Math.abs((((hUi - hTruth) % 360) + 540) % 360 - 180);
      ev.check({ oracle: 'telemetry', requirement: 'FR-2.3', what: 'heading shown vs simulator heading (where the drone looks)', expected: `${hTruth}° ±10°`, observed: `${hUi}°`, pass: hErr <= 10 });
      // Crew shares a (simulated) location; pilot sees it as a person on the map.
      await showTab(responder, 'people');
      responder.step('share simulated location');
      await responder.page.getByTestId('share-simulated').click();
      const pid = `person:${responder.memberId}`;
      const t = await within(cfg.t.normal, async () => {
        const it = await operator.mapItem(pid);
        return !!it && it.freshness === 'LIVE';
      });
      ev.check({ oracle: 'map', requirement: 'FR-2.2', what: 'crew position appears on the pilot\'s map, marked LIVE', expected: 'within 15 s', observed: t === null ? `not seen (${JSON.stringify(await operator.mapItem(pid))})` : `${t} ms`, pass: t !== null, actors: ['responder', 'operator'] });
      if (t !== null) ev.metric('location_propagation_ms', t, 'ms');
      void incidentId;
      await command(DRONE_A, 'land');
    },
  },

  // ------------------------------------------------------------------ video
  {
    id: 'SQ-03-video-honesty',
    title: 'Video is LIVE only when that drone\'s frames arrive; a frozen feed or the wrong feed is caught',
    suites: ['smoke', 'regression', 'demo'],
    requirements: ['FR-2.3', 'NFR-8.1b', 'NFR-8.3b'],
    categories: ['L2-video', 'L3-realtime'],
    moments: ['S-6.6.2'],
    async run(w, ev) {
      const { operator } = await opening(w, ev, { drones: [DRONE_A, DRONE_B] });
      const p = operator.page;
      const vid = p.getByTestId('drone-video');
      const fresh = async () => (await vid.getAttribute('data-freshness')) ?? '';
      operator.step(`watch ${DRONE_A} video`);
      await p.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).click();
      const live = await within(cfg.t.long, async () => (await fresh()) === 'LIVE');
      ev.check({ oracle: 'video', requirement: 'FR-2.3', what: `${DRONE_A} video becomes LIVE`, expected: 'LIVE within 40 s', observed: live === null ? `stayed ${await fresh()}` : `${live} ms`, pass: live !== null });
      if (live !== null) ev.metric('video_first_live_ms', live, 'ms');

      // Wrong-feed check: freeze only drone B at the source, then switch to B. B's own frames stop,
      // so the honest label for B cannot be LIVE. If the UI is still showing A's feed, it would be.
      // Second, direct identity oracle: which stream did this browser actually ask for?
      const streams: string[] = [];
      p.on('request', (r) => {
        const u = r.url();
        if (r.method() === 'POST' && (/\/media\/[^/?]+$/.test(u) || /whep/i.test(u))) streams.push(u);
      });
      await fault('video-freeze', { deviceId: DRONE_B, seconds: 40 });
      operator.step(`switch to ${DRONE_B} (its source is frozen)`);
      await p.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_B}"]`).click();
      await sleep(12_000);
      const samples: string[] = [];
      for (let i = 0; i < 4; i++) {
        samples.push(await fresh());
        await sleep(1000);
      }
      const dev = await vid.getAttribute('data-device-id');
      const asked = streams.filter((u) => u.includes(DRONE_B)).length;
      const wrong = streams.filter((u) => u.includes(DRONE_A)).length;
      ev.check({ oracle: 'video', requirement: 'FR-2.3', what: `after switching to ${DRONE_B} the browser requests ${DRONE_B}'s stream, not ${DRONE_A}'s`, expected: `>= 1 request for ${DRONE_B}, 0 for ${DRONE_A}`, observed: `${asked} for ${DRONE_B}, ${wrong} for ${DRONE_A} (${streams.length} media requests)`, pass: asked > 0 && wrong === 0 });
      ev.check({ oracle: 'video', requirement: 'FR-2.3', what: `after switching to ${DRONE_B} (source frozen) the panel does not claim LIVE`, expected: 'never LIVE', observed: `device ${dev}, labels ${samples.join(',')}`, pass: dev === DRONE_B && !samples.includes('LIVE') });
      await clearFaults();

      // Freeze check on the feed being watched.
      await p.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).click();
      await within(cfg.t.long, async () => (await fresh()) === 'LIVE');
      await fault('video-freeze', { deviceId: DRONE_A, seconds: 30 });
      operator.step(`${DRONE_A} source freezes (environment fault)`);
      const t0 = Date.now();
      // Limit from the written freshness policy (docs/freshness-policy.md): video is no longer LIVE when no new
      // frame arrived for 2 s. Allowance 2 s: fault reaching MediaMTX, frames already buffered in the browser,
      // the 1 s freshness clock and this test's polling. Measured on the healthy app: about 1.5 s.
      const FREEZE_LIMIT_MS = 2000 + 2000;
      const left = await within(20_000, async () => (await fresh()) !== 'LIVE');
      ev.check({ oracle: 'video', requirement: 'NFR-8.1b', what: 'frozen picture stops being labelled LIVE within the policy limit', expected: `not LIVE within ${FREEZE_LIMIT_MS} ms (policy 2 s + 2 s allowance)`, observed: left === null ? 'still LIVE after 20 s' : `${await fresh()} after ${left} ms`, pass: left !== null && left <= FREEZE_LIMIT_MS });
      if (left !== null) ev.metric('freeze_detect_ms', Date.now() - t0, 'ms');
      await clearFaults();
      const back = await within(cfg.t.long, async () => (await fresh()) === 'LIVE');
      ev.check({ oracle: 'video', requirement: 'NFR-8.3b', what: 'video returns to LIVE after the fault clears', expected: 'LIVE within 40 s', observed: back === null ? await fresh() : `${back} ms`, pass: back !== null });
      if (back !== null) ev.metric('video_recovery_ms', back, 'ms');
    },
  },

  // ------------------------------------------------------------------ messaging, receipts, reconnect
  {
    id: 'SQ-04-orders-receipts-reconnect',
    title: 'An order sent while a crew is cut off is not "delivered" until their device has it; they get it on reconnect and acknowledge',
    suites: ['smoke', 'regression'],
    requirements: ['FR-4.2', 'NFR-8.3b', 'NFR-8.1b'],
    categories: ['L3-realtime', 'L3-network', 'L3-state', 'L1-functional'],
    moments: ['S-6.4.2', 'S-6.4.5', 'S-6.6.1'],
    async run(w, ev) {
      const { owner, incidentId, responder } = await opening(w, ev);
      await showChat(responder);
      // Everybody's link drops and stays refused for a while (environment fault).
      await fault('socket-refuse', { seconds: 14 });
      await fault('socket-kick');
      const down = await within(cfg.t.normal, async () => (await responder.page.getByTestId('link-state').getAttribute('data-state').catch(() => null)) !== 'live');
      ev.check({ oracle: 'network', requirement: 'NFR-8.1b', what: 'crew\'s screen shows the link is down', expected: 'not "connected" within 15 s', observed: down === null ? 'still connected' : `${down} ms`, pass: down !== null });
      const body = `Move crews back to Gate 2 ${uid()}`;
      owner.step(`send order "${body}" to Ravi (HTTP still works, sockets are down)`);
      const sent = await owner.call('POST', `/api/incidents/${incidentId}/messages`, {
        clientId: `sqa${uid()}${uid()}`,
        kind: 'order',
        priority: 'urgent',
        audience: { type: 'members', memberIds: [responder.memberId] },
        body,
        requiresAck: true,
      });
      w.ledger.add({ actor: 'owner', type: 'message.sent', detail: body });
      ev.check({ oracle: 'api', requirement: 'FR-4.2', what: 'order accepted by server', expected: '201', observed: String(sent.status), pass: sent.status === 201 });
      await sleep(3000);
      const r1 = await receiptState(owner, incidentId, body, responder.memberId!);
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'receipt while the crew\'s device cannot have it', expected: 'accepted (not delivered)', observed: r1.state, pass: r1.state === 'accepted', actors: ['owner'] });

      // Link returns on its own; the crew must get the order without reloading.
      const t0 = Date.now();
      const got = await within(40_000, async () => (await responder.msg(body).count()) > 0);
      ev.check({ oracle: 'network', requirement: 'NFR-8.3b', what: 'order reaches the crew after automatic reconnect, no reload', expected: 'shown within 40 s', observed: got === null ? 'never shown' : `${got} ms`, pass: got !== null, actors: ['responder'] });
      if (got !== null) ev.metric('reconnect_catchup_ms', Date.now() - t0, 'ms');
      const del = await within(cfg.t.normal, async () => (await receiptState(owner, incidentId, body, responder.memberId!)).state === 'delivered');
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'receipt becomes delivered once the device has it', expected: 'delivered', observed: (await receiptState(owner, incidentId, body, responder.memberId!)).state, pass: del !== null });

      if (got !== null) {
        responder.step('acknowledge the order');
        await responder.msg(body).getByTestId('msg-ack').click();
        w.ledger.add({ actor: 'Ravi (crew)', memberId: responder.memberId!, type: 'message.acknowledged', detail: body });
        const acked = await within(cfg.t.normal, async () => {
          const m = owner.msg(body).locator(`[data-testid="receipt"][data-member="${responder.memberId}"]`);
          return (await m.getAttribute('data-state')) === 'acknowledged';
        });
        ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'owner\'s screen shows the acknowledgement', expected: 'acknowledged within 15 s', observed: acked === null ? 'not shown' : `${acked} ms`, pass: acked !== null, actors: ['owner'] });
        if (acked !== null) ev.metric('ack_propagation_ms', acked, 'ms');
      }

      // Weak signal: browser goes offline, then back.
      responder.step('phone loses network for 6 s');
      await responder.ctx.setOffline(true);
      await sleep(6000);
      await responder.ctx.setOffline(false);
      const rec = await within(30_000, async () => (await responder.page.getByTestId('link-state').getAttribute('data-state')) === 'live');
      ev.check({ oracle: 'network', requirement: 'NFR-8.3b', what: 'reconnects by itself after the phone was offline', expected: 'connected within 30 s', observed: rec === null ? 'not reconnected' : `${rec} ms`, pass: rec !== null });
      if (rec !== null) ev.metric('offline_recovery_ms', rec, 'ms');
    },
  },

  // ------------------------------------------------------------------ privacy & permissions
  {
    id: 'SQ-05-audience-and-permissions',
    title: 'A direct message reaches only its recipient; an alert reaches everyone; only leaders can give orders',
    suites: ['regression'],
    requirements: ['FR-4.2', 'NFR-8.4a', 'NFR-8.4c'],
    categories: ['L3-security', 'L3-realtime', 'L1-functional'],
    moments: ['S-6.4.1', 'S-6.4.2', 'S-6.4.3'],
    async run(w, ev) {
      const { owner, incidentId, responder, operator } = await opening(w, ev);
      await showChat(responder);
      const body = `Ravi only: check valve 7 ${uid()}`;
      await owner.sendMessage({ body, to: ['Ravi (crew)'], needAck: false });
      const got = await within(cfg.t.normal, async () => (await responder.msg(body).count()) > 0);
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'recipient sees the direct message', expected: 'shown', observed: got === null ? 'not shown' : `${got} ms`, pass: got !== null });
      await sleep(2500);
      const leakUi = await operator.msg(body).count();
      const leakApi = ((await operator.call('GET', `/api/incidents/${incidentId}/messages`)).body?.messages ?? []).some((m: any) => m.body === body);
      ev.check({ oracle: 'security', requirement: 'NFR-8.4c', what: 'a non-recipient cannot see a direct message (screen and API)', expected: 'hidden from Priya', observed: `screen ${leakUi ? 'SHOWN' : 'hidden'}, api ${leakApi ? 'RETURNED' : 'hidden'}`, pass: !leakUi && !leakApi, actors: ['operator'] });

      const alert = `EVACUATE north side now ${uid()}`;
      await owner.sendMessage({ kind: 'alert', body: alert });
      const both = await within(cfg.t.normal, async () => {
        const a = await responder.page.locator('[data-testid="alert-item"]', { hasText: alert }).count();
        const b = await operator.page.locator('[data-testid="alert-item"]', { hasText: alert }).count();
        return a > 0 && b > 0;
      });
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'alert banner reaches everyone', expected: 'both crews show the alert banner', observed: both === null ? 'missing on at least one' : `${both} ms`, pass: both !== null });

      // One to a group: a crew group containing only Ravi.
      const grp = await owner.call('POST', `/api/incidents/${incidentId}/groups`, { name: `Tank crew ${uid()}`, memberIds: [responder.memberId] });
      const gbody = `Tank crew: foam on tank 3 ${uid()}`;
      await owner.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'message', audience: { type: 'groups', groupIds: [grp.body?.group?.id] }, body: gbody });
      const gIn = await within(cfg.t.normal, async () => (await responder.msg(gbody).count()) > 0);
      await sleep(2000);
      const gOut = ((await operator.call('GET', `/api/incidents/${incidentId}/messages`)).body?.messages ?? []).some((m: any) => m.body === gbody) || (await operator.msg(gbody).count()) > 0;
      ev.check({ oracle: 'security', requirement: 'NFR-8.4c', what: 'group message reaches the group member and not others', expected: 'Ravi sees it, Priya does not', observed: `group ${grp.status}, Ravi ${gIn === null ? 'NOT shown' : 'shown'}, Priya ${gOut ? 'SEES it' : 'does not'}`, pass: grp.status === 201 && gIn !== null && !gOut });

      const order = await responder.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'order', audience: { type: 'all' }, body: 'Everyone leave now' });
      ev.check({ oracle: 'security', requirement: 'NFR-8.4a', what: 'a participant cannot issue an order', expected: '403', observed: String(order.status), pass: order.status === 403 });
      const role = await responder.call('POST', `/api/incidents/${incidentId}/members/${responder.memberId}/role`, { role: 'commander' });
      ev.check({ oracle: 'security', requirement: 'NFR-8.4a', what: 'a participant cannot promote themself', expected: '403', observed: String(role.status), pass: role.status === 403 });
    },
  },

  // ------------------------------------------------------------------ shared map
  {
    id: 'SQ-06-shared-map-and-latejoin',
    title: 'Hazards, lines and areas appear for everyone, edits arrive live, and a late joiner gets the current picture',
    suites: ['regression'],
    requirements: ['FR-4.3', 'FR-5.1', 'FR-2.4'],
    categories: ['L2-map', 'L3-realtime', 'L3-state', 'L1-functional'],
    moments: ['S-6.2.1', 'S-6.2.2', 'S-6.2.3', 'S-6.2.4', 'S-6.2.5', 'S-6.7.2'],
    async run(w, ev) {
      const { owner, incidentId, link, operator } = await opening(w, ev);
      await operator.page.locator('[data-testid="map-items"]').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
      const base = (await simState())[DRONE_A];
      const P = (dx: number, dy: number): [number, number] => [base.longitude + dx, base.latitude + dy];
      const label = `Tank 3 ammonia ${uid()}`;
      const team = await owner.call('POST', `/api/incidents/${incidentId}/groups`, { name: `Search team ${uid()}`, memberIds: [operator.memberId] });
      const items = [
        { kind: 'hazard', geometry: { type: 'Point', coordinates: P(0.001, 0.001) }, props: { label, severity: 'high' } },
        { kind: 'boundary', geometry: { type: 'Polygon', coordinates: [[P(-0.002, -0.001), P(0.002, -0.001), P(0.002, -0.0015), P(-0.002, -0.0015), P(-0.002, -0.001)]] }, props: { label: 'Nobody past this line' } },
        { kind: 'line', geometry: { type: 'LineString', coordinates: [P(-0.002, 0.0005), P(0.002, 0.0005)] }, props: { label: 'Hose line' } },
        { kind: 'staging', geometry: { type: 'Point', coordinates: P(-0.003, -0.002) }, props: { label: 'Staging A' } },
        { kind: 'search_area', geometry: { type: 'Polygon', coordinates: [[P(0, 0), P(0.002, 0), P(0.002, 0.002), P(0, 0)]] }, props: { label: 'Search sector 2', groupId: team.body?.id } },
      ];
      const ids: string[] = [];
      for (const it of items) {
        const t0 = Date.now();
        const r = await owner.call('POST', `/api/incidents/${incidentId}/annotations`, it);
        owner.step(`add ${it.kind} "${it.props.label}"`);
        w.ledger.add({ actor: 'owner', type: 'annotation.created', detail: it.props.label });
        ids.push(r.body?.id);
        const seen = await within(cfg.t.normal, async () => (await operator.mapItem(`ann:${r.body?.id}`)) !== null);
        ev.check({ oracle: 'map', requirement: 'FR-4.3', what: `${it.kind} appears on another person's map`, expected: 'within 15 s', observed: seen === null ? 'not shown' : `${Date.now() - t0} ms`, pass: r.status === 201 && seen !== null });
        if (seen !== null) ev.metric(`annotation_propagation_ms`, Date.now() - t0, 'ms');
      }
      const hz = await operator.mapItem(`ann:${ids[0]}`);
      const truthLon = items[0].geometry.coordinates[0] as number;
      const truthLat = items[0].geometry.coordinates[1] as number;
      const off = hz ? metres(hz.lat, hz.lon, truthLat, truthLon) : Infinity;
      ev.check({ oracle: 'map', requirement: 'FR-4.3', what: 'hazard is drawn where it was placed', expected: '< 2 m', observed: `${off.toFixed(1)} m`, pass: off < 2 });

      // The area changes: owner edits the hazard; the other screen must update without reload.
      const newLabel = `${label} SPREADING`;
      const t0 = Date.now();
      const e = await owner.call('PATCH', `/api/incidents/${incidentId}/annotations/${ids[0]}`, { baseVersion: 1, props: { label: newLabel } });
      w.ledger.add({ actor: 'owner', type: 'annotation.updated', detail: newLabel });
      const upd = await within(cfg.t.normal, async () => ((await operator.mapItem(`ann:${ids[0]}`))?.text ?? '').includes('SPREADING'));
      ev.check({ oracle: 'map', requirement: 'FR-2.4', what: 'edit reaches another screen live (no reload)', expected: 'new label within 15 s', observed: upd === null ? `still "${(await operator.mapItem(`ann:${ids[0]}`))?.text}"` : `${Date.now() - t0} ms`, pass: e.status === 200 && upd !== null, actors: ['operator'] });
      const stale = await owner.call('PATCH', `/api/incidents/${incidentId}/annotations/${ids[0]}`, { baseVersion: 1, props: { label: 'stale edit' } });
      ev.check({ oracle: 'api', requirement: 'FR-4.3', what: 'an edit based on an old version is refused (no silent overwrite)', expected: '409', observed: String(stale.status), pass: stale.status === 409 });
      const vers = await operator.call('GET', `/api/incidents/${incidentId}/annotations/${ids[0]}/versions`);
      const vn = (vers.body?.versions ?? []).length;
      ev.check({ oracle: 'history', requirement: 'FR-4.3', what: 'both versions of the hazard are kept', expected: '2 versions', observed: String(vn), pass: vn === 2 });

      // Late joiner: sees the hazard with its current label and the catch-up summary.
      const late = await w.join('Hazmat lead (late)', link);
      const hz2 = await within(cfg.t.normal, async () => {
        await late.actor.page.locator('[data-testid="map-items"]').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
        return ((await late.actor.mapItem(`ann:${ids[0]}`))?.text ?? '').includes('SPREADING');
      });
      ev.check({ oracle: 'map', requirement: 'FR-5.1', what: 'late joiner sees the current hazard', expected: 'current label', observed: hz2 === null ? 'missing or old' : 'current', pass: hz2 !== null });
      ev.check({ oracle: 'ui', requirement: 'FR-5.1', what: 'catch-up opens by itself for someone joining mid-incident', expected: 'shown on entry', observed: late.catchUpShown ? 'shown' : 'not shown', pass: late.catchUpShown });
      // Reopen it from the top bar, as someone would to check again later.
      await late.actor.page.getByTestId('catchup-open').click();
      const cu = await late.actor.page.getByTestId('catchup-hazards').textContent().catch(() => '');
      await late.actor.page.getByTestId('catchup-done').click().catch(() => undefined);
      ev.check({ oracle: 'ui', requirement: 'FR-5.1', what: 'catch-up summary lists the hazard', expected: 'contains hazard label', observed: (cu ?? '').slice(0, 120), pass: (cu ?? '').includes('SPREADING') });
    },
  },

  // ------------------------------------------------------------------ isolation & closing
  {
    id: 'SQ-07-isolation-and-close',
    title: 'Access to one incident never opens another; closing ends guest access but keeps the record for review',
    suites: ['smoke', 'regression'],
    requirements: ['FR-1.6', 'FR-1.5', 'FR-5.3', 'FR-1.4', 'NFR-8.4b', 'NFR-8.4c', 'NFR-8.5b'],
    categories: ['L3-security', 'L3-state', 'L2-api', 'L1-e2e'],
    moments: ['S-6.7.4', 'S-6.7.5'],
    async run(w, ev) {
      const { owner, incidentId, responder, operator } = await opening(w, ev);
      // A second, unrelated incident.
      const other = await owner.call('POST', '/api/incidents', { title: `SQA other ${uid()}`, type: 'fire', location: { latitude: 1, longitude: 1, label: 'elsewhere' }, drones: [], ownerName: 'Other owner' });
      const otherId = other.body?.incident?.id;
      const snoop = await responder.call('GET', `/api/incidents/${otherId}/snapshot`);
      ev.check({ oracle: 'security', requirement: 'FR-1.6', what: 'a crew member\'s session cannot read another incident', expected: '401/403/404', observed: String(snoop.status), pass: [401, 403, 404].includes(snoop.status), actors: ['responder'] });
      const snoopMsgs = await responder.call('GET', `/api/incidents/${otherId}/messages`);
      ev.check({ oracle: 'security', requirement: 'FR-1.6', what: '... nor its messages', expected: '401/403/404', observed: String(snoopMsgs.status), pass: [401, 403, 404].includes(snoopMsgs.status) });
      await responder.page.goto(`${cfg.base}/i/${otherId}`);
      await sleep(3000);
      const shown = await responder.page.getByText('SQA other').count();
      ev.check({ oracle: 'security', requirement: 'FR-1.6', what: 'opening the other incident\'s page shows nothing of it', expected: 'title not shown', observed: shown ? 'TITLE SHOWN' : 'not shown', pass: shown === 0 });
      await responder.openIncident(incidentId);

      const rv = await w.join('Reviewer (safety)', await w.invite(owner, incidentId, 'reviewer'));
      // Someone leaves.
      operator.step('leave the incident');
      await operator.page.getByTestId('incident-leave-open').click();
      await operator.page.getByTestId('incident-leave-confirm').click();
      w.ledger.add({ actor: 'Priya (drone op)', memberId: operator.memberId!, type: 'member.left', detail: 'left' });
      const leftShown = await within(cfg.t.normal, async () => (await owner.page.locator(`[data-testid="roster-member"][data-member-id="${operator.memberId}"]`).getAttribute('data-left')) === 'true');
      ev.check({ oracle: 'multi-user', requirement: 'FR-1.4', what: 'owner sees that Priya left', expected: 'marked left', observed: leftShown === null ? 'not marked' : `${leftShown} ms`, pass: leftShown !== null });
      const afterLeave = await operator.call('GET', `/api/incidents/${incidentId}/snapshot`);
      ev.check({ oracle: 'security', requirement: 'NFR-8.4b', what: 'a person who left loses access', expected: '401/403', observed: String(afterLeave.status), pass: [401, 403].includes(afterLeave.status) });

      owner.step('close the incident');
      await owner.page.getByTestId('incident-close-open').click();
      await owner.page.getByTestId('incident-close-confirm').click();
      w.ledger.add({ actor: 'owner', type: 'incident.closed', detail: 'closed' });
      const ended = await within(cfg.t.normal, async () => (await responder.page.getByTestId('access-ended').count()) > 0);
      ev.check({ oracle: 'multi-user', requirement: 'FR-1.5', what: 'crew\'s screen says the incident is closed', expected: 'within 15 s', observed: ended === null ? 'not shown' : `${ended} ms`, pass: ended !== null });
      const guest = await responder.call('GET', `/api/incidents/${incidentId}/snapshot`);
      ev.check({ oracle: 'security', requirement: 'NFR-8.4b', what: 'guest session is revoked when the incident closes', expected: '401/403', observed: String(guest.status), pass: [401, 403].includes(guest.status), actors: ['responder'] });
      const rev = await rv.actor.call('GET', `/api/incidents/${incidentId}/events`);
      ev.check({ oracle: 'history', requirement: 'FR-5.3', what: 'reviewer can still read the record after close', expected: '200 with events', observed: `${rev.status}, ${(rev.body?.events ?? []).length} events`, pass: rev.status === 200 && (rev.body?.events ?? []).length > 0 });
      const write = await owner.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'message', audience: { type: 'all' }, body: 'after close' });
      ev.check({ oracle: 'security', requirement: 'NFR-8.5b', what: 'closed incident refuses new messages', expected: '4xx', observed: String(write.status), pass: write.status >= 400 && write.status < 500 });
    },
  },

  // ------------------------------------------------------------------ audit & review
  {
    id: 'SQ-08-audit-and-review',
    title: 'The record holds every action in order, including who acknowledged what; the reviewer can replay and export it',
    suites: ['regression'],
    requirements: ['NFR-8.5a', 'FR-5.2', 'NFR-8.4a'],
    categories: ['L3-audit', 'L2-api', 'L1-functional'],
    moments: ['S-6.8.1', 'S-6.8.2', 'S-6.8.3', 'S-6.7.3'],
    async run(w, ev) {
      const { owner, incidentId, responder, operator } = await opening(w, ev);
      await showChat(responder);
      const body = `Hold position at the east fence ${uid()}`;
      await owner.sendMessage({ kind: 'order', body, to: ['Ravi (crew)'], needAck: true });
      w.ledger.add({ actor: 'owner', type: 'message.sent', detail: body });
      await within(cfg.t.normal, async () => (await responder.msg(body).count()) > 0);
      await responder.msg(body).getByTestId('msg-ack').click();
      w.ledger.add({ actor: 'Ravi (crew)', memberId: responder.memberId!, type: 'message.acknowledged', detail: body });
      await sleep(1500);
      // Shift change: Priya becomes commander.
      owner.step('make Priya commander (shift change)');
      await showTab(owner, 'people');
      await owner.page.locator(`[data-testid="roster-member"][data-member-id="${operator.memberId}"]`).getByTestId('make-commander').click();
      w.ledger.add({ actor: 'owner', type: 'member.role_changed', detail: 'Priya -> commander' });
      const promoted = await within(cfg.t.normal, async () => (await operator.call('GET', `/api/incidents/${incidentId}/snapshot`)).body?.me?.role === 'commander');
      ev.check({ oracle: 'multi-user', requirement: 'NFR-8.4a', what: 'new commander has the role', expected: 'commander', observed: promoted === null ? 'not promoted' : 'commander', pass: promoted !== null });
      const o2 = await operator.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'order', audience: { type: 'all' }, body: `New commander: regroup ${uid()}` });
      ev.check({ oracle: 'security', requirement: 'NFR-8.4a', what: 'new commander can now give orders', expected: '201', observed: String(o2.status), pass: o2.status === 201 });

      const rv = await w.join('Reviewer (safety)', await w.invite(owner, incidentId, 'reviewer'));
      const evs = ((await rv.actor.call('GET', `/api/incidents/${incidentId}/events?limit=1000`)).body?.events ?? []) as any[];
      const seqs = evs.map((e) => e.seq);
      const ordered = seqs.every((s, i) => i === 0 || s > seqs[i - 1]);
      ev.check({ oracle: 'history', requirement: 'NFR-8.5a', what: 'event sequence numbers strictly increase', expected: 'strictly increasing', observed: `${seqs.length} events, ordered=${ordered}`, pass: ordered && seqs.length > 0 });
      const sentEv = evs.find((e) => e.type === 'message.sent' && JSON.stringify(e.payload).includes(body));
      const msgId = sentEv?.payload?.message?.id ?? sentEv?.payload?.id;
      const ackEv = evs.find((e) => e.type === 'message.acknowledged' && JSON.stringify(e.payload).includes(msgId ?? '¤'));
      ev.check({ oracle: 'history', requirement: 'NFR-8.5a', what: 'the record has the order and who acknowledged it (ledger: Ravi acknowledged)', expected: 'message.sent and message.acknowledged by Ravi', observed: `sent=${!!sentEv}, ack=${ackEv ? `by ${ackEv.actorMemberId === responder.memberId ? 'Ravi' : ackEv.actorMemberId}` : 'MISSING'}`, pass: !!sentEv && !!ackEv && ackEv.actorMemberId === responder.memberId });
      const roleEv = evs.find((e) => e.type === 'member.role_changed');
      ev.check({ oracle: 'history', requirement: 'NFR-8.5a', what: 'leadership handover is in the record', expected: 'member.role_changed', observed: roleEv ? 'present' : 'missing', pass: !!roleEv });
      const order = ['incident.created', 'member.joined', 'message.sent', 'message.acknowledged', 'member.role_changed'];
      const pos = order.map((t) => evs.findIndex((e) => e.type === t));
      ev.check({ oracle: 'history', requirement: 'NFR-8.5a', what: 'record order matches the order the test performed the actions', expected: order.join(' < '), observed: pos.join(' < '), pass: pos.every((p, i) => p >= 0 && (i === 0 || p > pos[i - 1])) });
      const tamper = await rv.actor.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'message', audience: { type: 'all' }, body: 'reviewer writes' });
      ev.check({ oracle: 'security', requirement: 'NFR-8.4a', what: 'reviewer is read-only', expected: '403', observed: String(tamper.status), pass: tamper.status === 403 });

      // Review page.
      const p = rv.actor.page;
      await p.goto(`${cfg.base}/review/${incidentId}`);
      await p.getByTestId('review-title').waitFor({ timeout: cfg.t.long });
      await p.getByTestId('feed-search').fill(body.slice(0, 20));
      const cnt = await within(cfg.t.normal, async () => (await p.getByTestId('feed-item').count()) > 0);
      ev.check({ oracle: 'ui', requirement: 'FR-5.2', what: 'reviewer can search the record for the order', expected: '>= 1 match', observed: cnt === null ? '0' : String(await p.getByTestId('feed-item').count()), pass: cnt !== null });
      const dl = p.waitForEvent('download', { timeout: cfg.t.normal }).catch(() => null);
      await p.getByTestId('export-json').click();
      const file = await dl;
      ev.check({ oracle: 'ui', requirement: 'FR-5.2', what: 'record can be exported', expected: 'a JSON download', observed: file ? file.suggestedFilename() : 'no download', pass: !!file });
      // Learning from it: move the replay to the start and back to the end with the keyboard.
      // The incident is still live, so "the end" is now and keeps moving. Expected values come from the
      // API's start time and the wall clock, formatted the way this browser formats times.
      const slider = p.getByRole('slider');
      const created = Date.parse((await rv.actor.call('GET', `/api/incidents/${incidentId}/snapshot`)).body?.incident?.createdAt);
      const secs = (t: string) => {
        const m = /(\d+):(\d+):(\d+)\s*(AM|PM)?/i.exec(t);
        if (!m) return NaN;
        let h = Number(m[1]) % (m[4] ? 12 : 24);
        if (m[4]?.toUpperCase() === 'PM') h += 12;
        return h * 3600 + Number(m[2]) * 60 + Number(m[3]);
      };
      const fmt = (ms: number) => p.evaluate((x) => new Date(x).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), ms);
      const tEnd = (await p.getByTestId('replay-time').textContent()) ?? '';
      await slider.focus();
      await p.keyboard.press('Home');
      const wantStart = await fmt(created);
      const startOk = await within(3000, async () => ((await p.getByTestId('replay-time').textContent()) ?? '') === wantStart);
      const tStart = (await p.getByTestId('replay-time').textContent()) ?? '';
      await p.keyboard.press('End');
      await sleep(300);
      const tBack = (await p.getByTestId('replay-time').textContent()) ?? '';
      // "Latest moment" of a live incident is now (wall clock). Allow 2 s below: the label has whole
      // seconds and the page computes "now" when it last rendered (the End key press, about 300 ms ago).
      const nowS = secs(await fmt(Date.now()));
      const endOk = secs(tBack) >= nowS - 2 && secs(tBack) <= nowS + 1;
      ev.check({ oracle: 'ui', requirement: 'FR-5.2', what: 'replay slider goes to the incident start and back to the latest moment', expected: `Home = start ${wantStart}; End = now (${await fmt(Date.now())}) -2 s/+1 s`, observed: `start "${tStart}", end "${tBack}" (shown at load "${tEnd}")`, pass: startOk !== null && endOk });
    },
  },

  // ------------------------------------------------------------------ field reports, requests, voice
  {
    id: 'SQ-09-field-reports-requests-voice',
    title: 'A crew sends a photo report and a voice note; a drone view request reaches the pilot',
    suites: ['regression'],
    requirements: ['FR-4.1', 'FR-4.4', 'FR-4.2'],
    categories: ['L1-functional', 'L2-video', 'L3-realtime'],
    moments: ['S-6.3.1', 'S-6.3.2', 'S-6.3.3', 'S-6.3.4', 'S-6.3.5', 'S-6.4.4', 'S-6.5.1', 'S-6.5.2', 'S-6.5.3'],
    async run(w, ev) {
      const { owner, incidentId, responder, operator } = await opening(w, ev);
      await showChat(responder);
      const rp = responder.page;
      const tabObs = rp.getByTestId('comms-tab-reports');
      if (await tabObs.count()) await tabObs.click();
      const text = `Casualty near Tank 3, needs stretcher ${uid()}`;
      responder.step('take a photo report');
      // 1x1 PNG as the "camera" photo.
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      await rp.locator('[data-testid="obs-composer"] input[type=file]').nth(1).setInputFiles({ name: 'scene.png', mimeType: 'image/png', buffer: png });
      await rp.locator('[data-testid="obs-composer"] textarea').fill(text);
      await rp.getByTestId('obs-send').click();
      w.ledger.add({ actor: 'Ravi (crew)', type: 'observation.created', detail: text });
      const op = owner.page;
      const t = await within(cfg.t.normal, async () => (await op.locator('[data-testid="obs"]', { hasText: text }).count()) > 0 || (await (await owner.call('GET', `/api/incidents/${incidentId}/snapshot`)).body?.observations?.some((o: any) => o.body === text)));
      const snap = await owner.call('GET', `/api/incidents/${incidentId}/snapshot`);
      const o = (snap.body?.observations ?? []).find((x: any) => x.body === text);
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.1', what: 'photo report reaches the commander with its photo', expected: 'report with 1 attachment', observed: o ? `${o.attachments?.length ?? 0} attachment(s)` : 'missing', pass: t !== null && !!o && (o.attachments?.length ?? 0) === 1 });
      if (o?.attachments?.[0]?.url) {
        const img = await owner.ctx.request.get(`${cfg.base}${o.attachments[0].url}`);
        ev.check({ oracle: 'api', requirement: 'FR-4.1', what: 'commander can open the photo', expected: '200 image/png', observed: `${img.status()} ${img.headers()['content-type']}`, pass: img.status() === 200 });
      }

      // Drone view request ("Look over there").
      const st = (await simState())[DRONE_A];
      const rq = await responder.call('POST', `/api/incidents/${incidentId}/requests`, { clientId: `sqa${uid()}${uid()}`, target: { kind: 'location', latitude: st.latitude + 0.001, longitude: st.longitude, label: 'smoke behind tank 3' }, preferredDroneId: DRONE_A, note: 'Look over there', priority: 'urgent' });
      await operator.page.getByTestId('comms-tab-requests').click();
      const seen = await within(cfg.t.normal, async () => (await operator.page.locator(`[data-testid="req"][data-id="${rq.body?.id}"]`).count()) > 0);
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'drone view request reaches the pilot', expected: 'shown', observed: seen === null ? `not shown (create ${rq.status})` : `${seen} ms`, pass: rq.status === 201 && seen !== null });
      const follow = await responder.call('POST', `/api/incidents/${incidentId}/requests`, { clientId: `sqa${uid()}${uid()}`, target: { kind: 'participant', memberId: responder.memberId }, preferredDroneId: DRONE_A, note: 'Stay on us' });
      ev.check({ oracle: 'api', requirement: 'FR-4.2', what: '"stay on us" (follow a person) request accepted', expected: '201', observed: String(follow.status), pass: follow.status === 201 });

      const anyDrone = await responder.call('POST', `/api/incidents/${incidentId}/requests`, { clientId: `sqa${uid()}${uid()}`, target: { kind: 'location', latitude: st.latitude, longitude: st.longitude + 0.001, label: 'gate 2' }, note: 'Any drone: is gate 2 clear?' });
      ev.check({ oracle: 'api', requirement: 'FR-4.2', what: 'request without choosing a drone is accepted and left for the pilots', expected: '201, no drone chosen', observed: `${anyDrone.status}, drone ${anyDrone.body?.preferredDroneId ?? 'none'}`, pass: anyDrone.status === 201 && !anyDrone.body?.preferredDroneId });

      // Context: reports tied to a drone, a map item, a place and a group keep that context for others.
      const grp = await owner.call('POST', `/api/incidents/${incidentId}/groups`, { name: `Decision group ${uid()}`, memberIds: [owner.memberId, operator.memberId] });
      const hz = await owner.call('POST', `/api/incidents/${incidentId}/annotations`, { kind: 'marker', geometry: { type: 'Point', coordinates: [st.longitude, st.latitude + 0.0005] }, props: { label: 'Building C' } });
      const ctxReports = [
        { body: `Person on roof, seen from ${DRONE_A} ${uid()}`, droneId: DRONE_A, location: { latitude: st.latitude, longitude: st.longitude, source: 'map' } },
        { body: `Gas shut-off is behind the north door ${uid()}`, annotationId: hz.body?.id },
        { body: `Water rising at the east gate ${uid()}`, audience: { type: 'groups', groupIds: [grp.body?.group?.id] }, location: { latitude: st.latitude - 0.0005, longitude: st.longitude, source: 'map' } },
      ];
      const posted: number[] = [];
      for (const rpt of ctxReports) posted.push((await operator.call('POST', `/api/incidents/${incidentId}/observations`, { clientId: `sqa${uid()}${uid()}`, observedAt: new Date().toISOString(), ...rpt })).status);
      const obs = ((await owner.call('GET', `/api/incidents/${incidentId}/snapshot`)).body?.observations ?? []) as any[];
      const find = (b: string) => obs.find((o) => o.body === b);
      const [d, a, g] = ctxReports.map((r) => find(r.body));
      ev.check({ oracle: 'api', requirement: 'FR-4.4', what: 'reports keep their drone, map item, place and audience for the commander', expected: 'drone, annotation, location, group kept', observed: `posted ${posted.join('/')} · drone=${d?.droneId ?? '-'} ann=${a?.annotationId ? 'yes' : '-'} loc=${g?.location ? 'yes' : '-'} group=${g?.audience?.groupIds?.length ?? 0}`, pass: d?.droneId === DRONE_A && !!a?.annotationId && !!g?.location && g?.audience?.groupIds?.[0] === grp.body?.group?.id });
      const leak = ((await responder.call('GET', `/api/incidents/${incidentId}/snapshot`)).body?.observations ?? []).some((o: any) => o.body === ctxReports[2].body);
      ev.check({ oracle: 'security', requirement: 'NFR-8.4c', what: 'a report to the decision group is hidden from others', expected: 'hidden from Ravi', observed: leak ? 'VISIBLE to Ravi' : 'hidden', pass: !leak });

      // Voice note (hands full): fake microphone.
      const tabMsg = rp.getByTestId('comms-tab-messages');
      if (await tabMsg.count()) await tabMsg.click();
      responder.step('record a 3 s voice note and send it');
      await rp.bringToFront(); // the crew is looking at their phone
      await rp.getByTestId('voice-record').click();
      await sleep(3000);
      await rp.getByTestId('voice-stop').click();
      await rp.getByTestId('voice-send').click();
      const vt = await within(cfg.t.normal, async () => (await op.getByTestId('msg-voice').count()) > 0);
      ev.check({ oracle: 'multi-user', requirement: 'FR-4.2', what: 'voice note arrives as a playable clip for the commander', expected: 'voice message shown', observed: vt === null ? 'not shown' : `${vt} ms`, pass: vt !== null });
    },
  },

  // ------------------------------------------------------------------ telemetry & presence faults
  {
    id: 'SQ-10-stale-signals',
    title: 'When drone telemetry stops or a person goes silent, screens stop saying LIVE',
    suites: ['regression'],
    requirements: ['NFR-8.1b', 'FR-3.2', 'FR-1.4', 'FR-2.2', 'NFR-8.3b'],
    categories: ['L2-telemetry', 'L3-network', 'L3-realtime'],
    moments: ['S-6.6.1', 'S-6.6.4', 'S-6.1.3'],
    async run(w, ev) {
      const { owner, responder } = await opening(w, ev);
      const tab = owner.page.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`);
      await within(cfg.t.long, async () => (await tab.getAttribute('data-freshness')) === 'LIVE');
      await fault('sim-offline', { seconds: 20 });
      const t0 = Date.now();
      const gone = await within(20_000, async () => (await tab.getAttribute('data-freshness')) !== 'LIVE');
      ev.check({ oracle: 'telemetry', requirement: 'NFR-8.1b', what: 'drone position stops being LIVE when the simulator goes offline', expected: 'not LIVE within 20 s', observed: gone === null ? 'still LIVE' : `${await tab.getAttribute('data-freshness')} after ${Date.now() - t0} ms`, pass: gone !== null });
      await clearFaults();
      const back = await within(cfg.t.long, async () => (await tab.getAttribute('data-freshness')) === 'LIVE');
      ev.check({ oracle: 'telemetry', requirement: 'NFR-8.3b', what: 'drone returns to LIVE after the simulator is back', expected: 'LIVE within 40 s', observed: back === null ? 'not LIVE' : `${back} ms`, pass: back !== null });
      if (back !== null) ev.metric('telemetry_recovery_ms', back, 'ms');

      // Searcher stands still but keeps reporting: stays LIVE (not mistaken for silence).
      await showTab(responder, 'people');
      await responder.page.getByTestId('share-simulated').click();
      await responder.page.getByTestId('share-stand-still').check().catch(() => undefined);
      await owner.page.locator('[data-testid="map-items"]').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
      const pid = `person:${responder.memberId}`;
      await within(cfg.t.normal, async () => (await owner.mapItem(pid))?.freshness === 'LIVE');
      await sleep(8000);
      const still = await owner.mapItem(pid);
      ev.check({ oracle: 'map', requirement: 'FR-2.2', what: 'a crew standing still but reporting stays LIVE', expected: 'LIVE', observed: still?.freshness ?? 'absent', pass: still?.freshness === 'LIVE' });

      // Goes silent: phone dies (context closed). Owner must see offline, and the position must stop being LIVE.
      responder.step('phone dies');
      await responder.close();
      const off = await within(40_000, async () => (await owner.page.locator(`[data-testid="roster-member"][data-member-id="${responder.memberId}"]`).getAttribute('data-online')) === 'false');
      ev.check({ oracle: 'multi-user', requirement: 'FR-1.4', what: 'owner sees the silent crew as offline', expected: 'offline within 40 s', observed: off === null ? 'still online' : `${off} ms`, pass: off !== null });
      const pos = await within(60_000, async () => (await owner.mapItem(pid))?.freshness !== 'LIVE');
      ev.check({ oracle: 'map', requirement: 'NFR-8.1b', what: 'silent crew\'s last position stops being LIVE', expected: 'not LIVE within 60 s', observed: pos === null ? 'still LIVE' : `${(await owner.mapItem(pid))?.freshness} after ${pos} ms`, pass: pos !== null });
    },
  },

  // ------------------------------------------------------------------ accessibility, layout
  {
    id: 'SQ-11-a11y-and-layout',
    title: 'No serious accessibility violations; chat gets the space on a laptop, map stays compact',
    suites: ['smoke', 'regression'],
    requirements: ['NFR-8.2', 'NFR-8.3a', 'FR-1.3'],
    categories: ['L3-a11y', 'L1-visual', 'L1-responsive', 'L3-usability'],
    moments: [],
    async run(w, ev) {
      const { owner, link, responder } = await opening(w, ev);
      for (const [who, page] of [
        ['owner desktop', owner.page],
        ['crew phone', responder.page],
      ] as const) {
        const r = await new AxeBuilder({ page: page as any }).withTags(['wcag2a', 'wcag2aa']).disableRules(['color-contrast']).analyze();
        const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        ev.check({ oracle: 'a11y', requirement: 'NFR-8.2', what: `axe WCAG A/AA on incident page (${who})`, expected: '0 serious/critical', observed: bad.length ? bad.map((v) => `${v.id}(${v.nodes.length})`).join(', ') : '0', pass: bad.length === 0 });
      }
      const joinPage = await w.actor('a11y-join', { viewport: { width: 390, height: 844 }, mobile: true });
      await joinPage.page.goto(`${cfg.base}${link}`);
      await joinPage.page.getByTestId('join-name').waitFor();
      const jr = await new AxeBuilder({ page: joinPage.page as any }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const jbad = jr.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      ev.check({ oracle: 'a11y', requirement: 'NFR-8.2', what: 'axe WCAG A/AA on the join page (phone)', expected: '0 serious/critical', observed: jbad.length ? jbad.map((v) => `${v.id}(${v.nodes.length})`).join(', ') : '0', pass: jbad.length === 0 });

      // Laptop layout: map is compact, chat is big.
      const vh = 900;
      const map = await owner.page.getByTestId('incident-map').boundingBox();
      const chat = await owner.page.getByTestId('comms').boundingBox();
      ev.check({ oracle: 'ui', requirement: 'NFR-8.2', what: 'map takes at most 45% of the laptop screen height', expected: '<= 405 px', observed: `${Math.round(map?.height ?? -1)} px`, pass: !!map && map.height <= vh * 0.45 });
      ev.check({ oracle: 'ui', requirement: 'NFR-8.2', what: 'chat column is at least as tall as the map', expected: `>= ${Math.round(map?.height ?? 0)} px`, observed: `${Math.round(chat?.height ?? -1)} px`, pass: !!chat && !!map && chat.height >= map.height });
      // Low-data mode: video stops loading until asked, messages still flow.
      await showTab(responder, 'drones');
      await responder.page.getByTestId('lowdata-toggle').check();
      const anyway = await within(cfg.t.normal, async () => (await responder.page.getByTestId('video-watch-anyway').count()) > 0);
      ev.check({ oracle: 'ui', requirement: 'NFR-8.3a', what: 'low-data mode holds video until the person asks', expected: '"Watch anyway" offered', observed: anyway === null ? 'video still loads' : 'offered', pass: anyway !== null });
      // Keyboard only: Tab reaches the message box.
      await owner.page.keyboard.press('Tab');
      let reached = false;
      for (let i = 0; i < 80 && !reached; i++) {
        reached = await owner.page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'compose-body');
        if (!reached) await owner.page.keyboard.press('Tab');
      }
      ev.check({ oracle: 'a11y', requirement: 'NFR-8.2', what: 'keyboard alone reaches the message box', expected: 'within 80 Tab presses', observed: reached ? 'reached' : 'not reached', pass: reached });
      // Join usability heuristic (an automated count, not a user study): text fields a newcomer must fill.
      const fields = await joinPage.page.locator('input:visible:not([type=radio]):not([type=checkbox]), textarea:visible, select:visible').count();
      ev.check({ oracle: 'usability', requirement: 'FR-1.3', what: 'joining asks for at most one typed field (name) before entering', expected: '<= 1 text field', observed: String(fields), pass: fields <= 1 });
      await owner.page.screenshot({ path: `${ev.notes[0] ?? '/tmp'}/layout-desktop.png` }).catch(() => undefined);
      await responder.page.screenshot({ path: `${ev.notes[0] ?? '/tmp'}/layout-phone.png` }).catch(() => undefined);
    },
  },

  // ------------------------------------------------------------------ telemetry order
  {
    id: 'SQ-13-telemetry-order',
    title: 'When a laggy link delivers old drone positions after new ones, the map never jumps back in time',
    suites: ['regression'],
    requirements: ['FR-2.3', 'NFR-8.1b', 'NFR-8.3b'],
    categories: ['L2-telemetry', 'L2-map', 'L3-network'],
    moments: ['S-6.6.1'],
    async run(w, ev) {
      const { operator } = await opening(w, ev, { drones: [DRONE_A] });
      await command(DRONE_A, 'takeoff');
      await operator.page.locator('[data-testid="map-items"]').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
      // Wait until the drone is really moving (truth), so positions identify moments in time.
      const moving = await within(60_000, async () => {
        const a = (await simState())[DRONE_A];
        await sleep(1000);
        const b = (await simState())[DRONE_A];
        return metres(a.latitude, a.longitude, b.latitude, b.longitude) > 3;
      }, 0);
      if (moving === null) {
        ev.check({ oracle: 'telemetry', requirement: 'FR-2.3', what: 'drone moves after takeoff (precondition)', expected: '> 3 m/s', observed: 'not moving', pass: false });
        return;
      }
      // Record truth and what the screen shows, side by side, while the link lags 3 s and then recovers.
      const truth: { t: number; lat: number; lon: number }[] = [];
      const seen: { t: number; lat: number; lon: number }[] = [];
      let stop = false;
      const tLoop = (async () => {
        while (!stop) {
          const d = (await simState())[DRONE_A];
          truth.push({ t: Date.now(), lat: d.latitude, lon: d.longitude });
          await sleep(100);
        }
      })();
      const uLoop = (async () => {
        while (!stop) {
          const it = await operator.mapItem(`drone:${DRONE_A}`);
          if (it) seen.push({ t: Date.now(), lat: it.lat, lon: it.lon });
          await sleep(100);
        }
      })();
      await sleep(3000);
      operator.step('link to the operator lags 3 s for 8 s (environment fault), then recovers');
      await fault('socket-delay', { value: 3000, seconds: 8 });
      await sleep(16_000);
      stop = true;
      await Promise.all([tLoop, uLoop]);
      await command(DRONE_A, 'land');
      // For each screen sample: which moment of the real flight does it show? (nearest truth point in the last 10 s)
      const asOf = seen.map((u) => {
        let best = { d: Infinity, t: 0 };
        for (const tr of truth) if (tr.t <= u.t && tr.t >= u.t - 10_000) {
          const d = metres(u.lat, u.lon, tr.lat, tr.lon);
          if (d < best.d) best = { d, t: tr.t };
        }
        return { at: u.t, shows: best.t, err: best.d };
      }).filter((x) => x.err < 15);
      let maxShown = 0;
      const backs: string[] = [];
      for (const x of asOf) {
        if (maxShown && x.shows < maxShown - 1500) backs.push(`${((maxShown - x.shows) / 1000).toFixed(1)} s back`);
        maxShown = Math.max(maxShown, x.shows);
      }
      ev.check({ oracle: 'telemetry', requirement: 'NFR-8.1b', what: `drone on the map never jumps back to an older position (${asOf.length} matched samples)`, expected: 'no jump back > 1.5 s', observed: backs.length ? `${backs.length} jumps back (${backs.slice(0, 3).join(', ')})` : 'none', pass: asOf.length >= 50 && backs.length === 0, actors: ['operator'] });
      ev.metric('telemetry_order_samples', asOf.length, 'samples');
    },
  },

  // ------------------------------------------------------------------ long run
  {
    id: 'SQ-12-long-run',
    title: 'A screen left open for 2 minutes with constant traffic stays live, keeps memory bounded and logs no errors',
    suites: ['regression'],
    requirements: ['NFR-8.1a', 'NFR-8.2'],
    categories: ['L3-longrun', 'L3-performance'],
    moments: [],
    async run(w, ev) {
      const { owner, incidentId, operator } = await opening(w, ev);
      const errors: string[] = [];
      operator.page.on('pageerror', (e) => errors.push(e.message));
      operator.page.on('console', (m) => m.type() === 'error' && !/WHEP|ICE|webrtc|404|net::/i.test(m.text()) && errors.push(m.text()));
      const heap = () => operator.page.evaluate(() => (performance as any).memory?.usedJSHeapSize ?? 0);
      const h0 = await heap();
      const lat: number[] = [];
      for (let i = 0; i < 12; i++) {
        const body = `status check ${i} ${uid()}`;
        const t0 = Date.now();
        await owner.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'message', audience: { type: 'all' }, body });
        const t = await within(cfg.t.normal, async () => (await operator.msg(body).count()) > 0, 100);
        if (t !== null) lat.push(Date.now() - t0);
        await sleep(9000);
      }
      const h1 = await heap();
      lat.sort((a, b) => a - b);
      const p95 = lat[Math.floor(lat.length * 0.95) - 1] ?? lat[lat.length - 1] ?? NaN;
      ev.metric('message_propagation_p50_ms', lat[Math.floor(lat.length / 2)] ?? NaN, 'ms');
      ev.metric('message_propagation_p95_ms', p95, 'ms');
      ev.check({ oracle: 'perf', requirement: 'NFR-8.1a', what: 'all 12 messages reached the other screen', expected: '12', observed: String(lat.length), pass: lat.length === 12 });
      ev.check({ oracle: 'perf', requirement: 'NFR-8.1a', what: 'message propagation p95 on localhost', expected: '<= 2000 ms', observed: `${p95} ms`, pass: p95 <= 2000 });
      const growMb = (h1 - h0) / 1e6;
      ev.metric('heap_growth_2min_mb', growMb, 'MB');
      ev.check({ oracle: 'perf', requirement: 'NFR-8.2', what: 'JS heap growth over ~2 minutes', expected: '< 60 MB', observed: `${growMb.toFixed(1)} MB`, pass: h0 === 0 || growMb < 60 });
      const df = await operator.page.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).getAttribute('data-freshness');
      ev.check({ oracle: 'telemetry', requirement: 'NFR-8.1a', what: 'drone still LIVE after 2 minutes', expected: 'LIVE', observed: df ?? 'none', pass: df === 'LIVE' });
      ev.check({ oracle: 'ui', requirement: 'NFR-8.2', what: 'no uncaught page errors', expected: '0', observed: errors.length ? errors.slice(0, 3).join(' | ') : '0', pass: errors.length === 0 });
    },
  },

  // ------------------------------------------------------------------ fields not fixed, battery, thresholds, bandwidth
  {
    id: 'SQ-14-dynamic-telemetry-and-priority',
    title: 'A new telemetry field shows up; low battery warns before coverage ends; freshness agrees everywhere; low data keeps orders flowing',
    suites: ['regression'],
    requirements: ['FR-3.3', 'FR-3.2', 'NFR-8.1c', 'NFR-8.3c', 'NFR-8.1b'],
    categories: ['L2-telemetry', 'L3-network', 'L1-functional'],
    moments: ['S-6.6.3', 'S-6.6.1'],
    async run(w, ev) {
      const { owner, incidentId, responder, operator } = await opening(w, ev, { drones: [DRONE_A] });
      try {
        await command(DRONE_A, 'takeoff');
        await within(cfg.t.long, async () => ['flying', 'takeoff', 'hovering', 'in_air', 'mission'].includes((await simState())[DRONE_A]?.status ?? '') || ((await simState())[DRONE_A]?.height ?? 0) > 5);

        // FR-3.3: a field nobody planned for. The value is chosen here, so the oracle is the test itself.
        const v1 = 100 + Math.floor(Math.random() * 800);
        await simTelemetry({ deviceId: DRONE_A, attribute: 'gas_sensor', fields: { ch4_ppm: v1, sensor_ok: true } });
        const p = operator.page;
        await p.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).click();
        await p.locator('details:has([data-testid="drone-fields"])').evaluate((d: HTMLDetailsElement) => (d.open = true));
        const row = p.locator('[data-testid="drone-fields"] tr[data-field="gas_sensor.ch4_ppm"] td');
        const shown = await within(cfg.t.normal, async () => ((await row.textContent()) ?? '').trim() === String(v1));
        ev.check({ oracle: 'telemetry', requirement: 'FR-3.3', what: 'a telemetry attribute the product has never seen is shown with its value', expected: `gas_sensor.ch4_ppm = ${v1}`, observed: shown === null ? `"${(await row.textContent().catch(() => '')) ?? ''}"` : `${shown} ms`, pass: shown !== null });
        const v2 = v1 + 37;
        await simTelemetry({ deviceId: DRONE_A, attribute: 'gas_sensor', fields: { ch4_ppm: v2, sensor_ok: false } });
        const moved = await within(cfg.t.normal, async () => ((await row.textContent()) ?? '').trim() === String(v2));
        ev.check({ oracle: 'telemetry', requirement: 'FR-3.3', what: 'the new field follows the drone (value changes on screen)', expected: `${v1} → ${v2}`, observed: moved === null ? `stuck at "${(await row.textContent().catch(() => '')) ?? ''}"` : `${moved} ms`, pass: moved !== null });

        // S-6.6.3: battery low while flying. Responder on a phone must be told before the drone goes.
        await simTelemetry({ deviceId: DRONE_A, battery: 18 });
        const warnEl = responder.page.locator(`[data-testid="coverage-warning"][data-device-id="${DRONE_A}"]`);
        const warned = await within(cfg.t.normal, async () => /battery 1[0-8]%/.test((await warnEl.textContent().catch(() => '')) ?? ''));
        ev.check({ oracle: 'telemetry', requirement: 'FR-3.2', what: 'crew phone warns that the drone\'s coverage is about to end (battery set to 18%)', expected: 'coverage warning naming battery 10-18%', observed: warned === null ? `"${(await warnEl.textContent().catch(() => '')) || 'no warning'}"` : `${warned} ms, ${await warnEl.getAttribute('data-level')}`, pass: warned !== null });
        await simTelemetry({ deviceId: DRONE_A, battery: 100 });
        // Expected comes from simulator truth: with a healthy battery there must be no battery warning. If the
        // simulator says the drone is really landing (its flight ended), "coverage ending, landing" is correct and
        // is not a false alarm; it must still not claim a low battery.
        let lastTruth = '';
        const cleared = await within(cfg.t.normal, async () => {
          const st = (await simState())[DRONE_A];
          lastTruth = `sim battery ${st?.battery}, status ${st?.status}`;
          if ((await warnEl.count()) === 0) return true;
          const txt = (await warnEl.first().textContent().catch(() => '')) ?? '';
          return st?.status === 'landing' && /landing/.test(txt) && !/battery ([0-9]|1[0-9]|20)%/.test(txt);
        });
        ev.check({ oracle: 'telemetry', requirement: 'FR-3.2', what: 'no low-battery warning once the battery is healthy again (no false alarm; a real landing may still be announced)', expected: 'no battery warning; landing warning only if the simulator says landing', observed: cleared === null ? `still warning: "${(await warnEl.first().textContent().catch(() => '')) ?? ''}" (${lastTruth})` : `${cleared} ms (${lastTruth})`, pass: cleared !== null });

        // NFR-8.1c: one threshold everywhere. While the simulator is down, each screen's drone panel and map
        // must agree on the drone's state; a disagreement that lasts two samples in a row is a violation.
        await p.locator('details.as-mapitems').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
        await owner.page.locator('details.as-mapitems').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
        await fault('sim-offline', { seconds: 15 });
        const seen = new Set<string>();
        let lasting = 0;
        let prev: Record<string, boolean> = {};
        const t0 = Date.now();
        while (Date.now() - t0 < 14_000) {
          for (const a of [owner, operator]) {
            const tab = (await a.page.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).getAttribute('data-freshness').catch(() => null)) ?? '?';
            const map = (await a.mapItem(`drone:${DRONE_A}`))?.freshness ?? '?';
            seen.add(tab);
            const differ = tab !== map;
            if (differ && prev[a.name]) lasting++;
            prev[a.name] = differ;
          }
          await sleep(500);
        }
        ev.check({ oracle: 'telemetry', requirement: 'NFR-8.1c', what: 'drone panel and map show the same freshness state on each screen during an outage', expected: 'no lasting disagreement; leaves LIVE', observed: `${lasting} lasting disagreements; states seen ${[...seen].join(', ')}`, pass: lasting === 0 && [...seen].some((x) => x !== 'LIVE' && x !== '?') });
        await clearFaults();
        await within(cfg.t.long, async () => (await p.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).getAttribute('data-freshness')) === 'LIVE');

        // NFR-8.3c: with low data on, video is the first thing to go; alerts and hazards still arrive.
        await showTab(responder, 'drones');
        await responder.page.getByTestId('lowdata-toggle').check();
        const media: string[] = [];
        responder.page.on('request', (r) => /whep|\.m3u8|\/video\//i.test(r.url()) && media.push(r.url()));
        await sleep(3000);
        const videoEls = await responder.page.locator('[data-testid="drone-video"] video').count();
        const alertBody = `Pull back to the gate ${uid()}`;
        const t1 = Date.now();
        await owner.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'alert', audience: { type: 'all' }, body: alertBody });
        const hzLabel = `Tank 3 venting ${uid()}`;
        const st = (await simState())[DRONE_A];
        const hz = await owner.call('POST', `/api/incidents/${incidentId}/annotations`, { kind: 'hazard', geometry: { type: 'Point', coordinates: [st.longitude, st.latitude + 0.0004] }, props: { label: hzLabel, severity: 'high' } });
        const gotAlert = await within(cfg.t.normal, async () => (await responder.page.locator('[data-testid="alert-item"]', { hasText: alertBody }).count()) > 0);
        await showTab(responder, 'map');
        const gotHz = await within(cfg.t.normal, async () => {
          await responder.page.locator('details.as-mapitems').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
          return ((await responder.mapItem(`ann:${hz.body?.id}`))?.text ?? '').includes(hzLabel);
        });
        ev.check({ oracle: 'network', requirement: 'NFR-8.3c', what: 'low data: no video is loaded, but the alert and the hazard still arrive', expected: 'no video requests; alert and hazard within 15 s', observed: `video elements ${videoEls}, media requests ${media.length}, alert ${gotAlert === null ? 'MISSING' : `${Date.now() - t1 > 0 ? gotAlert : 0} ms`}, hazard ${gotHz === null ? 'MISSING' : 'shown'}`, pass: videoEls === 0 && media.length === 0 && gotAlert !== null && gotHz !== null });
      } finally {
        await clearFaults();
        await simTelemetry({ deviceId: DRONE_A, battery: 100, attribute: 'gas_sensor', fields: null }).catch(() => undefined);
        await command(DRONE_A, 'land');
      }
    },
  },

  // ------------------------------------------------------------------ all five freshness states, each caused on purpose
  {
    id: 'SQ-16-freshness-states',
    title: 'Each freshness state appears when its cause is switched on: a late link shows DELAYED, silence shows STALE, no data ever shows UNAVAILABLE',
    suites: ['regression'],
    requirements: ['NFR-8.1a', 'NFR-8.1b', 'NFR-8.3b'],
    categories: ['L2-telemetry', 'L3-network', 'L2-video'],
    moments: ['S-6.6.1'],
    async run(w, ev) {
      // Expected states come from the cause the test switches on (environment faults of the starter kit and
      // the person's own low-data choice), never from the product.
      const { responder, operator } = await opening(w, ev, { drones: [DRONE_A] });
      const p = operator.page;
      await p.locator(`[data-testid="drone-tab"][data-device-id="${DRONE_A}"]`).click();
      const bat = p.getByTestId('drone-battery');
      const state = async () => (await bat.getAttribute('data-freshness').catch(() => null)) ?? 'none';
      const waitFor = async (want: string[], ms: number) => {
        const seen = new Set<string>();
        const t = await within(ms, async () => { const s = await state(); seen.add(s); return want.includes(s); });
        return { t, seen: [...seen].join(',') };
      };
      const live0 = await waitFor(['LIVE'], cfg.t.normal);
      ev.check({ oracle: 'telemetry', requirement: 'NFR-8.1a', what: 'battery is LIVE before any fault', expected: 'LIVE', observed: live0.t === null ? live0.seen : 'LIVE', pass: live0.t !== null });
      try {
        // DELAYED: the link still delivers every value, but each one 3-4.5 s late (socket-delay 3000 ms + jitter).
        await fault('socket-delay', { value: 3000, seconds: 20 });
        const d = await waitFor(['DELAYED'], 15_000);
        const sDelay = await state();
        ev.check({ oracle: 'network', requirement: 'NFR-8.1a', what: 'values arriving 3 s late are shown as DELAYED, not LIVE', expected: 'DELAYED within 15 s', observed: d.t === null ? `states seen ${d.seen}` : `DELAYED after ${d.t} ms`, pass: d.t !== null && sDelay !== 'LIVE' });
        await clearFaults();
        const back1 = await waitFor(['LIVE'], 20_000);
        ev.check({ oracle: 'network', requirement: 'NFR-8.3b', what: 'returns to LIVE when the delay ends', expected: 'LIVE within 20 s', observed: back1.t === null ? back1.seen : `${back1.t} ms`, pass: back1.t !== null });

        // STALE: the link stays up (the simulator is connected) but every telemetry message is dropped.
        await fault('socket-drop', { value: 100, seconds: 25 });
        const s = await waitFor(['STALE'], 20_000);
        ev.check({ oracle: 'network', requirement: 'NFR-8.1b', what: 'no new values on a working link turns the value STALE (not LIVE, not DISCONNECTED)', expected: 'STALE within 20 s', observed: s.t === null ? `states seen ${s.seen}` : `STALE after ${s.t} ms (seen ${s.seen})`, pass: s.t !== null });
        await clearFaults();
        const back2 = await waitFor(['LIVE'], 20_000);
        ev.check({ oracle: 'network', requirement: 'NFR-8.3b', what: 'returns to LIVE when values flow again', expected: 'LIVE within 20 s', observed: back2.t === null ? back2.seen : `${back2.t} ms`, pass: back2.t !== null });
      } finally {
        await clearFaults();
      }

      // UNAVAILABLE: the crew chose low data, so no video frame was ever received on this phone.
      await showTab(responder, 'drones');
      await responder.page.getByTestId('lowdata-toggle').check();
      const media: string[] = [];
      responder.page.on('request', (r) => /whep|\.m3u8|\/video\//i.test(r.url()) && media.push(r.url()));
      const vid = responder.page.getByTestId('drone-video');
      const u = await within(cfg.t.normal, async () => (await vid.getAttribute('data-freshness').catch(() => null)) === 'UNAVAILABLE');
      ev.check({ oracle: 'video', requirement: 'NFR-8.1a', what: 'video that was never received (low data) is UNAVAILABLE, not LIVE', expected: 'UNAVAILABLE and 0 media requests', observed: `${(await vid.getAttribute('data-freshness').catch(() => null)) ?? 'none'}, media requests ${media.length}`, pass: u !== null && media.length === 0 });
    },
  },

  // ------------------------------------------------------------------ success measure 1: phone on a mobile network
  {
    id: 'SQ-15-slow-network-phone-join',
    title: 'On a phone on a slow mobile network, a person gets from the link to the live incident quickly and stays useful',
    suites: ['perf'],
    requirements: ['FR-1.3', 'NFR-8.2', 'NFR-8.3a'],
    categories: ['L3-performance', 'L3-network', 'L1-e2e'],
    moments: ['S-6.7.1'],
    async run(w, ev) {
      const { owner, incidentId, link } = await opening(w, ev, { drones: [DRONE_A] });
      // Cold phone: new context (empty cache), Slow-4G-like link and a 4x slower CPU (Chrome DevTools presets).
      const a = await w.actor('Gas company lead (slow 4G)', { viewport: { width: 390, height: 844 }, mobile: true });
      const cdp = await a.ctx.newCDPSession(a.page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      a.page.setDefaultTimeout(60_000);
      const t0 = Date.now();
      a.step('open the invite link on a slow 4G phone');
      await a.page.goto(`${cfg.base}${link}`, { timeout: 90_000 });
      await a.page.getByTestId('join-name').waitFor({ timeout: 60_000 });
      const tForm = Date.now() - t0;
      await a.page.getByTestId('join-name').fill('Gas lead');
      const prof = a.page.locator('[data-testid^="join-profile-"]').first();
      if (await prof.count()) await prof.click();
      await a.page.getByTestId('join-submit').click();
      await a.page.waitForURL(/\/i\//, { timeout: 60_000 });
      const liveOk = await within(60_000, async () => (await a.page.getByTestId('link-state').getAttribute('data-state')) === 'live' && (await a.page.getByTestId('incident-title').count()) > 0);
      const tLive = Date.now() - t0;
      ev.metric('slow4g_link_to_form_ms', tForm, 'ms');
      ev.metric('slow4g_link_to_live_ms', tLive, 'ms');
      ev.check({ oracle: 'performance', requirement: 'FR-1.3', what: 'slow-4G phone: from opening the link to the live incident (includes typing a name)', expected: '<= 10000 ms (target in requirements matrix)', observed: liveOk === null ? 'never live within 60 s' : `${tLive} ms (join form after ${tForm} ms)`, pass: liveOk !== null && tLive <= 10_000 });
      // Stays useful: a message to everyone reaches the throttled phone.
      const done = a.page.getByTestId('catchup-done');
      if (await done.isVisible().catch(() => false)) await done.click();
      // Reported, not judged: when the 3D map (the largest download) is ready on this phone.
      await a.page.getByTestId('mtab-map').click().catch(() => undefined);
      const mapReady = await within(90_000, async () => (await a.page.locator('[data-testid="map-loading"]').count()) === 0 && (await a.page.locator('.cesium-widget canvas').count()) > 0, 500);
      if (mapReady !== null) ev.metric('slow4g_link_to_map_ms', Date.now() - t0, 'ms');
      await a.page.getByTestId('mtab-chat').click().catch(() => undefined);
      const body = `Gas lead: isolate valve 4 ${uid()}`;
      const t1 = Date.now();
      await owner.call('POST', `/api/incidents/${incidentId}/messages`, { clientId: `sqa${uid()}${uid()}`, kind: 'message', audience: { type: 'all' }, body });
      const got = await within(20_000, async () => (await a.msg(body).count()) > 0);
      if (got !== null) ev.metric('slow4g_message_ms', Date.now() - t1, 'ms');
      ev.check({ oracle: 'network', requirement: 'NFR-8.3a', what: 'slow-4G phone still receives a message promptly', expected: 'shown within 5 s', observed: got === null ? 'not shown in 20 s' : `${Date.now() - t1} ms`, pass: got !== null && got <= 5000 });
    },
  },
];

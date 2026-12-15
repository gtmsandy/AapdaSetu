/** One-off check of the five UI fixes against the main stack (http://localhost:4410). */
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const base = process.env.BASE ?? 'http://localhost:4410';
const key = readFileSync(new URL('../../.env', import.meta.url), 'utf8').match(/^OWNER_ACCESS_KEY=(.*)$/m)![1].trim();
const geo = { latitude: 19.0761, longitude: 72.8775 };
const out: [string, boolean, string][] = [];
const ok = (n: string, p: boolean, d = '') => (out.push([n, p, d]), console.log(`${p ? 'PASS' : 'FAIL'} ${n} ${d}`));
const b = await chromium.launch();
const ctx = await b.newContext({ geolocation: geo, permissions: ['geolocation'], viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
p.setDefaultTimeout(20000);

// 3. Landing "Got a link?"
await p.goto(`${base}/`);
const input = p.getByTestId('landing-join-input');
ok('#3 join box visible and editable', await input.isEditable());
await input.fill(`${base}/join/abcdefghijklmnopqrstuvwxyz0123`);
await p.getByTestId('landing-join-go').click();
await p.waitForURL(/\/join\/abcdefghijklmnopqrstuvwxyz0123/);
ok('#3 pasted link opens /join/<token>', true, new URL(p.url()).pathname);

// 2. Owner page auto-detects location
await p.goto(`${base}/owner`);
await p.getByTestId('owner-key').fill(key);
await p.getByTestId('owner-login').click();
const g = p.getByTestId('incident-geo');
await p.waitForFunction(() => document.querySelector('[data-testid="incident-geo"]')?.getAttribute('data-state') === 'found');
ok('#2 location auto-detected', true, (await g.textContent())?.trim());
await p.getByTestId('incident-title').fill('Fix check');
await p.getByTestId('owner-name').fill('Asha');
await p.getByTestId('incident-create').click();
await p.waitForURL(/\/i\/[0-9a-f-]+/);
const id = new URL(p.url()).pathname.split('/')[2];
const snap = await (await ctx.request.get(`${base}/api/incidents/${id}/snapshot`)).json();
const loc = snap.incident.location;
ok('#2 incident saved at detected coords', Math.abs(loc.latitude - geo.latitude) < 1e-4 && Math.abs(loc.longitude - geo.longitude) < 1e-4, `${loc.latitude},${loc.longitude}`);

// 4. Invite link persists
const url1 = (await p.getByTestId('invite-url').textContent())?.trim();
ok('#4 invite link shown at start', !!url1 && url1.includes('/join/'));
await p.reload();
const url2 = (await p.getByTestId('invite-url').textContent())?.trim();
ok('#4 same link still shown after reload', url1 === url2);
const g2 = await b.newContext();
const gp = await g2.newPage();
await gp.goto(url1!);
await gp.getByTestId('join-name').fill('Crew 1');
const prof = gp.locator('[data-testid^="join-profile-"]').first();
if (await prof.count()) await prof.click();
await gp.getByTestId('join-submit').click();
await gp.waitForURL(/\/i\//);
await p.waitForTimeout(1500);
const url3 = (await p.getByTestId('invite-url').textContent())?.trim();
ok('#4 link still shown after someone joined', url3 === url1);
const gp2 = await (await b.newContext()).newPage();
await gp2.goto(url1!);
await gp2.getByTestId('join-name').fill('Crew 2');
const prof2 = gp2.locator('[data-testid^="join-profile-"]').first();
if (await prof2.count()) await prof2.click();
await gp2.getByTestId('join-submit').click();
await gp2.waitForURL(/\/i\//);
ok('#4 same link works for a second person', true);

// 1. Responder unit on the map
const hdr = { 'content-type': 'application/json', origin: base, 'x-aapda-csrf': '1' };
const bad = await ctx.request.post(`${base}/api/incidents/${id}/annotations`, { headers: hdr, data: { kind: 'unit', geometry: { type: 'Point', coordinates: [72.88, 19.07] }, props: { label: 'x' } } });
ok('#1 unit without type/status rejected', bad.status() === 400, String(bad.status()));
const u = await ctx.request.post(`${base}/api/incidents/${id}/annotations`, { headers: hdr, data: { kind: 'unit', geometry: { type: 'Point', coordinates: [72.8801, 19.0765] }, props: { label: 'PCR Van 12', unitType: 'police', unitStatus: 'responding' } } });
ok('#1 police unit created', u.status() === 201, String(u.status()));
const unitId = (await u.json()).id;
await p.locator('details.as-mapitems').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
const item = p.locator(`[data-testid="map-item"][data-entity-id="ann:${unitId}"]`);
await item.waitFor();
ok('#1 unit listed on owner map', true, (await item.textContent())?.trim());
const gItem = gp.locator(`[data-testid="map-item"][data-entity-id="ann:${unitId}"]`);
await gp.locator('details.as-mapitems').evaluate((d: HTMLDetailsElement) => (d.open = true)).catch(() => undefined);
await gItem.waitFor();
ok('#1 unit visible to participant', true, (await gItem.textContent())?.trim());
await item.locator("button").click();
await p.getByTestId('unit-set-on_scene').click();
await p.waitForFunction((uid) => document.querySelector(`[data-testid="map-item"][data-entity-id="ann:${uid}"]`)?.textContent?.includes('On scene'), unitId);
ok('#1 status changed to On scene from UI', true);
await p.evaluate(() => window.scrollTo(0, 0));
await p.waitForTimeout(2500);
await p.screenshot({ path: '/tmp/aapda-verify/owner.png' });

// 5. Attach my position (participant not sharing location)
await gp.context().grantPermissions(['geolocation']);
await gp.context().setGeolocation({ latitude: 19.08, longitude: 72.88 });
await gp.getByTestId('compose-withloc').check();
await gp.waitForFunction(() => document.querySelector('[data-testid="compose-loc-state"]')?.getAttribute('data-state') === 'ready');
await gp.getByTestId('compose-body').fill('at the gate');
await gp.getByTestId('compose-send').click();
await gp.waitForTimeout(1500);
const msgs = (await (await gp.context().request.get(`${base}/api/incidents/${id}/messages`)).json()).messages;
const m = msgs.find((x: any) => x.body === 'at the gate');
ok('#5 message carries position', !!m?.context?.location && Math.abs(m.context.location.latitude - 19.08) < 1e-4, JSON.stringify(m?.context?.location));
const shown = await p.locator('[data-testid="msg"]', { hasText: 'at the gate' }).textContent().catch(() => '');
ok('#5 owner sees 📍 on the message', !!shown?.includes('📍'));
await gp.screenshot({ path: '/tmp/aapda-verify/participant.png' });
await b.close();
const failed = out.filter((x) => !x[1]).length;
console.log(`\n${out.length - failed}/${out.length} passed`);
process.exit(failed ? 1 : 0);

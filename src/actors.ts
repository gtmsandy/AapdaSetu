/**
 * Actors: each is an isolated browser context (own cookies, own storage), i.e. a
 * different person on a different device. Skills are what a person can do in the UI.
 * `call()` uses the same context's cookies, so an HTTP check sees exactly what that
 * person is allowed to see; it never uses privileged access.
 */
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { cfg } from './config.js';
import { Evidence, InfraError } from './evidence.js';
import { Ledger } from './truth.js';

export interface ActorOpts {
  viewport?: { width: number; height: number };
  mobile?: boolean;
}

export class Actor {
  memberId: string | null = null;
  constructor(
    public name: string,
    public ctx: BrowserContext,
    public page: Page,
    private ev: Evidence
  ) {}

  async call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const r = await this.ctx.request.fetch(`${cfg.base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', origin: cfg.base, ...(method !== 'GET' ? { 'x-aapda-csrf': '1' } : {}) },
      data: body === undefined ? undefined : JSON.stringify(body),
      failOnStatusCode: false,
    });
    let b: any = null;
    try {
      b = await r.json();
    } catch {
      /* not json */
    }
    return { status: r.status(), body: b };
  }

  step(action: string) {
    this.ev.step(this.name, action);
  }

  /** Fresh read of what this person's own UI says about the drone list item. */
  async mapItem(entityId: string) {
    const el = this.page.locator(`[data-testid="map-item"][data-entity-id="${entityId}"]`);
    if ((await el.count()) === 0) return null;
    return {
      lat: Number(await el.getAttribute('data-lat')),
      lon: Number(await el.getAttribute('data-lon')),
      freshness: (await el.getAttribute('data-freshness')) ?? '',
      text: (await el.textContent()) ?? '',
    };
  }

  async openIncident(incidentId: string) {
    this.step(`open incident page`);
    await this.page.goto(`${cfg.base}/i/${incidentId}`);
    await this.page.getByTestId('incident-title').waitFor({ timeout: cfg.t.long });
  }

  async sendMessage(o: { kind?: 'message' | 'order' | 'alert'; body: string; to?: string[]; needAck?: boolean }) {
    const p = this.page;
    this.step(`send ${o.kind ?? 'message'} "${o.body}"${o.to ? ` to ${o.to.join(', ')}` : ' to everyone'}`);
    await p.getByTestId(`compose-kind-${o.kind ?? 'message'}`).click();
    if (o.to?.length) {
      await p.getByTestId('compose-aud-members').check();
      for (const n of o.to) await p.locator(`[data-testid="compose-member"][data-name="${n}"]`).check();
    } else {
      await p.getByTestId('compose-aud-all').check();
    }
    if (o.needAck !== undefined) {
      const box = p.getByTestId('compose-needack');
      if ((await box.count()) && (await box.isChecked()) !== o.needAck) await box.click();
    }
    await p.getByTestId('compose-body').fill(o.body);
    await p.getByTestId('compose-send').click();
  }

  /** The message with this body as rendered in this person's chat, or null. */
  msg(body: string) {
    return this.page.locator('[data-testid="msg"]', { has: this.page.getByText(body, { exact: true }) });
  }

  async close() {
    await this.ctx.close().catch(() => undefined);
  }
}

/** The owner stays signed in for the whole run, as a real operator would (sign-in is rate-limited to 10/min). */
let operatorCookies: Awaited<ReturnType<BrowserContext['cookies']>> | null = null;

export class World {
  browser!: Browser;
  actors: Actor[] = [];
  ledger = new Ledger();
  operatorState: any = null;
  constructor(public ev: Evidence, public traceDir: string | null = null) {}

  async start() {
    this.browser = await chromium.launch({
      headless: cfg.headless,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
  }

  async actor(name: string, o: ActorOpts = {}): Promise<Actor> {
    const ctx = await this.browser.newContext({
      viewport: o.viewport ?? { width: 1440, height: 900 },
      isMobile: o.mobile,
      hasTouch: o.mobile,
      permissions: ['microphone'],
      baseURL: cfg.base,
      ignoreHTTPSErrors: cfg.insecureTls,
    });
    if (this.traceDir) await ctx.tracing.start({ screenshots: true, snapshots: true, title: name });
    const page = await ctx.newPage();
    page.setDefaultTimeout(cfg.t.normal);
    // First load of a cold dev server can exceed 15 s; navigation is not what is being measured.
    page.setDefaultNavigationTimeout(cfg.t.long);
    const a = new Actor(name, ctx, page, this.ev);
    this.actors.push(a);
    return a;
  }

  /** Owner signs in through the UI (first time) and creates the incident through the UI. */
  async ownerCreates(opts: { title: string; drones: string[]; via?: 'ui' | 'api' } = { title: 'SQA incident', drones: [] }) {
    const owner = await this.actor('owner');
    if (!cfg.ownerKey) throw new InfraError('no owner key for the QA stack');
    const p = owner.page;
    const t0 = Date.now();
    if (opts.via === 'api') {
      if (operatorCookies) await owner.ctx.addCookies(operatorCookies.filter((c) => c.name === 'aapda_op' || !c.name.startsWith('aapda_s_')));
      if (!operatorCookies || !(await owner.call('GET', '/api/owner/me')).body?.operator) {
        const l = await owner.call('POST', '/api/owner/login', { accessKey: cfg.ownerKey });
        if (l.status !== 200) throw new InfraError(`owner login ${l.status}`);
        operatorCookies = await owner.ctx.cookies();
      }
      const c = await owner.call('POST', '/api/incidents', {
        title: opts.title,
        type: 'hazmat',
        location: { latitude: 0, longitude: 0, label: 'SQA' },
        drones: opts.drones,
        ownerName: 'Asha (owner)',
      });
      if (c.status !== 201) throw new InfraError(`create incident ${c.status} ${JSON.stringify(c.body)}`);
      owner.step('signed in and created incident (API)');
      const id = c.body.incident.id as string;
      await owner.openIncident(id);
      return { owner, incidentId: id, ms: Date.now() - t0 };
    }
    owner.step('sign in with the owner key');
    await p.goto(`${cfg.base}/owner`);
    await p.getByTestId('owner-key').fill(cfg.ownerKey);
    await p.getByTestId('owner-login').click();
    await p.getByTestId('incident-title').waitFor({ timeout: cfg.t.normal });
    operatorCookies = await owner.ctx.cookies();
    owner.step(`create incident "${opts.title}" with drones ${opts.drones.join(', ') || 'none'}`);
    await p.getByTestId('incident-title').fill(opts.title);
    await p.getByTestId('owner-name').fill('Asha (owner)');
    for (const d of opts.drones) {
      const chip = p.getByTestId(`incident-drone-${d}`);
      await chip.waitFor({ timeout: cfg.t.normal });
      if ((await chip.getAttribute('aria-checked')) !== 'true') await chip.click();
    }
    await p.getByTestId('incident-create').click();
    await p.waitForURL(/\/i\/[0-9a-f-]+/, { timeout: cfg.t.normal });
    const incidentId = new URL(p.url()).pathname.split('/')[2];
    await p.getByTestId('incident-elapsed').waitFor({ timeout: cfg.t.long });
    this.ledger.add({ actor: 'owner', type: 'incident.created', detail: opts.title });
    return { owner, incidentId, ms: Date.now() - t0 };
  }

  /** Creates an invitation as `by` (with by's own session) and returns the join path. */
  async invite(by: Actor, incidentId: string, kind: 'participant' | 'reviewer' = 'participant'): Promise<string> {
    const r = await by.call('POST', `/api/incidents/${incidentId}/invitations`, { kind, label: `sqa ${kind}`, ttlHours: 4 });
    if (r.status !== 201) throw new InfraError(`invite ${r.status}`);
    by.step(`create ${kind} invite link`);
    return r.body.path as string;
  }

  /** A person opens the invite link and joins through the UI, as they would on a phone. */
  async join(name: string, path: string, o: ActorOpts & { profile?: string } = {}): Promise<{ actor: Actor; ms: number; incidentId: string; catchUpShown: boolean }> {
    const a = await this.actor(name, o);
    const t0 = Date.now();
    a.step(`open invite link and join as "${name}"`);
    await a.page.goto(`${cfg.base}${path}`);
    await a.page.getByTestId('join-name').fill(name);
    // Reviewer links have no role choice.
    await a.page.getByTestId('join-submit').waitFor();
    const prof = o.profile ? a.page.getByTestId(`join-profile-${o.profile}`) : a.page.locator('[data-testid^="join-profile-"]').first();
    if (await prof.count()) await prof.click();
    await a.page.getByTestId('join-submit').click();
    await a.page.waitForURL(/\/(i|review)\/[0-9a-f-]+/, { timeout: cfg.t.normal });
    const incidentId = new URL(a.page.url()).pathname.split('/')[2];
    let catchUpShown = false;
    if (/\/i\//.test(a.page.url())) {
      await a.page.getByTestId('incident-title').waitFor({ timeout: cfg.t.long });
      // A newcomer is shown the catch-up first; read it and press "Got it", as a person would.
      const done = a.page.getByTestId('catchup-done');
      catchUpShown = await done.waitFor({ timeout: 5000 }).then(() => true, () => false);
      if (catchUpShown) {
        a.step('catch-up opened on joining; press "Got it"');
        await done.click();
        await a.page.getByTestId('catchup-dialog').waitFor({ state: 'detached' });
      }
    }
    const snap = await a.call('GET', `/api/incidents/${incidentId}/snapshot`);
    a.memberId = snap.body?.me?.id ?? null;
    this.ledger.add({ actor: name, memberId: a.memberId ?? undefined, type: 'member.joined', detail: name });
    return { actor: a, ms: Date.now() - t0, incidentId, catchUpShown };
  }

  async stop(failed: boolean, dir: string | null) {
    for (const a of this.actors) {
      if (this.traceDir && failed && dir) await a.ctx.tracing.stop({ path: `${dir}/trace-${a.name}.zip` }).catch(() => undefined);
      else if (this.traceDir) await a.ctx.tracing.stop().catch(() => undefined);
      await a.close();
    }
    await this.browser?.close().catch(() => undefined);
  }
}

/** Poll a condition with a hard limit. Returns the elapsed ms, or null on timeout. */
export async function within(ms: number, cond: () => Promise<boolean>, every = 250): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await cond().catch(() => false)) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, every));
  }
  return null;
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

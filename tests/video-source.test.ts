import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VideoSourceDTO } from '@cockpit/protocol';
import { VideoController } from '../src/control/video';
import { VideoSourceMonitor } from '../src/incident/video-source';

/** A fake MediaMTX /v3/paths/list that returns whatever `items` holds at call time. */
function fakeApi(state: { items: { name: string; ready?: boolean; bytesReceived?: number }[] | 'down' }) {
  return vi.fn(async () => {
    if (state.items === 'down') throw new Error('ECONNREFUSED');
    return new Response(JSON.stringify({ items: state.items }), { status: 200 });
  }) as unknown as typeof fetch;
}

function make(state: Parameters<typeof fakeApi>[0], clock: { t: number }, enabled: (d: string) => boolean = () => true) {
  const samples: VideoSourceDTO[] = [];
  const reconcile = vi.fn(async (_present: Set<string>) => [] as string[]);
  const log = vi.fn();
  const m = new VideoSourceMonitor({
    videoApiUrl: 'http://video',
    video: { isEnabled: enabled, reconcile, pathName: (d: string) => d },
    onSample: (v) => samples.push(v),
    fetch: fakeApi(state),
    now: () => clock.t,
    log,
  });
  return { m, samples, reconcile, log };
}

describe('VideoSourceMonitor (server view of each video source)', () => {
  it('reports incoming bitrate from the byte counter delta, null on the first sample', async () => {
    const clock = { t: 1_000_000 };
    const state = { items: [{ name: 'drone-1', ready: true, bytesReceived: 10_000 }] } as Parameters<typeof fakeApi>[0];
    const { m } = make(state, clock);
    const [first] = await m.poll();
    expect(first).toMatchObject({ deviceId: 'drone-1', ready: true, inBps: null });
    clock.t += 1000;
    state.items = [{ name: 'drone-1', ready: true, bytesReceived: 60_000 }];
    const [second] = await m.poll();
    expect(second.inBps).toBe(50_000);
    // Source stops sending but the path still exists: ready, zero bytes per second.
    clock.t += 1000;
    const [third] = await m.poll();
    expect(third).toMatchObject({ ready: true, inBps: 0 });
  });

  it('starts a new baseline when the counter shrinks (path re-created), instead of a negative rate', async () => {
    const clock = { t: 0 };
    const state = { items: [{ name: 'd', ready: true, bytesReceived: 900_000 }] } as Parameters<typeof fakeApi>[0];
    const { m } = make(state, clock);
    await m.poll();
    clock.t += 1000;
    state.items = [{ name: 'd', ready: true, bytesReceived: 1_000 }];
    expect((await m.poll())[0].inBps).toBeNull();
    clock.t += 1000;
    state.items = [{ name: 'd', ready: true, bytesReceived: 21_000 }];
    expect((await m.poll())[0].inBps).toBe(20_000);
  });

  it('says explicitly when a path vanishes or the video service is unreachable', async () => {
    const clock = { t: 0 };
    const state = { items: [{ name: 'a', ready: true, bytesReceived: 1 }, { name: 'b', ready: true, bytesReceived: 1 }] } as Parameters<typeof fakeApi>[0];
    const { m, samples } = make(state, clock);
    await m.poll();
    clock.t += 1000;
    state.items = [{ name: 'a', ready: true, bytesReceived: 2 }];
    const out = await m.poll();
    expect(out.find((v) => v.deviceId === 'b')).toMatchObject({ ready: false, inBps: 0 });
    clock.t += 1000;
    state.items = 'down';
    const down = await m.poll();
    expect(down).toEqual([expect.objectContaining({ deviceId: 'a', ready: false, inBps: 0 }), expect.objectContaining({ deviceId: 'b', ready: false, inBps: 0 })]);
    // Every sample also went to the relay.
    expect(samples).toHaveLength(2 + 2 + 2);
    // While the streams are still meant to be on, the "not ready" report repeats every poll,
    // so viewers keep a fresh source-stopped signal for the whole outage.
    expect((await m.poll()).map((v) => [v.deviceId, v.ready]).sort()).toEqual([['a', false], ['b', false]]);
    state.items = [{ name: 'a', ready: true, bytesReceived: 5 }];
    expect((await m.poll()).map((v) => [v.deviceId, v.ready]).sort()).toEqual([['a', true], ['b', false]]);
  });

  it('stops reporting a vanished path once its video was turned off', async () => {
    const on = new Set(['a']);
    const state = { items: [{ name: 'a', ready: true }] } as Parameters<typeof fakeApi>[0];
    const { m } = make(state, { t: 0 }, (d) => on.has(d));
    await m.poll();
    state.items = [];
    expect(await m.poll()).toHaveLength(1);
    on.delete('a');
    expect(await m.poll()).toEqual([]);
    expect(await m.poll()).toEqual([]);
  });

  it('asks the controller to restore missing paths every third poll, and logs what it re-added', async () => {
    const clock = { t: 0 };
    const state = { items: [{ name: 'a', ready: true }] } as Parameters<typeof fakeApi>[0];
    const { m, reconcile, log } = make(state, clock);
    reconcile.mockResolvedValueOnce(['b']);
    await m.poll();
    await m.poll();
    expect(reconcile).not.toHaveBeenCalled();
    await m.poll();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect([...reconcile.mock.calls[0][0]]).toEqual(['a']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('b'));
  });
});

describe('VideoController.reconcile (video service restart)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('re-adds enabled paths that are missing, but not ones paused by a fault or already present', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${url.replace('http://video', '')}`);
        return new Response('{}', { status: 200 });
      })
    );
    const v = new VideoController({ apiUrl: 'http://video', rtspInternal: 'rtsp://x', whepPublicUrl: 'http://w', sampleFiles: ['a.mp4'], orgId: 'o', publish: () => undefined });
    await v.start('d1');
    await v.start('d2');
    await v.start('d3');
    await v.pause('d3');
    calls.length = 0;
    const fixed = await v.reconcile(new Set(['d2']));
    expect(fixed).toEqual(['d1']);
    expect(calls).toEqual(['POST /v3/config/paths/add/d1']);
  });

  it('keeps going (and reports nothing fixed) while the video service is still down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const v = new VideoController({ apiUrl: 'http://video', rtspInternal: 'rtsp://x', whepPublicUrl: 'http://w', sampleFiles: ['a.mp4'], orgId: 'o', publish: () => undefined });
    await v.start('d1');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('down'))));
    expect(await v.reconcile(new Set())).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { freshness, videoFreshness } from './freshness';

const base = { now: 100_000, intervalMs: 1000, viewerConnected: true };

describe('freshness', () => {
  it('LIVE within 2.5 intervals, DELAYED after, STALE after max(5 s, 5 intervals)', () => {
    expect(freshness({ ...base, receivedAt: 99_000 }).state).toBe('LIVE');
    expect(freshness({ ...base, receivedAt: 97_400 }).state).toBe('DELAYED');
    expect(freshness({ ...base, receivedAt: 94_900 }).state).toBe('STALE');
    // Fast source (2 Hz): stale still needs 5 s, delayed after 1.25 s.
    expect(freshness({ ...base, intervalMs: 500, receivedAt: 98_700 }).state).toBe('DELAYED');
    expect(freshness({ ...base, intervalMs: 500, receivedAt: 96_000 }).state).toBe('DELAYED');
  });

  it('turns STALE with no new data, purely from the clock', () => {
    const r = { ...base, receivedAt: 99_500 };
    expect(freshness(r).state).toBe('LIVE');
    expect(freshness({ ...r, now: 106_000 }).state).toBe('STALE');
  });

  it('viewer disconnection overrides everything, keeping the age', () => {
    expect(freshness({ ...base, receivedAt: 99_900, viewerConnected: false })).toMatchObject({ state: 'DISCONNECTED', ageMs: 100 });
  });

  it('source-reported disconnection, missing data, and source lag', () => {
    expect(freshness({ ...base, receivedAt: 99_900, sourceConnected: false }).state).toBe('DISCONNECTED');
    expect(freshness({ ...base, receivedAt: null }).state).toBe('UNAVAILABLE');
    expect(freshness({ ...base, receivedAt: 99_900, sourceLagMs: 2900 }).state).toBe('DELAYED');
  });
});

describe('videoFreshness', () => {
  const v = { enabled: true, viewerConnected: true, sessionUp: true, lastFrameAt: 99_900, fps: 25, nominalFps: 25, now: 100_000 };
  it('a frozen picture is STALE even though the connection is up', () => {
    expect(videoFreshness({ ...v, lastFrameAt: 96_000 }).state).toBe('STALE');
  });
  it('stutter is DELAYED, normal frames LIVE, no video UNAVAILABLE', () => {
    expect(videoFreshness({ ...v, fps: 4 }).state).toBe('DELAYED');
    expect(videoFreshness(v).state).toBe('LIVE');
    expect(videoFreshness({ ...v, enabled: false }).state).toBe('UNAVAILABLE');
  });
  it('live channel down: video stays LIVE only while its own connection still decodes new frames', () => {
    const r = videoFreshness({ ...v, viewerConnected: false });
    expect(r.state).toBe('LIVE');
    expect(r.reason).toMatch(/reconnecting/);
    expect(videoFreshness({ ...v, viewerConnected: false, lastFrameAt: 98_500 }).state).toBe('DISCONNECTED');
    expect(videoFreshness({ ...v, viewerConnected: false, sessionUp: false }).state).toBe('DISCONNECTED');
  });
});

describe('videoFreshness: combined signals (Phase 4)', () => {
  const v = { enabled: true, viewerConnected: true, sessionUp: true, lastFrameAt: 99_900, fps: 25, nominalFps: 25, now: 100_000 };
  const sending = { ready: true, inBps: 400_000, ageMs: 500 };
  it('source stopped at the drone: DISCONNECTED as soon as frames stop, with that reason', () => {
    const r = videoFreshness({ ...v, lastFrameAt: 98_500, source: { ready: false, inBps: 0, ageMs: 400 } });
    expect(r.state).toBe('DISCONNECTED');
    expect(r.reason).toMatch(/stopped at the source/);
  });
  it('frames still arriving win over a source sample that says silent (sample may be late)', () => {
    expect(videoFreshness({ ...v, source: { ready: false, inBps: 0, ageMs: 400 } }).state).toBe('LIVE');
  });
  it('one stray frame (player re-attach) while the source is silent stays "source stopped", not stutter', () => {
    const r = videoFreshness({ ...v, lastFrameAt: 99_800, fps: 0.5, source: { ready: false, inBps: 0, ageMs: 400 } });
    expect(r.state).toBe('DISCONNECTED');
    expect(r.reason).toMatch(/stopped at the source/);
  });
  it('an old source sample is ignored', () => {
    expect(videoFreshness({ ...v, lastFrameAt: 98_500, source: { ready: false, inBps: 0, ageMs: 9000 } }).state).not.toBe('DISCONNECTED');
  });
  it('a gap while the player reconnects says so, not "your connection is not receiving"', () => {
    const r = videoFreshness({ ...v, sessionUp: false, lastFrameAt: 96_000, source: sending });
    expect(r.state).toBe('STALE');
    expect(r.reason).toMatch(/re-established/);
  });
  it('drone sending but this viewer receives nothing: viewer-side freeze, said so', () => {
    const r = videoFreshness({ ...v, lastFrameAt: 96_000, lastBytesAt: 95_000, source: sending });
    expect(r.state).toBe('STALE');
    expect(r.reason).toMatch(/your connection is not receiving/);
  });
  it('bytes arrive but nothing is decoded: STALE, decoder stall', () => {
    const r = videoFreshness({ ...v, lastFrameAt: 96_000, lastBytesAt: 99_800, source: sending });
    expect(r.state).toBe('STALE');
    expect(r.reason).toMatch(/no new picture is decoded/);
  });
  it('a still scene with frames arriving stays LIVE and is explained, never called frozen', () => {
    const r = videoFreshness({ ...v, source: sending, stillForMs: 20_000 });
    expect(r.state).toBe('LIVE');
    expect(r.reason).toMatch(/still view, not a freeze/);
  });
});

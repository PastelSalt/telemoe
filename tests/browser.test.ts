// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { init } from '../src/browser/index.js';

let sent: Blob[] = [];
const bodies = () => Promise.all(sent.map(async (b) => JSON.parse(await b.text())));
const events = async () => (await bodies()).flatMap((b) => b.events);
const visibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};
let stop: Array<() => void> = [];
const start = (options: Partial<Parameters<typeof init>[0]> = {}) => {
  const t = init({ endpoint: '/api/t', ...options });
  stop.push(t.stop);
  return t;
};

beforeEach(() => {
  sent = [];
  vi.useFakeTimers();
  localStorage.clear();
  visibility('visible');
  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: (_url: string, body: Blob) => (sent.push(body), true),
  });
});
afterEach(() => {
  stop.forEach((s) => s());
  stop = [];
  vi.useRealTimers();
});

describe('browser SDK', () => {
  it('sends a view at once, as protocol version 1', async () => {
    start({ location: () => '/news' }).view();
    const [body] = await bodies();
    expect(body.v).toBe(1);
    expect(body.session).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(body.context.device).toMatch(/mobile|tablet|desktop/);
    expect(body.events).toEqual([{ name: 'view', location: '/news', ago_ms: 0 }]);
  });

  it('batches other events for 4 seconds, or until 25 are queued', async () => {
    const t = start();
    t.track('video_play', { video: '1' });
    vi.advanceTimersByTime(3999);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect((await events())[0]).toMatchObject({ name: 'video_play', ago_ms: 4000, props: { video: '1' } });
    for (let i = 0; i < 25; i++) t.track('tap');
    expect(sent).toHaveLength(2);
  });

  it('reports visible time when the page hides, once', async () => {
    const t = start();
    t.view('/a');
    vi.advanceTimersByTime(5000);
    visibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    vi.advanceTimersByTime(60_000);
    visibility('visible');
    vi.advanceTimersByTime(1000);
    t.view('/b');
    const times = (await events()).filter((e) => e.name === 'engagement');
    expect(times.map((e) => [e.location, e.ms])).toEqual([
      ['/a', 5000],
      ['/a', 1000],
    ]);
  });

  it('sends nothing when disabled or opted out', () => {
    const off = start({ enabled: false });
    off.view();
    off.track('tap');
    const t = start();
    t.optOut();
    expect(t.isOptedOut()).toBe(true);
    t.view();
    t.track('tap');
    vi.advanceTimersByTime(10_000);
    visibility('hidden');
    expect(sent).toHaveLength(0);
    visibility('visible');
    t.optIn();
    t.view();
    expect(sent.length).toBeGreaterThan(0);
  });

  it('keeps no cookie or storage of its own', () => {
    const t = start();
    t.view();
    t.track('tap');
    visibility('hidden');
    expect(document.cookie).toBe('');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('never throws into the page', () => {
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: () => {
        throw new Error('blocked');
      },
    });
    const t = start({
      location: () => {
        throw new Error('app bug');
      },
    });
    expect(() => (t.view(), t.track('tap'), vi.advanceTimersByTime(5000))).not.toThrow();
  });

  it('sends at once what is recorded while the page is being left, without the usual wait', async () => {
    const t = start();
    t.view();
    visibility('hidden');
    t.track('section_time', { section: 'home' }, { ms: 900 }); // an app's own page-hide handler, running after ours
    await Promise.resolve();
    expect((await events()).map((e) => e.name)).toContain('section_time');
  });

  it('does nothing without a window, as during server rendering', () => {
    vi.stubGlobal('window', undefined);
    const t = init({ endpoint: '/api/t' });
    expect(() => (t.view(), t.track('tap'), t.optOut(), t.stop())).not.toThrow();
    expect(t.isOptedOut()).toBe(false);
    vi.unstubAllGlobals();
  });

  it('is at most 3 KB gzipped once built', () => {
    const file = 'dist/browser.min.js'; // a path: happy-dom replaces URL
    expect(existsSync(file)).toBe(true);
    expect(gzipSync(readFileSync(file)).length).toBeLessThanOrEqual(3072);
  });
});

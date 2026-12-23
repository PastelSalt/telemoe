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
let focused = true;
/** The window gaining or losing focus. */
const focus = (on: boolean) => {
  focused = on;
  window.dispatchEvent(new Event(on ? 'focus' : 'blur'));
};
const restore = (persisted: boolean) => {
  const event = new Event('pageshow');
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
};
const start = (options: Partial<Parameters<typeof init>[0]> = {}) => {
  const t = init({ endpoint: '/api/t', ...options });
  stop.push(t.stop);
  return t;
};

beforeEach(() => {
  sent = [];
  vi.useFakeTimers();
  localStorage.clear();
  // the test browser calls itself automated; a visitor's does not
  Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => false });
  focused = true;
  document.hasFocus = () => focused;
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

  const hint = (model: () => Promise<{ model?: string }>) => {
    const getHighEntropyValues = vi.fn(model);
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { getHighEntropyValues } });
    return getHighEntropyValues;
  };
  const contexts = async () => (await bodies()).map((b) => b.context);

  it('says how wide the page is', async () => {
    vi.stubGlobal('innerWidth', 393);
    start().view();
    expect((await contexts())[0].width).toBe(393);
    vi.unstubAllGlobals();
  });

  it('never asks for the device model on its own', async () => {
    const asked = hint(async () => ({ model: 'Pixel 8' }));
    start().view();
    expect(asked).not.toHaveBeenCalled();
    expect((await contexts())[0].model).toBeUndefined();
  });

  it('holds the first view until the model is known, when asked to send it', async () => {
    hint(async () => ({ model: 'Pixel 8' }));
    start({ deviceModels: true }).view();
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect((await contexts())[0].model).toBe('Pixel 8');
    expect((await events()).map((e) => e.name)).toEqual(['view']);
  });

  it('loses no view when the page is left before the model is known', async () => {
    hint(() => new Promise(() => {}));
    start({ deviceModels: true }).view();
    visibility('hidden');
    expect((await events()).map((e) => e.name)).toContain('view');
  });

  it('sends at once where the browser cannot tell the model', async () => {
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined });
    start({ deviceModels: true }).view();
    expect(sent).toHaveLength(1);
    hint(() => Promise.reject(new Error('not allowed')));
    start({ deviceModels: true }).view();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(2);
  });

  it('is at most 3 KB gzipped once built', () => {
    const file = 'dist/browser.min.js'; // a path: happy-dom replaces URL
    expect(existsSync(file)).toBe(true);
    expect(gzipSync(readFileSync(file)).length).toBeLessThanOrEqual(3072);
  });
});

describe('auto page views', () => {
  const views = async () => (await events()).filter((e) => e.name === 'view').map((e) => e.location);
  beforeEach(() => history.replaceState({}, '', '/'));

  it('counts each new path by itself with auto', async () => {
    start({ auto: true });
    history.pushState({}, '', '/a');
    history.replaceState({}, '', '/a?x=1');
    history.pushState({}, '', '/a#top');
    history.pushState({}, '', '/b');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await views()).toEqual(['/', '/a', '/b']);
  });

  it('counts going back', async () => {
    start({ auto: true });
    history.pushState({}, '', '/a');
    history.replaceState({}, '', '/c'); // where the browser is once it has gone back
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await views()).toEqual(['/', '/a', '/c']);
  });

  it('counts a page once when the app also calls view()', async () => {
    const t = start({ auto: true });
    t.view();
    history.pushState({}, '', '/a');
    t.view();
    t.view('/a');
    t.view('/a/step-2'); // a screen with no address of its own is still counted
    await vi.advanceTimersByTimeAsync(5000);
    expect(await views()).toEqual(['/', '/a', '/a/step-2']);
  });

  it('counts two addresses of one route shape', async () => {
    start({ auto: true, location: () => window.location.pathname.replace(/\d+/, ':id') });
    history.pushState({}, '', '/notes/1');
    history.pushState({}, '', '/notes/2');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await views()).toEqual(['/', '/notes/:id', '/notes/:id']);
  });

  it('leaves the history as it found it after stop()', async () => {
    const { pushState, replaceState } = history;
    const t = init({ endpoint: '/api/t', auto: true });
    t.stop();
    expect([history.pushState, history.replaceState]).toEqual([pushState, replaceState]);
    history.pushState({}, '', '/a');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await views()).toEqual(['/']);
  });

  it('leaves the history alone without auto', () => {
    const { pushState } = history;
    start();
    expect(history.pushState).toBe(pushState);
  });
});

describe('what counts as seen', () => {
  const time = async () => (await events()).filter((e) => e.name === 'engagement').map((e) => e.ms);
  const views = async () => (await events()).filter((e) => e.name === 'view').length;

  it('counts no time while the window is not focused, and sends nothing for losing focus', async () => {
    start().view();
    vi.advanceTimersByTime(1000);
    focus(false);
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(1);
    focus(true);
    vi.advanceTimersByTime(2000);
    visibility('hidden');
    expect(await time()).toEqual([3000]);
  });

  it('keeps counting when the focus only moves into an embedded frame', async () => {
    start().view();
    vi.advanceTimersByTime(1000);
    window.dispatchEvent(new Event('blur')); // document.hasFocus() stays true
    vi.advanceTimersByTime(1000);
    visibility('hidden');
    expect(await time()).toEqual([2000]);
  });

  it('asks about focus only once it has settled, as a browser moves it into a frame', async () => {
    start().view();
    vi.advanceTimersByTime(1000);
    focused = false; // between leaving the window and arriving in the frame
    window.dispatchEvent(new Event('blur'));
    focused = true;
    vi.advanceTimersByTime(1000);
    visibility('hidden');
    expect(await time()).toEqual([2000]);
  });

  it('counts a page brought back from the back/forward cache as a new view', async () => {
    start({ location: () => '/news' }).view();
    window.dispatchEvent(new Event('pagehide'));
    restore(true);
    expect(await views()).toBe(2);
    restore(false);
    expect(await views()).toBe(2);
  });

  it('sends nothing for a page opened in the background until it is shown', async () => {
    visibility('hidden');
    start().view();
    await Promise.resolve();
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(0);
    visibility('visible');
    expect(await events()).toEqual([{ name: 'view', location: '/', ago_ms: 0 }]);
  });

  it('waits for a prerendered page to be activated', async () => {
    let prerendering = true;
    Object.defineProperty(document, 'prerendering', { configurable: true, get: () => prerendering });
    visibility('hidden');
    start().view();
    await Promise.resolve();
    expect(sent).toHaveLength(0);
    prerendering = false;
    visibility('visible');
    document.dispatchEvent(new Event('prerenderingchange'));
    expect(await views()).toBe(1);
    delete (document as { prerendering?: boolean }).prerendering;
  });

  it('tells the server once that a browser is automated, and nothing else about it', async () => {
    Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => true });
    const t = start();
    t.view('/a');
    t.view('/b');
    t.track('tap');
    visibility('hidden');
    expect(sent).toHaveLength(1);
    const body = JSON.parse(await sent[0]!.text());
    expect(body.events).toEqual([]);
    expect(body.context).toEqual({ automated: true });
  });

  it('starts a new visit after half an hour away, not sooner', async () => {
    const t = start();
    t.view();
    visibility('hidden');
    vi.advanceTimersByTime(29 * 60_000);
    visibility('visible');
    t.view();
    visibility('hidden');
    vi.advanceTimersByTime(31 * 60_000);
    visibility('visible');
    t.view();
    const sessions = (await bodies()).filter((b) => b.events.some((e: any) => e.name === 'view')).map((b) => b.session);
    expect(sessions).toHaveLength(3);
    expect(sessions[1]).toBe(sessions[0]);
    expect(sessions[2]).not.toBe(sessions[0]);
  });

  it.each([
    [true, 390, 844, 'mobile'],
    [true, 1024, 1366, 'tablet'],
    [false, 500, 900, 'desktop'], // a narrow window on a computer is still a computer
  ])('tells the device from the pointer and the screen (%s %i x %i is %s)', async (coarse, width, height, device) => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: coarse } as MediaQueryList);
    vi.spyOn(window.screen, 'width', 'get').mockReturnValue(width);
    vi.spyOn(window.screen, 'height', 'get').mockReturnValue(height);
    start().view();
    expect((await bodies())[0].context.device).toBe(device);
    vi.restoreAllMocks();
  });
});

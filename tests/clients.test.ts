// Clients that are not a page on the app's own address: listed sites, and listed installed apps.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeleMoe, type Config } from '../src/server/index.js';
import { beacon, database, UA } from './db.js';

let db: Awaited<ReturnType<typeof database>>;
beforeAll(async () => {
  db = await database();
});
beforeEach(() => db.reset());

const make = (extra: Partial<Config> = {}) =>
  createTeleMoe({ catalogue: { app: 'demo', events: {} }, query: db.query, timeZone: 'UTC', ...extra });
const events = [{ name: 'view', location: '/' }];
const SITE = 'https://site.test';

/** A request with exactly these headers, to an API on api.test. */
const send = (headers: Record<string, string>, method = 'POST', search = '') =>
  new Request(`https://api.test/api/t${search}`, {
    method,
    headers: { host: 'api.test', 'user-agent': UA.phone, ...headers },
    body: method === 'POST' ? JSON.stringify({ v: 1, session: 'session-1', context: {}, events }) : undefined,
  });

describe('allowOrigins', () => {
  const listed = { allowOrigins: [`${SITE}/`, 'tauri://localhost', 'http://tauri.localhost'] };

  it.each([SITE, 'tauri://localhost', 'http://tauri.localhost'])('records a page on %s', async (origin) => {
    const response = await make(listed).handle(send({ origin }));
    expect(response.headers.get('x-telemoe')).toBe('ok:1');
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect(response.headers.get('vary')).toBe('origin');
  });

  it.each(['https://other.test', 'http://site.test', 'https://site.test.evil.test', 'null'])(
    'still refuses %s',
    async (origin) => {
      const response = await make(listed).handle(send({ origin }));
      expect(response.headers.get('x-telemoe')).toBe('dropped:origin');
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    },
  );

  it('does not count the listed site as its own referrer', async () => {
    const request = beacon(events, { context: { referrer: 'site.test' }, headers: { host: 'api.test', origin: SITE } });
    await make(listed).handle(request);
    expect((await db.all('telemoe_events'))[0]!.referrer).toBeNull();
  });

  it('answers the preflight of a listed site only', async () => {
    const yes = await make(listed).handle(send({ origin: SITE }, 'OPTIONS'));
    expect(yes.status).toBe(204);
    expect(yes.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(yes.headers.get('access-control-allow-methods')).toBe('POST');
    expect(yes.headers.get('access-control-allow-headers')).toBe('content-type');
    expect((await make(listed).handle(send({ origin: 'https://other.test' }, 'OPTIONS'))).status).toBe(405);
  });

  it('lets a listed site import the browser script, but never read statistics', async () => {
    const telemoe = make({ ...listed, authorize: () => true });
    const script = await telemoe.handle(send({ origin: SITE }, 'GET'));
    expect(script.headers.get('access-control-allow-origin')).toBe(SITE);
    const unchanged = await telemoe.handle(send({ origin: SITE, 'if-none-match': script.headers.get('etag')! }, 'GET'));
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get('access-control-allow-origin')).toBe(SITE);
    const stats = await telemoe.handle(send({ origin: SITE }, 'GET', '?stats'));
    expect(stats.headers.get('access-control-allow-origin')).toBeNull();
  });

  it.each(['*', 'null', 'site.test', 'https://site.test/app', 'https://*.site.test'])('refuses %s as an entry', (entry) => {
    expect(() => make({ allowOrigins: [entry] })).toThrow(/allowOrigins/);
  });
});

describe('allowApps', () => {
  const listed = { allowApps: ['ShopApp'] };
  const app = (agent: string, headers: Record<string, string> = {}) => send({ 'user-agent': agent, ...headers });
  const outcome = async (config: Partial<Config>, request: Request) =>
    (await make(config).handle(request)).headers.get('x-telemoe');

  it('records a listed app, which sends no Origin, under its own name', async () => {
    expect(await outcome(listed, app('ShopApp/1.4 (Android 15)'))).toBe('ok:1');
    expect((await db.all('telemoe_events'))[0]).toMatchObject({ browser: 'ShopApp', os: 'Android', device: 'mobile' });
  });

  it.each([
    ['ShopApp/1.4 (iOS 19)', 'iOS', 'mobile'],
    ['ShopApp/1.4 (Windows)', 'Windows', 'desktop'],
    ['ShopApp (Android 15; Tablet)', 'Android', 'tablet'],
  ])('reads the system from %s', async (agent, os, device) => {
    expect(await outcome(listed, app(agent))).toBe('ok:1');
    expect((await db.all('telemoe_events'))[0]).toMatchObject({ os, device });
  });

  it.each(['OtherApp/1.0', 'ShopApplication/1.0', 'Dart/3.9 (dart:io)'])('refuses %s', async (agent) => {
    expect(await outcome(listed, app(agent))).toBe('dropped:origin');
  });

  it('does not let a browser pass as the app', async () => {
    expect(await outcome(listed, app('ShopApp/1.4', { origin: 'https://other.test' }))).toBe('dropped:origin');
    expect(await outcome(listed, app('ShopApp/1.4', { 'sec-fetch-site': 'cross-site' }))).toBe('dropped:origin');
  });

  it('changes nothing for robots that are not listed', async () => {
    expect(await outcome(listed, app('okhttp/5.0.0', { origin: 'https://api.test' }))).toBe('dropped:bot');
  });

  it.each(['', 'Shop/App', ' ShopApp', 'x'.repeat(41)])('refuses "%s" as a name', (name) => {
    expect(() => make({ allowApps: [name] })).toThrow(/allowApps/);
  });
});

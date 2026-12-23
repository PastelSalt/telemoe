// What is kept about the device: its kind and system together, the width of its page, and (only when the owner asks)
// its model.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { browserOf, screenOf } from '../src/server/classify.js';
import { createTeleMoe, type Config } from '../src/server/index.js';
import { beacon, database, UA } from './db.js';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

let db: Awaited<ReturnType<typeof database>>;
let clock: Date;
const make = (extra: Partial<Config> = {}) =>
  createTeleMoe({ catalogue: { app: 'demo', events: {} }, query: db.query, timeZone: 'UTC', now: () => clock, ...extra });
const view = (context: object, headers: Record<string, string> = {}, session = 'session-1') =>
  beacon([{ name: 'view', location: '/' }], { context, headers, session });
const kept = async () => (await db.all('telemoe_events')).map((r) => r.props);

beforeAll(async () => {
  db = await database();
});
beforeEach(async () => {
  await db.reset();
  clock = new Date('2026-12-20T12:00:00Z');
});

describe('browsers inside other apps', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  const android =
    'Mozilla/5.0 (Linux; Android 14; SM-A546E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0 Mobile Safari/537.36';

  it('names them as that, and the app where it says so', () => {
    expect(browserOf(iphone)).toBe('In-app browser');
    expect(browserOf(android)).toBe('In-app browser');
    expect(browserOf(`${iphone} Twitter for iPhone/11.2`)).toBe('X app');
    expect(browserOf(`${iphone} Instagram 350.0`)).toBe('Instagram app');
  });

  it('leaves real browsers as they were', () => {
    expect(browserOf(`${iphone} Safari/604.1`)).toBe('Safari');
    expect(browserOf(iphone.replace('Mobile/15E148', 'CriOS/130.0 Mobile/15E148 Safari/604.1'))).toBe('Chrome');
    expect(browserOf(android.replace('; wv', ''))).toBe('Chrome');
    expect(browserOf('something else entirely')).toBe('Other');
  });
});

describe('screen width', () => {
  it('is kept as a group, never as the number sent', () => {
    expect([320, 359, 360, 389, 390, 429, 430, 599, 600, 1023, 1024, 1439, 1440, 5000].map(screenOf)).toEqual([
      '<360', '<360', '360-389', '360-389', '390-429', '390-429', '430-599', '430-599', '600-1023', '600-1023',
      '1024-1439', '1024-1439', '1440+', '1440+',
    ]);
  });

  it('is stored with the view and nothing else', async () => {
    await make().handle(
      beacon([{ name: 'view', location: '/' }, { name: 'engagement', location: '/', ms: 1000 }], {
        context: { width: 393 },
      }),
    );
    expect(await kept()).toEqual([{ screen: '390-429' }, null]);
  });

  it('is left out when it is not a sensible number', async () => {
    for (const width of [0, -5, '390', null]) await make().handle(view({ width }));
    expect(await kept()).toEqual([null, null, null, null]);
  });
});

describe('device model', () => {
  it('is not kept unless the owner asks for it', async () => {
    await make().handle(view({ model: 'SM-A546E' }));
    expect(await kept()).toEqual([null]);
  });

  it('is kept when asked, from a browser or a listed app', async () => {
    const telemoe = make({ deviceModels: true, allowApps: ['ShopApp'] });
    await telemoe.handle(view({ model: 'SM-A546E', width: 412 }));
    const app = new Request('https://app.test/api/t', {
      method: 'POST',
      headers: { host: 'app.test', 'user-agent': 'ShopApp/1.0 (iOS 19)' },
      body: JSON.stringify({ v: 1, session: 'session-2', context: { model: 'iPhone15,2' }, events: [{ name: 'view', location: '/' }] }),
    });
    await telemoe.handle(app);
    expect(await kept()).toEqual([{ screen: '390-429', model: 'SM-A546E' }, { model: 'iPhone15,2', version: '1.0' }]);
  });

  it('is left out for a visitor who asks not to be tracked, and when it is no model name', async () => {
    const telemoe = make({ deviceModels: true });
    await telemoe.handle(view({ model: 'SM-A546E' }, { 'sec-gpc': '1' }));
    for (const model of ['', ' x', 'a'.repeat(41), 'bad\nname', '<b>', 7]) await telemoe.handle(view({ model }));
    expect(await kept()).toEqual(Array(7).fill(null));
  });
});

describe('installed apps', () => {
  const fromApp = (agent: string, session = 'session-1') =>
    new Request('https://app.test/api/t', {
      method: 'POST',
      headers: { host: 'app.test', 'user-agent': agent },
      body: JSON.stringify({ v: 1, session, context: {}, events: [{ name: 'view', location: '/' }] }),
    });

  it('keeps the version an app names itself with', async () => {
    const telemoe = make({ allowApps: ['ShopApp'] });
    for (const agent of ['ShopApp/1.4.2 (Android)', 'ShopApp/2.0.0+31', 'ShopApp (iOS)', 'ShopApp/beta (Android)', `ShopApp/${'1'.repeat(30)}`])
      await telemoe.handle(fromApp(agent));
    expect(await kept()).toEqual([{ version: '1.4.2' }, { version: '2.0.0+31' }, null, null, null]);
  });

  it('keeps no version for a page, whatever it calls itself', async () => {
    await make({ allowApps: ['ShopApp'] }).handle(view({}, { 'user-agent': 'ShopApp/9.9 (Android)' }));
    expect(await kept()).toEqual([null]);
  });

  it('counts visits by version, the same before and after roll-up', async () => {
    const telemoe = make({ allowApps: ['ShopApp'] });
    await telemoe.handle(fromApp('ShopApp/1.4 (Android)', 'session-a'));
    await telemoe.handle(fromApp('ShopApp/1.4 (iOS)', 'session-b'));
    await telemoe.handle(fromApp('ShopApp/1.5 (Android)', 'session-c'));
    const read = async () => (await telemoe.summary({ from: '2026-12-20', to: '2026-12-22' })).top;
    const before = await read();
    expect(before.version).toEqual([{ value: '1.4', count: 2 }, { value: '1.5', count: 1 }]);
    clock = new Date('2026-12-22T12:00:00Z');
    await telemoe.maintain();
    await db.query('delete from telemoe_events', []);
    expect(await read()).toEqual(before);
  });

  it('reads the system of a macOS app', async () => {
    await make({ allowApps: ['ShopApp'] }).handle(fromApp('ShopApp/1.0 (macOS)'));
    expect((await db.all('telemoe_events'))[0]!.os).toBe('macOS');
  });
});

describe('summary', () => {
  it('counts visits by device and system together, width and model, the same before and after roll-up', async () => {
    const telemoe = make({ deviceModels: true });
    await telemoe.handle(view({ device: 'mobile', width: 390 }, { 'user-agent': IPHONE }, 'session-a'));
    await telemoe.handle(view({ device: 'mobile', width: 393 }, { 'user-agent': IPHONE }, 'session-b'));
    await telemoe.handle(view({ device: 'mobile', width: 412, model: 'Pixel 8' }, { 'user-agent': UA.phone }, 'session-c'));
    await telemoe.handle(view({ device: 'tablet', width: 820 }, { 'user-agent': MAC }, 'session-d'));
    await telemoe.handle(view({ device: 'desktop', width: 1920 }, { 'user-agent': UA.desktop }, 'session-e'));
    const read = async () => (await telemoe.summary({ from: '2026-12-20', to: '2026-12-22' })).top;

    const before = await read();
    expect(before.platform).toEqual([
      { value: 'iOS:mobile', count: 2 },
      { value: 'Android:mobile', count: 1 },
      { value: 'iOS:tablet', count: 1 },
      { value: 'Windows:desktop', count: 1 },
    ]);
    expect(before.screen).toEqual([
      { value: '390-429', count: 3 },
      { value: '1440+', count: 1 },
      { value: '600-1023', count: 1 },
    ]);
    expect(before.model).toEqual([{ value: 'Pixel 8', count: 1 }]);

    clock = new Date('2026-12-22T12:00:00Z');
    await telemoe.maintain();
    await db.query('delete from telemoe_events', []);
    expect(await read()).toEqual(before);
  });

  it('knows an iPhone that asks for the desktop site', async () => {
    await make().handle(view({ device: 'mobile' }, { 'user-agent': MAC }));
    expect((await db.all('telemoe_events'))[0]!.os).toBe('iOS');
  });
});

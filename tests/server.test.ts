import { createServer } from 'node:http';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeImportedDay } from '../src/postgres/store.js';
import { createTeleMoe, type Config } from '../src/server/index.js';
import { beacon, database, UA } from './db.js';

const catalogue = {
  app: 'demo',
  events: {
    video_play: { props: { video: { type: 'id', pattern: '^[0-9]+$' } } },
    language_switch: { props: { to: { type: 'enum', values: ['ja', 'en'] } } },
  },
};
let db: Awaited<ReturnType<typeof database>>;
let clock: Date;
const make = (extra: Partial<Config> = {}) =>
  createTeleMoe({ catalogue, query: db.query, timeZone: 'Asia/Tokyo', now: () => clock, ...extra });
const view = (location = '/', extra = {}) => beacon([{ name: 'view', location }], extra);
const outcome = async (telemoe: ReturnType<typeof make>, request: Request) =>
  (await telemoe.handle(request)).headers.get('x-telemoe');

beforeAll(async () => {
  db = await database();
});
beforeEach(async () => {
  await db.reset();
  clock = new Date('2026-12-22T03:00:00Z'); // 12:00 in Tokyo
  vi.restoreAllMocks();
});

describe('ingest', () => {
  it('stores a view with coarse facts and nothing that identifies', async () => {
    const telemoe = make({ country: (h) => h.get('x-country') });
    const response = await telemoe.handle(
      beacon([{ name: 'view', location: '/notes/991?token=secret', ago_ms: 1000 }], {
        context: { locale: 'ja-JP', referrer: 'www.search.test' },
        headers: { 'x-country': 'JP', 'x-forwarded-for': '203.0.113.9' },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('x-telemoe')).toBe('ok:1');
    const [row] = await db.all('telemoe_events');
    expect(row).toMatchObject({
      app: 'demo', environment: 'production', name: 'view', session: 'session-1', visitor: null,
      location: '/notes/:id', referrer: 'search.test', device: 'mobile', browser: 'Chrome', os: 'Android',
      language: 'ja', country: 'JP',
    });
    expect((row!.occurred_at as Date).toISOString()).toBe('2026-12-22T02:59:59.000Z');
    expect(JSON.stringify(row)).not.toMatch(/203\.0\.113|Mozilla|secret|991/);
  });

  it('reads only the start of an over-long browser name', async () => {
    await make().handle(view('/', { headers: { 'user-agent': `${UA.desktop} ${'x'.repeat(2000)} iPad` } }));
    expect((await db.all('telemoe_events'))[0]!.device).toBe('desktop');
  });

  it('drops the app’s own host as a referrer', async () => {
    await make().handle(view('/', { context: { referrer: 'app.test' } }));
    expect((await db.all('telemoe_events'))[0]!.referrer).toBeNull();
  });

  const reasons: [string, Partial<Config>, () => Request][] = [
    ['disabled', { enabled: false }, () => view()],
    ['bot', {}, () => view('/', { headers: { 'user-agent': 'Googlebot/2.1' } })],
    ['excluded', { exclude: () => true }, () => view()],
    ['origin', {}, () => view('/', { headers: { origin: 'https://evil.test' } })],
    ['body', {}, () => beacon([{ name: 'view', location: 'x'.repeat(20_000) }])],
    ['body', {}, () => new Request('https://app.test/api/t', { method: 'POST', headers: { 'user-agent': UA.phone, origin: 'https://app.test' }, body: 'not json' })],
    ['empty', {}, () => beacon([{ name: 'undeclared' }])],
    ['signal', { privacySignals: 'drop' }, () => view('/', { headers: { 'sec-gpc': '1' } })],
  ];
  it.each(reasons)('answers dropped:%s and stores nothing', async (reason, config, request) => {
    expect(await outcome(make(config), request())).toBe(`dropped:${reason}`);
    expect(await db.all('telemoe_events')).toEqual([]);
  });

  it('stops reading an over-long body that does not say its length', async () => {
    let chunks = 0;
    const endless = new ReadableStream({
      pull(controller) {
        if (++chunks > 100) controller.close();
        else controller.enqueue(new Uint8Array(4096));
      },
    });
    const request = new Request('https://app.test/api/t', {
      method: 'POST', headers: { 'user-agent': UA.phone, origin: 'https://app.test' }, body: endless,
      duplex: 'half',
    } as RequestInit);
    expect(await outcome(make(), request)).toBe('dropped:body');
    expect(chunks).toBeLessThan(10);
  });

  it('refuses a request with no sign of where it came from', async () => {
    const request = new Request('https://app.test/api/t', {
      method: 'POST', headers: { 'user-agent': UA.phone }, body: '{}',
    });
    expect(await outcome(make(), request)).toBe('dropped:origin');
  });

  it('limits one address without touching the others', async () => {
    const telemoe = make({ clientIp: (h) => h.get('x-ip') ?? '' });
    const many = (ip: string) => beacon(Array(25).fill({ name: 'view', location: '/' }), { headers: { 'x-ip': ip } });
    for (let i = 0; i < 8; i++) expect(await outcome(telemoe, many('a'))).toBe('ok:25');
    expect(await outcome(telemoe, many('a'))).toBe('dropped:limit');
    expect(await outcome(telemoe, many('b'))).toBe('ok:25');
  });

  it('says when events are refused, once in five minutes and without the address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const telemoe = make({ clientIp: () => '203.0.113.9' });
    const many = () => beacon(Array(25).fill({ name: 'view', location: '/' }));
    for (let i = 0; i < 12; i++) await telemoe.handle(many());
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('over the limit');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('203.0.113');

    clock = new Date(clock.getTime() + 5 * 60_000);
    for (let i = 0; i < 9; i++) await telemoe.handle(many());
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('does not apply the per-address limit to a whole site without clientIp', async () => {
    const telemoe = make();
    for (let i = 0; i < 10; i++)
      expect(await outcome(telemoe, beacon(Array(25).fill({ name: 'view' })))).toBe('ok:25');
  });

  it('answers 204 when the database fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const telemoe = make({ query: async () => Promise.reject(new Error('down')) });
    const response = await telemoe.handle(view());
    expect(response.status).toBe(204);
    expect(response.headers.get('x-telemoe')).toBe('dropped:error');
    expect(await telemoe.track('language_switch', { to: 'ja' })).toBe(false);
  });

  it('records a server event without session or device', async () => {
    expect(await make().track('language_switch', { to: 'ja', extra: 'x' })).toBe(true);
    expect(await make().track('nope')).toBe(false);
    expect(await db.all('telemoe_events')).toMatchObject([
      { name: 'language_switch', session: null, device: null, props: { to: 'ja' } },
    ]);
  });
});

describe('visitors', () => {
  const options = { visitors: true, clientIp: () => '203.0.113.9' };

  it('hashes differently each day and keeps only two days of salts', async () => {
    const telemoe = make(options);
    for (const at of ['2026-12-20T03:00:00Z', '2026-12-21T03:00:00Z', '2026-12-22T03:00:00Z']) {
      clock = new Date(at);
      await telemoe.handle(view());
      await telemoe.handle(view());
    }
    const hashes = (await db.all('telemoe_events')).map((r) => r.visitor as string);
    expect(hashes).toHaveLength(6);
    expect(new Set(hashes).size).toBe(3);
    expect(hashes[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(await db.all('telemoe_salts')).toHaveLength(2);
  });

  it('makes no hash for a privacy signal', async () => {
    await make(options).handle(view('/', { headers: { dnt: '1' } }));
    expect((await db.all('telemoe_events'))[0]!.visitor).toBeNull();
  });

  it('needs clientIp', () => {
    expect(() => make({ visitors: true })).toThrow(/clientIp/);
  });
});

describe('visits across page loads', () => {
  const withVisitors = (extra: Partial<Config> = {}) =>
    make({ visitors: true, clientIp: (h) => h.get('x-ip') ?? '', ...extra });
  const load = (telemoe: ReturnType<typeof make>, session: string, ip = '203.0.113.9', headers = {}) =>
    telemoe.handle(view('/', { session, headers: { 'x-ip': ip, ...headers } }));
  const sessions = async () => (await db.all('telemoe_events')).map((r) => r.session);
  const later = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));

  it('joins a visitor’s page loads that are within half an hour of each other into one visit', async () => {
    const telemoe = withVisitors();
    await load(telemoe, 'first-load');
    later(20);
    await load(telemoe, 'second-load');
    later(20); // 40 minutes after the first, 20 after the last
    await load(telemoe, 'third-load');
    expect(await sessions()).toEqual(['first-load', 'first-load', 'first-load']);
    const s = await telemoe.summary({ from: '2026-12-22', to: '2026-12-22' });
    expect(s.totals).toMatchObject({ views: 3, visits: 1, bounces: 0 });
  });

  it('starts a new visit after half an hour, and for another visitor', async () => {
    const telemoe = withVisitors();
    await load(telemoe, 'first-load');
    await load(telemoe, 'someone-else', '198.51.100.7');
    later(31);
    await load(telemoe, 'much-later');
    expect(await sessions()).toEqual(['first-load', 'someone-else', 'much-later']);
  });

  it('links nothing without visitor counting, or for a browser that asks not to be followed', async () => {
    await load(make(), 'first-load');
    await load(make(), 'second-load');
    await load(withVisitors(), 'third-load', '203.0.113.9', { 'sec-gpc': '1' });
    await load(withVisitors(), 'fourth-load', '203.0.113.9', { 'sec-gpc': '1' });
    expect(await sessions()).toEqual(['first-load', 'second-load', 'third-load', 'fourth-load']);
  });
});

describe('requests that are not counted', () => {
  const range = { from: '2026-12-22', to: '2026-12-22' };
  const robot = () => view('/', { headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } });
  const reasons = async (telemoe: ReturnType<typeof make>) => (await telemoe.summary(range)).skipped;

  it('counts them by reason and stores nothing else about them', async () => {
    const telemoe = make({ exclude: (h) => h.has('x-admin') });
    await telemoe.handle(robot());
    await telemoe.handle(robot());
    await telemoe.handle(view('/', { headers: { origin: 'https://other.test' } }));
    await telemoe.handle(view('/', { headers: { 'x-admin': '1' } }));
    expect(await outcome(telemoe, beacon([], { context: { automated: true } }))).toBe('dropped:automated');
    expect(await reasons(telemoe)).toEqual([
      { value: 'bot', count: 2 },
      { value: 'automated', count: 1 },
      { value: 'excluded', count: 1 },
      { value: 'origin', count: 1 },
    ]);
    expect(await db.all('telemoe_events')).toHaveLength(0);
    const kept = await db.all('telemoe_daily');
    expect(kept.every((r) => r.metric === '_dropped')).toBe(true);
    expect(JSON.stringify(kept)).not.toMatch(/Mozilla|other\.test/);
  });

  it('keeps the counts when the day is totalled, and counts nothing outside production', async () => {
    const telemoe = make();
    await telemoe.handle(view());
    await telemoe.handle(robot());
    await make({ environment: 'preview' }).handle(robot());
    clock = new Date('2026-12-24T03:00:00Z');
    await telemoe.maintain();
    expect(await reasons(telemoe)).toEqual([{ value: 'bot', count: 1 }]);
    expect((await telemoe.summary({ ...range, environment: 'preview' })).skipped).toEqual([]);
  });

  it('stops writing counts in a flood', async () => {
    const telemoe = make();
    for (let i = 0; i < 120; i++) await telemoe.handle(robot());
    expect(await reasons(telemoe)).toEqual([{ value: 'bot', count: 100 }]);
  });

  it('keeps the counts when that day is imported again', async () => {
    const telemoe = make();
    await telemoe.handle(robot());
    const totals = [{ metric: 'views', dimension: '', value: 4 }];
    await writeImportedDay(db.query, { app: 'demo', day: '2026-12-22', timeZone: 'Asia/Tokyo', totals, rows: [] });
    expect(await reasons(telemoe)).toEqual([{ value: 'bot', count: 1 }]);
  });

  it('still answers when the count cannot be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = make({ query: async () => Promise.reject(new Error('down')) });
    const response = await broken.handle(robot());
    expect(response.status).toBe(204);
    expect(response.headers.get('x-telemoe')).toBe('dropped:bot');
  });
});

describe('robots and devices', () => {
  const ua = (value: string) => view('/', { headers: { 'user-agent': value } });

  it('records a CUBOT phone, whose name only looks like a robot’s', async () => {
    const phone = 'Mozilla/5.0 (Linux; Android 11; CUBOT KINGKONG 5) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';
    expect(await outcome(make(), ua(phone))).toBe('ok:1');
  });

  it.each(['okhttp/4.12.0', 'Java/17.0.2', 'Apache-HttpClient/4.5', 'UptimeRobot/2.0', 'Pingdom.com_checker', 'PhantomJS/2.1'])(
    'drops %s',
    async (value) => {
      expect(await outcome(make(), ua(value))).toBe('dropped:bot');
    },
  );

  it('lists an iPad that says it is a Mac under iOS', async () => {
    const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
    await make().handle(view('/', { context: { device: 'tablet' }, headers: { 'user-agent': ipad } }));
    expect((await db.all('telemoe_events'))[0]).toMatchObject({ device: 'tablet', os: 'iOS' });
  });

  it('stores the facts about a visit on views only', async () => {
    await make({ country: () => 'JP' }).handle(
      beacon([{ name: 'view', location: '/' }, { name: 'video_play', location: '/', props: { video: '1' } }], {
        context: { locale: 'ja' },
      }),
    );
    const [, event] = await db.all('telemoe_events');
    expect(event).toMatchObject({
      name: 'video_play', device: null, browser: null, os: null, language: null, country: null,
    });
  });
});

describe('less work', () => {
  it('asks once whether the day’s housekeeping is done when a new server instance starts', async () => {
    let asked = 0;
    const counted: Config['query'] = (sql, params) => ((asked += 1), db.query(sql, params));
    await make({ query: counted }).handle(view()); // the app's first day
    clock = new Date('2026-12-23T03:00:00Z');
    await make({ query: counted }).handle(view()); // the first instance of the next day does the housekeeping
    asked = 0;
    await make({ query: counted }).handle(view('/', { session: 'another-session' }));
    expect(asked).toBe(2); // the insert and the question
  });

  it('answers 304 to a browser that already has the script', async () => {
    const get = (search: string, etag?: string | null, extra: Partial<Config> = {}) =>
      make(extra).handle(
        new Request(`https://app.test/api/t${search}`, { headers: etag ? { 'if-none-match': etag } : {} }),
      );
    for (const search of ['', '?dashboard']) {
      const tag = (await get(search)).headers.get('etag');
      expect(tag).toBeTruthy();
      const again = await get(search, tag);
      expect(again.status).toBe(304);
      expect(await again.text()).toBe('');
    }
    // switched off, the script is another one
    const tag = (await get('')).headers.get('etag');
    expect((await get('', tag, { enabled: false })).status).toBe(200);
  });
});

describe('history stays safe', () => {
  it('only the production copy does the housekeeping', async () => {
    await db.query(`insert into telemoe_daily (app, day, metric, value) values ('demo', '2019-01-01', 'views', 5)`, []);
    const old = async () => (await db.all('telemoe_daily')).filter((r) => r.metric === 'views').length;
    await make({ environment: 'development' }).handle(view());
    await make({ environment: 'preview', authorize: () => true }).handle(new Request('https://app.test/api/t?stats'));
    expect(await old()).toBe(1);
    await make().handle(view());
    expect(await old()).toBe(0);
  });

  // older than rawDays on the test's clock
  const oldProps = () =>
    db.query(`insert into telemoe_daily (app, day, metric, dimension, value) values
      ('demo', '2026-05-01', 'prop', 'language_switch.to=ja', 40),
      ('demo', '2026-05-01', 'prop', 'video_play.video=7', 9)`, []);
  const props = async () =>
    (await db.all('telemoe_daily')).filter((r) => r.metric === 'prop').map((r) => r.dimension);

  it('keeps the kept breakdowns of an event that was removed from the list', async () => {
    await oldProps();
    await make().maintain();
    await make({ catalogue: { app: 'demo', events: {} } }).maintain();
    expect(await props()).toEqual(['language_switch.to=ja']);
  });

  it('removes the breakdowns of a property that is no longer kept', async () => {
    await oldProps();
    await make().maintain();
    const to = { type: 'enum', values: ['ja', 'en'], keep: false };
    await make({ catalogue: { app: 'demo', events: { language_switch: { props: { to } } } } }).maintain();
    expect(await props()).toEqual([]);
  });
});

describe('GET', () => {
  it('serves the SDK, or a script that does nothing when disabled', async () => {
    const script = await (await make().handle(new Request('https://app.test/api/t'))).text();
    expect(script).toMatch(/export\s*\{/);
    const off = await make({ enabled: false }).handle(new Request('https://app.test/api/t'));
    expect(off.headers.get('content-type')).toContain('text/javascript');
    const module = await import(`data:text/javascript,${encodeURIComponent(await off.text())}`);
    expect(() => module.init().view()).not.toThrow();
  });

  it('opens the statistics only for a plain yes', async () => {
    // an app that returns a refusal object, or the session itself, has not said yes
    for (const answer of [{ status: 401 }, 'no', 1]) {
      const telemoe = make({ authorize: () => answer as never });
      expect((await telemoe.handle(new Request('https://app.test/api/t?stats'))).status).toBe(403);
    }
  });

  it('shows statistics only to whoever the app authorises', async () => {
    const url = 'https://app.test/api/t?stats';
    expect((await make().handle(new Request(url))).status).toBe(403);
    const telemoe = make({ authorize: (r) => r.headers.get('cookie') === 'admin=1' });
    expect((await telemoe.handle(new Request(url))).status).toBe(403);
    const ok = await telemoe.handle(new Request(url, { headers: { cookie: 'admin=1' } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect((await ok.json()).days).toHaveLength(30);
  });

  it('serves the dashboard, even while collection is off', async () => {
    const response = await make({ enabled: false }).handle(new Request('https://app.test/api/t?dashboard'));
    expect(await response.text()).toContain('telemoe-dashboard');
  });

  it('counts "days" back from today in the app’s time zone', async () => {
    clock = new Date('2026-12-22T20:00:00Z'); // already the 23rd in Tokyo
    const telemoe = make({ authorize: () => true });
    const response = await telemoe.handle(new Request('https://app.test/api/t?stats&days=7'));
    const { days } = await response.json();
    expect([days[0].day, days.at(-1).day]).toEqual(['2026-12-17', '2026-12-23']);
  });

  it('answers 400 for impossible ranges', async () => {
    const telemoe = make({ authorize: () => true });
    for (const range of ['from=2026-02-31', 'from=1000-01-01', 'from=2026-12-23&to=2026-12-01', 'to=soon', 'days=0', 'days=99999'])
      expect((await telemoe.handle(new Request(`https://app.test/api/t?stats&${range}`))).status).toBe(400);
  });
});

describe('node adapter', () => {
  it('works with a streamed body and with one the framework already parsed', async () => {
    const telemoe = make();
    let parse = false;
    const server = createServer((req, res) => {
      if (!parse) return void telemoe.node(req, res);
      let text = '';
      req.on('data', (c) => (text += c)).on('end', () => void telemoe.node(Object.assign(req, { body: text }), res));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    const send = () =>
      fetch(`http://127.0.0.1:${port}/api/t`, {
        method: 'POST',
        headers: { origin: `http://127.0.0.1:${port}`, 'user-agent': UA.desktop },
        body: JSON.stringify({ v: 1, session: 'session-1', events: [{ name: 'view', location: '/n' }] }),
      });
    expect((await send()).headers.get('x-telemoe')).toBe('ok:1');
    parse = true;
    expect((await send()).headers.get('x-telemoe')).toBe('ok:1');
    server.close();
    expect(await db.all('telemoe_events')).toHaveLength(2);
  });
});

// MongoDB against PostgreSQL: the same requests at the same moments must leave the same rows and give the same
// numbers, so PostgreSQL's tests stand for both.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { check, type Finding } from '../src/cli/check.js';
import { connect } from '../src/cli/db.js';
import { mongoStore } from '../src/mongodb/store.js';
import { postgresStore } from '../src/postgres/store.js';
import { createTeleMoe, type Config, type Store } from '../src/server/index.js';
import { beacon, database, UA } from './db.js';
import { mongoAddress, mongoDatabase } from './mongo-db.js';

const catalogue = {
  app: 'demo',
  events: {
    play: {
      duration: true,
      props: { video: { type: 'id', pattern: '^[0-9]+$' }, muted: { type: 'bool' }, level: { type: 'int', keep: true } },
    },
    language_switch: { props: { to: { type: 'enum', values: ['ja', 'en'] } } },
  },
};

describe.skipIf(!mongoAddress)('MongoDB', () => {
  let pg: Awaited<ReturnType<typeof database>>;
  let mongo: Awaited<ReturnType<typeof mongoDatabase>>;
  let clock: Date;
  beforeAll(async () => {
    pg = await database();
    mongo = await mongoDatabase();
  });
  afterAll(async () => {
    await mongo?.close();
  });
  beforeEach(async () => {
    await pg.reset();
    await mongo.reset();
  });

  const pair = (extra: Partial<Config> = {}) => {
    const config: Config = {
      catalogue, timeZone: 'America/New_York', now: () => clock, visitors: true,
      clientIp: (h) => h.get('x-ip') ?? '', country: (h) => h.get('x-country'), deviceModels: true,
      allowApps: ['ShopApp'], ...extra,
    };
    return [
      createTeleMoe({ ...config, query: pg.query }),
      createTeleMoe({ ...config, store: mongoStore(mongo.db) }),
    ] as const;
  };

  /** Requests made from a seed, so both databases are sent exactly the same ones. */
  function traffic(count: number) {
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647) % n);
    const pick = <T>(list: T[]) => list[rnd(list.length)]!;
    return Array.from({ length: count }, () => {
      const events = Array.from({ length: 1 + rnd(5) }, () => {
        const location = pick(['/', '/news', '/about']);
        const name = pick(['view', 'view', 'view', 'engagement', 'play', 'language_switch']);
        const ago_ms = rnd(5) * 1000;
        if (name === 'engagement') return { name, location, ago_ms, ms: 1 + rnd(90_000) };
        if (name === 'play') {
          const props = { video: pick(['1', '2', '3']), muted: rnd(2) === 0, level: pick([1, 2, 3_000_000_000]) };
          return { name, location, ago_ms, props, ...(rnd(2) ? { ms: 1 + rnd(9000) } : {}) };
        }
        if (name === 'language_switch') return { name, location, ago_ms, props: { to: pick(['ja', 'en']) } };
        return { name, location, ago_ms };
      });
      const context = {
        ...(rnd(3) ? {} : { referrer: pick(['search.test', 'social.test']) }),
        ...(rnd(4) ? {} : { campaign: { source: pick(['mail', 'ads']) } }),
        ...(rnd(3) ? { locale: pick(['ja-JP', 'en-US']) } : {}),
        ...(rnd(5) ? { width: pick([360, 390, 412, 1920]) } : {}),
        ...(rnd(3) ? {} : { model: pick(['Pixel 8', 'SM-A546E']) }),
      };
      const headers: Record<string, string> = {
        'x-ip': pick(['203.0.113.1', '203.0.113.2', '203.0.113.3']),
        'user-agent': pick([UA.phone, UA.desktop, 'ShopApp/1.4 (Android)', 'ShopApp/1.5 (iOS)']),
        ...(rnd(3) ? { 'x-country': pick(['JP', 'PH']) } : {}),
      };
      return { wait: rnd(45) * 60_000, events, session: `session-${rnd(40)}`, context, headers };
    });
  }

  const sorted = (rows: object[]) => rows.map((r) => JSON.stringify(r, Object.keys(r).sort())).sort();
  const props = (p: unknown) => (p ? JSON.stringify(p, Object.keys(p as object).sort()) : null);
  const rawRows = async () => {
    const tidy = (rows: Record<string, any>[]) =>
      sorted(rows.map(({ id, _id, occurred_at, ...r }) => ({ ...r, at: occurred_at.toISOString(), props: props(r.props) })));
    return [tidy(await pg.all('telemoe_events')), tidy(await mongo.all('telemoe_events'))];
  };
  const dailyRows = async () => {
    const tidy = (rows: Record<string, any>[]) =>
      sorted(rows.map((r) => ({
        app: r.app, day: typeof r.day === 'string' ? r.day : r.day.toISOString().slice(0, 10),
        metric: r.metric, dimension: r.dimension, value: Number(r.value),
      })));
    return [tidy(await pg.all('telemoe_daily')), tidy(await mongo.all('telemoe_daily'))];
  };
  async function same(telemoes: ReturnType<typeof pair>, from: string, to: string, environment?: string) {
    const [a, b] = await Promise.all(telemoes.map((t) => t.summary({ from, to, environment })));
    expect(b).toEqual(a);
    return a!;
  }

  it('gives the same rows and numbers through collection, roll-up and retention', async () => {
    const telemoes = pair({ rawDays: 3, dailyYears: 1 });
    clock = new Date('2026-03-06T20:00:00Z'); // two days before New York's clocks go forward
    // each database makes its own salts, so give both the same ones to compare visitor codes
    for (let d = 6; d <= 31; d++) {
      const salt = { app: 'demo', day: `2026-03-${String(d).padStart(2, '0')}`, salt: `salt-${d}` };
      await pg.query('insert into telemoe_salts (app, day, salt) values ($1, $2, $3)', [salt.app, salt.day, salt.salt]);
      await mongo.db.collection('telemoe_salts').insertOne(salt);
    }
    for (const t of traffic(220)) {
      clock = new Date(clock.getTime() + t.wait);
      const outcomes = [];
      for (const telemoe of telemoes) {
        const request = beacon(t.events, { session: t.session, context: t.context, headers: t.headers });
        // an installed app sends no Origin
        if (t.headers['user-agent']!.startsWith('ShopApp/')) request.headers.delete('origin');
        outcomes.push((await telemoe.handle(request)).headers.get('x-telemoe'));
      }
      expect(outcomes[1]).toBe(outcomes[0]);
    }
    const last = clock.toISOString().slice(0, 10);

    const [a, b] = await rawRows();
    expect(b).toEqual(a);
    const before = await same(telemoes, '2026-03-01', last);
    expect(before.totals.views).toBeGreaterThan(100);
    expect(before.events.map((e) => e.name).sort()).toEqual(['language_switch', 'play']);
    for (const list of [before.top.platform, before.top.screen, before.top.model, before.top.version]) expect(list.length).toBeGreaterThan(1);

    for (const telemoe of telemoes) await telemoe.maintain();
    for (const read of [rawRows, dailyRows]) {
      const [pgRows, mongoRows] = await read();
      expect(mongoRows).toEqual(pgRows);
    }
    await same(telemoes, '2026-03-01', last);

    // two weeks on: the raw events are past retention, and so are the counts of properties that are not kept
    clock = new Date(clock.getTime() + 14 * 86_400_000);
    for (const telemoe of telemoes) await telemoe.maintain();
    expect((await mongo.all('telemoe_events'))).toEqual([]);
    const [pgDaily, mongoDaily] = await dailyRows();
    expect(mongoDaily).toEqual(pgDaily);
    const later = await same(telemoes, '2026-03-01', last);
    expect(later.totals.views).toBe(before.totals.views);
    expect(Object.keys(later.events.find((e) => e.name === 'play')!.props).sort()).toEqual(['level', 'muted']);

    clock = new Date(clock.getTime() + 500 * 86_400_000);
    for (const telemoe of telemoes) await telemoe.maintain();
    const [pgOld, mongoOld] = await dailyRows();
    expect(mongoOld).toEqual(pgOld);
  });

  it('keeps another environment out of the daily totals', async () => {
    clock = new Date('2026-12-20T15:00:00Z');
    const preview = pair({ environment: 'preview' });
    for (const telemoe of preview) await telemoe.handle(beacon([{ name: 'view', location: '/' }], { headers: { 'x-ip': 'a' } }));
    clock = new Date('2026-12-22T15:00:00Z');
    const live = pair();
    for (const telemoe of live) await telemoe.maintain();
    expect((await mongo.all('telemoe_daily')).filter((r) => r.metric === 'views')).toEqual([]);
    expect((await same(live, '2026-12-20', '2026-12-22', 'preview')).totals.views).toBe(1);
  });

  it('counts the pages over the daily limit together, the same way', async () => {
    const telemoes = pair({ clientIp: undefined, visitors: false });
    clock = new Date('2026-12-20T15:00:00Z');
    const word = (i: number) => String.fromCharCode(97 + Math.floor(i / 676), 97 + (Math.floor(i / 26) % 26), 97 + (i % 26));
    for (const telemoe of telemoes)
      for (let start = 0; start < 1050; start += 25)
        await telemoe.handle(
          beacon(Array.from({ length: 25 }, (_, i) => ({ name: 'view', location: `/p/${word(start + i)}` }))),
        );
    clock = new Date('2026-12-22T15:00:00Z');
    for (const telemoe of telemoes) await telemoe.maintain();
    const [a, b] = await dailyRows();
    expect(b).toEqual(a);
    expect((await mongo.all('telemoe_daily')).find((r) => r.dimension === '(other)')).toMatchObject({ value: 50 });
  });

  it('agrees on what is overdue at the edges of a day, in zones far from UTC', async () => {
    const [a, b] = [postgresStore(pg.query), mongoStore(mongo.db)];
    const row = {
      app: 'demo', environment: 'production', name: 'view', session: null, visitor: null, location: '/', referrer: null,
      campaign: null, device: null, browser: null, os: null, language: null, country: null, duration_ms: null, props: null,
    };
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kathmandu'])
      for (let hours = -40; hours <= 64; hours += 4) {
        await pg.reset();
        await mongo.db.collection('telemoe_events').deleteMany({});
        const occurred_at = new Date(Date.UTC(2026, 2, 10) + hours * 3_600_000).toISOString();
        await a.insertEvents([{ ...row, occurred_at }]);
        await b.insertEvents([{ ...row, occurred_at }]);
        for (const rolled of [null, '2026-03-08', '2026-03-09'])
          expect([zone, hours, rolled, await b.overdue('demo', '2026-03-11', zone, rolled)]).toEqual([
            zone, hours, rolled, await a.overdue('demo', '2026-03-11', zone, rolled),
          ]);
      }
  });

  it('repairs a roll-up that stopped halfway', async () => {
    const [, telemoe] = pair();
    clock = new Date('2026-12-20T15:00:00Z');
    await telemoe.handle(beacon([{ name: 'view', location: '/' }], { headers: { 'x-ip': 'a' } }));
    clock = new Date('2026-12-22T15:00:00Z');
    await telemoe.maintain();
    const whole = await mongo.all('telemoe_daily');
    await mongo.db.collection('telemoe_daily').deleteMany({ metric: { $in: ['_rolled', 'visits', 'location'] } });
    await telemoe.maintain();
    expect(sorted(await mongo.all('telemoe_daily'))).toEqual(sorted(whole));
  });

  it('copes with many instances at once', async () => {
    clock = new Date('2026-12-20T15:00:00Z');
    const instances = Array.from({ length: 12 }, () => pair()[1]);
    const outcomes = await Promise.all(
      instances.map(async (telemoe, i) => {
        const request = beacon([{ name: 'view', location: '/' }], { session: `session-${i}`, headers: { 'x-ip': 'a' } });
        return (await telemoe.handle(request)).headers.get('x-telemoe');
      }),
    );
    expect(new Set(outcomes)).toEqual(new Set(['ok:1']));
    expect(await mongo.all('telemoe_salts')).toHaveLength(1);
    clock = new Date('2026-12-22T15:00:00Z');
    await Promise.all(instances.map((telemoe) => telemoe.maintain()));
    expect((await mongo.all('telemoe_daily')).filter((r) => r.metric === 'views')).toMatchObject([{ value: 12 }]);
  });

  it('makes its indexes itself, and takes a database that is not connected yet', async () => {
    clock = new Date('2026-12-22T15:00:00Z');
    const telemoe = createTeleMoe({ catalogue, store: mongoStore(async () => mongo.db), timeZone: 'UTC', now: () => clock });
    await telemoe.handle(beacon([{ name: 'view', location: '/' }]));
    const names = async (name: string) => (await mongo.db.collection(name).indexes()).map((i) => Object.keys(i.key).join());
    expect(await names('telemoe_daily')).toContain('app,day,metric,dimension');
    expect(await names('telemoe_events')).toContain('app,environment,occurred_at');
  });

  describe('setup commands', () => {
    let server: Server | undefined;
    let root: string;
    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), 'telemoe-mongo-'));
      writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', dependencies: { express: '5', mongoose: '9' } }));
      writeFileSync(join(root, 'telemoe.catalogue.json'), JSON.stringify(catalogue));
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    afterEach(() => {
      server?.close();
      server = undefined;
    });
    const serve = async (store: Store = mongoStore(mongo.db)) => {
      const telemoe = createTeleMoe({ catalogue, store, timeZone: 'UTC' });
      server = createServer((req, res) => void telemoe.node(req, res));
      await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
      return `http://127.0.0.1:${(server.address() as { port: number }).port}/api/t`;
    };
    const of = (findings: Finding[], level: Finding['level']) =>
      findings.filter((f) => f.level === level).map((f) => f.text).join('\n');

    it('connects with the app’s own driver, to the database the address names', async () => {
      const db = (await connect(process.cwd(), `${mongoAddress}/${mongo.db.databaseName}`))!;
      try {
        await db.mongo!.collection('seen').insertOne({ here: true });
        expect(await mongo.all('seen')).toEqual([{ here: true }]);
        expect(db.query).toBeUndefined();
      } finally {
        await db.close();
      }
    });

    it('proves a working app and removes its test event', async () => {
      const findings = await check({ root, url: await serve(), mongo: mongo.db });
      expect(of(findings, 'ok')).toMatch(/stored, read back and removed/);
      expect(of(findings, 'fail')).toBe('');
      expect(await mongo.all('telemoe_events')).toEqual([]);
    });

    it('notices an app that writes to another database', async () => {
      const other = await mongoDatabase();
      try {
        const findings = await check({ root, url: await serve(mongoStore(other.db)), mongo: mongo.db });
        expect(of(findings, 'fail')).toMatch(/different database than MONGODB_URI/);
      } finally {
        await other.close();
      }
    });

    it('notices that maintenance is not running', async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      const url = await serve({ ...mongoStore(mongo.db), maintain: () => Promise.reject(new Error('no')) });
      await mongo.db.collection('telemoe_events').insertOne({
        app: 'demo', environment: 'production', name: 'view', occurred_at: new Date(Date.now() - 5 * 86_400_000),
      });
      expect(of(await check({ root, url, mongo: mongo.db }), 'fail')).toMatch(/maintenance is not running/);
      quiet.mockRestore();
    });
  });
});

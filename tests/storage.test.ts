import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeleMoe, type Config } from '../src/server/index.js';
import { beacon, database, UA } from './db.js';

const catalogue = {
  app: 'demo',
  events: {
    video_play: { props: { video: { type: 'id', pattern: '^[0-9]+$' }, muted: { type: 'bool' } } },
    section_time: { duration: true, props: { section: { type: 'enum', values: ['news', 'home'] } } },
  },
};
let db: Awaited<ReturnType<typeof database>>;
let clock: Date;
const make = (extra: Partial<Config> = {}) =>
  createTeleMoe({
    catalogue, query: db.query, timeZone: 'Asia/Tokyo', now: () => clock,
    visitors: true, clientIp: (h) => h.get('x-ip') ?? '', ...extra,
  });
const range = { from: '2026-12-19', to: '2026-12-22' };
const at = (iso: string) => (clock = new Date(iso));

/** Two visits on the 20th (Tokyo): one of two views with time and events, one bounce from another device. */
async function visitOn(telemoe: ReturnType<typeof make>, day: string) {
  at(`${day}T03:00:00Z`);
  await telemoe.handle(
    beacon(
      [
        { name: 'view', location: '/' },
        { name: 'view', location: '/news' },
        { name: 'engagement', location: '/news', ms: 8000 },
        { name: 'video_play', props: { video: '7', muted: true } },
        { name: 'section_time', ms: 2000, props: { section: 'news' } },
      ],
      { session: 'visit-a1', context: { referrer: 'search.test' }, headers: { 'x-ip': '1' } },
    ),
  );
  await telemoe.handle(
    beacon([{ name: 'view', location: '/' }], {
      session: 'visit-b2', headers: { 'x-ip': '2', 'user-agent': UA.desktop },
    }),
  );
}

beforeAll(async () => {
  db = await database();
});
beforeEach(() => db.reset());

describe('summary', () => {
  it('counts by the written definitions', async () => {
    const telemoe = make();
    await visitOn(telemoe, '2026-12-20');
    at('2026-12-20T03:01:00Z');
    const s = await telemoe.summary(range);
    expect(s.totals).toEqual({ views: 3, visits: 2, visitors: 2, bounces: 1, avgVisitMs: 8000 });
    expect(s.days).toContainEqual({ day: '2026-12-20', views: 3, visits: 2, visitors: 2 });
    expect(s.days).toHaveLength(4);
    expect(s.top.location).toEqual([{ value: '/', count: 2 }, { value: '/news', count: 1 }]);
    expect(s.top.referrer).toEqual([{ value: 'search.test', count: 1 }]);
    expect(s.top.hour).toEqual([{ value: '0:12', count: 3 }]); // Sunday noon in Tokyo
    expect(s.events).toEqual([
      { name: 'section_time', count: 1, ms: 2000, props: { section: [{ value: 'news', count: 1, ms: 2000 }] } },
      { name: 'video_play', count: 1, ms: 0, props: { video: [{ value: '7', count: 1 }], muted: [{ value: 'true', count: 1 }] } },
    ]);
    expect(s.activeNow).toBe(2);
    expect(s.backupAt).toBeNull();
    expect(s.maintenanceOverdue).toBe(false);
    expect(s.retention).toEqual({ rawDays: 90, dailyYears: 5 });
  });

  it('gives the same numbers after roll-up and after pruning', async () => {
    const telemoe = make();
    await visitOn(telemoe, '2026-12-19');
    await visitOn(telemoe, '2026-12-20');
    at('2026-12-22T03:00:00Z');
    const numbers = async () => {
      const { activeNow, maintainedThrough, maintenanceOverdue, ...rest } = await telemoe.summary(range);
      return rest;
    };
    const before = await numbers();
    expect(before.totals.views).toBe(6);
    expect((await telemoe.summary(range)).maintenanceOverdue).toBe(true);
    await telemoe.maintain();
    await telemoe.maintain();
    expect(await telemoe.summary(range)).toMatchObject({ maintainedThrough: '2026-12-21', maintenanceOverdue: false });
    expect(await numbers()).toEqual(before);

    at('2027-05-01T03:00:00Z'); // past the 90 days of raw events
    await telemoe.maintain();
    expect(await db.all('telemoe_events')).toEqual([]);
    const after = await numbers();
    expect(after.totals).toEqual(before.totals);
    expect(after.days).toEqual(before.days);
    expect(after.top).toEqual(before.top);
    // id values are kept only as long as raw events; enum and bool values stay
    expect(after.events[1]!.props).toEqual({ muted: [{ value: 'true', count: 2 }] });
    expect(after.events[0]!.props).toEqual(before.events[0]!.props);
  });

  it('counts an event that arrives just after midnight for the day it happened', async () => {
    const telemoe = make();
    at('2026-12-20T15:05:00Z'); // 00:05 on the 21st in Tokyo
    await telemoe.maintain();
    await telemoe.handle(beacon([{ name: 'view', location: '/', ago_ms: 9 * 60_000 }]));
    at('2026-12-21T03:00:00Z');
    await telemoe.maintain();
    expect((await telemoe.summary(range)).days[1]).toMatchObject({ day: '2026-12-20', views: 1 });
  });

  it('keeps preview traffic out of production numbers', async () => {
    await visitOn(make({ environment: 'preview' }), '2026-12-20');
    expect((await make().summary(range)).totals.views).toBe(0);
    expect((await make().summary({ ...range, environment: 'preview' })).totals.views).toBe(3);
  });
});

describe('the tables', () => {
  it('index visitor codes, which every counted page load looks up', async () => {
    const rows = await db.query("select indexname from pg_indexes where tablename = 'telemoe_events'", []);
    expect(rows.map((r) => r.indexname)).toContain('telemoe_events_visitor');
  });
});

describe('the answer', () => {
  it('names the time zone its days and hours are in', async () => {
    at('2026-12-22T03:00:00Z');
    expect((await make().summary(range)).timeZone).toBe('Asia/Tokyo');
  });
});

describe('maintenance', () => {
  it('runs by itself on the first request of a day', async () => {
    const telemoe = make();
    await visitOn(telemoe, '2026-12-19');
    // no day is finished yet, so there are no totals: only the note of which properties are kept
    expect((await db.all('telemoe_daily')).filter((r) => r.metric !== '_kept')).toEqual([]);
    await visitOn(telemoe, '2026-12-20');
    expect((await db.all('telemoe_daily')).some((r) => r.metric === '_rolled')).toBe(true);
  });

  it('keeps at most 1,000 different pages, and values of a property, for a day', async () => {
    await db.db.exec(`
      insert into telemoe_events (app, environment, occurred_at, name, session, location)
      select 'demo', 'production', '2026-12-19T03:00:00Z', 'view', 'visit-' || i, '/page-' || i
      from generate_series(1, 1002) as i;
      insert into telemoe_events (app, environment, occurred_at, name, session, props)
      select 'demo', 'production', '2026-12-19T03:00:00Z', 'video_play', 'visit-' || i,
        jsonb_build_object('video', i::text, 'muted', true)
      from generate_series(1, 1002) as i;`);
    at('2026-12-22T03:00:00Z');
    await make().maintain();
    const daily = await db.all('telemoe_daily');
    for (const [metric, start, other] of [
      ['location', '/', '(other)'],
      ['prop', 'video_play.video=', 'video_play.video=(other)'],
    ] as const) {
      const rows = daily.filter((r) => r.metric === metric && r.dimension.startsWith(metric === 'location' ? '' : start));
      expect(rows).toHaveLength(1001);
      expect(Number(rows.find((r) => r.dimension === other)!.value)).toBe(2);
      expect(rows.reduce((sum, r) => sum + Number(r.value), 0)).toBe(1002);
    }
    expect(daily.find((r) => r.dimension === 'video_play.muted=true')!.value).toEqual(expect.anything());
    expect(Number(daily.find((r) => r.metric === 'views')!.value)).toBe(1002);
  });

  it('deletes daily totals only after the years they are kept', async () => {
    const telemoe = make({ dailyYears: 1 });
    await visitOn(telemoe, '2026-12-20');
    at('2026-12-22T03:00:00Z');
    await telemoe.maintain();
    at('2027-12-19T03:00:00Z');
    await telemoe.maintain();
    const has = async () => (await db.all('telemoe_daily')).some((r) => r.metric === 'views');
    expect(await has()).toBe(true);
    at('2027-12-23T03:00:00Z');
    await telemoe.maintain();
    expect(await has()).toBe(false);
  });
});

describe('a long range', () => {
  it('is added up by the database: a row for each thing counted, not for each day of it', async () => {
    await db.db.exec(`
      insert into telemoe_daily (app, day, metric, dimension, value)
      select 'demo', date '2026-01-01' + d, m, x, 2 from generate_series(0, 299) d,
        (values ('views', ''), ('visits', ''), ('location', '/'), ('location', '/news'), ('country', 'JP'),
                ('device', 'mobile'), ('browser', 'Safari'), ('os', 'iOS'), ('language', 'ja'), ('_rolled', '')) t(m, x)`);
    let rows = 0;
    const counted: Config['query'] = async (sql, params) => {
      const result = await db.query(sql, params);
      rows += result.length;
      return result;
    };
    at('2026-10-28T03:00:00Z');
    const s = await make({ query: counted }).summary({ from: '2026-01-01', to: '2026-10-27' });
    expect(s.totals).toMatchObject({ views: 600, visits: 600 });
    expect(s.top.location).toEqual([{ value: '/', count: 600 }, { value: '/news', count: 600 }]);
    expect(s.days[0]).toMatchObject({ day: '2026-01-01', views: 2, visits: 2 });
    expect(rows).toBeLessThan(650); // two numbers for each of 300 days, and a few totals
  });
});

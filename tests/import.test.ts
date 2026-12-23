// Moving a site's old statistics into TeleMoe: same numbers, no old codes, nothing written without being asked.
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { importHistory, type ImportMap } from '../src/cli/import.js';
import type { Catalogue } from '../src/protocol/catalogue.js';
import { createTeleMoe } from '../src/server/index.js';
import { beacon, database } from './db.js';

let db: Awaited<ReturnType<typeof database>>;
beforeAll(async () => {
  db = await database();
  await db.db.exec(`
    create table analytics_events (
      id bigint generated always as identity primary key, occurred_at timestamptz not null, event_type text not null,
      visit_id text not null, visitor_hash text not null, section text, duration_ms int, content_type text,
      content_id bigint, target text, device_type text not null default 'unknown', browser text, language text,
      country text, referrer_host text, environment text not null default 'production');
    create table analytics_daily (
      day date not null, metric text not null, dimension text not null default '', value bigint not null,
      primary key (day, metric, dimension));`);
});

const catalogue: Catalogue = {
  app: 'site',
  events: {
    section_time: { duration: true, props: { section: { type: 'enum', values: ['home', 'news'] } } },
    video_play: { props: { video: { type: 'id', pattern: '^[0-9]{1,10}$' } } },
    language_switch: { props: { to: { type: 'enum', values: ['en', 'ja'] } } },
    loader_timing: { duration: true },
  },
};
const map: ImportMap = {
  timeZone: 'Asia/Tokyo',
  location: '/',
  events: {
    section_dwell: {
      name: 'section_time', prop: 'section', from: ['section'], count: 'reach', ms: 'dwell_ms', engagement: true,
    },
    video_play: { prop: 'video', from: ['content_id'], count: 'video_play' },
    language_switch: { prop: 'to', from: ['language'], count: 'lang_switch' },
    loader_timing: { count: 'loader_n', ms: 'loader_ms' },
  },
};

const now = () => new Date('2026-03-10T03:00:00Z'); // 12:00 on 10 March in Tokyo
const run = (extra: Partial<Parameters<typeof importHistory>[0]> = {}) =>
  importHistory({ query: db.query, catalogue, map, now, ...extra });

async function oldDay(day: string, metrics: [string, string, number][]) {
  for (const [metric, dimension, value] of [...metrics, ['_rolled', '', 1] as const])
    await db.query('insert into analytics_daily values ($1, $2, $3, $4)', [day, metric, dimension, value]);
}
async function oldEvent(at: string, type: string, visit: string, extra: Record<string, unknown> = {}) {
  const row = {
    occurred_at: at, event_type: type, visit_id: visit, visitor_hash: `hash-of-${visit}`, device_type: 'mobile',
    browser: 'LINE', language: 'ja', country: 'JP', ...extra,
  };
  const keys = Object.keys(row);
  await db.query(
    `insert into analytics_events (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
}

// 1 March is only in the old daily totals (its raw rows are long gone), 5 March is not rolled up yet,
// and 10 March is today.
async function seed() {
  await oldDay('2026-03-01', [
    ['page_views', '', 3], ['visits', '', 3], ['uniques', '', 2], ['visit_ms', '', 9000], ['visits_timed', '', 2],
    ['device', 'mobile', 2], ['device', 'unknown', 1], ['browser', 'LINE', 3], ['country', 'JP', 2], ['country', '??', 1],
    ['language', 'ja', 3], ['source', '', 2], ['source', 'x.com', 1], ['hour', '9', 3],
    ['dwell_ms', 'home', 6000], ['dwell_ms', 'news', 3000], ['reach', 'home', 2], ['reach', 'news', 1],
    ['video_play', '12', 4], ['lang_switch', 'en', 1], ['loader_n', '', 2], ['loader_ms', '', 1500],
    ['gallery_open', '7', 5],
  ]);
  await oldEvent('2026-03-05T01:00:00Z', 'page_view', 'visit-a', { referrer_host: 'x.com' });
  await oldEvent('2026-03-05T01:00:01Z', 'section_dwell', 'visit-a', { section: 'home', duration_ms: 1000 });
  await oldEvent('2026-03-05T01:00:02Z', 'section_dwell', 'visit-a', { section: 'home', duration_ms: 2000 });
  await oldEvent('2026-03-05T01:00:03Z', 'video_play', 'visit-a', { content_id: 12 });
  await oldEvent('2026-03-05T02:00:00Z', 'page_view', 'visit-b');
  await oldEvent('2026-03-05T02:00:01Z', 'gallery_open', 'visit-b', { content_id: 7 });
  await oldEvent('2026-03-05T02:00:02Z', 'page_view', 'preview-visit', { environment: 'preview' });
  await oldEvent('2026-03-10T01:00:00Z', 'page_view', 'today-visit');
}

beforeEach(async () => {
  await db.reset();
  await db.db.exec('truncate analytics_events, analytics_daily');
  await seed();
});

const telemoe = (extra: object = {}) =>
  createTeleMoe({ catalogue, query: db.query, timeZone: 'Asia/Tokyo', now, visitors: true, clientIp: () => '1.2.3.4', ...extra });

describe('a dry run', () => {
  test('writes nothing and puts old and new totals side by side for each day', async () => {
    const report = await run();
    expect(await db.all('telemoe_events')).toEqual([]);
    expect(await db.all('telemoe_daily')).toEqual([]);
    expect(report.applied).toBe(false);
    expect(report.before).toBe('2026-03-10');
    expect(report.days).toEqual([
      { day: '2026-03-01', old: { views: 3, visits: 3, visitors: 2 }, new: { views: 3, visits: 3, visitors: 2 } },
      { day: '2026-03-05', old: { views: 2, visits: 2, visitors: 2 }, new: { views: 2, visits: 2, visitors: 2 } },
    ]);
  });

  test('says what would be left behind and what would not last', async () => {
    const report = await run();
    expect(report.left).toEqual({ gallery_open: 1 });
    expect(report.warnings.join('\n')).toContain('video_play.video');
  });
});

describe('applying', () => {
  test('maintenance before the first import does not hide the old days', async () => {
    await createTeleMoe({ catalogue, query: db.query, timeZone: 'Asia/Tokyo', now }).maintain();
    const report = await run({ apply: true });
    expect(report.days.map((d) => d.day)).toEqual(['2026-03-01', '2026-03-05']);
  });

  test('every number of a rolled-up day reads back through TeleMoe', async () => {
    await run({ apply: true });
    const s = await telemoe().summary({ from: '2026-03-01', to: '2026-03-01' });
    expect(s.totals).toEqual({ views: 3, visits: 3, visitors: 2, bounces: 3, avgVisitMs: 4500 });
    expect(s.top.device).toEqual([{ value: 'mobile', count: 2 }]);
    expect(s.top.browser).toEqual([{ value: 'LINE app', count: 3 }]);
    expect(s.top.country).toEqual([{ value: 'JP', count: 2 }]);
    expect(s.top.referrer).toEqual([{ value: 'x.com', count: 1 }]);
    expect(s.top.hour).toEqual([{ value: '0:9', count: 3 }]); // 1 March 2026 is a Sunday
    const events = Object.fromEntries(s.events.map((e) => [e.name, e]));
    expect(events.section_time).toMatchObject({ count: 3, ms: 9000 });
    expect(events.section_time!.props.section).toEqual([
      { value: 'home', count: 2, ms: 6000 },
      { value: 'news', count: 1, ms: 3000 },
    ]);
    expect(events.video_play).toMatchObject({ count: 4, props: { video: [{ value: '12', count: 4 }] } });
    expect(events.language_switch!.props.to).toEqual([{ value: 'en', count: 1 }]);
    expect(events.loader_timing).toMatchObject({ count: 2, ms: 1500 });
  });

  test('numbers TeleMoe has no place for are kept under legacy:', async () => {
    await run({ apply: true });
    const rows = await db.all('telemoe_daily');
    const legacy = rows
      .filter((r) => r.metric.startsWith('legacy:') && r.metric !== 'legacy:imported')
      .map((r) => `${new Date(r.day).getDate()} ${r.metric} ${r.dimension} ${r.value}`)
      .sort();
    expect(legacy).toEqual([
      '1 legacy:gallery_open 7 5',
    ]);
  });

  test('a day the old system had not rolled up yet is rolled up from its raw rows', async () => {
    await run({ apply: true });
    const s = await telemoe().summary({ from: '2026-03-05', to: '2026-03-05' });
    expect(s.totals).toEqual({ views: 2, visits: 2, visitors: 2, bounces: 2, avgVisitMs: 3000 });
    expect(s.maintainedThrough).toBe('2026-03-05');
    expect(s.events.find((e) => e.name === 'section_time')).toMatchObject({
      count: 1, ms: 3000, props: { section: [{ value: 'home', count: 1, ms: 3000 }] },
    });
    expect(s.events.find((e) => e.name === 'video_play')!.count).toBe(1);
  });

  test('old visit and visitor codes are not copied', async () => {
    await run({ apply: true });
    const rows = await db.all('telemoe_events');
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/visit-a|visit-b|hash-of/);
    expect(rows.every((r) => r.environment === 'production' && r.session.startsWith('old:'))).toBe(true);
  });

  test('running it again replaces the copy instead of adding to it', async () => {
    await run({ apply: true });
    const first = [(await db.all('telemoe_events')).length, (await db.all('telemoe_daily')).length];
    await run({ apply: true });
    expect([(await db.all('telemoe_events')).length, (await db.all('telemoe_daily')).length]).toEqual(first);
  });

  const totals = () =>
    db.query('select day::text as day, metric, dimension, value from telemoe_daily order by 1, 2, 3', []);
  const on = async (day: string) => (await totals()).filter((r) => r.day === day);

  test('running again keeps days the old tables no longer have', async () => {
    await run({ apply: true });
    const first = await totals();
    await db.db.exec('delete from analytics_daily; delete from analytics_events');
    await run({ apply: true });
    await run({ apply: true, replace: true });
    expect(await totals()).toEqual(first);
  });

  test('a day already imported is left alone unless replacing is asked for', async () => {
    await run({ apply: true });
    const first = await totals();
    await oldEvent('2026-03-05T03:00:00Z', 'page_view', 'visit-c');
    const report = await run({ apply: true });
    expect(report.skipped).toEqual(['2026-03-01', '2026-03-05']);
    expect(report.events).toBe(0);
    expect(await totals()).toEqual(first);
  });

  test('replacing rewrites the days the old tables still have and no others', async () => {
    await run({ apply: true });
    const march1 = await on('2026-03-01');
    await db.db.exec(`delete from analytics_daily where day = '2026-03-01'`);
    await oldEvent('2026-03-05T03:00:00Z', 'page_view', 'visit-c');
    expect((await run({ apply: true, replace: true })).skipped).toEqual([]);
    expect(await on('2026-03-01')).toEqual(march1);
    expect((await on('2026-03-05')).find((r) => r.metric === 'views')!.value).toBe(3);
    expect((await db.all('telemoe_events')).filter((r) => r.name === 'view')).toHaveLength(3);
  });

  test('a day is copied whole or not at all, and running again finishes the job', async () => {
    await db.db.exec(`alter table telemoe_events add constraint stop_at_5 check (occurred_at < '2026-03-05T00:00:00Z')`);
    try {
      await expect(run({ apply: true })).rejects.toThrow(/stop_at_5/);
      expect((await on('2026-03-01')).length).toBeGreaterThan(0);
      expect(await on('2026-03-05')).toEqual([]);
    } finally {
      await db.db.exec('alter table telemoe_events drop constraint stop_at_5');
    }
    expect((await run({ apply: true })).skipped).toEqual(['2026-03-01']);
    const s = await telemoe().summary({ from: '2026-03-05', to: '2026-03-05' });
    expect(s.totals).toEqual({ views: 2, visits: 2, visitors: 2, bounces: 2, avgVisitMs: 3000 });
  });

  test('days TeleMoe has counted itself are left alone', async () => {
    const own = telemoe({ now: () => new Date('2026-03-05T05:00:00Z') });
    const response = await own.handle(beacon([{ name: 'view', location: '/', ago_ms: 0 }], { session: 'own-session' }));
    expect(response.headers.get('x-telemoe')).toBe('ok:1');
    const report = await run({ apply: true });
    expect(report.before).toBe('2026-03-05');
    expect(report.days.map((d) => d.day)).toEqual(['2026-03-01']);
    const s = await telemoe().summary({ from: '2026-03-01', to: '2026-03-10' });
    expect(s.totals.views).toBe(4); // three old ones and TeleMoe's own
  });

  test('a request turned away is not a day TeleMoe counted', async () => {
    const own = telemoe({ now: () => new Date('2026-03-05T05:00:00Z') });
    const robot = beacon([], { headers: { 'user-agent': 'Googlebot/2.1' } });
    expect((await own.handle(robot)).headers.get('x-telemoe')).toBe('dropped:bot');
    const report = await run();
    expect(report.before).toBe('2026-03-10');
  });

  test('the cut-off can be given', async () => {
    const report = await run({ before: '2026-03-02' });
    expect(report.days.map((d) => d.day)).toEqual(['2026-03-01']);
  });
});

test('a table name that is not a plain name is refused', async () => {
  await expect(run({ map: { ...map, tables: { events: 'analytics_events; drop table x' } } })).rejects.toThrow(/table/);
});

// The later Moeko Works tracker (aqua-iro-archive) has another table shape: `event`, `device`, `path`, `os`, `props`.
describe('the later tracker', () => {
  const later: Catalogue = {
    app: 'site',
    events: {
      song_play: { props: { id: { type: 'id', pattern: '^[\\w-]{1,40}$', keep: true } } },
      sys_toggle: {
        props: {
          what: { type: 'enum', values: ['motion', 'lang'] },
          value: { type: 'id', pattern: '^(on|off|true|false)$', keep: true },
        },
      },
    },
  };
  const tables = { events: 'later_events', daily: 'later_daily' };
  const importLater = () =>
    run({ catalogue: later, map: { timeZone: 'Asia/Tokyo', tables, events: { song_play: {}, sys_toggle: {} } }, apply: true });
  const numbers = async (day: string) =>
    (
      await db.query(
        `select metric || ':' || dimension || '=' || value as line from telemoe_daily
         where day = $1 and metric not in ('_rolled', 'legacy:imported')`,
        [day],
      )
    ).map((r) => r.line as string);

  beforeAll(async () => {
    await db.db.exec(`
      create table later_events (
        id bigint generated always as identity primary key, occurred_at timestamptz not null, event text not null,
        path text, visit_id text not null, visitor_hash text not null, device text not null, browser text, os text,
        language text, country text, referrer_host text, duration_ms int, props jsonb,
        environment text not null default 'production');
      create table later_daily (
        day date not null, metric text not null, dimension text not null default '', value bigint not null,
        primary key (day, metric, dimension));`);
  });

  test('keeps every number of a day it had already totalled', async () => {
    const old: [string, string, number][] = [
      ['page_views', '', 3], ['visits', '', 2], ['visitors', '', 2], ['bounces', '', 1], ['dwell_ms', '', 9000],
      ['visits_timed', '', 2], ['device', 'mobile', 2], ['browser', 'LINE app', 2], ['os', 'iOS', 2],
      ['language', 'ja', 2], ['country', 'JP', 2], ['source', 'x.com', 1], ['path', '/', 2], ['path', '/clips', 1],
      ['dow_hour', '0:9', 3], ['event', 'song_play', 4], ['prop', 'song_play.id=abc', 4],
      ['prop', 'sys_toggle.value=true', 1],
    ];
    for (const [metric, dimension, value] of [...old, ['_rolled', '', 1] as const])
      await db.query('insert into later_daily values ($1, $2, $3, $4)', ['2026-03-01', metric, dimension, value]);
    const report = await importLater();
    expect(report.days).toEqual([
      { day: '2026-03-01', old: { views: 3, visits: 2, visitors: 2 }, new: { views: 3, visits: 2, visitors: 2 } },
    ]);
    expect(report.warnings.join(' ')).toContain('counted visitors');
    expect((await numbers('2026-03-01')).sort()).toEqual(
      [
        'views:=3', 'visits:=2', 'visitors:=2', 'bounces:=1', 'engaged_ms:=9000', 'visits_timed:=2',
        'device:mobile=2', 'browser:LINE app=2', 'os:iOS=2', 'language:ja=2', 'country:JP=2', 'referrer:x.com=1',
        'location:/=2', 'location:/clips=1', 'hour:0:9=3', 'event:song_play=4', 'prop:song_play.id=abc=4',
        'prop:sys_toggle.value=true=1',
      ].sort(),
    );
  });

  test('totals an unfinished day from its raw rows, with pages, time and event values', async () => {
    const add = (event: string, path: string, extra: { ms?: number; props?: object } = {}) =>
      db.query(
        `insert into later_events (occurred_at, event, path, visit_id, visitor_hash, device, browser, os, language,
           duration_ms, props) values ('2026-03-05T01:00:00Z', $1, $2, 'v', 'h', 'mobile', 'Safari', 'iOS', 'ja', $3, $4)`,
        [event, path, extra.ms ?? null, extra.props ? JSON.stringify(extra.props) : null],
      );
    await add('page_view', '/clips');
    await add('page_dwell', '/clips', { ms: 2000 });
    await add('song_play', '/clips', { props: { id: 'abc' } });
    await add('sys_toggle', '/clips', { props: { what: 'motion', value: true } });
    const report = await importLater();
    expect(report.left).toEqual({});
    expect(await numbers('2026-03-05')).toEqual(
      expect.arrayContaining([
        'views:=1', 'visits:=1', 'bounces:=1', 'engaged_ms:=2000', 'location:/clips=1', 'os:iOS=1',
        'event:song_play=1', 'prop:song_play.id=abc=1', 'event:sys_toggle=1', 'prop:sys_toggle.what=motion=1',
        'prop:sys_toggle.value=true=1',
      ]),
    );
  });
});

// The portfolio's tracker (moekoworks_official): `event_type` rows, other metric names, no `_rolled` markers.
describe('the portfolio tracker', () => {
  const site: Catalogue = {
    app: 'site',
    events: {
      link_click: {
        props: {
          id: { type: 'id', pattern: '^[0-9]{1,10}$', keep: true },
          kind: { type: 'enum', values: ['live', 'demo'] },
        },
      },
      copy_email: {},
    },
  };
  const tables = { events: 'folio_events', daily: 'folio_daily' };
  const importSite = () =>
    run({
      catalogue: site,
      map: {
        timeZone: 'Asia/Tokyo',
        tables,
        events: {
          link_click: { props: { id: 'content_id', kind: 'target' }, count: 'link_clicks' },
          copy_email: { fromRows: true },
        },
      },
      apply: true,
    });
  const numbers = async (day: string) =>
    (
      await db.query(
        `select metric || ':' || dimension || '=' || value as line from telemoe_daily
         where day = $1 and metric not in ('_rolled', 'legacy:imported')`,
        [day],
      )
    )
      .map((r) => r.line as string)
      .sort();

  beforeAll(async () => {
    await db.db.exec(`
      create table folio_events (
        id bigint generated always as identity primary key, occurred_at timestamptz not null, event_type text not null,
        path text, visit_id text not null, visitor_hash text not null, content_id bigint, target text,
        device_type text not null, browser text, os text, language text, country text, referrer_host text,
        utm_source text, utm_medium text, utm_campaign text, duration_ms int,
        environment text not null default 'production');
      create table folio_daily (
        day date not null, metric text not null, dimension text not null default '', value bigint not null,
        primary key (day, metric, dimension));`);
  });
  beforeEach(() => db.db.exec('truncate folio_events, folio_daily'));

  const event = (type: string, extra: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      occurred_at: '2026-03-01T01:00:00Z', event_type: type, path: '/', visit_id: 'v1', visitor_hash: 'h1',
      device_type: 'mobile', language: 'en-US', ...extra,
    };
    const keys = Object.keys(row);
    return db.query(
      `insert into folio_events (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  };
  const oldTotal = (metric: string, dimension: string, value: number) =>
    db.query('insert into folio_daily values ($1, $2, $3, $4)', ['2026-03-01', metric, dimension, value]);

  test('copies a totalled day once, under TeleMoe names, without a _rolled marker', async () => {
    const old: [string, string, number][] = [
      ['pageviews', '/', 2], ['pageviews', '/about', 1], ['visits', '', 2], ['uniques', '', 2], ['visit_ms', '', 4000],
      ['visit_ms_n', '', 2], ['devices', 'mobile', 2], ['devices', 'unknown', 1], ['browsers', 'LINE', 2],
      ['countries', 'PH', 2], ['languages', 'en-US', 1], ['languages', 'en-GB', 1], ['sources', 'x.com', 1],
      ['campaigns', 'news / social', 1], ['hours', '9', 3], ['link_clicks', '7:live', 4], ['page_ms', '/', 100],
    ];
    for (const [metric, dimension, value] of old) await oldTotal(metric, dimension, value);
    // the same day's rows are still there: they must not be counted a second time
    await event('page_view');
    await event('link_click', { content_id: 7, target: 'live' });
    const report = await importSite();
    expect(report.days).toEqual([
      { day: '2026-03-01', old: { views: 3, visits: 2, visitors: 2 }, new: { views: 3, visits: 2, visitors: 2 } },
    ]);
    expect(await numbers('2026-03-01')).toEqual(
      [
        'views:=3', 'location:/=2', 'location:/about=1', 'visits:=2', 'visitors:=2', 'engaged_ms:=4000',
        'visits_timed:=2', 'device:mobile=2', 'browser:LINE app=2', 'country:PH=2', 'language:en=2',
        'referrer:x.com=1', 'campaign:news|social=1', 'hour:0:9=3', 'event:link_click=4',
        'prop:link_click.id=7=4', 'prop:link_click.kind=live=4', 'legacy:page_ms:/=100',
      ].sort(),
    );
  });

  test('counts from the rows what the old totals never counted, only where asked', async () => {
    await oldTotal('visits', '', 1);
    await event('copy_email');
    await event('copy_email');
    await event('link_click', { content_id: 7, target: 'live' }); // has its own old metric: not counted again
    await importSite();
    expect(await numbers('2026-03-01')).toEqual(['event:copy_email=2', 'visits:=1']);
  });

  test('keeps campaign tags, the short language and both values on copied rows', async () => {
    await event('page_view', { utm_source: 'news', utm_campaign: 'spring' });
    await event('link_click', { content_id: 7, target: 'demo' });
    await importSite();
    const rows = await db.all('telemoe_events');
    expect(rows.find((r) => r.name === 'view')).toMatchObject({ campaign: 'news||spring', language: 'en' });
    expect(rows.find((r) => r.name === 'link_click')!.props).toEqual({ id: '7', kind: 'demo' });
    expect(await numbers('2026-03-01')).toEqual(expect.arrayContaining(['prop:link_click.kind=demo=1']));
  });
});

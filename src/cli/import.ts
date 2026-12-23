// `telemoe import`: copies what a site collected with its old Moeko Works tracker (an events table and a daily
// totals table) into TeleMoe's tables. It only reads the old tables, and without `apply` it writes nothing.
import { createHmac, randomBytes } from 'node:crypto';
import { AGGREGATE } from '../postgres/aggregate.js';
import { writeImportedDay, type EventRow, type Query } from '../postgres/store.js';
import { checkProps, keptProps, type Catalogue, type EventDef } from '../protocol/catalogue.js';

/** How one old event type, and its daily totals, become a TeleMoe event. */
export type OldEvent = {
  /** TeleMoe event name, when it differs from the old type */
  name?: string;
  /** the property the old value goes into */
  prop?: string;
  /** old event columns holding that value; the first one that is set wins */
  from?: string[];
  /** for an event with two values: property to old column, in the order the old daily metric joins them with ":" */
  props?: Record<string, string>;
  /** the old daily totals never counted this event: count it from the rows that are still there */
  fromRows?: boolean;
  /** old daily metric that counts this event, one row per value */
  count?: string;
  /** old daily metric with its total milliseconds */
  ms?: string;
  /** its time is time spent on the page */
  engagement?: boolean;
};
export type ImportMap = {
  /** the time zone the old daily totals were cut in */
  timeZone: string;
  /** location given to the old page views */
  location?: string;
  tables?: { events?: string; daily?: string };
  events: Record<string, OldEvent>;
};
export type Totals = { views: number; visits: number; visitors: number };
export type ImportReport = {
  applied: boolean;
  /** first day left to TeleMoe */
  before: string;
  days: { day: string; old: Totals; new: Totals }[];
  /** raw events copied, or that would be */
  events: number;
  /** days an earlier import already copied, left as they are */
  skipped: string[];
  /** old event types that are not copied, with how many */
  left: Record<string, number>;
  warnings: string[];
};
export type ImportOptions = {
  query: Query;
  catalogue: Catalogue;
  map: ImportMap;
  before?: string;
  apply?: boolean;
  /** copy again the days already imported, as far as the old tables still have them */
  replace?: boolean;
  rawDays?: number;
  now?: () => Date;
};

const TABLE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i;
const RENAMED: Record<string, string> = {
  page_views: 'views', visits: 'visits', uniques: 'visitors', visit_ms: 'engaged_ms', visits_timed: 'visits_timed',
  device: 'device', browser: 'browser', language: 'language', country: 'country', source: 'referrer',
  // the later tracker's own names
  visitors: 'visitors', bounces: 'bounces', os: 'os', path: 'location', dow_hour: 'hour', event: 'event', prop: 'prop',
  // the portfolio tracker's names
  visit_ms_n: 'visits_timed', devices: 'device', browsers: 'browser', languages: 'language', countries: 'country',
  sources: 'referrer', campaigns: 'campaign',
};
const UNKNOWN = ['', '?', '??', 'unknown'];
const BROWSERS: Record<string, string> = { LINE: 'LINE app', Instagram: 'Instagram app', Facebook: 'Facebook app' };
const DIMENSIONED = [
  'device', 'browser', 'language', 'country', 'referrer', 'campaign', 'os', 'location', 'hour', 'event', 'prop',
];

const text = (v: unknown, pattern: RegExp) => (typeof v === 'string' && pattern.test(v) ? v : null);

/** The value as the declared property, or null when the catalogue has no place for it. */
function prop(def: EventDef, key: string | undefined, value: unknown) {
  const type = key ? def.props?.[key]?.type : undefined;
  if (!type || value === null || value === undefined) return null;
  const typed = type === 'int' ? Number(value) : type === 'bool' ? String(value) === 'true' : String(value);
  return checkProps(def, { [key!]: typed });
}

/** Each named value as its property's declared type, or null when none has a place. */
function props(def: EventDef, keys: string[], value: (key: string) => unknown) {
  const all = Object.assign({}, ...keys.map((key) => prop(def, key, value(key)))) as Record<
    string,
    string | number | boolean
  >;
  return Object.keys(all).length ? all : null;
}

/** The properties named by an old daily dimension: one value, or two joined with ":". */
function fromDimension(spec: OldEvent, def: EventDef, dimension: string) {
  if (!spec.props) return prop(def, spec.prop, dimension || null);
  const keys = Object.keys(spec.props);
  const parts = dimension.split(':');
  return props(def, keys, (key) => parts[keys.indexOf(key)] || null);
}

function byDay<T extends { day: string }>(list: T[]) {
  const days = new Map<string, T[]>();
  for (const item of list) {
    const day = days.get(item.day);
    if (day) day.push(item);
    else days.set(item.day, [item]);
  }
  return days;
}

/** "en-US" is stored as "en", as TeleMoe stores it. */
const short = (language: string) => language.split('-')[0]!;

/** "source / medium / name" or three columns, as TeleMoe's "source|medium|name". */
const campaign = (parts: unknown[]) => parts.map((p) => p ?? '').join('|').replace(/\|+$/, '') || null;

class Daily {
  private rows = new Map<string, { day: string; metric: string; dimension: string; value: number }>();
  add(day: string, metric: string, dimension: string, value: number) {
    const key = JSON.stringify([day, metric, dimension]);
    const row = this.rows.get(key);
    if (row) row.value += value;
    else this.rows.set(key, { day, metric, dimension, value });
  }
  get(day: string, metric: string) {
    return this.rows.get(JSON.stringify([day, metric, '']))?.value ?? 0;
  }
  all() {
    return [...this.rows.values()];
  }
}

function translate(daily: Daily, o: ImportOptions, day: string, metric: string, dimension: string, value: number) {
  const specs = Object.entries(o.map.events).map(([type, spec]) => ({ ...spec, name: spec.name ?? type }));
  const counted = specs.find((s) => s.count === metric);
  const timed = specs.find((s) => s.ms === metric);
  const spec = counted ?? timed;
  const def = spec && o.catalogue.events[spec.name];
  if (spec && def) {
    const [total, each] = counted ? ['event', 'prop'] : ['event_ms', 'prop_ms'];
    daily.add(day, total!, spec.name, value);
    for (const [key, v] of Object.entries(fromDimension(spec, def, dimension) ?? {}))
      daily.add(day, each!, `${spec.name}.${key}=${v}`, value);
    return;
  }
  // one row per page: the views and the pages in one
  if (metric === 'pageviews') {
    daily.add(day, 'views', '', value);
    if (dimension) daily.add(day, 'location', dimension, value);
    return;
  }
  if (metric === 'hour' || metric === 'hours') {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    daily.add(day, 'hour', `${weekday}:${Number(dimension)}`, value);
    return;
  }
  // without a section, the old time total is time on the page
  const renamed = spec ? undefined : metric === 'dwell_ms' && !dimension ? 'engaged_ms' : RENAMED[metric];
  if (!renamed) return daily.add(day, `legacy:${metric}`, dimension, value);
  if (!DIMENSIONED.includes(renamed)) return daily.add(day, renamed, '', value);
  if (UNKNOWN.includes(dimension)) return;
  const name =
    renamed === 'browser' ? (BROWSERS[dimension] ?? dimension)
    : renamed === 'language' ? short(dimension)
    : renamed === 'campaign' ? campaign(dimension.split(' / '))!
    : dimension;
  daily.add(day, renamed, name, value);
}

/** The first day TeleMoe counted by itself, not counting an earlier import. */
async function ownFirstDay(query: Query, app: string, timeZone: string): Promise<string | null> {
  const [row] = await query(
    `select to_char(least(
       (select min(occurred_at at time zone $2::text)::date from telemoe_events
        where app = $1::text and environment = 'production' and (session is null or session not like 'old:%')),
       (select min(day) from telemoe_daily d where d.app = $1::text and d.metric not in ('_rolled', '_kept', '_dropped') and not exists
         (select 1 from telemoe_daily i where i.app = d.app and i.day = d.day and i.metric = 'legacy:imported'))
     ), 'YYYY-MM-DD') as day`,
    [app, timeZone],
  );
  return (row?.day as string | null) ?? null;
}

export async function importHistory(o: ImportOptions): Promise<ImportReport> {
  const { query, catalogue, map } = o;
  const app = catalogue.app;
  const tz = map.timeZone;
  const eventsTable = map.tables?.events ?? 'analytics_events';
  const dailyTable = map.tables?.daily ?? 'analytics_daily';
  for (const table of [eventsTable, dailyTable])
    if (!TABLE.test(table)) throw new Error(`TeleMoe: "${table}" is not a table name`);
  // en-CA writes a date as YYYY-MM-DD; a wrong time zone throws here
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format((o.now ?? (() => new Date()))());

  const [tables] = await query(
    `select to_regclass('telemoe_events') is not null and to_regclass('telemoe_daily') is not null as ready`,
    [],
  );
  const ready = tables?.ready === true;
  if (o.apply && !ready) throw new Error('TeleMoe: create the tables first ("telemoe migrate")');
  const own = ready ? await ownFirstDay(query, app, tz) : null;
  const latest = own && own < today ? own : today;
  if (o.before && o.before > latest)
    throw new Error(`TeleMoe: days from ${latest} on are not finished or already counted by TeleMoe`);
  const before = o.before ?? latest;

  const oldDaily = await query(
    `select to_char(day, 'YYYY-MM-DD') as day, metric, dimension, value from ${dailyTable} where day < $1::date`,
    [before],
  );
  const oldEvents = await query(
    `select *, to_char(occurred_at at time zone $1::text, 'YYYY-MM-DD') as import_day from ${eventsTable}
     where environment = 'production' and occurred_at < ($2::date)::timestamp at time zone $1::text
     order by occurred_at`,
    [tz, before],
  );

  // old visit and visitor codes are re-scrambled with a key nobody keeps
  const key = randomBytes(32);
  const scramble = (v: unknown) => createHmac('sha256', key).update(String(v)).digest('hex').slice(0, 24);

  const rows: (EventRow & { day: string })[] = [];
  const engaged = new Map<string, (typeof rows)[number]>();
  const merge = (id: unknown[], row: (typeof rows)[number]) => {
    const k = JSON.stringify(id);
    const existing = engaged.get(k);
    if (existing) existing.duration_ms! += row.duration_ms!;
    else {
      engaged.set(k, row);
      rows.push(row);
    }
  };
  const left: Record<string, number> = {};

  for (const old of oldEvents) {
    const day = old.import_day as string;
    const type = (old.event_type ?? old.event) as string;
    const base = {
      day,
      app,
      environment: 'production',
      occurred_at: new Date(old.occurred_at as string | Date).toISOString(),
      session: `old:${scramble(old.visit_id)}`,
      visitor: old.visitor_hash ? scramble(old.visitor_hash) : null,
      location: (old.path as string | null) ?? map.location ?? '/',
      referrer: null,
      campaign: null,
      device: text(old.device_type ?? old.device, /^(mobile|tablet|desktop)$/),
      browser: typeof old.browser === 'string' ? (BROWSERS[old.browser] ?? old.browser) : null,
      os: typeof old.os === 'string' ? old.os : null,
      language: text(typeof old.language === 'string' ? short(old.language) : null, /^[a-z]{2,3}$/),
      country: text(old.country, /^[A-Z]{2}$/),
      duration_ms: null,
      props: null,
    };
    if (type === 'page_view') {
      const referrer = text(old.referrer_host, /^[a-z0-9.-]{1,100}$/);
      const tags = old.utm_source ? campaign([old.utm_source, old.utm_medium, old.utm_campaign]) : null;
      rows.push({ ...base, name: 'view', referrer, campaign: tags });
      continue;
    }
    if (type === 'page_dwell' && !Object.hasOwn(map.events, type)) {
      if (typeof old.duration_ms === 'number') rows.push({ ...base, name: 'engagement', duration_ms: old.duration_ms });
      continue;
    }
    const spec = Object.hasOwn(map.events, type) ? map.events[type]! : null;
    const name = spec?.name ?? type;
    const def = spec ? catalogue.events[name] : undefined;
    const ms = typeof old.duration_ms === 'number' ? old.duration_ms : null;
    if (spec?.engagement && ms) merge([day, old.visit_id], { ...base, name: 'engagement', duration_ms: ms });
    if (!spec || !def) {
      left[type] = (left[type] ?? 0) + 1;
      continue;
    }
    const value = spec.from?.map((column) => old[column]).find((v) => v !== null && v !== undefined);
    const stored = old.props && typeof old.props === 'object' ? (old.props as Record<string, unknown>) : null;
    const kept = stored
      ? props(def, Object.keys(def.props ?? {}), (key) => stored[key])
      : spec.props
        ? props(def, Object.keys(spec.props), (key) => old[spec.props![key]!])
        : prop(def, spec.prop, value);
    const row = { ...base, name, duration_ms: def.duration ? ms : null, props: kept };
    // the old daily totals count one timed event per visit and value, so these are added up the same way
    if (spec.engagement && row.duration_ms) merge([day, old.visit_id, name, value], row);
    else rows.push(row);
  }

  const daily = new Daily();
  const rolled = new Set<string>();
  const oldTotals = new Map<string, Totals>();
  const totalsOf = (day: string) => {
    const t = oldTotals.get(day) ?? { views: 0, visits: 0, visitors: 0 };
    oldTotals.set(day, t);
    return t;
  };
  // a day with any total has been rolled up, whether or not the tracker left a "_rolled" marker
  for (const r of oldDaily) rolled.add(r.day as string);
  for (const r of oldDaily) {
    if (r.metric === '_rolled') continue;
    const [day, metric, dimension, value] = [r.day as string, r.metric as string, r.dimension as string, Number(r.value)];
    translate(daily, o, day, metric, dimension, value);
    if (metric === 'page_views' || metric === 'pageviews') totalsOf(day).views += value;
    if (metric === 'visits') totalsOf(day).visits += value;
    if (metric === 'uniques' || metric === 'visitors') totalsOf(day).visitors += value;
  }
  // one view per visit is the only case where the old totals say how many visits bounced
  for (const day of rolled)
    if (!daily.get(day, 'bounces') && daily.get(day, 'views') && daily.get(day, 'views') === daily.get(day, 'visits'))
      daily.add(day, 'bounces', '', daily.get(day, 'visits'));

  /** Totals of copied rows, made with TeleMoe's own query. */
  const totalled = (list: typeof rows) => {
    const days = list.map((r) => r.day).sort();
    return query(
      `with telemoe_events as (
         select * from jsonb_to_recordset($6::text::jsonb) as x(app text, environment text, occurred_at timestamptz,
           name text, session text, visitor text, location text, referrer text, campaign text, device text,
           browser text, os text, language text, country text, duration_ms int, props jsonb)
       ), ${AGGREGATE.replace(/^\s*with/, '')}
       select day, metric, dimension, value from m where value > 0`,
      [app, tz, 'production', days[0], before, JSON.stringify(list)],
    );
  };

  // events the old totals never counted, on days they did total
  const extra = new Set(Object.entries(o.map.events).filter(([, s]) => s.fromRows).map(([t, s]) => s.name ?? t));
  const uncounted = rows.filter((r) => rolled.has(r.day) && extra.has(r.name));
  if (uncounted.length)
    for (const r of await totalled(uncounted))
      if (/^(event|prop)(_ms)?$/.test(r.metric as string))
        daily.add(r.day as string, r.metric as string, r.dimension as string, Number(r.value));

  // days the old tracker had not totalled yet are totalled from their raw events
  const fresh = rows.filter((r) => !rolled.has(r.day));
  const freshDays = [...new Set(fresh.map((r) => r.day))].sort();
  if (freshDays.length) {
    const computed = await totalled(fresh);
    for (const r of computed) daily.add(r.day as string, r.metric as string, r.dimension as string, Number(r.value));
    for (const day of freshDays) {
      const own = fresh.filter((r) => r.day === day && r.name === 'view');
      oldTotals.set(day, {
        views: own.length,
        visits: new Set(own.map((r) => r.session)).size,
        visitors: new Set(own.map((r) => r.visitor).filter(Boolean)).size,
      });
    }
  }

  const days = [...oldTotals.keys()].sort().map((day) => ({
    day,
    old: oldTotals.get(day)!,
    new: { views: daily.get(day, 'views'), visits: daily.get(day, 'visits'), visitors: daily.get(day, 'visitors') },
  }));

  for (const day of new Set([...daily.all().map((r) => r.day), ...rolled])) {
    daily.add(day, 'legacy:imported', '', 1);
    daily.add(day, '_rolled', '', 1);
  }

  const warnings: string[] = [];
  const kept = keptProps(catalogue);
  for (const name of new Set(daily.all().filter((r) => r.metric.startsWith('prop')).map((r) => r.dimension.split('=')[0]!)))
    if (!kept.includes(name))
      warnings.push(
        `${name}: maintenance removes these values once they are older than ${o.rawDays ?? 90} days. ` +
          'Add "keep": true to the property in the catalogue to keep them.',
      );
  if (days.some((d) => d.old.visitors))
    warnings.push('The old site counted visitors. Turn on `visitors` in createTeleMoe, or the counts stay hidden.');

  // a day that was imported before is not touched again unless asked: the old tables may hold less of it by now
  const done = new Set(
    ready && !o.replace
      ? (
          await query(
            `select to_char(day, 'YYYY-MM-DD') as day from telemoe_daily
             where app = $1::text and metric = 'legacy:imported'`,
            [app],
          )
        ).map((r) => r.day as string)
      : [],
  );
  const totalsByDay = byDay(daily.all());
  const rowsByDay = byDay(rows);
  const found = [...new Set([...totalsByDay.keys(), ...rowsByDay.keys()])].sort();
  let events = 0;
  for (const day of found.filter((d) => !done.has(d))) {
    const own = (rowsByDay.get(day) ?? []).map(({ day: _, ...row }) => row);
    events += own.length;
    if (o.apply)
      await writeImportedDay(query, {
        app,
        day,
        timeZone: tz,
        totals: (totalsByDay.get(day) ?? []).map(({ day: _, ...total }) => total),
        rows: own,
      });
  }

  return { applied: !!o.apply, before, days, events, skipped: found.filter((d) => done.has(d)), left, warnings };
}

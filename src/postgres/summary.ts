// Reads: finished days from the daily totals, the rest from raw events, through the same definitions.
import { AGGREGATE } from './aggregate.js';
import { lastRolledDay, type Query } from './store.js';

type DayRow = { day: string; metric: string; dimension: string; value: number };
/** `ms` is there for a property value of a timed event. */
export type Count = { value: string; count: number; ms?: number };
export type Summary = {
  totals: { views: number; visits: number; visitors: number | null; bounces: number; avgVisitMs: number | null };
  days: { day: string; views: number; visits: number; visitors: number | null }[];
  top: Record<(typeof DIMENSIONS)[number], Count[]>;
  events: { name: string; count: number; ms: number; props: Record<string, Count[]> }[];
  activeNow: number;
  maintainedThrough: string | null;
  /** a day that ended more than a day ago is still not in the daily totals */
  maintenanceOverdue: boolean;
  retention: { rawDays: number; dailyYears: number };
  /** what counts as a day, and the clock the hours are on */
  timeZone: string;
  backupAt: string | null;
};
const DIMENSIONS = [
  'location', 'referrer', 'campaign', 'country', 'device', 'browser', 'os', 'language', 'hour',
] as const;
const TOP = 50;

export type SummaryInput = {
  app: string;
  timeZone: string;
  environment: string;
  /** every day of the range, in order */
  days: string[];
  dayAfter: string;
  activeSince: string;
  /** production events before this day should be rolled up by now */
  overdueBefore: string;
  visitors: boolean;
  retention: Summary['retention'];
};

export async function readSummary(query: Query, o: SummaryInput): Promise<Summary> {
  const from = o.days[0]!;
  const rolled = await lastRolledDay(query, o.app);
  // daily totals hold production only; other environments are read from raw events
  const totalled = o.environment === 'production' && rolled !== null && rolled >= from;
  const rawFrom = totalled ? (o.days.find((d) => d > rolled) ?? o.dayAfter) : from;
  const [daily, raw, [active], [late]] = await Promise.all([
    // added up by the database; only the counts shown per day keep their day
    totalled
      ? query(
          `select case when metric in ('views', 'visits', 'visitors') then to_char(day, 'YYYY-MM-DD') else '' end as day,
             metric, dimension, sum(value) as value from telemoe_daily
           where app = $1::text and day >= $2::date and day < $3::date and day <= $4::date and metric <> '_rolled'
           group by 1, 2, 3`,
          [o.app, from, o.dayAfter, rolled],
        )
      : [],
    rawFrom < o.dayAfter
      ? query(`${AGGREGATE} select day, metric, dimension, value from m where value > 0`, [
          o.app, o.timeZone, o.environment, rawFrom, o.dayAfter,
        ])
      : [],
    query(
      `select count(distinct session) as n from telemoe_events
       where app = $1::text and environment = $2::text and occurred_at > $3::timestamptz`,
      [o.app, o.environment, o.activeSince],
    ),
    query(
      `select exists (select 1 from telemoe_events where app = $1::text and environment = 'production'
         and occurred_at < ($2::date)::timestamp at time zone $3::text
         and ($4::date is null or occurred_at >= ($4::date + 1)::timestamp at time zone $3::text)) as overdue`,
      [o.app, o.overdueBefore, o.timeZone, rolled],
    ),
  ]);
  const rows: Record<string, unknown>[] = [...daily, ...raw];
  const list = rows.map((r) => ({ ...r, value: Number(r.value) }) as DayRow);
  return {
    ...shape(list, o),
    activeNow: Number(active?.n ?? 0),
    maintainedThrough: rolled,
    maintenanceOverdue: late?.overdue === true,
    retention: o.retention,
    timeZone: o.timeZone,
    backupAt: null,
  };
}

function shape(rows: DayRow[], o: SummaryInput) {
  const sums = new Map<string, Map<string, number>>();
  const perDay = new Map<string, number>();
  for (const r of rows) {
    const metric = sums.get(r.metric) ?? new Map<string, number>();
    metric.set(r.dimension, (metric.get(r.dimension) ?? 0) + r.value);
    sums.set(r.metric, metric);
    perDay.set(`${r.day} ${r.metric}`, r.value);
  }
  const total = (metric: string) => sums.get(metric)?.get('') ?? 0;
  const ranked = (entries: [string, number][]): Count[] =>
    entries.map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  const top = Object.fromEntries(
    DIMENSIONS.map((d) => {
      const all = ranked([...(sums.get(d) ?? [])]);
      return [d, d === 'hour' ? all : all.slice(0, TOP)];
    }),
  ) as Summary['top'];
  const props = [...(sums.get('prop') ?? [])];
  const events = ranked([...(sums.get('event') ?? [])]).map(({ value: name, count }) => {
    const byProp = new Map<string, [string, number][]>();
    for (const [dimension, n] of props) {
      const eq = dimension.indexOf('=');
      const [event, prop] = dimension.slice(0, eq).split('.');
      if (event === name) byProp.set(prop!, [...(byProp.get(prop!) ?? []), [dimension.slice(eq + 1), n]]);
    }
    return {
      name,
      count,
      ms: sums.get('event_ms')?.get(name) ?? 0,
      props: Object.fromEntries(
        [...byProp].map(([p, v]) => [
          p,
          ranked(v)
            .slice(0, TOP)
            .map((c) => {
              const ms = sums.get('prop_ms')?.get(`${name}.${p}=${c.value}`);
              return ms ? { ...c, ms } : c;
            }),
        ]),
      ),
    };
  });
  const timed = total('visits_timed');
  const at = (day: string, metric: string) => perDay.get(`${day} ${metric}`) ?? 0;
  return {
    totals: {
      views: total('views'),
      visits: total('visits'),
      visitors: o.visitors ? total('visitors') : null,
      bounces: total('bounces'),
      avgVisitMs: timed ? Math.round(total('engaged_ms') / timed) : null,
    },
    days: o.days.map((day) => ({
      day,
      views: at(day, 'views'),
      visits: at(day, 'visits'),
      visitors: o.visitors ? at(day, 'visitors') : null,
    })),
    top,
    events,
  };
}

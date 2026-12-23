// Reads: finished days from the daily totals, the rest from raw events, through the same definitions.
import type { Metric, Store } from './store.js';

/** `ms` is there for a property value of a timed event. */
export type Count = { value: string; count: number; ms?: number };
export type Summary = {
  totals: { views: number; visits: number; visitors: number | null; bounces: number; avgVisitMs: number | null };
  days: { day: string; views: number; visits: number; visitors: number | null }[];
  top: Record<(typeof DIMENSIONS)[number], Count[]>;
  events: { name: string; count: number; ms: number; props: Record<string, Count[]> }[];
  /** requests turned away, by reason: robots, automated browsers, other sites, the limit */
  skipped: Count[];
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
  'location', 'referrer', 'campaign', 'country', 'platform', 'device', 'browser', 'os', 'screen', 'model', 'version', 'language', 'hour',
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

export async function readSummary(store: Store, o: SummaryInput): Promise<Summary> {
  const from = o.days[0]!;
  const rolled = await store.lastRolledDay(o.app);
  // daily totals hold production only; other environments are read from raw events
  const totalled = o.environment === 'production' && rolled !== null && rolled >= from;
  const rawFrom = totalled ? (o.days.find((d) => d > rolled) ?? o.dayAfter) : from;
  const range = { app: o.app, timeZone: o.timeZone, environment: o.environment, from: rawFrom, after: o.dayAfter };
  const [daily, raw, activeNow, late, skipped] = await Promise.all([
    totalled ? store.totals(o.app, from, o.dayAfter, rolled) : [],
    rawFrom < o.dayAfter ? store.aggregate(range) : [],
    store.activeSessions(o.app, o.environment, o.activeSince),
    store.overdue(o.app, o.overdueBefore, o.timeZone, rolled),
    // counted for the live app only
    o.environment === 'production' ? store.skipped(o.app, from, o.dayAfter) : [],
  ]);
  return {
    ...shape([...daily, ...raw], o),
    skipped: ranked(skipped.map((s) => [s.value, s.count])),
    activeNow,
    maintainedThrough: rolled,
    maintenanceOverdue: late,
    retention: o.retention,
    timeZone: o.timeZone,
    backupAt: null,
  };
}

const ranked = (entries: [string, number][]): Count[] =>
  entries.map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

function shape(rows: Metric[], o: SummaryInput) {
  const sums = new Map<string, Map<string, number>>();
  const perDay = new Map<string, number>();
  for (const r of rows) {
    const metric = sums.get(r.metric) ?? new Map<string, number>();
    metric.set(r.dimension, (metric.get(r.dimension) ?? 0) + r.value);
    sums.set(r.metric, metric);
    perDay.set(`${r.day} ${r.metric}`, r.value);
  }
  const total = (metric: string) => sums.get(metric)?.get('') ?? 0;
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

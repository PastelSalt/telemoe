// MongoDB, giving the same numbers as postgres/. It needs no driver of its own: hand it the app's `Db` (with
// Mongoose, `mongoose.connection.db`). No transactions, so a single server is enough.
//
// Two choices matter. There is no TTL index: it would delete events whether or not their day had been totalled. And a
// roll-up writes a day's totals before the mark that says the day is done, so running it again repairs a half one.
import { MAX_DISTINCT_PER_DAY } from '../protocol/limits.js';
import type { EventRow, Maintenance, Metric, Range, Store, Visit } from '../server/store.js';
import { addDays } from '../server/time.js';

/** The part of the driver's `Db` that is used. */
export type MongoDatabase = { collection(name: string): any };
type Source = MongoDatabase | (() => MongoDatabase | Promise<MongoDatabase>);

export type MongoStore = Store & {
  /** creates the indexes, if they are missing; the store also does this by itself before it first writes */
  migrate(): Promise<void>;
};

const EVENTS = 'telemoe_events';
const DAILY = 'telemoe_daily';
const SALTS = 'telemoe_salts';

export function mongoStore(source: Source): MongoStore {
  const database = async () => (typeof source === 'function' ? source() : source);
  const collection = async (name: string) => (await database()).collection(name);

  let indexes: Promise<void> | null = null;
  async function createIndexes() {
    const [events, daily, salts] = await Promise.all([EVENTS, DAILY, SALTS].map(collection));
    await events.createIndex({ app: 1, environment: 1, occurred_at: 1 });
    await events.createIndex(
      { app: 1, visitor: 1, occurred_at: 1 },
      { partialFilterExpression: { visitor: { $type: 'string' } } },
    );
    await daily.createIndex({ app: 1, day: 1, metric: 1, dimension: 1 }, { unique: true });
    await salts.createIndex({ app: 1, day: 1 }, { unique: true });
  }
  /** once per instance, and again after a failure */
  const migrate = () =>
    (indexes ??= createIndexes().catch((error) => {
      indexes = null;
      throw error;
    }));

  async function insertEvents(rows: EventRow[], visit?: Visit | null) {
    await migrate();
    const events = await collection(EVENTS);
    const session = visit ? await visitCode(events, visit) : undefined;
    await events.insertMany(
      rows.map((r) => ({ ...r, ...(session ? { session } : {}), occurred_at: new Date(r.occurred_at) })),
    );
  }

  /** Page loads of one daily visitor close enough together are one visit. */
  async function visitCode(events: any, v: Visit): Promise<string> {
    const theirs = { app: v.app, environment: v.environment, visitor: v.visitor };
    if (v.ownSince) {
      const own = await events.findOne({ ...theirs, session: v.session, occurred_at: { $gt: new Date(v.ownSince) } });
      if (own) return v.session;
    }
    const [latest] = await events
      .find({ ...theirs, session: { $type: 'string' }, occurred_at: { $gt: new Date(v.activeSince) } })
      .sort({ occurred_at: -1 })
      .limit(1)
      .toArray();
    return latest?.session ?? v.session;
  }

  async function daySalt(app: string, day: string, fresh: string): Promise<string> {
    await migrate();
    const salts = await collection(SALTS);
    await salts.deleteMany({ app, day: { $lt: addDays(day, -1) } });
    const found = await salts.findOneAndUpdate(
      { app, day },
      { $setOnInsert: { salt: fresh } },
      { upsert: true, returnDocument: 'after' },
    );
    // drivers before version 6 wrap the document in `value`
    const salt = found?.salt ?? found?.value?.salt;
    if (typeof salt !== 'string') throw new Error('TeleMoe: no salt');
    return salt;
  }

  async function lastRolledDay(app: string): Promise<string | null> {
    const daily = await collection(DAILY);
    const [last] = await daily.find({ app, metric: '_rolled' }).sort({ day: -1 }).limit(1).toArray();
    return last?.day ?? null;
  }

  async function aggregate(range: Range): Promise<Metric[]> {
    const events = await collection(EVENTS);
    return toMetrics(await events.aggregate(pipeline(range)).toArray());
  }

  async function writeDay(app: string, day: string, rows: Metric[]) {
    const daily = await collection(DAILY);
    const set = (metric: string, dimension: string, value: number) => ({
      updateOne: { filter: { app, day, metric, dimension }, update: { $set: { value } }, upsert: true },
    });
    if (rows.length) await daily.bulkWrite(rows.map((r) => set(r.metric, r.dimension, r.value)), { ordered: false });
    // last, so that a day is marked done only when its totals are all there
    await daily.bulkWrite([set('_rolled', '', 1)]);
  }

  async function firstDay(app: string, timeZone: string): Promise<string | null> {
    const events = await collection(EVENTS);
    const [first] = await events
      .aggregate([
        { $match: { app, environment: 'production' } },
        { $sort: { occurred_at: 1 } },
        { $limit: 1 },
        { $project: { day: dayOf(timeZone) } },
      ])
      .toArray();
    return first?.day ?? null;
  }

  /** Rolls finished days into daily totals, then deletes what is past retention. Safe to repeat. */
  async function maintain(o: Maintenance) {
    await migrate();
    const [events, daily, salts] = await Promise.all([EVENTS, DAILY, SALTS].map(collection));
    const last = await lastRolledDay(o.app);
    const from = last ? addDays(last, 1) : await firstDay(o.app, o.timeZone);
    // a day at a time: each stays within the memory a small cluster allows, and a stop loses nothing
    for (let day = from; day && day < o.openDay; day = addDays(day, 1)) {
      const range = { app: o.app, timeZone: o.timeZone, environment: 'production', from: day, after: addDays(day, 1) };
      await writeDay(o.app, day, capped(await aggregate(range)));
    }

    const past = { app: o.app, occurred_at: { $lt: new Date(o.rawBefore) } };
    await events.deleteMany({ ...past, environment: { $ne: 'production' } });
    // production events go only once their day is in the daily totals
    const rolled = await lastRolledDay(o.app);
    if (rolled)
      await events.deleteMany({
        ...past,
        environment: 'production',
        $expr: { $lt: ['$occurred_at', midnight(addDays(rolled, 1), o.timeZone)] },
      });

    // a property's counts outlive the raw events while a '_kept' row says it was last declared as kept
    for (const dimension of o.keptProps)
      await daily.updateOne(
        { app: o.app, day: '1970-01-01', metric: '_kept', dimension },
        { $setOnInsert: { value: 1 } },
        { upsert: true },
      );
    await daily.deleteMany({ app: o.app, metric: '_kept', dimension: { $in: o.droppedProps } });
    await daily.deleteMany({ app: o.app, metric: { $ne: '_kept' }, day: { $lt: o.dailyFrom } });
    const kept = (await daily.find({ app: o.app, metric: '_kept' }).toArray()).map((r: any) => r.dimension);
    await daily.deleteMany({
      app: o.app,
      metric: { $in: ['prop', 'prop_ms'] },
      day: { $lt: o.detailFrom },
      $expr: { $not: [{ $in: [{ $arrayElemAt: [{ $split: ['$dimension', '='] }, 0] }, { $literal: kept }] }] },
    });
    await salts.deleteMany({ app: o.app, day: { $lt: o.saltFrom } });
  }

  async function totals(app: string, from: string, after: string, through: string): Promise<Metric[]> {
    const daily = await collection(DAILY);
    const groups = await daily
      .aggregate([
        { $match: { app, day: { $gte: from, $lt: after, $lte: through }, metric: { $ne: '_rolled' } } },
        {
          $group: {
            _id: {
              day: { $cond: [{ $in: ['$metric', ['views', 'visits', 'visitors']] }, '$day', ''] },
              metric: '$metric',
              dimension: '$dimension',
            },
            value: { $sum: '$value' },
          },
        },
      ])
      .toArray();
    return groups.map((g: any) => ({ ...g._id, value: Number(g.value) }));
  }

  async function countSkipped(app: string, day: string, reason: string): Promise<void> {
    await migrate();
    const daily = await collection(DAILY);
    await daily.updateOne({ app, day, metric: '_dropped', dimension: reason }, { $inc: { value: 1 } }, { upsert: true });
  }

  async function skipped(app: string, from: string, after: string): Promise<{ value: string; count: number }[]> {
    const daily = await collection(DAILY);
    const groups = await daily
      .aggregate([
        { $match: { app, metric: '_dropped', day: { $gte: from, $lt: after } } },
        { $group: { _id: '$dimension', count: { $sum: '$value' } } },
      ])
      .toArray();
    return groups.map((g: any) => ({ value: g._id, count: Number(g.count) }));
  }

  async function activeSessions(app: string, environment: string, since: string): Promise<number> {
    const events = await collection(EVENTS);
    const [found] = await events
      .aggregate([
        { $match: { app, environment, occurred_at: { $gt: new Date(since) }, session: { $type: 'string' } } },
        { $group: { _id: '$session' } },
        { $count: 'n' },
      ])
      .toArray();
    return found?.n ?? 0;
  }

  async function overdue(app: string, before: string, timeZone: string, rolled: string | null): Promise<boolean> {
    const events = await collection(EVENTS);
    const ended = [{ $lt: ['$occurred_at', midnight(before, timeZone)] }];
    const open = rolled ? [{ $gte: ['$occurred_at', midnight(addDays(rolled, 1), timeZone)] }] : [];
    // wide bounds the index can use, so that only the events near the edge are compared with the local midnights
    const occurred_at = { $lt: utc(before, 2), ...(rolled ? { $gte: utc(rolled, -1) } : {}) };
    const query = { app, environment: 'production', occurred_at, $expr: { $and: [...ended, ...open] } };
    const found = await events.findOne(query);
    return !!found;
  }

  return {
    migrate, insertEvents, daySalt, lastRolledDay, maintain, aggregate, totals, countSkipped, skipped, activeSessions,
    overdue,
  };
}

/** Midnight UTC, `days` from a day: no time zone is as much as a whole day from it. */
const utc = (day: string, days: number) => new Date(`${addDays(day, days)}T00:00:00Z`);
const midnight = (day: string, timezone: string) => ({ $dateFromString: { dateString: day, timezone } });
const dayOf = (timezone: string) => ({ $dateToString: { date: '$occurred_at', timezone, format: '%Y-%m-%d' } });

/**
 * PostgreSQL's one query as a pipeline. Every event gives (metric, dimension, who) entries; grouping them by `who`
 * and then without it yields rows, distinct visits or visitors, and single-view visits in one pass. `$facet` is not
 * used: it has to fit its whole answer in one 16 MB document.
 */
function pipeline({ app, timeZone, environment, from, after }: Range) {
  const entry = (m: string, d: unknown, who: unknown = null, ms: unknown = 0) => ({ m, d, who, ms });
  const onlyIf = (field: string, list: unknown[]) => ({ $cond: [{ $gt: [field, null] }, list, []] });
  const byVisit = (name: string, value: unknown = `$${name}`) =>
    ({ $cond: [{ $gt: [value, null] }, [entry(name, value, '$session')], []] });
  // null when either half is missing
  const platform = { $concat: ['$os', ':', '$device'] };
  const duration = { $ifNull: ['$duration_ms', 0] };
  const clock = { date: '$occurred_at', timezone: timeZone };
  // Sunday is 1 here and 0 in PostgreSQL
  const hour = {
    $concat: [
      { $toString: { $subtract: [{ $dayOfWeek: clock }, 1] } },
      ':',
      { $toString: { $hour: clock } },
    ],
  };
  // whole numbers too big for 32 bits are doubles, which would otherwise print as 3e+09
  const text = { $toString: { $cond: [{ $isNumber: '$$p.v' }, { $toLong: '$$p.v' }, '$$p.v'] } };
  return [
    // a wide net that the index can use, then the exact days in the app's time zone
    { $match: { app, environment, occurred_at: { $gte: utc(from, -2), $lt: utc(after, 2) } } },
    { $addFields: { day: dayOf(timeZone) } },
    { $match: { day: { $gte: from, $lt: after } } },
    {
      $project: {
        day: 1,
        e: {
          $switch: {
            branches: [
              {
                case: { $eq: ['$name', 'view'] },
                then: {
                  $concatArrays: [
                    [entry('visits', '', '$session'), entry('visitors', '', '$visitor'), entry('hour', hour)],
                    onlyIf('$location', [entry('location', '$location')]),
                    ...['referrer', 'campaign', 'country', 'device', 'browser', 'os', 'language'].map((name) => byVisit(name)),
                    byVisit('platform', platform),
                    byVisit('screen', '$props.screen'),
                    byVisit('model', '$props.model'),
                    byVisit('version', '$props.version'),
                  ],
                },
              },
              { case: { $eq: ['$name', 'engagement'] }, then: [entry('timed', '', '$session', duration)] },
            ],
            default: {
              $concatArrays: [
                [entry('event', '$name', null, duration)],
                {
                  $map: {
                    input: { $objectToArray: { $ifNull: ['$props', {}] } },
                    as: 'p',
                    in: entry('prop', { $concat: ['$name', '.', '$$p.k', '=', text] }, null, duration),
                  },
                },
              ],
            },
          },
        },
      },
    },
    { $unwind: '$e' },
    { $group: { _id: { day: '$day', m: '$e.m', d: '$e.d', who: '$e.who' }, n: { $sum: 1 }, ms: { $sum: '$e.ms' } } },
    {
      $group: {
        _id: { day: '$_id.day', m: '$_id.m', d: '$_id.d' },
        rows: { $sum: '$n' },
        groups: { $sum: 1 },
        ms: { $sum: '$ms' },
        distinct: { $sum: { $cond: [{ $gt: ['$_id.who', null] }, 1, 0] } },
        singles: { $sum: { $cond: [{ $eq: ['$n', 1] }, 1, 0] } },
      },
    },
  ];
}

type Group = {
  _id: { day: string; m: string; d: string };
  rows: number;
  groups: number;
  ms: number;
  distinct: number;
  singles: number;
};

function toMetrics(found: Group[]): Metric[] {
  const out: Metric[] = [];
  for (const g of found) {
    const { day, m, d } = g._id;
    const add = (metric: string, dimension: string, value: number) => {
      if (value > 0) out.push({ day, metric, dimension, value: Number(value) });
    };
    if (m === 'visits') {
      add('views', '', g.rows);
      add('visits', '', g.distinct);
      add('bounces', '', g.singles);
    } else if (m === 'timed') {
      add('engaged_ms', '', g.ms);
      add('visits_timed', '', g.groups);
    } else if (m === 'event' || m === 'prop') {
      add(m, d, g.rows);
      add(`${m}_ms`, d, g.ms);
    } else add(m, d, m === 'hour' || m === 'location' ? g.rows : g.distinct);
  }
  return out;
}

/** Anyone can send made-up values, so what is kept for years has a ceiling per day. */
function capped(rows: Metric[]): Metric[] {
  const lists = new Map<string, Metric[]>();
  const property = (r: Metric) => (r.metric.startsWith('prop') ? r.dimension.split('=')[0]! : '');
  for (const r of rows) {
    const key = `${r.day} ${r.metric} ${property(r)}`;
    lists.set(key, [...(lists.get(key) ?? []), r]);
  }
  return [...lists.values()].flatMap((list) => {
    if (list.length <= MAX_DISTINCT_PER_DAY) return list;
    list.sort((a, b) => b.value - a.value || (a.dimension < b.dimension ? -1 : 1));
    const rest = list.slice(MAX_DISTINCT_PER_DAY);
    const name = property(rest[0]!);
    const other = { ...rest[0]!, dimension: name ? `${name}=(other)` : '(other)', value: 0 };
    for (const r of rest) other.value += r.value;
    return [...list.slice(0, MAX_DISTINCT_PER_DAY), other];
  });
}

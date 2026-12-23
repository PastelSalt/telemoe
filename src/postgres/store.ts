// PostgreSQL. Every write is one statement, so no transactions are needed.
import { MAX_DISTINCT_PER_DAY } from '../protocol/limits.js';
import type { EventRow, Maintenance, Metric, Store, Visit } from '../server/store.js';
import { AGGREGATE } from './aggregate.js';

/** Runs one parameterised statement and returns its rows. */
export type Query = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

export type { EventRow };

const COLUMNS =
  'app, environment, occurred_at, name, session, visitor, location, referrer, campaign, device, browser, os, language, country, duration_ms, props';
/** Event rows read from the JSON text in parameter `n`. */
const records = (n: number) => `jsonb_to_recordset($${n}::text::jsonb) as x(
  app text, environment text, occurred_at timestamptz, name text, session text, visitor text, location text,
  referrer text, campaign text, device text, browser text, os text, language text, country text,
  duration_ms int, props jsonb)`;
const RECORDS = records(1);

/** Page loads of one daily visitor close enough together are one visit: the batch takes the visit's code. */
export async function insertEvents(query: Query, rows: EventRow[], visit?: Visit | null) {
  if (!visit) {
    await query(`insert into telemoe_events (${COLUMNS}) select ${COLUMNS} from ${RECORDS}`, [JSON.stringify(rows)]);
    return;
  }
  const theirs = 'from telemoe_events where app = $2::text and environment = $3::text and visitor = $4::text';
  await query(
    `with visit as (select coalesce(
       (select session ${theirs} and session = $5::text and occurred_at > $6::timestamptz limit 1),
       (select session ${theirs} and session is not null and occurred_at > $7::timestamptz
          order by occurred_at desc limit 1),
       $5::text) as code)
     insert into telemoe_events (${COLUMNS})
     select ${COLUMNS.replace('session', '(select code from visit)')} from ${RECORDS}`,
    [
      JSON.stringify(rows), visit.app, visit.environment, visit.visitor, visit.session, visit.ownSince,
      visit.activeSince,
    ],
  );
}

export type ImportedDay = {
  app: string;
  /** YYYY-MM-DD in `timeZone` */
  day: string;
  timeZone: string;
  totals: { metric: string; dimension: string; value: number }[];
  rows: EventRow[];
};

/**
 * Makes one day of imported history hold exactly these totals and these `old:` rows. It is one statement, so an
 * import that stops halfway leaves each day either as it was or wholly written.
 */
export async function writeImportedDay(query: Query, o: ImportedDay) {
  // totals are updated in place: one statement cannot delete a key and insert it again
  await query(
    `with written as (
       insert into telemoe_daily (app, day, metric, dimension, value)
       select $1::text, $2::date, metric, dimension, value
       from jsonb_to_recordset($4::text::jsonb) as t(metric text, dimension text, value bigint)
       on conflict (app, day, metric, dimension) do update set value = excluded.value),
     gone_totals as (
       delete from telemoe_daily where app = $1::text and day = $2::date and metric <> '_dropped'
         and (metric, dimension) not in
         (select metric, dimension from jsonb_to_recordset($4::text::jsonb) as k(metric text, dimension text))),
     gone_events as (
       delete from telemoe_events where app = $1::text and session like 'old:%'
         and occurred_at >= ($2::date)::timestamp at time zone $3::text
         and occurred_at < ($2::date + 1)::timestamp at time zone $3::text)
     insert into telemoe_events (${COLUMNS}) select ${COLUMNS} from ${records(5)}`,
    [o.app, o.day, o.timeZone, JSON.stringify(o.totals), JSON.stringify(o.rows)],
  );
}

/** The salt for a day, made by whoever asks first. Salts older than yesterday go at the same time. */
export async function daySalt(query: Query, app: string, day: string, fresh: string): Promise<string> {
  const [row] = await query(
    `with gone as (delete from telemoe_salts where app = $1::text and day < $2::date - 1)
     insert into telemoe_salts (app, day, salt) values ($1::text, $2::date, $3::text)
     on conflict (app, day) do update set day = excluded.day returning salt`,
    [app, day, fresh],
  );
  if (typeof row?.salt !== 'string') throw new Error('TeleMoe: no salt');
  return row.salt;
}

export async function lastRolledDay(query: Query, app: string): Promise<string | null> {
  const [row] = await query(
    `select to_char(max(day), 'YYYY-MM-DD') as day from telemoe_daily where app = $1::text and metric = '_rolled'`,
    [app],
  );
  return (row?.day as string | null) ?? null;
}

/** Rolls finished days into daily totals, then deletes what is past retention. Safe to repeat. */
export async function runMaintenance(query: Query, o: Maintenance) {
  let from = await lastRolledDay(query, o.app);
  if (from) {
    const [next] = await query(`select to_char($1::date + 1, 'YYYY-MM-DD') as day`, [from]);
    from = next!.day as string;
  } else {
    const [first] = await query(
      `select to_char(min(occurred_at at time zone $2::text), 'YYYY-MM-DD') as day
       from telemoe_events where app = $1::text and environment = 'production'`,
      [o.app, o.timeZone],
    );
    from = (first?.day as string | null) ?? null;
  }
  if (from && from < o.openDay) {
    await query(
      // anyone can send made-up values, so what is kept for years has a ceiling per day
      `${AGGREGATE},
       ranked as (
         select day, metric, dimension, value,
           case when metric like 'prop%' then split_part(dimension, '=', 1) else '' end as property,
           row_number() over (partition by day, metric,
             case when metric like 'prop%' then split_part(dimension, '=', 1) else '' end
             order by value desc, dimension) as place
         from m where value > 0),
       capped as (
         select day, metric,
           case when place <= ${MAX_DISTINCT_PER_DAY} then dimension
                when property = '' then '(other)' else property || '=(other)' end as dimension,
           sum(value)::bigint as value
         from ranked group by 1, 2, 3)
       insert into telemoe_daily (app, day, metric, dimension, value)
       select $1::text, day::date, metric, dimension, value from capped
       union all
       select $1::text, d::date, '_rolled', '', 1
       from generate_series($4::date, $5::date - 1, interval '1 day') as d
       on conflict (app, day, metric, dimension) do update set value = excluded.value`,
      [o.app, o.timeZone, 'production', from, o.openDay],
    );
  }
  // production rows go only once their day is in the daily totals
  await query(
    `delete from telemoe_events where app = $1::text and occurred_at < $2::timestamptz
       and (environment <> 'production' or occurred_at <
         (select (max(day) + 1)::timestamp at time zone $3::text from telemoe_daily
          where app = $1::text and metric = '_rolled'))`,
    [o.app, o.rawBefore, o.timeZone],
  );
  // A property's counts outlive the raw events while a '_kept' row says it was last declared as kept. The row stays
  // when the property or its event leaves the list, so that editing or renaming there deletes no history.
  await query(
    `insert into telemoe_daily (app, day, metric, dimension, value)
     select $1::text, date '1970-01-01', '_kept', jsonb_array_elements_text($2::text::jsonb), 1
     on conflict (app, day, metric, dimension) do nothing`,
    [o.app, JSON.stringify(o.keptProps)],
  );
  await query(
    `delete from telemoe_daily where app = $1::text and metric = '_kept'
       and dimension in (select jsonb_array_elements_text($2::text::jsonb))`,
    [o.app, JSON.stringify(o.droppedProps)],
  );
  await query(`delete from telemoe_daily where app = $1::text and day < $2::date and metric <> '_kept'`, [
    o.app, o.dailyFrom,
  ]);
  await query(
    `delete from telemoe_daily where app = $1::text and metric in ('prop', 'prop_ms') and day < $2::date
       and split_part(dimension, '=', 1) not in
         (select dimension from telemoe_daily where app = $1::text and metric = '_kept')`,
    [o.app, o.detailFrom],
  );
  await query(`delete from telemoe_salts where app = $1::text and day < $2::date`, [o.app, o.saltFrom]);
}

const numbers = (rows: Record<string, unknown>[]) => rows.map((r) => ({ ...r, value: Number(r.value) }) as Metric);

export function postgresStore(query: Query): Store {
  return {
    insertEvents: (rows, visit) => insertEvents(query, rows, visit),
    daySalt: (app, day, fresh) => daySalt(query, app, day, fresh),
    lastRolledDay: (app) => lastRolledDay(query, app),
    maintain: (options) => runMaintenance(query, options),
    async aggregate(r) {
      const sql = `${AGGREGATE} select day, metric, dimension, value from m where value > 0`;
      return numbers(await query(sql, [r.app, r.timeZone, r.environment, r.from, r.after]));
    },
    async totals(app, from, after, through) {
      // added up by the database; only the counts shown per day keep their day
      return numbers(
        await query(
          `select case when metric in ('views', 'visits', 'visitors') then to_char(day, 'YYYY-MM-DD') else '' end as day,
             metric, dimension, sum(value) as value from telemoe_daily
           where app = $1::text and day >= $2::date and day < $3::date and day <= $4::date and metric <> '_rolled'
           group by 1, 2, 3`,
          [app, from, after, through],
        ),
      );
    },
    async countSkipped(app, day, reason) {
      await query(
        `insert into telemoe_daily (app, day, metric, dimension, value)
         values ($1::text, $2::date, '_dropped', $3::text, 1)
         on conflict (app, day, metric, dimension) do update set value = telemoe_daily.value + 1`,
        [app, day, reason],
      );
    },
    async skipped(app, from, after) {
      const rows = await query(
        `select dimension as value, sum(value) as count from telemoe_daily
         where app = $1::text and metric = '_dropped' and day >= $2::date and day < $3::date group by 1`,
        [app, from, after],
      );
      return rows.map((r) => ({ value: r.value as string, count: Number(r.count) }));
    },
    async activeSessions(app, environment, since) {
      const [row] = await query(
        `select count(distinct session) as n from telemoe_events
         where app = $1::text and environment = $2::text and occurred_at > $3::timestamptz`,
        [app, environment, since],
      );
      return Number(row?.n ?? 0);
    },
    async overdue(app, before, timeZone, rolled) {
      const [row] = await query(
        `select exists (select 1 from telemoe_events where app = $1::text and environment = 'production'
           and occurred_at < ($2::date)::timestamp at time zone $3::text
           and ($4::date is null or occurred_at >= ($4::date + 1)::timestamp at time zone $3::text)) as overdue`,
        [app, before, timeZone, rolled],
      );
      return row?.overdue === true;
    },
  };
}

// One query defines every number. Summaries run it on raw events and maintenance stores its output, so both
// always agree. Parameters: $1 app, $2 time zone, $3 environment, $4 first day, $5 day after the last.
export const AGGREGATE = `
with ev as (
  select *, to_char(occurred_at at time zone $2::text, 'YYYY-MM-DD') as day,
    extract(dow from occurred_at at time zone $2::text)::int || ':' ||
    extract(hour from occurred_at at time zone $2::text)::int as hour
  from telemoe_events
  where app = $1::text and environment = $3::text
    and occurred_at >= ($4::date)::timestamp at time zone $2::text
    and occurred_at < ($5::date)::timestamp at time zone $2::text
),
pv as (select * from ev where name = 'view'),
other as (select * from ev where name not in ('view', 'engagement')),
per_visit as (select day, session, count(*) as n from pv group by 1, 2),
timed as (select day, session, sum(duration_ms) as ms from ev where name = 'engagement' group by 1, 2),
m (day, metric, dimension, value) as (
            select day, 'views', '', count(*) from pv group by 1
  union all select day, 'visits', '', count(distinct session) from pv group by 1
  union all select day, 'visitors', '', count(distinct visitor) from pv group by 1
  union all select day, 'bounces', '', count(*) from per_visit where n = 1 group by 1
  union all select day, 'engaged_ms', '', sum(ms)::bigint from timed group by 1
  union all select day, 'visits_timed', '', count(*) from timed group by 1
  union all select day, 'location', location, count(*) from pv where location is not null group by 1, 3
  union all select day, 'referrer', referrer, count(distinct session) from pv where referrer is not null group by 1, 3
  union all select day, 'campaign', campaign, count(distinct session) from pv where campaign is not null group by 1, 3
  union all select day, 'country', country, count(distinct session) from pv where country is not null group by 1, 3
  union all select day, 'device', device, count(distinct session) from pv where device is not null group by 1, 3
  union all select day, 'browser', browser, count(distinct session) from pv where browser is not null group by 1, 3
  union all select day, 'os', os, count(distinct session) from pv where os is not null group by 1, 3
  union all select day, 'platform', os || ':' || device, count(distinct session)
            from pv where os is not null and device is not null group by 1, 3
  union all select day, 'screen', props->>'screen', count(distinct session)
            from pv where props->>'screen' is not null group by 1, 3
  union all select day, 'model', props->>'model', count(distinct session)
            from pv where props->>'model' is not null group by 1, 3
  union all select day, 'version', props->>'version', count(distinct session)
            from pv where props->>'version' is not null group by 1, 3
  union all select day, 'language', language, count(distinct session) from pv where language is not null group by 1, 3
  union all select day, 'hour', hour, count(*) from pv group by 1, 3
  union all select day, 'event', name, count(*) from other group by 1, 3
  union all select day, 'event_ms', name, sum(duration_ms)::bigint from other where duration_ms is not null group by 1, 3
  union all select day, 'prop', name || '.' || kv.key || '=' || kv.value, count(*)
            from other cross join lateral jsonb_each_text(coalesce(props, '{}'::jsonb)) kv group by 1, 3
  union all select day, 'prop_ms', name || '.' || kv.key || '=' || kv.value, sum(duration_ms)::bigint
            from other cross join lateral jsonb_each_text(coalesce(props, '{}'::jsonb)) kv
            where duration_ms is not null group by 1, 3
)`;

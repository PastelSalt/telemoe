-- TeleMoe tables. Run deliberately; safe to run again.
create table if not exists telemoe_events (
  id bigint generated always as identity primary key,
  app text not null,
  environment text not null,
  occurred_at timestamptz not null,
  name text not null,
  session text,
  visitor text,
  location text,
  referrer text,
  campaign text,
  device text,
  browser text,
  os text,
  language text,
  country text,
  duration_ms integer,
  props jsonb
);
create index if not exists telemoe_events_time on telemoe_events (app, occurred_at);
create index if not exists telemoe_events_visitor on telemoe_events (app, visitor, occurred_at) where visitor is not null;

create table if not exists telemoe_daily (
  app text not null,
  day date not null,
  metric text not null,
  dimension text not null default '',
  value bigint not null,
  primary key (app, day, metric, dimension)
);

create table if not exists telemoe_salts (
  app text not null,
  day date not null,
  salt text not null,
  primary key (app, day)
);

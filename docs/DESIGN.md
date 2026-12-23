# TeleMoe v0.1 design

Status: **approved** 2026-12-22. Build steps 1 (collect), 2 (see), 3 (set up), 4 (the importer) and 6 (the sites moved) are
done; step 5, backup, is not built. This file is meant to be public with the code.

## Intent

One set of telemetry code, with its screens, that Moeko Works apps and client sites share instead of a private copy
in each. The owner tells a coding agent to use TeleMoe and the app is set up: collection, storage, cleanup and a
statistics page in the app's own look.

**Goals:** a browser SDK, ingest handler, PostgreSQL or MongoDB storage and dashboard that run inside the app; setup an agent
can do alone; five years of trend; the existing Moeko Works sites moved over with their history; strict per-app
event lists; privacy defaults that hold without configuration.

**Not goals in v0.1:** standalone collector, one dashboard for several apps, PHP or native SDKs (a Flutter client was added later), error or
performance monitoring, offline queue, databases other than those two.

**Failure, even if it works:** setup needs the owner to remember a manual step; something stops working and nobody
is told; it stores what the app did not declare; it can break or slow the page; or each app ends up with its own
modified copy.

## Approaches

| Where it runs | Trade-off |
|---|---|
| **A library inside each app** (owner's choice) | Each app's own database, no extra server or API keys. Each app updates its own copy of the package. |
| One central collector | One place to update and look. Needs hosting, keys and CORS, and mixes apps' data. |
| An existing product (Umami, Plausible) | Least work for page views. Needs its own server and cannot be restyled or extended as freely. |

| Dashboard | Trade-off |
|---|---|
| **A web component** (builder's call) | One dashboard for Astro, Next, React, plain HTML and later PHP; styled through CSS variables. |
| Components per framework | Fits each framework better, and has to be written and fixed several times. |

## Build from what already works

Start from the existing trackers, not a blank file: ingest, validation and roll-up from `aqua-iro-archive` (the
most developed), the tracker's timing and flush behaviour from it and `moekoworks_official`, dashboard views from
the existing admin pages. Generalise while copying: remove site-specific names, the fixed time zone and free-form
properties.

## Package

One npm package, `telemoe`, at the repository root, so it can also be installed from a Git tag. The name returned
"not found" on npm on 2026-12-22; it is not reserved.

```
src/protocol/    types, limits, catalogue validation
src/browser/     SDK, one minified file
src/dashboard/   web component, one minified file
src/server/      handler, rate limit, classification, summary, maintenance
src/postgres/    SQL and migrations
src/mongodb/     the same storage on MongoDB
src/cli/         init, check, import, backup
spec/            protocol.md, catalogue.schema.json, fixtures/*.json
AGENTS.md        setup instructions for a coding agent
docs/
```

TypeScript, ESM, Node 22 or newer. No runtime dependencies in what the app serves. Development dependencies:
TypeScript, esbuild, Vitest, PGlite, happy-dom, ajv.

## Setup by an agent

1. `npx telemoe init` detects the project (Astro, Next, plain Vercel functions, Express) and writes the event
   catalogue, the endpoint, the statistics page and the migration.
2. The agent wires the page to the app's existing sign-in and adds the events the app should record.
3. The agent asks the owner before creating tables in a live database. `npx telemoe migrate` names the database and
   changes nothing until it is given `--yes`.
4. The agent asks about backup (below).
5. `npx telemoe check --url <endpoint>` sends a test event to the running app, reads it back from the database,
   removes it, and reports anything wrong: missing tables, a closed or unprotected statistics page, stale
   maintenance, no backup.

No secrets to create and no scheduled job to set up. `AGENTS.md` in the package holds these steps.

## Server

```ts
const telemoe = createTeleMoe({
  catalogue,                        // the app's event list
  query,                            // (sql, params) => Promise<rows[]>, one statement per call
  // or store: mongoStore(db),      // server/store.ts says what a database has to do
  timeZone: 'Asia/Tokyo',           // defines a "day"
  environment: 'production',        // or 'preview', 'development'
  enabled: true,
  rawDays: 90,                      // individual events
  dailyYears: 5,                    // daily totals
  visitors: false,                  // daily visitor hash
  deviceModels: false,              // keep the device's model, where the client sends it
  privacySignals: 'no-visitor',     // DNT or GPC: 'no-visitor' or 'drop'
  clientIp: (headers) => '',        // from a proxy the app trusts; required when visitors is true
  country: (headers) => null,       // two letters, from the host
  exclude: (headers) => false,      // e.g. the signed-in owner
  allowOrigins: [],                 // other sites whose pages may send, as exact origins
  allowApps: [],                    // installed apps that may send, by User-Agent name
  authorize: async (request) => false, // who may see statistics; nobody by default
});                                 // `headers` is a web Headers object in both adapters

telemoe.handle(request)             // Request -> Response
telemoe.node(req, res)              // the same, for Node handlers
telemoe.track(name, props)          // server-side event: no session, device or visitor
telemoe.maintain()                  // roll up finished days, delete what is past retention
telemoe.summary({ from, to })       // local days, inclusive; production unless `environment` is given
```

One path serves everything:

- **`POST`** ingests. It always answers `204` and states the outcome in `X-Telemoe`: `ok:<n>` or
  `dropped:<disabled|bot|excluded|origin|body|automated|empty|limit|signal|error>`.
- **`GET`** returns the browser SDK, so a site with no build step imports it from its own origin and always gets
  the matching version. With `enabled: false` it returns a script that does nothing.
- **`GET ?dashboard`** returns the dashboard script. **`GET ?stats`** returns the summary as JSON, only when
  `authorize` says yes, and is never cached.

Ingest order: enabled, bot User-Agent, `exclude`, sender (a listed app, a listed origin, or same origin by `Origin`,
else `Sec-Fetch-Site`, else `Referer`; none means refuse), size, parse, privacy signal, rate limit, catalogue, insert. An invalid event is dropped; the
valid ones in the same batch are kept. A request turned away adds one to the day's count for its reason, in production
only and at most 100 writes per instance in five minutes. Referrer, campaign, device, browser, system, language and country are stored
on views only, since only views are counted by them.

Views take no declared properties, so their `props` hold the screen width group and, where asked for, the device
model: no database already in use had to change. The list of systems by kind of device ("iPhone", "Android
phone") is counted from `os` and `device` together. A listed app's version, from its User-Agent, is kept there too.

`clients/flutter` is the client for Flutter apps. It follows the browser SDK ("What a client counts" in the
protocol), with the app's lifecycle in place of page visibility. It is held to the server by
`spec/fixtures/flutter-app.json`, which its own test must reproduce, and by `scripts/app-server.mjs`.

With visitor counting on, a batch takes the session code of the same visitor's latest visit of the last 30 minutes
(a batch without a view keeps its own code if it has stored events, else takes the latest). The insert does this
itself, in one statement.

Rate limit: 200 events per 5 minutes per address, per server instance, keyed with a random in-memory key. Without
`clientIp`, one limit of 2000 for the whole instance. Best effort; v0.1 has no database quota.

**Maintenance runs by itself:** the first request of a day, visit or dashboard view, starts it. Another server
instance later the same day sees with one query that it is done. It can also be called from a scheduled job. The
dashboard shows when it last succeeded.

Both scripts carry an `ETag`, so a browser that still has the current one gets `304` and no body.

Environment variables are read by the app, not by TeleMoe.

## Browser

```ts
const t = init({ endpoint: '/api/t', location: () => window.location.pathname, enabled: true, debug: false });
t.view();                                   // each page or route; with auto: true the SDK does this itself
t.track('video_play', { video: '12' });
t.track('section_time', { section: 'news' }, { ms: 4200 });   // only for events that declare a duration
t.optOut(); t.optIn(); t.isOptedOut();
```

- The session ID is random and held in memory. The only storage is the opt-out flag, `telemoe:optout`.
- Time the page is visible and focused is measured automatically and sent as `engagement` when the view ends or the
  page hides.
- Nothing is sent before the page is first shown. An automated browser says only that it is one, once. A back/forward
  cache restore is a new view. A view after 30 minutes away starts a new session.
- Device is `desktop` unless the main pointer is coarse; then `mobile` when the screen's shorter side is under 600
  CSS pixels, else `tablet`.
- A view is sent at once. Other events wait up to 4 seconds, or until 25 are queued, or the page hides.
- `sendBeacon` with a `text/plain` blob, else `fetch` with `keepalive`. Errors are swallowed.
- Disabled or opted out: no request.
- A not-found page sends a fixed location, not the address that was typed.

## Dashboard

```html
<telemoe-dashboard endpoint="/api/t" lang="en"></telemoe-dashboard>
```

- Totals, trend chart (day, week, month; ranges from today to five years), top locations, referrers, countries,
  devices, browsers, systems, languages, hours, events and their properties, visitors on the site now.
- Takes the page's font and text colour and follows light or dark. `--telemoe-accent`, `--telemoe-surface`,
  `--telemoe-border` and `--telemoe-muted` set the rest; `::part()` allows deeper changes.
- English and Japanese, with labels an app can override.
- Each total shows its change against the same number of days just before, except for today, which is unfinished,
  and when that period has no data. The hours name their time zone.
- Charts are plain HTML and CSS with a table behind them. CSV export, with spreadsheet formulas neutralised.
- A warning at the top when maintenance has not run.
- What was not counted, by reason.

## Protocol version 1

```json
{
  "v": 1,
  "sdk": "browser/0.1.0",
  "session": "8 to 64 random characters",
  "context": { "device": "mobile", "locale": "ja", "referrer": "example.com", "campaign": { "source": "x" } },
  "events": [
    { "name": "view", "location": "/news/:id", "ago_ms": 120 },
    { "name": "engagement", "location": "/news/:id", "ago_ms": 0, "ms": 5300 },
    { "name": "video_play", "location": "/news/:id", "ago_ms": 40, "props": { "video": "12" } }
  ]
}
```

- `view` and `engagement` are built in and take no custom properties.
- Limits: 16 KB body, 25 events, 8 properties, 64-character values, 128-character location, 1 hour per duration,
  `ago_ms` at most 10 minutes.
- The referrer is a host name only, and the app's own host is dropped.
- `campaign` is optional: `source`, `medium`, `name`, read from `utm_*` or `ref`, short identifiers only.
- Query and fragment are otherwise removed by both SDK and server. The server also replaces path segments that are
  all digits, UUIDs or 32 or more hexadecimal characters with `:id`. This is a safety net: the app's `location`
  function is what keeps other tokens out.
- Unknown fields are ignored and not stored. A change that alters meaning needs `v: 2`; the server accepts the
  current and previous version.

## Event catalogue

```json
{
  "app": "example",
  "events": {
    "video_play": { "props": { "video": { "type": "id", "pattern": "^[0-9]{1,10}$", "keep": true } } },
    "language_switch": { "props": { "to": { "type": "enum", "values": ["ja", "en"] } } },
    "section_time": { "duration": true, "props": { "section": { "type": "enum", "values": ["home", "news"] } } }
  }
}
```

Names match `^[a-z][a-z0-9_]{0,39}$`. Types are `int`, `bool`, `enum` and `id` (a required anchored pattern).
There is no free-text type. An undeclared property or wrong type drops that property, not the event.
`enum` and `bool` counts are kept in daily totals; `int` and `id` only with `"keep": true`. A timed event also
keeps the total time for each of those values.

## Storage and retention

| Table | Columns |
|---|---|
| `telemoe_events` | `id`, `app`, `environment`, `occurred_at`, `name`, `session`, `visitor`, `location`, `referrer`, `campaign`, `device`, `browser`, `os`, `language`, `country`, `duration_ms`, `props` |
| `telemoe_daily` | `app`, `day`, `metric`, `dimension`, `value`; production only |
| `telemoe_salts` | `app`, `day`, `salt` |

| Data | Kept | Why |
|---|---|---|
| Individual events | 90 days | Detail for recent work. They carry session and visitor codes, and they are what fills the database. |
| Daily totals | 5 years | Enough for trends, with nothing about one visit. |

Both are settings. Each app's privacy page must state the values it uses.

`occurred_at` is server time minus `ago_ms`. IP addresses and User-Agent strings have no column. Maintenance rolls
a day into `telemoe_daily` in one statement, 15 minutes after it ends so that late events are counted, then deletes
raw rows that are past retention and already rolled up, property counts not marked to keep that are older than
`rawDays`, and daily rows older than `dailyYears`. It is safe to run twice. Which properties are kept is written into
`telemoe_daily` (metric `_kept`), so that renaming or removing an event does not delete the counts it kept. By itself it runs only where
`environment` is `production`: another copy of the app may hold another event list, retention or time zone.
`telemoe.maintain()` still runs wherever the app calls it. Migrations are SQL files that are run deliberately.

Visitor hash, when on: HMAC-SHA-256 of address and User-Agent with a random salt per app and local day. Creating a
day's salt also deletes salts older than yesterday.

### MongoDB

The same three names as collections, with the same fields; `occurred_at` is a date and `day` a `YYYY-MM-DD` string.
There are no transactions, so a single server is enough: a day's totals are written first and its `_rolled` mark
last, and a roll-up that stopped is run again. No TTL index, because it would delete events that are not totalled.
Importing old statistics is PostgreSQL only.

## Backup

**Not built.** The agent asks during setup and `check` warns. The statistics screen says nothing about it: a warning
nobody can act on is soon ignored.

`npx telemoe backup` sets up a weekly encrypted dump of TeleMoe's tables, without the salts. It creates the key
pair, puts the public key in the project and shows the private key once for the owner to store. A successful run
records its time, so the dashboard reports **the last backup that worked**, not merely that one is configured. A
backup older than 14 days counts as missing. It does not back up the rest of the app's database.

## Summary

```ts
{
  totals: { views, visits, visitors /* null if off */, bounces, avgVisitMs },
  days:   [{ day, views, visits, visitors }],
  top:    { location, referrer, campaign, country, device, browser, os, language, hour },  // [{ value, count }]
  events: [{ name, count, ms, props }],    // days already pruned have kept props only
  activeNow: 3,
  maintainedThrough: '2026-12-21',         // null: maintenance has never run
  maintenanceOverdue: false,
  skipped: [{ value: 'bot', count: 2 }],   // requests turned away, by reason
  retention: { rawDays: 90, dailyYears: 5 },
  backupAt: null
}
```

A **visit** is one session with a view on one day. **Visitors** over several days are the daily counts added up.
A **bounce** is a visit with one view. **`avgVisitMs`** is total `engagement` time divided by the visits that
reported any. Days already rolled up are read from the daily table, which maintenance fills with the same query
that reads the raw table for the rest. Environments other than production are only in the raw table.

## Moving the existing sites

`npx telemoe import` copies a site's old analytics into TeleMoe's tables, using `telemoe.import.json` to say how
each old event becomes a declared one.

- It only reads the old tables. They are removed later, by hand, when the owner is satisfied.
- A dry run is the default and prints old and new totals side by side for each day. Nothing is written while any
  day differs.
- Daily totals move by renaming metrics. A metric with no TeleMoe equivalent is copied under `legacy:`.
- Only finished days that TeleMoe has not counted itself are copied, so it can run beside the old tracker. A second
  run adds the days not copied yet and leaves the rest; `--replace` copies those again, as far as the old tables still
  have them. Each day is written in one statement, so an interrupted run leaves no half day.
- Raw rows the old site still holds move too. Properties the catalogue does not declare are left behind, and days
  the old tracker had not totalled are totalled from raw rows with TeleMoe's own query.
- Old visit and visitor codes are re-scrambled with a key that is thrown away, so daily counts survive and the old
  codes do not.
- Each site keeps its own time zone, because daily totals cannot be re-cut.
- Writing to a live database needs the owner's yes.

Order: `hanon-fansite` (14 days beside its old tracker), `kotoha-fansite`, `aqua-iro-archive`,
`moekoworks_official`.

## Build order

Each step ends in something that works.

1. Collect: protocol, fixtures, browser SDK, server, PostgreSQL, summary.
2. See: the dashboard.
3. Set up: `init`, `check`, `AGENTS.md`.
4. Move Hanon, with `import`.
5. Backup.
6. Move the other three.

## Acceptance criteria

1. The browser SDK writes no cookie and no storage except the opt-out flag, and is at most 3 KB gzipped.
2. Disabled or opted out: no request leaves the browser.
3. An undeclared event or property, or a wrong type, is never stored.
4. No query, fragment, IP address or User-Agent string is in any column.
5. Visitors off: the column is null. On: hashes differ between days and old salts are gone.
6. Raw rows are deleted only after they are rolled up; daily rows only after `dailyYears`.
7. Each `dropped:` reason is produced by a test and stores nothing.
8. A failing endpoint or database never throws into the page.
9. `summary()` totals match before and after roll-up and pruning.
10. Without `authorize`, no statistics are readable.
11. With backup off, `check` says so.
12. Import: daily views, visits and visitors equal the old system's for every day.
13. An agent following `AGENTS.md` on a fresh sample project gets a passing `check` without the owner editing files.
14. Pilot: 14 days beside the old counter, page views within 5% or the difference explained.

Each fixture in `spec/fixtures` holds a catalogue, configuration, request, expected outcome and expected rows.
Every later SDK and server must pass the ones that apply to it.

## Release

Installing TeleMoe in a site means publishing `telemoe` to npm (or a public Git tag). The owner does that.

## Left to the builder

File names inside `src/`, SQL indexes, the bot pattern and browser classification, chart drawing and minifier
settings.

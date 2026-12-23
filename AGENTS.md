# Adding TeleMoe to an app

Instructions for a coding agent. The owner said "use TeleMoe": do all of this, and ask only where a step says so.
The app needs a backend (Astro, Next.js, Express or Vercel functions) and PostgreSQL or MongoDB.

## Steps

1. Install it in the app's folder: `npm install github:PastelSalt/telemoe`. It is not on the npm registry, so
   `npm install telemoe` does not work. The lockfile records the commit.
2. `npx telemoe init --time-zone <Area/City>`. Use the time zone the app's old statistics used, or the owner's.
   It writes the event list, the configuration (`lib/telemoe.*`), the endpoint, the statistics page and
   `db/telemoe.sql` (not for MongoDB), and prints what is left. It never overwrites a file. Off Vercel, set
   `clientIp` as it says, or every visitor shares one limit.
3. In the configuration, make `authorize` return `true` only for the signed-in owner or admin, using the app's own
   sign-in. If the app has none, leave it closed and tell the owner nobody can see the statistics yet. Never return
   `true` for everyone.
4. Count pages: `init({ endpoint: '/api/t', auto: true })` once, in code every page runs; route changes are counted
   too. Where an address holds something private, pass `location`. A not-found page sends a fixed location such as
   `/not-found`, never the address that was typed: `auto` counts as soon as `init` runs, so `location` has to return
   the fixed one there. Where it cannot tell in time, or the router keeps the page after `#`, leave `auto` off and
   call `view()` on each page yourself. Look for routes that hold a person's name or a code (`/user/<name>`)
   and pass the SDK's `location` option to send a fixed form of them: no rule can recognise a name.
5. Add the events the app is worth counting to `telemoe.catalogue.json` and call `track()` where they happen.
6. Tables (MongoDB: indexes): run `npx telemoe migrate`. It names the database and changes nothing. **Ask the
   owner**, then run `npx telemoe migrate --yes`. With MongoDB it reads `MONGODB_URI`; if the app uses another name,
   change it in `lib/telemoe.*` and set `MONGODB_URI` for this command and for `check`.
7. **Ask about backup.** It is off, and TeleMoe has no backup command yet. Say that the statistics are only as safe
   as the database, and how far back the owner's database plan can restore.
8. Add what is collected to the app's privacy page (below).
9. Start the app and run `npx telemoe check --url http://localhost:<port>/api/t`. Fix every `FAIL`. Tell the owner
   every `WARN` that is left. It writes one test page view and removes it; **ask before** pointing it at a live
   database.

## Pages on another host, and installed apps

Only the app's own pages may send events. If the owner's pages are served from a different host than this endpoint
(a static site, a desktop web view), add their exact origins to `allowOrigins` in the configuration and give `init`
the full endpoint address. For the owner's phone or desktop app without a web view, add a name to `allowApps` and
have the app `POST` the protocol (`node_modules/telemoe/spec/protocol.md`) as `text/plain` with the User-Agent
`<name>/<version> (Android|iOS|Windows ...)`. List only the owner's own sites and apps.

A **Flutter** app does not post by hand: follow `clients/flutter/README.md` in the TeleMoe repository. Add the
package from the same commit as the server, the app's name to `allowApps`, `TeleMoe.start` in `main`, `follow`
or `observer` for screens, and the internet permission to the Android manifest. Then check with `debug: true`
that the reply is `ok:`, not `dropped:origin`.

## The event list

```json
{
  "app": "my_site",
  "events": {
    "language_switch": { "props": { "to": { "type": "enum", "values": ["ja", "en"] } } },
    "video_play": { "props": { "video": { "type": "id", "pattern": "^[0-9]{1,10}$", "keep": true } } }
  }
}
```

Types are `int`, `bool`, `enum` and `id`. There is no free text, on purpose. Never add names, email addresses,
search words, message text or anything a visitor typed, and do not squeeze them into an `id`.

## Moving old statistics over

PostgreSQL only, for an app with the older Moeko Works tracker: an events table (`analytics_events`) and a daily totals table
(`analytics_daily` with `day`, `metric`, `dimension`, `value`). Do steps 1 to 6 first, then write
`telemoe.import.json`, which says how each old event type becomes one in the event list:

```json
{
  "timeZone": "Asia/Tokyo",
  "location": "/",
  "events": {
    "section_dwell": { "name": "section_time", "prop": "section", "from": ["section"],
      "count": "reach", "ms": "dwell_ms", "engagement": true },
    "video_play": { "prop": "video", "from": ["content_id", "target"], "count": "video_play" },
    "language_switch": { "prop": "to", "from": ["language"], "count": "lang_switch" },
    "loader_timing": { "count": "loader_n", "ms": "loader_ms" }
  }
}
```

A later form of the tracker has `event`, `device`, `path`, `os` and a `props` object instead. For that one, name each
event (`{}` is enough when it keeps its name): the daily metrics need no mapping, and props carry over under the
properties the event list declares.

A third form (the portfolio's) has `event_type` rows, `pageviews` by path, plural metric names and no `_rolled`
markers; the importer knows those. Where an old event has two values, `"props": {"id": "content_id", "kind":
"target"}` names both, in the order the old metric joins them with `:`. `"fromRows": true` marks an event the old
totals never counted, so that it is counted from the rows that are still there.

`from` names old event columns, `count` and `ms` name old daily metrics, and `engagement` marks time spent on the
page. Read the old tracker to fill it in. The time zone is the one the old daily totals were cut in. Declare each
event in `telemoe.catalogue.json`, with `"keep": true` on an `id` or `int` property whose history should survive.
If the old site counted visitors, turn on `visitors` (the owner already counted them).

`npx telemoe import` only reads, and prints old and new totals for each day. No day may say `DIFFERENT`, and tell the
owner what is `left behind` and every `WARN`. **Ask the owner**, then `npx telemoe import --yes`. It copies only
finished days that TeleMoe has not counted itself, so it can run while both trackers are live. Running it again adds
the days that are new since last time and leaves the days already copied. `--replace` copies those again, as far as the
old tables still have them, and overwrites what TeleMoe holds for each such day, so **ask the owner** first. Old visit
and visitor codes are replaced with new random ones.

## Do not

- Do not remove the app's old analytics. The owner removes it, after comparing the numbers.
- Do not add counting to pages where people answer anonymously (surveys, assessments) without asking the owner.
- Do not print or commit `DATABASE_URL` or `MONGODB_URI`.
- Do not add a TTL index to TeleMoe's collections.
- Do not turn on `visitors` unless the owner asks to count unique visitors.
- Do not turn on `deviceModels` unless the owner asks for phone models. It goes in the configuration and in the
  SDK's `init`; then add it to the privacy page. iPhones never tell their model.

## Privacy page

State, with the app's own settings: page addresses without their query; referring site; campaign tags; device,
browser, system, the range the screen's width falls in, language and country; the device model only if
`deviceModels` is on; a random code per visit; time on page; the declared events; and, only if
`visitors` is on, a daily-changing code made from the address and browser, which also joins page loads less than 30
minutes apart into one visit; for requests that were turned away, how many and why. No IP
address, no User-Agent string, no cookie. Individual events are kept 90 days and daily totals 5 years. Visitors can
be offered an opt-out with `optOut()`. Do not claim this makes the app compliant with any law.

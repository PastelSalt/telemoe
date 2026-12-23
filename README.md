# TeleMoe

**Privacy-first, self-hosted analytics that lives inside your own app.** Page views, events and a statistics screen,
stored in your own PostgreSQL or MongoDB. No third-party service, no extra server, no cookies.

[![CI](https://github.com/PastelSalt/telemoe/actions/workflows/ci.yml/badge.svg)](https://github.com/PastelSalt/telemoe/actions/workflows/ci.yml)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-22%2B-brightgreen.svg)
![No runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)

[Quick start](#quick-start) · [With a coding agent](#set-up-with-a-coding-agent) · [Flutter](clients/flutter/README.md) ·
[What is stored](#what-is-stored) · [Is it for you?](#is-telemoe-for-you)

![The TeleMoe statistics screen: visits, page views, bounce rate, pages, referrers, countries, phones and computers,
screen widths, device models and app versions](docs/images/dashboard.png)

<sub>The statistics screen with made-up sample data. It takes your page's font and text colour.</sub>

## Why TeleMoe

- **Your data stays yours.** Events go to a route in your app and into your database. No account, no API key.
- **Nothing extra to run.** It is a package in the app you already deploy, not a second service.
- **Private by default.** No cookie. No IP address or User-Agent string stored. Only the events you declare.
- **Small.** The browser script is under 2 KB gzipped. The Node package has no runtime dependencies.
- **Statistics screen included.** One web component, light or dark, English and Japanese, CSV download.
- **Fits your stack.** Next.js, Astro, Express or Vercel Functions; PostgreSQL (Neon and others) or MongoDB.
- **Websites and apps.** Pages use the browser SDK; Flutter apps use the [Flutter client](clients/flutter/README.md).
- **Made for coding agents.** [AGENTS.md](AGENTS.md) tells yours how to set it up, and what to ask you first.

## Quick start

Your app needs a backend and a PostgreSQL or MongoDB database. In its folder:

```sh
npm install github:PastelSalt/telemoe   # not on the npm registry yet, so install from GitHub
npx telemoe init                        # writes the configuration, endpoint and statistics page
npx telemoe migrate                     # names the database; creates tables or indexes when run again with --yes
npx telemoe check --url http://localhost:3000/api/t    # with your app running
```

`init` knows Astro, Next.js, Express and Vercel, and prints what is left for you: connect your sign-in to the
statistics, and start the browser SDK on your pages. It never overwrites a file.

Just looking? Run the demo, with made-up data and an in-memory database:

```sh
git clone https://github.com/PastelSalt/telemoe.git
cd telemoe
npm install
npm run demo   # then open http://localhost:4180
```

## Set up with a coding agent

Paste this to your agent, in your app's folder:

```
Add TeleMoe (https://github.com/PastelSalt/telemoe) to this app. Follow its AGENTS.md.
```

It installs the package, writes the files, asks before it touches your database and checks that events arrive.

## Use by hand

Create the tables once with `migrations/0001_telemoe.sql`.

```ts
import { neon } from '@neondatabase/serverless';
import { createTeleMoe } from 'telemoe/server';

const sql = neon(process.env.DATABASE_URL!);

export const telemoe = createTeleMoe({
  catalogue: {
    app: 'my_site',
    events: { language_switch: { props: { to: { type: 'enum', values: ['ja', 'en'] } } } },
  },
  query: (text, params) => sql.query(text, params),
  timeZone: 'Asia/Tokyo',
  authorize: (request) => isAdmin(request), // your own sign-in; without it nobody can read statistics
});
```

Mount one path:

```ts
export const GET = telemoe.handle; // Next.js, Astro and other Request/Response frameworks
export const POST = telemoe.handle;

export default telemoe.node; // a plain Vercel function
app.all('/api/t', telemoe.node); // Express
```

In the page, served from the same path, so no build step is needed:

```js
import { init } from '/api/t';
const analytics = init({ endpoint: '/api/t', auto: true }); // counts every page, route changes included
analytics.track('language_switch', { to: 'en' });
```

With a bundler, `import { init } from 'telemoe/browser'` instead. A route change is a change of path: with a router
that keeps the page after `#`, leave `auto` off and call `view()` yourself.

### MongoDB

No tables to create: give `store` instead of `query`, with the app's own `Db`. No driver is added.

```ts
import mongoose from 'mongoose';
import { mongoStore } from 'telemoe/mongodb';

createTeleMoe({ catalogue, store: mongoStore(mongoose.connection.db!), timeZone: 'Asia/Tokyo' });
// or, where the connection is not open yet: mongoStore(async () => (await client).db())
```

`telemoe init` writes this for an app that uses Mongoose or the `mongodb` driver and has no SQL database. It reads
`MONGODB_URI`. The numbers are the same as with PostgreSQL; the tests send both the same requests and compare.
Data is in `telemoe_events`, `telemoe_daily` and `telemoe_salts`. The indexes are made before the first write, or by
`telemoe migrate`. Do not add a TTL index: it would delete events whose day has not been totalled yet. Free and
shared Atlas clusters cannot use disk for a roll-up; in a trial a day of 15,000 visits was fine and one of 60,000
was too big.

## Other sites and installed apps

Only the app's own pages may send events, unless you list who else may:

```ts
createTeleMoe({
  // ...
  allowOrigins: ['https://www.example.com', 'tauri://localhost'], // pages served from somewhere else
  allowApps: ['ShopApp'], // phone or desktop apps, by the start of their User-Agent
});
```

A listed site uses the SDK with the full address (`init({ endpoint: 'https://api.example.com/api/t' })`). Its origin
is exact: scheme, host and port, no wildcard. A listed app posts the [protocol](spec/protocol.md) with a User-Agent
such as `ShopApp/1.0 (Android 15)` and no `Origin`. Neither setting lets anyone read statistics, and neither is
authentication: any script can send these headers, as it can already post to your own pages' endpoint.

Flutter apps have a ready client, which does this for them: [clients/flutter](clients/flutter/README.md).

## Devices

The statistics screen lists visits by **phones and computers** (iPhone, iPad, Android phone, Windows computer, Mac)
and by **screen width** (under 360, 360-389, 390-429, 430-599, 600-1023, 1024-1439 and 1440 or more CSS pixels).
Nothing has to be set up.

The **device model** is off. To collect it, turn it on in both places:

```ts
createTeleMoe({ /* ... */ deviceModels: true }); // the server stores it
init({ endpoint: '/api/t', auto: true, deviceModels: true }); // the page asks the browser for it
```

Only Chrome, Edge, Samsung Internet and their relatives on Android answer, with the maker's code (`SM-A546E`,
`Pixel 8`). No browser tells an iPhone's model, and Firefox tells none. An installed app can send its own as
`context.model`. A rare phone can help to tell who someone is, so it is not stored for a visitor who sends DNT or
Global Privacy Control. These lists, and iPhone or Android phone together, start with the days counted after the
update: older daily totals do not have them.

## Statistics screen

On a page of your admin area:

```html
<telemoe-dashboard endpoint="/api/t"></telemoe-dashboard>
<script type="module" src="/api/t?dashboard"></script>
```

It takes the page's font and text colour, so it follows light and dark. `--telemoe-accent`, `--telemoe-surface`,
`--telemoe-border`, `--telemoe-muted` and `::part(tile | card | chart | button | warning)` change the rest. English
and Japanese (`lang="ja"`); set `element.labels` to rename things.

Each total shows how it changed against the same number of days just before (not for **Today**, which is unfinished).

**Don't count this browser**, at the bottom of the screen, leaves your own visits out. It applies to that browser,
on the same web address as the screen, from the next page load.

The same numbers as JSON: `GET /api/t?stats&days=30`, or `from` and `to`. Only those for whom `authorize` returns `true`.

## What is stored

Page location without query, fragment or identifier-like parts (numbers, IDs, tokens, long random codes; a name in an
address cannot be recognised); with each page view, the referrer host, campaign
tags, device class, browser, system, the group the page's width falls in, language and (if your host supplies it)
country; the device's model, only if you turn that on; a random session code; time
on page; and the events and properties you declare. There is no free-text property type.

- A listed app is stored by its name in place of a browser name, with the system and device class read from its
  User-Agent, and with the version that User-Agent gives (`ShopApp/1.4.2`). The same fields are stored in either
  database.
- No IP address or User-Agent string is stored. No cookie. The only thing kept on the visitor's device is their
  opt-out choice.
- Counting visitors is off by default. When on, it stores a hash that changes daily, and uses it to treat page
  loads less than 30 minutes apart as one visit. That is pseudonymous data, not anonymous data.
- Anyone can send made-up values, so each day keeps at most 1,000 different pages, referrers, campaigns and values
  of one property. The rest are counted together as `(other)`.
- Individual events are kept 90 days, daily totals 5 years. Both are settings. Daily totals hold counts, and time
  spent per event and per property value; nothing about one visit.
- Counts for a kept property stay their full time even if the property or its event is later renamed or removed from
  your list. To remove them on purpose, delete their rows from `telemoe_daily`. A property that is no longer kept
  loses its old counts at the next clean-up.
- The production copy of the app does the daily roll-up and deleting, when it is first used that day. A preview or
  local copy never does, so an app that runs only there keeps its rows.
- Imported history follows the same retention. Its old visit and visitor codes are replaced with new ones.
- DNT and Global Privacy Control switch off the visitor hash, or all recording with `privacySignals: 'drop'`.

Say this, with your own settings, in your app's privacy page. TeleMoe does not make an app compliant with any law
by itself.

## What the numbers mean

- **Time on page** runs only while the page is visible and focused.
- **A view** is counted when the page is first seen (a background tab or prerendered page sends nothing until then),
  and again when it comes back from the back/forward cache.
- **A visit** is one session with a view. With visitor counting off, every full page load starts one, so a site of
  separate HTML pages shows more visits than one that changes pages in the browser.
- Automated browsers and self-declared robots are left out.

The reasons and sources are in [docs/RESEARCH.md](docs/RESEARCH.md).

## Is TeleMoe for you?

**A good fit** if your app has a backend and you want visit statistics that you own, per app, without running or
paying for another service.

**Not yet**, if you need:

- counting for a static site with no backend of its own (TeleMoe needs somewhere to run);
- one screen across many sites (each app has its own);
- funnels, session replay, error or performance monitoring;
- a database other than PostgreSQL or MongoDB, or a backend that is not Node;
- built-in backups (your database's own are what protects the statistics).

If you would rather run one analytics server for many sites, look at [Umami](https://github.com/umami-software/umami)
or [Plausible](https://github.com/plausible/analytics).

**Status:** early (0.1). It runs on the author's own sites. Read [the design](docs/DESIGN.md) for what is and is not
built.

## Documentation

| File | For |
|---|---|
| [AGENTS.md](AGENTS.md) | setting it up, step by step (written for coding agents, readable by people) |
| [clients/flutter](clients/flutter/README.md) | Flutter apps |
| [spec/protocol.md](spec/protocol.md) | writing your own client |
| [docs/DESIGN.md](docs/DESIGN.md) | how it works and why |
| [docs/RESEARCH.md](docs/RESEARCH.md) | how other analytics tools do it, with sources |
| [SECURITY.md](SECURITY.md) | reporting a vulnerability, and notes for apps |

## Develop

```sh
npm install
npm test
npm run typecheck
npm run demo
```

Bug reports and ideas are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). If TeleMoe is useful to you, a star helps
others find it.

## Licence

[MIT](LICENSE). The name is covered separately in [TRADEMARK.md](TRADEMARK.md). If you credit it:
"Telemetry powered by TeleMoe".

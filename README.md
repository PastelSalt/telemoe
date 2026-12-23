<div align="center">

<a href="#quick-start">
  <img src="docs/images/banner.png" alt="TeleMoe: privacy-first analytics that lives inside your own app. A round white mascot with an antenna sits beside two taped screenshots of the statistics screen." width="100%">
</a>

# TeleMoe

**Privacy-first, self-hosted analytics that lives inside your own app** 📡<br>
自分のアプリの中で動く、プライバシー重視のアクセス解析

<sub>By Moeko Works</sub>

<br>

[![Latest release](https://img.shields.io/github/v/release/PastelSalt/telemoe?style=for-the-badge&color=e0699c&label=release)](https://github.com/PastelSalt/telemoe/releases/latest)
[![Quick start](https://img.shields.io/badge/quick%20start-4%20commands-b59ad8?style=for-the-badge)](#quick-start)

[![CI](https://github.com/PastelSalt/telemoe/actions/workflows/ci.yml/badge.svg)](https://github.com/PastelSalt/telemoe/actions/workflows/ci.yml)
![Node 22+](https://img.shields.io/badge/node-22%2B-5fa04e?logo=nodedotjs&logoColor=white)
![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-8ed1b2)
![Browser script under 2 KB](https://img.shields.io/badge/browser%20script-%3C%202%20KB-f2a7c3)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169e1?logo=postgresql&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-47a248?logo=mongodb&logoColor=white)
[![Flutter client](https://img.shields.io/badge/Flutter-client-02569b?logo=flutter&logoColor=white)](clients/flutter/README.md)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-4c8a3f)](LICENSE)
![Statistics screen in Japanese and English](https://img.shields.io/badge/lang-日本語%20%7C%20English-ff9ec7)

[**Quick start**](#quick-start) ·
[Screenshots](#screenshots) ·
[Features](#features) ·
[How it works](#how-it-works) ·
[What is stored](#what-is-stored) ·
[Is it for you?](#is-telemoe-for-you)

</div>

---

## About

Most analytics is a service you send your visitors to. TeleMoe is a package you put **inside the app you already
have**: one route receives the events, your own database keeps them, and a statistics screen sits in your admin area in
your app's own font and colours.

No account, no API key, no second server, no cookie. Tell your coding agent to use it and it sets it up, asking before
it touches your database.

## Screenshots

<table>
  <tr>
    <th width="50%">Light</th>
    <th width="50%">Dark, with your accent colour</th>
  </tr>
  <tr>
    <td><img src="docs/images/light.png" alt="The statistics screen in light colours: visits, page views, bounce rate, average visit and a chart by day"></td>
    <td><img src="docs/images/dark.png" alt="The same screen in dark colours with a pink accent"></td>
  </tr>
</table>

<img src="docs/images/hours-events.png" alt="A grid of the busiest hours by weekday, and two of the app's own events with their properties and time spent" width="100%">

<details>
<summary><b>Every list on the screen</b></summary>

<br>

<img src="docs/images/dashboard.png" alt="Pages, referrers, countries, phones and computers, devices, browsers, systems, screen widths, device models, app versions and languages" width="100%">

</details>

<sub>All screenshots show made-up sample data.</sub>

## Features

### For your visitors

- 🍪 **No cookies.** The only thing kept on their device is their own opt-out choice.
- 🙈 **Nothing to identify them.** No IP address or User-Agent string stored; IDs and tokens are cut out of addresses.
- 🚫 **Their signals count.** Do Not Track and Global Privacy Control switch off visitor counting and phone models,
  or everything with `privacySignals: 'drop'`.
- 🪶 **Light.** A browser script under 2 KB gzipped.

### For you

- 📊 **A statistics screen that is already built.** Visits, page views, bounce rate, time, who is there now, and how
  each changed.
- 📱 **Know your audience.** iPhone, Android phone or computer, screen widths, browsers, languages, countries (if
  your host supplies them) and phone models (if you turn them on).
- 🎯 **Your own events.** Declare them in one file; anything you did not declare is never stored.
- 🗓️ **Five years of trend.** Individual events are kept 90 days, daily totals 5 years.
- 💾 **Take it with you.** CSV download and JSON, from your own database.
- 🌏 **English and 日本語.** Rename any label.

### For developers

- 🤖 **Made for coding agents.** [AGENTS.md](AGENTS.md) tells yours what to do, and what to ask you first.
- 🧩 **Fits your stack.** Next.js, Astro, Express or Vercel Functions; PostgreSQL (Neon and others) or MongoDB.
- 📦 **No runtime dependencies** in the Node package.
- 📲 **Apps too.** A ready [Flutter client](clients/flutter/README.md), and a small [protocol](spec/protocol.md) for
  your own.

## Quick start

Your app needs a backend and a PostgreSQL or MongoDB database. In its folder:

```sh
npm install github:PastelSalt/telemoe   # from GitHub: not on npm yet
npx telemoe init                        # configuration, endpoint, statistics page
npx telemoe migrate                     # again with --yes to create tables
npx telemoe check --url http://localhost:3000/api/t # app running
```

`init` knows Astro, Next.js, Express and Vercel, and prints what is left for you: connect your sign-in to the
statistics, and start the browser SDK on your pages. It never overwrites a file.

### Set up with a coding agent

Paste this to your agent, in your app's folder:

```
Add TeleMoe (https://github.com/PastelSalt/telemoe) to this app. Follow its AGENTS.md.
```

It installs the package, writes the files, asks before it touches your database and checks that events arrive.

### Just looking?

The demo runs on your computer, with made-up data and an in-memory database:

```sh
git clone https://github.com/PastelSalt/telemoe.git
cd telemoe
npm install
npm run demo   # then open http://localhost:4180
```

## How it works

```mermaid
flowchart LR
  page([Web page]) -->|browser SDK| route["/api/t in your app"]
  phone([Flutter app]) -->|Flutter client| route
  subgraph db [Your database]
    events[("Events<br>90 days")] -->|daily roll-up| totals[("Daily totals<br>5 years")]
  end
  route -->|checks and trims| events
  you([You, signed in]) --> screen[Statistics screen]
  screen -->|reads| route
```

| Part | What it is |
|---|---|
| Browser | A small ES module your app serves from `/api/t`, so no build step is needed |
| Server | One handler for Request/Response frameworks, Vercel Functions and Express |
| Storage | PostgreSQL through your own query function, or MongoDB through your own `Db` |
| Screen | The `<telemoe-dashboard>` web component |
| Apps | [Flutter client](clients/flutter/README.md): Android, iOS, desktop and web |
| Tooling | `telemoe init`, `migrate`, `check` and `import` |

## Guides

<details>
<summary><b>Set it up by hand</b></summary>

<br>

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

In the page, served from the same path:

```js
import { init } from '/api/t';
const analytics = init({ endpoint: '/api/t', auto: true }); // counts every page, route changes included
analytics.track('language_switch', { to: 'en' });
```

With a bundler, `import { init } from 'telemoe/browser'` instead. A route change is a change of path: with a router
that keeps the page after `#`, leave `auto` off and call `view()` yourself.

</details>

<details>
<summary><b>MongoDB</b></summary>

<br>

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

</details>

<details>
<summary><b>Other sites and installed apps</b></summary>

<br>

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

</details>

<details>
<summary><b>Devices and phone models</b></summary>

<br>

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

</details>

<details>
<summary><b>The statistics screen</b></summary>

<br>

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

The same numbers as JSON: `GET /api/t?stats&days=30`, or `from` and `to`. Only those for whom `authorize` returns
`true`.

</details>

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
- For a request that is turned away, only a number is kept: how many that day, and why (robot, automated browser,
  left out by the app, other site, unreadable, privacy signal, over the limit). Production only.

Say this, with your own settings, in your app's privacy page. TeleMoe does not make an app compliant with any law
by itself.

## What the numbers mean

- **Time on page** runs only while the page is visible and focused.
- **A view** is counted when the page is first seen (a background tab or prerendered page sends nothing until then),
  and again when it comes back from the back/forward cache.
- **A visit** is one session with a view. With visitor counting off, every full page load starts one, so a site of
  separate HTML pages shows more visits, and more bounces, than one that changes pages in the browser.
- **Daily visitors** are each day's visitors added up, so one person on three days counts three times.
- Automated browsers and self-declared robots are left out. The screen's **Not counted** list says how many requests
  were turned away, and why. A visitor whose browser blocks the statistics is not seen at all.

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

## Project structure

```text
src/          server/, browser/ (the SDK), dashboard/, postgres/, mongodb/, protocol/, cli/
clients/      flutter/, the client for Flutter apps
spec/         the wire format, the event list's schema and shared test fixtures
migrations/   the PostgreSQL tables
tests/        run on an in-memory PostgreSQL, and on real databases when you name one
scripts/      build, demo, and a local server for trying an app client
docs/         design, research and images
```

## Documentation

| File | For |
|---|---|
| [AGENTS.md](AGENTS.md) | setting it up, step by step (written for coding agents, readable by people) |
| [clients/flutter](clients/flutter/README.md) | Flutter apps |
| [spec/protocol.md](spec/protocol.md) | writing your own client |
| [docs/DESIGN.md](docs/DESIGN.md) | how it works and why |
| [docs/RESEARCH.md](docs/RESEARCH.md) | how other analytics tools do it, with sources |
| [CHANGELOG.md](CHANGELOG.md) | what changed |

## Contributing and security

- **Ideas and bugs:** [open an issue](https://github.com/PastelSalt/telemoe/issues).
- **Code:** see [CONTRIBUTING.md](CONTRIBUTING.md). `npm install`, then `npm test` and `npm run typecheck`.
- **Security problems:** please report privately, see [SECURITY.md](SECURITY.md).

If TeleMoe is useful to you, a ⭐ helps others find it.

## Project details

| | |
|---|---|
| **Category** | Developer tool: self-hosted analytics library |
| **Timeline** | December 2026 – present |
| **Status** | Early (0.1), running on the author's own sites |
| **By** | Moeko Works |

## Licence

The code is released under the [MIT Licence](LICENSE). The names "TeleMoe" and "Moeko Works" are covered
separately, see [TRADEMARK.md](TRADEMARK.md). If you credit it: "Telemetry powered by TeleMoe".

<div align="center">
<br>
<sub>📡</sub>
</div>

# TeleMoe research

Four studies: [accuracy and efficiency](#accuracy-and-efficiency), [an audit for room for improvement](#audit) and
[what open-source projects do](#open-source), all 2026-12-22, with the work they lead to planned in
[superpowers/plans/2026-12-22-improvements.md](superpowers/plans/2026-12-22-improvements.md); and
[other platforms](#other-platforms), 2026-12-23.

## Accuracy and efficiency

Done 2026-12-22 against TeleMoe 0.1 (`f65cf6c`). Question: where are TeleMoe's numbers wrong, where does it do
needless work, and what do the browser documentation and established analytics tools do about each, without
collecting anything new about a visitor?

Sources are linked beside the claim they support. Where a page could only be read as a summary, it says so.

### How visits and time are measured elsewhere

| Question | Plausible | Google Analytics 4 | Cloudflare Web Analytics |
|---|---|---|---|
| A visit | Ends after 30 minutes without an action [1] | Ends after 30 minutes of inactivity [2] | A page view arriving from another site or directly [3] |
| Time counts while | The page is visible **and** focused [4] | The page is in focus [5] | not stated |
| A bounce | One page view and no custom event [1] | Not "engaged": under 10 s, no key event, one view [6] | not stated |
| Recognising a visitor | Daily-salted hash of site, address and User-Agent [7] | cookies | not used for visits [3] |

Plausible's tracker code adds three rules that its documentation does not spell out:

- A page restored from the back/forward cache sends a new page view [8].
- A page that is hidden when it loads sends its view only once it becomes visible [8].
- A browser with `navigator.webdriver` set sends nothing [9].

### What the browser documentation says

- **Back/forward cache.** "To include bfcache restores in your pageview count, set listeners for the `pageshow`
  event and check the `persisted` property." Libraries that do not will report fewer page views [10].
- **Prerendering.** A page can run before anyone sees it. Defer analytics until `prerenderingchange` when
  `document.prerendering` is true [11].
- **Sending before the page goes.** The hidden state is "the last reliable time to save app and user data"; `unload`
  should never be used [12]. TeleMoe already sends on `visibilitychange` and `pagehide`.
- **Focus.** `document.hasFocus()` is true when the document "or any element inside the document has focus" [13].
  The HTML standard's focus steps descend into iframes, so a focused embedded player should count (read as a summary
  only) [14].
- **Automation.** `navigator.webdriver` is true while the browser is under remote control [15].
- **Touch devices.** `pointer: coarse` means the main pointer is inaccurate, "such as a finger on a touchscreen" [16].
- **iPad.** Safari on iPad (except iPad mini, at its release) sends the same User-Agent as Safari on macOS [17].
- **Bot names.** The `isbot` list matches `bot` only when it does not follow ` cu`, so that CUBOT phones are not
  taken for robots [18].
- **Revalidation.** A client that sends `If-None-Match` with a matching `ETag` gets `304 Not Modified` and no body
  [19].

### What was wrong or wasteful in TeleMoe

Found by reading `src/`, then measured where it could be (made-up data, in-memory PostgreSQL).

| # | Finding | Effect |
|---|---|---|
| 1 | The session code lives in one page's memory, so every full page load started a new visit | On a site with separate HTML pages, visits and bounces were overstated and pages per visit understated |
| 2 | A tab left open kept its session for any length of time | Two visits hours apart counted as one |
| 3 | Time counted whenever the tab was visible, focused or not | Time on page overstated (a window left open beside other work) |
| 4 | A restore from the back/forward cache counted time but no view | Page views understated |
| 5 | A view was sent even if the page was never shown (background tab, prerender) | Page views overstated |
| 6 | Automated browsers counted unless their User-Agent said so; CUBOT phones were dropped as robots | Both directions |
| 7 | Device came from window width; iPads that say "Macintosh" were listed under macOS | A narrow desktop window counted as a phone |
| 8 | Every new server instance ran the day's housekeeping again: 7 queries before answering its first event | Slower first request; needless database wake-ups on serverless |
| 9 | A five-year statistics page fetched every daily row and added them up in the server | 299,303 rows, 3.6 s on the test machine |
| 10 | The browser script was sent whole each time it was re-fetched | 2,228 bytes instead of none |
| 11 | Device, browser, system, language and country were stored on every event, though only views are counted by them | Stored more than was used |

### Decisions

**Adopted**

1. With visitor counting on, a page load by the same daily visitor code within 30 minutes of their last event joins
   that visit [1][2]. This uses the code TeleMoe already makes; nothing new is collected and nothing is stored on
   the device. With visitor counting off, or when the browser sends DNT or GPC, no link is made and each page load
   stays a visit.
2. The next view after more than 30 minutes away from the page starts a new visit [1][2]. The change waits for a
   view, so that no visit exists without one.
3. Time counts only while the page is visible and focused [4][5]. Losing focus pauses the clock and sends nothing,
   so it costs no extra request.
4. A back/forward cache restore is a new view [8][10].
5. Nothing is sent for a page that has not been shown [8][11].
6. Automated browsers send nothing [9][15]. The server's robot list excludes CUBOT [18] and adds common HTTP
   libraries and uptime checkers.
7. Device comes from the pointer [16] and the screen's shorter side (under 600 CSS pixels is a phone, TeleMoe's own
   threshold); a "Macintosh" tablet is listed as iOS [17].
8. A new server instance asks once whether the day's housekeeping is done.
9. The database adds up the daily totals, and the statistics queries run at the same time.
10. The browser and dashboard scripts carry an `ETag` [19].
11. Visit facts are stored on views only.

**Not adopted**

| Idea | Why not |
|---|---|
| Count a bounce only for visits that did nothing else or left within 10 s [1][6] | A change of definition, not a correction. Copied history was counted the old way, so the trend would jump. Worth deciding separately: on a one-page site "one view" says little. |
| Stop the clock after some minutes without input | Neither Plausible nor GA4 does [4][5], and it would cut off video watching and long reading. |
| Remember the session in `sessionStorage` | It would fix visits with visitor counting off, but TeleMoe's promise is that it stores nothing but the opt-out. |
| Use the referrer to mark page loads from inside the site, as Cloudflare does [3] | Needs a new column and a second meaning of "visit". Worth revisiting for apps without visitor counting. |
| Add the `isbot` package | The served code has no runtime dependencies. |
| Skip a repeated view of the same address [8] | The app calls `view()` itself and may map different pages to one route shape. |

### Measured before and after

The same made-up data on the same machine (`f65cf6c` against this change).

| | Before | After |
|---|---|---|
| Five-year statistics: time, median of 5 | 3,594 ms | about 900 ms |
| Five-year statistics: rows sent from the database | 299,303 | 5,639 |
| Queries for the first event on a new instance, later the same day | 7 | 2 |
| Re-fetching the unchanged browser script | 200, 2,228 bytes | 304, 0 bytes |
| Stored size of an event that is not a view | 113 bytes | 92 bytes |
| Browser script, gzipped (limit 3 KB) | 1,169 bytes | 1,473 bytes |

The accuracy changes (findings 1 to 7) are checked by tests that failed before them. How much they move a real
site's numbers can only be seen once a site runs this version.

### Limits of these results

- The history a site copies in was measured by the old trackers' rules. After the switch, expect fewer visits and
  bounces on multi-page sites, less time per visit, and a few more page views.
- Two people behind one address with the same browser, within 30 minutes, are counted as one visit. Plausible's
  hash has the same limit [7].
- Robot filtering by User-Agent only stops robots that say what they are.
- A page that calls no new view after 30 minutes away keeps its visit. Embedded frames that hold focus while the
  whole window loses it keep the clock running until the page is hidden.
- Timings come from PGlite on one machine. They compare before and after; they are not production figures.

### Sources

1. <https://plausible.io/docs/metrics-definitions>
2. <https://support.google.com/analytics/answer/9191807>
3. <https://developers.cloudflare.com/web-analytics/data-metrics/high-level-metrics/>
4. <https://github.com/plausible/analytics/blob/master/tracker/src/engagement.js>
5. <https://support.google.com/analytics/answer/11109416>
6. <https://support.google.com/analytics/answer/12195621>
7. <https://plausible.io/data-policy>
8. <https://github.com/plausible/analytics/blob/master/tracker/src/autocapture.js>
9. <https://github.com/plausible/analytics/blob/master/tracker/src/track.js>
10. <https://web.dev/articles/bfcache>
11. <https://developer.mozilla.org/en-US/docs/Web/API/Document/prerendering>
12. <https://developer.chrome.com/docs/web-platform/page-lifecycle-api>
13. <https://developer.mozilla.org/en-US/docs/Web/API/Document/hasFocus>
14. <https://html.spec.whatwg.org/multipage/interaction.html#has-focus-steps>
15. <https://w3c.github.io/webdriver/#interface>
16. <https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/pointer>
17. <https://webkit.org/blog/9674/new-webkit-features-in-safari-13/>
18. <https://github.com/omrilotan/isbot/blob/main/src/patterns.json>
19. <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag>

## Audit

A second pass over the whole repository, after the changes above, looking for what could be better. Each finding was
reproduced against the built package with made-up data unless it says "read". The table and the findings describe the
code as audited. **Fixed since, on 2026-12-22: A1, A2, A3 and A7** (Tasks 1 to 4 of the plan), and in a later security check **A5**
(tokens and random codes; a person's name in an address is still stored), **A6** (a ceiling per day) and **A14**.
The rest are open.

**Kind of component:** an HTTP handler embedded in other apps, with a browser script, a statistics screen and a setup
and import command line.

| Area | Verdict | Note |
|---|---|---|
| Input validation | OK | Capped body, strict catalogue, parameterised SQL, table names checked |
| Statistics access | Gap | Closed by default, but any truthy answer opens it (A7) |
| Screen output | OK | Visitor text is added as text; CSV formulas are neutralised |
| Error handling | OK | A stable outcome code per request; nothing is thrown into the page |
| Data safety | **Risk** | Three ways to lose history (A1 to A3) |
| Repeat safety | Gap | Maintenance repeats safely; import is not atomic (A3); events have no identity, so a repeated request counts twice (read) |
| Queries | Gap | No unbounded lists or N+1; one missing index (A9) |
| Observability | Gap | Dropped events are reported only to the sender (A4) |
| Extra complexity | OK | No runtime dependencies; nothing found that does not earn its place |

### Findings, most serious first

| # | Finding | Evidence | Where |
|---|---|---|---|
| A1 | **Any copy of the app that can reach the database may delete production history.** Maintenance runs in preview, development and local copies too, with that copy's catalogue, retention and time zone | One visit to a development copy with an empty catalogue and shorter retention removed the production breakdowns and old totals | `server/index.ts:137`, `postgres/store.ts:103` |
| A2 | **Renaming or removing an event deletes its kept breakdowns** older than 90 days, permanently | 40 counted, then 0 after the event left the catalogue | `postgres/store.ts:138` |
| A3 | **Running `import` again can erase imported history.** It deletes every imported day, then copies what the old tables hold now, with no transaction | 10 days became 3 after the old tables were pruned, and 2 with an earlier `--before` | `cli/import.ts:362` |
| A4 | **One client can stop all recording** in a freshly set up app: `init` sets no `clientIp`, so everyone shares one limit, and dropped events are not logged or counted | A real visitor got `dropped:limit` after 80 requests from someone else | `server/index.ts:90`, `cli/init.ts:108` |
| A5 | **Secrets in path segments are stored.** Only digits, UUIDs and long hexadecimal become `:id` | `/reset/<signed token>`, `/invite/<random code>` and `/user/<name>` were kept as written | `protocol/location.ts:4` |
| A6 | Made-up page addresses, referrers and campaigns are accepted without a ceiling, and grow the daily totals | 200 invented pages from one address in one window | `server/index.ts:90` |
| A7 | `authorize` returning a refusal **object** opens the statistics. `telemoe check` would report it | Status 200 with `authorize: () => ({ status: 401 })` | `server/index.ts:189` |
| A8 | `init` tells apps that change pages in the browser to call `view()` once, so later pages are not counted | Read | `cli/init.ts:195` |
| A9 | With visitor counting, storing an event scans a day of events | 46 ms at 50,000 events a day, 2 ms with an index on the visitor code | `postgres/store.ts`, `migrations/` |
| A10 | No continuous integration; tests use only PGlite and a simulated browser, never the `pg`, Neon or `postgres` drivers | Read | |
| A11 | Only same-origin web apps with PostgreSQL can use it: not a front end on another origin, and not a phone app | Read | `server/index.ts:80` |
| A12 | Statistics screen: no comparison with the previous period; 10 of up to 50 rows with no way to see the rest; changing range blanks the screen; no retry button after a failed load; "Today" is a single bar; the heat map does not name its time zone | Read; layout checked at desktop and 375 px | `dashboard/index.ts:154`, `:209` |
| A13 | Installing from GitHub builds on the installer's machine, which needs the development tools | A fresh install took 25 s here with a warm cache; the app receives 353 KB | `package.json` |
| A14 | **One request could use a quarter to half a second of server time**, before the rate limit applied: two patterns slow down sharply on long text | 262 ms for a 16 KB address of slashes; 406 ms for a 64 KB User-Agent | `protocol/location.ts`, `server/classify.ts` |

Not looked at: a live database, the real drivers, the prepared apps in a browser, the screen's styles and wording.

## Open source

What established self-hosted analytics projects do about the same problems, read from their source code on 2026-12-22.
No code was copied; only ideas are used.

| Project | Commit read | Licence |
|---|---|---|
| [Plausible](https://github.com/plausible/analytics) | `5fbe552076` | AGPL-3.0 |
| [Umami](https://github.com/umami-software/umami) | `71b7be5424` | MIT |
| [GoatCounter](https://github.com/arp242/goatcounter) | `c031008a8d` | EUPL 1.2, modified |
| [Counterscale](https://github.com/benvinegar/counterscale) | `de70cac29a` | MIT |

### What to take

| Topic | What they do | Where | For TeleMoe |
|---|---|---|---|
| Importing history | Plausible cuts an import off where its own collection starts, skips date ranges an earlier import already filled, and on failure removes only that import's rows | `lib/plausible/imported.ex` (`clamp_dates`, `get_cutoff_date`), `lib/workers/import_analytics.ex` | Never replace an imported day unless asked, and write each day completely or not at all (A3) |
| Retention | GoatCounter keeps the retention period with the site in the database, 31 days to 5 years, and deletes inside one transaction | `settings.go`, `site.go` (`DeleteOlderThan`) | Its one server owns the data. TeleMoe runs in every copy of an app, so only the production copy should do housekeeping (A1) |
| Refused traffic | Plausible limits each site and counts what it drops, by reason | `lib/plausible/site/gate_keeper.ex`, `lib/plausible/ingestion/counters.ex` | At least log when the limit drops events (A4) |
| Pages changed in the browser | Umami hooks `pushState`, `replaceState` and `popstate`, and ignores an unchanged address and back/forward that only moves the `#` part. Counterscale hooks `pushState` and `popstate` | Umami `src/tracker/index.ts`, Counterscale `packages/tracker/src/lib/instrument.ts` | An `auto` option that does the same (A8) |
| Not counting the owner | GoatCounter and Umami let a browser opt itself out with a flag in local storage | `public/count.js` (`skipgc`), `src/tracker/index.ts` (`umami.disabled`) | `optOut()` exists but nothing calls it: a button on the statistics screen |
| Other origins | Umami and GoatCounter accept any origin | `next.config.ts`, `handlers/count.go` | If an app ever needs it, a list of allowed origins, never `*` (A11) |
| Visits | Umami ends a visit after 30 minutes and remembers it in a signed token held by the browser; GoatCounter keeps sessions for 8 hours in memory; Plausible keeps the previous day's salt so a visit survives midnight | `src/lib/collection-session.ts`, `memstore.go`, `lib/plausible/session/salts.ex` | TeleMoe's 30 minutes matches Umami. Totals are per day, so joining across midnight is not worth it |
| Private addresses | In the ingest code read, Umami and GoatCounter store the path as sent | `src/app/api/send/route.ts`, `handlers/count.go` | Keep TeleMoe's masking and extend it to tokens (A5) |

### What not to take

| Idea | Why not |
|---|---|
| Umami's `identify` and its own visitor ids | TeleMoe keeps no lasting identifier |
| Counterscale's `Last-Modified` trick, which counts visits through the browser's cache | It keeps a counter about the visitor on their device (`packages/server/app/analytics/collect.ts`) |
| Plausible's blocking of data-centre addresses and referrer spam lists | Needs list files that have to be kept current; revisit if junk shows up |
| Automation markers beyond `navigator.webdriver` (GoatCounter checks for PhantomJS, Nightmare and Selenium) | Little gain for the bytes; the server already drops bot user agents |

Not read: Matomo, PostHog, Ackee, Shynet. Only the files named above were read, not whole projects.

## Other platforms

Since this study: the Flutter client (`clients/flutter`), app versions and macOS apps are built. The tables below say
what was true at `851c878`.

Done 2026-12-23 against `851c878`. Question: what would it take to use TeleMoe from phone apps, desktop apps and
servers that are not Node?

**Answer: share the protocol, not the code.** A platform needs something that *sends* (a small client), and at most one
server. Nothing has to be rewritten in another server language, and no shared native core is worth building: Aptabase,
an open-source analytics for apps, has separate Flutter, Tauri, Swift and Kotlin SDKs that share only the JSON they
send.

### Clients

| Platform | Today | What is left to do |
|---|---|---|
| Websites, any framework | `telemoe/browser` | nothing |
| Tauri 2 | the browser SDK inside the window | bundle `telemoe/browser`; list `http://tauri.localhost` (Windows, Android) and `tauri://localhost` (macOS, Linux); add the server to the CSP `connect-src` |
| Capacitor | the browser SDK | list `https://localhost` (Android) and `capacitor://localhost` (iOS) |
| Electron | the browser SDK | serve the window from a custom protocol and list that origin. A `file://` window is refused, rightly: `null` is also what any sandboxed frame sends |
| Flutter, native Android or iOS | no client | write one (Dart first): a session in memory, a queue, `view(screen)`, `track()`, time on screen from `AppLifecycleListener`, sent with a listed `User-Agent` |
| Flutter web | no client | the Dart client, sending as a page: a browser does not let it choose its `User-Agent` |

The built server accepts each of those origins when listed, and a listed app name. It drops Dart's default agent
(`dropped:origin`) and `okhttp` and `Java` agents (`dropped:bot`), so a client must name itself. No page read says
what `Origin` a Tauri or Capacitor window really sends with `fetch` or `sendBeacon`: try each on a real build.

### What an app client needs that TeleMoe does not do yet

1. **macOS apps are counted as "Other".** The system is read from the `User-Agent`, and `(macOS 15)` is not matched;
   Android, iOS and Windows are.
2. **Events kept while offline get the wrong time.** `ago_ms` stops at 10 minutes, so anything older is dated 10
   minutes ago. Aptabase's Flutter SDK saves events to disk and sends the phone's clock. Better here: keep them in
   memory only and drop what is older than 10 minutes.
3. **No app version and no system version.** The protocol has no field for either, so two builds look alike.
   Aptabase sends both. A `context.version` field would be an additive change.
4. **The language must be written `en-US`.** Dart's `en_US` and three-part tags are not stored, so the client has to
   reshape them.

An installed iOS app can tell the iPhone model, which no browser can: `device_info_plus` has `modelName`
("iPhone 16 Pro"), and Aptabase's Swift SDK sends the machine code. `context.model` accepts either, with
`deviceModels` on.

### Servers

| Choice | Work | Keeping it right |
|---|---|---|
| Port the server half to each language (PHP, Java, Python) | about 800 lines each, plus the SQL | every change made once per language; `fixtures/` checks ingestion only |
| **One small Node collector beside the app** | a few files, reusing this package | one code base |

With a collector, pages post to it directly (`allowOrigins`, bundling `telemoe/browser`). For statistics the app's
own backend checks who is signed in, then asks the collector with a secret header that `authorize` checks. That
forwarding route is all the other language has to write. The collector can use the app's database. This has not been
built or tried.

If a Laravel package is wanted anyway: routes in `routes/api.php` are outside the CSRF check, and a package adds its
own with `loadRoutesFrom` and `publishesMigrations`.

### App stores

An app published on Google Play or the App Store must declare these statistics, though they are first-party and have no
advertising identifier. Google: "App interactions", for analytics; data tied to a random code still counts. Apple:
"Product Interaction"; it is not "tracking" in Apple's sense. Whether reading the model on iOS needs a privacy
manifest entry could not be read.

### Sources

Read on 2026-12-23; some long pages only as summaries, the Tauri origins and Capacitor's two origins among them
(Capacitor's page gives the schemes, not the whole origin).

- [Aptabase Flutter](https://github.com/aptabase/aptabase_flutter), [Tauri](https://github.com/aptabase/tauri-plugin-aptabase),
  [Swift](https://github.com/aptabase/aptabase-swift), [Kotlin](https://github.com/aptabase/aptabase-kotlin)
- Tauri [configuration](https://v2.tauri.app/reference/config/) and [CSP](https://v2.tauri.app/security/csp/),
  [Capacitor configuration](https://capacitorjs.com/docs/config),
  [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)
- [AppLifecycleListener](https://api.flutter.dev/flutter/widgets/AppLifecycleListener-class.html),
  [Dart `userAgent`](https://api.dart.dev/dart-io/HttpClient/userAgent.html),
  [`IosDeviceInfo`](https://pub.dev/documentation/device_info_plus/latest/device_info_plus/IosDeviceInfo-class.html)
- Laravel [CSRF](https://laravel.com/docs/13.x/csrf) and [packages](https://laravel.com/docs/13.x/packages)
- [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469),
  [Apple App Privacy details](https://developer.apple.com/app-store/app-privacy-details/)

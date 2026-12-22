# Research: more accurate numbers, less work

Done 2026-12-22 against TeleMoe 0.1 (`f65cf6c`). Question: where are TeleMoe's numbers wrong, where does it do
needless work, and what do the browser documentation and established analytics tools do about each, without
collecting anything new about a visitor?

Sources are linked beside the claim they support. Where a page could only be read as a summary, it says so.

## How visits and time are measured elsewhere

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

## What the browser documentation says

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

## What was wrong or wasteful in TeleMoe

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

## Decisions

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

## Measured before and after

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

## Limits of these results

- The history a site copies in was measured by the old trackers' rules. After the switch, expect fewer visits and
  bounces on multi-page sites, less time per visit, and a few more page views.
- Two people behind one address with the same browser, within 30 minutes, are counted as one visit. Plausible's
  hash has the same limit [7].
- Robot filtering by User-Agent only stops robots that say what they are.
- A page that calls no new view after 30 minutes away keeps its visit. Embedded frames that hold focus while the
  whole window loses it keep the clock running until the page is hidden.
- Timings come from PGlite on one machine. They compare before and after; they are not production figures.

## Sources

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

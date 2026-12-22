# TeleMoe Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the ways TeleMoe can lose history, close the accuracy and abuse gaps, then make it quicker, tested against a real database and easier to read.

**Architecture:** Every change stays inside the existing pieces: maintenance (`src/postgres/store.ts`), the handler (`src/server/index.ts`), the import and setup commands (`src/cli/`), the browser script and the statistics screen. No new runtime dependency and no new table.

**Tech Stack:** TypeScript, Node 22+, PostgreSQL (PGlite in tests), Vitest, happy-dom, esbuild.

**Spec:** `docs/DESIGN.md`; the findings (A1 to A13) and the reasons are in `docs/RESEARCH.md`, sections "Audit" and "Open source".

## Global Constraints

- Node 22+, TypeScript, no runtime dependencies.
- Every `query` call is one statement. No transactions: the Neon HTTP driver must keep working.
- The browser SDK writes no cookie and no storage except the opt-out flag `telemoe:optout`, and is at most 3 KB gzipped.
- A change to what is collected or stored needs a fixture in `spec/fixtures` and the README's privacy section.
- `src/server/*.generated.ts` are written by the build. Do not edit them.
- No writes to a live database without the owner's yes. Tests use PGlite or a throwaway database.
- Work on branch `accuracy-and-efficiency`. Commit after each task; never push or merge without the owner's yes.
- Run one heavy job at a time. Full check: `npm test` and `npm run typecheck`, both clean.

## Review Focus

1. A preview or local copy, with another event list, time zone or retention, connected to the production database: it records, and changes nothing that production stored.
2. An import interrupted halfway, then run again: each day is either wholly copied or untouched, and the second run finishes the rest.
3. An event or property renamed months after launch: the old kept counts stay.
4. An app that already calls `view()` on every route change and then turns on `auto`: one view per page, not two.
5. A long but ordinary address such as a blog slug with a year in it: stored as written, not masked as a token.

## Decisions for the owner

Each has a default, so the work can start without an answer.

| | Question | Default |
|---|---|---|
| D1 | Cap how many different pages, referrers and campaigns are kept per day (Task 7)? Beyond the cap they are counted together as `(other)` | 1,000 |
| D2 | Does any app need TeleMoe from a front end on another address, or from a phone app? | No: not built |
| D3 | Should a bounce stay "a visit with one page view"? (left open by the research) | Yes |

## Order

Tasks 1 to 4 come before any site goes live: until then nothing can be lost. After a push, the four prepared sites need their pinned TeleMoe commit updated.

---

## Phase 1: history cannot be lost

### Task 1: Only the production copy does the housekeeping (A1)

**Files:** Modify `src/server/index.ts` (`maintainWhenDue`), `docs/DESIGN.md`, `README.md`. Test: `tests/server.test.ts`.

**Interfaces:** `maintainWhenDue()` returns at once unless `environment === 'production'`. The public `telemoe.maintain()` still runs when the app calls it.

- [x] **Step 1: Failing test**

```ts
it('only the production copy does the housekeeping', async () => {
  await db.query(`insert into telemoe_daily (app, day, metric, value) values ('demo', '2019-01-01', 'views', 5)`, []);
  const old = async () => (await db.all('telemoe_daily')).filter((r) => r.metric === 'views').length;
  await make({ environment: 'development' }).handle(view());
  await make({ environment: 'preview', authorize: () => true }).handle(new Request('https://app.test/api/t?stats'));
  expect(await old()).toBe(1);
  await make().handle(view());
  expect(await old()).toBe(0);
});
```

- [x] **Step 2:** `npm test -- tests/server.test.ts`. Expected: FAIL, the first count is 0.
- [x] **Step 3:** Add the environment check as the first line of `maintainWhenDue`.
- [x] **Step 4:** Run the test again. Expected: PASS.
- [x] **Step 5:** State in DESIGN.md and README.md that retention and daily totals are applied by the production copy. Commit: `fix: only the production copy rolls up and deletes`.

### Task 2: Editing the event list keeps old breakdowns (A2)

**Files:** Modify `src/protocol/catalogue.ts`, `src/postgres/store.ts`, `src/server/index.ts`, `src/cli/import.ts`, `README.md`. Test: `tests/storage.test.ts` (or `server.test.ts`), `tests/import.test.ts`. Fixture: `spec/fixtures`.

**Interfaces:**
- `droppedProps(catalogue: Catalogue): string[]` beside `keptProps`: declared `event.prop` names that are not kept.
- `Maintenance` gains `droppedProps: string[]`.
- Marker rows: `(app, day '1970-01-01', metric '_kept', dimension 'event.prop', value 1)`.

- [x] **Step 1: Failing tests**

```ts
it('keeps the kept breakdowns of an event that was removed from the list', async () => {
  await db.query(`insert into telemoe_daily (app, day, metric, dimension, value) values
    ('demo', '2026-05-01', 'prop', 'language_switch.to=ja', 40),
    ('demo', '2026-05-01', 'prop', 'video_play.video=7', 9)`, []);
  await make().maintain();
  await make({ catalogue: { app: 'demo', events: {} } }).maintain();
  const rows = (await db.all('telemoe_daily')).filter((r) => r.metric === 'prop');
  expect(rows.map((r) => r.dimension)).toEqual(['language_switch.to=ja']);
});
```

Second test: after `maintain()`, a catalogue where `language_switch.to` has `keep: false` leaves no `prop` row.
Third test, in `import.test.ts`: `seed()`, then `maintain()`, then `run({ apply: true })` copies the same number of days as without `maintain()`.

- [x] **Step 2:** Run both files. Expected: the first FAILs with `[]`.
- [x] **Step 3:** In `runMaintenance`, before the property delete: insert a marker for each kept property (`on conflict do nothing`), delete the markers of dropped ones, then delete old `prop` and `prop_ms` rows whose property has no marker. Exclude `_kept` from the `dailyFrom` delete, and from `ownFirstDay` in `import.ts` (`d.metric not in ('_rolled', '_kept')`), or a 1970 marker would look like TeleMoe's first day.
- [x] **Step 4:** Run the tests. Expected: PASS. An existing test that counts every `telemoe_daily` row now has to leave `_kept` rows out.
- [x] **Step 5:** Add the fixture, say in the README that kept counts outlive a rename, and that removing them on purpose is a manual delete. Commit: `fix: kept breakdowns survive catalogue edits`.

### Task 3: Importing again cannot erase history (A3)

**Files:** Modify `src/cli/import.ts`, `src/cli/index.ts`, `AGENTS.md`. Test: `tests/import.test.ts`.

**Interfaces:**
- `ImportOptions` gains `replace?: boolean`; the command gains `--replace`.
- `ImportReport` gains `skipped: string[]`: days already imported that are left alone.

- [x] **Step 1: Failing tests**

```ts
const totals = () => db.query('select day::text, metric, dimension, value from telemoe_daily order by 1, 2, 3', []);

test('running again keeps days the old tables no longer have', async () => {
  await seed();
  await run({ apply: true });
  const first = await totals();
  await db.db.exec('delete from analytics_daily; delete from analytics_events');
  await run({ apply: true });
  await run({ apply: true, replace: true });
  expect(await totals()).toEqual(first);
});
```

Also: after a first import, a plain second run reports every day in `skipped` and changes no row; `replace: true` after deleting one old day keeps that day and rewrites the others; a `query` that throws on the second day's write leaves the second day absent and the first complete, and a following run completes it.

- [x] **Step 2:** `npm test -- tests/import.test.ts`. Expected: FAIL, totals are empty.
- [x] **Step 3:** Skip days that carry `legacy:imported` unless `replace`. Write one statement per day, with data-modifying CTEs that: upsert the day's totals, delete that day's totals not among them, delete that day's `old:` events (day cut in `map.timeZone`) and insert the new ones. Upsert, do not delete and re-insert the same key in one statement. Remove the three whole-history writes.
- [x] **Step 4:** Run the tests. Expected: PASS, including the existing import tests.
- [x] **Step 5:** Print `skipped` in the command, document `--replace`. Commit: `fix: import adds days and never clears what it cannot rewrite`.

### Task 4: Statistics open only for a plain yes (A7)

**Files:** Modify `src/server/index.ts` (`stats`). Test: `tests/server.test.ts`.

- [x] **Step 1: Failing test**

```ts
it('opens the statistics only for a plain yes', async () => {
  for (const answer of [{ status: 401 }, 'no', 1]) {
    const telemoe = make({ authorize: () => answer as never });
    expect((await telemoe.handle(new Request('https://app.test/api/t?stats'))).status).toBe(403);
  }
});
```

- [x] **Step 2:** Run it. Expected: FAIL with 200.
- [x] **Step 3:** Compare the awaited answer with `!== true`. The four prepared sites already return booleans.
- [x] **Step 4:** Run it. Expected: PASS. Commit: `fix: authorize must return true`.

---

## Phase 2: accurate numbers, harder to abuse

### Task 5: One client cannot silence a fresh setup (A4)

**Files:** Modify `src/cli/init.ts` (`serverModule`, `nextSteps`), `src/server/index.ts`, `AGENTS.md`. Test: `tests/cli.test.ts`, `tests/server.test.ts`.

- [x] **Step 1:** Confirm in Vercel's request-header documentation that `x-real-ip` is set by the platform and cannot be set by the visitor.
- [x] **Step 2: Failing tests.** `init` on a Vercel project writes a module containing `clientIp: (headers) => headers.get('x-real-ip') ?? ''`. For other hosts, `next` contains a step naming `clientIp`. In the server, twelve requests of 25 views with `clientIp` set and `console.warn` spied: the warning is logged exactly once and contains `over the limit`.
- [x] **Step 3:** Write the line for Vercel, add the step for other hosts (the header their trusted proxy sets), and warn at most once per five minutes per instance. No database write for a refused request.
- [x] **Step 4:** Tests pass. Commit: `fix: per-visitor limit by default on Vercel, and say when events are dropped`.

### Task 6: Tokens in addresses are masked (A5)

**Files:** Modify `src/protocol/location.ts`, `spec/protocol.md`, `README.md`, `AGENTS.md`. Test: `tests/protocol.test.ts`. Fixture: `spec/fixtures`.

**Interfaces:** `cleanLocation` keeps its signature. A segment also becomes `:id` when it starts with `eyJ` and has 20 or more characters, or has an unbroken run of 16 or more letters and digits with at least two of each.

- [x] **Step 1: Failing test**

```ts
it('masks tokens and leaves ordinary long addresses', () => {
  expect(cleanLocation('/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9')).toBe('/reset/:id');
  expect(cleanLocation('/invite/Xk9fQ2mP7vLr4TzW8aBc')).toBe('/invite/:id');
  for (const path of ['/blog/my-guide-to-2026-releases', '/wiki/internationalization2', '/Release-Notes-For-Version-2'])
    expect(cleanLocation(path)).toBe(path);
});
```

- [x] **Step 2:** Run it. Expected: FAIL.
- [x] **Step 3:** Extend the segment test.
- [x] **Step 4:** Run it. Expected: PASS.
- [x] **Step 5:** In AGENTS.md, have the agent look for routes that hold names or codes and pass the SDK's `location` option for them: no rule can recognise a person's name. Commit: `feat: mask tokens in page addresses`.

### Task 7: Daily totals have a ceiling (A6, decision D1)

**Files:** Modify `src/postgres/store.ts` (the roll-up insert). Test: `tests/storage.test.ts`. Fixture, README.

- [x] **Step 1: Failing test.** Insert 1,002 production views of different pages on a finished day, run `maintain()`: the day has 1,001 `location` rows, one of them `(other)`, and their values add to 1,002.
- [x] **Step 2:** Run it. Expected: FAIL with 1,002 rows.
- [x] **Step 3:** Rank `location`, `referrer` and `campaign` rows by value within day and metric; sum those past 1,000 into `(other)` before inserting.
- [x] **Step 4:** Run it. Expected: PASS. Commit: `feat: cap distinct pages, referrers and campaigns per day`.

Done with Task 7: the ceiling also covers the values of one property (the same hole), and an address or User-Agent
longer than 1024 characters is refused or cut before any pattern runs over it (audit A14).

### Task 8: Pages changed in the browser are counted (A8)

**Files:** Modify `src/browser/index.ts`, `src/cli/init.ts` (the step for `next` and `astro`), `README.md`, `docs/DESIGN.md`. Test: `tests/browser.test.ts`.

**Interfaces:** `Options.auto?: boolean`. With it, `init` counts the current page and every change of path made by `pushState`, `replaceState` or back and forward. `view()` still works. `stop()` restores the two history methods.

- [x] **Step 1: Failing test**

```ts
it('counts each new path by itself with auto', async () => {
  history.replaceState({}, '', '/');
  start({ auto: true });
  history.pushState({}, '', '/a');
  history.replaceState({}, '', '/a?x=1');
  history.pushState({}, '', '/a#top');
  history.pushState({}, '', '/b');
  await vi.advanceTimersByTimeAsync(5000);
  expect((await events()).filter((e) => e.name === 'view').map((e) => e.location)).toEqual(['/', '/a', '/b']);
});
```

Also: with `auto`, calling `view()` right after `pushState` for the same page adds no second view; after `stop()`, `pushState` adds none.

- [x] **Step 2:** Run it. Expected: FAIL, no views.
- [x] **Step 3:** Wrap both history methods and listen for `popstate`; compare the new `here()` with the current page before counting.
- [x] **Step 4:** Tests pass, including the size test (3 KB).
- [x] **Step 5:** Commit: `feat: auto page views for apps that change pages in the browser`.

### Task 9: The owner can leave their own visits out

**Files:** Modify `src/dashboard/index.ts`, `src/dashboard/labels.ts`, `README.md`. Test: `tests/dashboard.test.ts`.

- [x] **Step 1: Failing test.** The loaded dashboard has a button "Don't count this browser". Clicking it sets `localStorage['telemoe:optout']` to `'1'` and relabels it "Count this browser again"; clicking again removes the key.
- [x] **Step 2:** Run it. Expected: FAIL, no button.
- [x] **Step 3:** Add the button in the footer row, with English and Japanese labels. It takes effect on the next page load, and only for pages on the same address.
- [x] **Step 4:** Tests pass. Commit: `feat: leave this browser out from the statistics screen`.

---

## Phase 3: quicker, and tested against a real database

### Task 10: Index for joining visits (A9)

**Files:** Modify `migrations/0001_telemoe.sql`, `docs/DESIGN.md`. Test: `tests/storage.test.ts`.

- [x] **Step 1: Failing test.** `select indexname from pg_indexes where tablename = 'telemoe_events'` includes `telemoe_events_visitor`.
- [x] **Step 2:** Add `create index if not exists telemoe_events_visitor on telemoe_events (app, visitor, occurred_at) where visitor is not null;`.
- [x] **Step 3:** Test passes. Measured on 50,000 events in a day, storing one batch went from 46 ms to 2 ms.
- [x] **Step 4:** Commit: `perf: index visitor codes`.

### Task 11: Continuous integration and a real driver (A10)

**Files:** Create `.github/workflows/ci.yml`, `tests/postgres.test.ts`. Modify `package.json` (`pg` as a development dependency), `package-lock.json`.

- [ ] **Step 1:** Write `tests/postgres.test.ts`, skipped unless `TELEMOE_TEST_DATABASE_URL` is set: `connect()` and `migrate()` from `src/cli/db.ts`, one view through `createTeleMoe`, `maintain()`, and `summary()` for today shows one view.
- [ ] **Step 2:** Workflow: on push and pull request, Node 22 and 24, `npm ci`, `npm test`, `npm run typecheck`, with a `postgres` service providing the variable.
- [ ] **Step 3:** `npm test` passes locally with the new test skipped. The workflow itself is verified on the first push. The Neon driver needs a live Neon database and stays untested here.
- [ ] **Step 4:** Commit: `ci: test on Node 22 and 24 and on real PostgreSQL`.

---

## Phase 4: the statistics screen (A12)

### Task 12: Loading, failing and long lists

**Files:** Modify `src/dashboard/index.ts`, `labels.ts`, `styles.ts`. Test: `tests/dashboard.test.ts`.

- [ ] **Step 1: Failing tests.** After a failed load there is a "Try again" button that loads again. While a second range loads, the previous tiles stay and the root has `aria-busy="true"`. A list with 30 rows shows 10 and a "Show all" button that shows 30.
- [ ] **Step 2:** Implement, run, commit: `feat: retry, keep numbers while loading, show whole lists`.

### Task 13: Compared with before, and in which time zone

**Files:** Modify `src/postgres/summary.ts` (`Summary.timeZone: string`), `src/dashboard/index.ts`, `labels.ts`. Test: `tests/dashboard.test.ts`, `tests/storage.test.ts`.

- [ ] **Step 1: Failing tests.** `summary()` returns the configured `timeZone`, shown beside the hours chart. Each tile except "active now" shows the change against the period of the same length ending the day before (`?stats&days=N&to=…`), and shows none when that period has no data.
- [ ] **Step 2:** Implement, run, check at desktop and 375 px in `npm run demo`, commit: `feat: previous-period comparison and time zone on the statistics screen`.

---

## Not planned

| Item | Why |
|---|---|
| A11: other origins, phone apps, MongoDB | No app can use them yet: Tsumugi is the only candidate and runs on MongoDB. Decide with D2 |
| A13: installing without building | Costs about 25 s per install. Publishing to npm or attaching a built package to a release is a public step for the owner to choose |
| Events counted twice when a request is repeated | Not observed; it needs an identity per event |
| Backups | The owner does not want them |

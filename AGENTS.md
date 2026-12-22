# Adding TeleMoe to an app

Instructions for a coding agent. The owner said "use TeleMoe": do all of this, and ask only where a step says so.
The app needs a backend (Astro, Next.js, Express or Vercel functions) and PostgreSQL.

## Steps

1. Install it in the app's folder: `npm install telemoe`. It is not on npm yet: until it is, use the path to a
   local copy (`npm install ../telemoe`). That works on this computer but not in a hosted build, so say so before
   the app is deployed.
2. `npx telemoe init --time-zone <Area/City>`. Use the time zone the app's old statistics used, or the owner's.
   It writes the event list, the configuration (`lib/telemoe.*`), the endpoint, the statistics page and
   `db/telemoe.sql`, and prints what is left. It never overwrites a file.
3. In the configuration, make `authorize` return `true` only for the signed-in owner or admin, using the app's own
   sign-in. If the app has none, leave it closed and tell the owner nobody can see the statistics yet. Never return
   `true` for everyone.
4. Count pages: call `view()` once per page or route change. A not-found page sends a fixed location such as
   `/not-found`, never the address that was typed.
5. Add the events the app is worth counting to `telemoe.catalogue.json` and call `track()` where they happen.
6. Tables: run `npx telemoe migrate`. It names the database and changes nothing. **Ask the owner**, then run
   `npx telemoe migrate --yes`.
7. **Ask about backup.** It is off, and TeleMoe has no backup command yet. Say that the statistics are only as safe
   as the database, and how far back the owner's database plan can restore.
8. Add what is collected to the app's privacy page (below).
9. Start the app and run `npx telemoe check --url http://localhost:<port>/api/t`. Fix every `FAIL`. Tell the owner
   every `WARN` that is left. It writes one test page view and removes it; **ask before** pointing it at a live
   database.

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

## Do not

- Do not remove the app's old analytics. Importing its history is not built yet.
- Do not add counting to pages where people answer anonymously (surveys, assessments) without asking the owner.
- Do not print or commit `DATABASE_URL`.
- Do not turn on `visitors` unless the owner asks to count unique visitors.

## Privacy page

State, with the app's own settings: page addresses without their query; referring site; campaign tags; device,
browser, system, language and country; a random code per browser tab; time on page; and the declared events. No IP
address, no User-Agent string, no cookie. Individual events are kept 90 days and daily totals 5 years. Visitors can
be offered an opt-out with `optOut()`. Do not claim this makes the app compliant with any law.

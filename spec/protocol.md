# TeleMoe protocol, version 1

A client sends one JSON body by `POST`. A server answers `204` with `X-Telemoe: ok:<n>` or `dropped:<reason>`.

```json
{
  "v": 1,
  "sdk": "browser/0.1.0",
  "session": "8 to 64 characters of A-Z a-z 0-9 _ -",
  "context": { "device": "mobile", "locale": "ja", "referrer": "example.com", "campaign": { "source": "x" } },
  "events": [{ "name": "view", "location": "/news/:id", "ago_ms": 120 }]
}
```

| Field | Rule |
|---|---|
| `session` | Random, held in memory only. A server that counts visitors may file a batch under that visitor's visit of the last 30 minutes instead. |
| `context.device` | `mobile`, `tablet` or `desktop`. |
| `context.referrer` | Host name only. |
| `context.campaign` | `source`, `medium`, `name`: up to 60 of `A-Z a-z 0-9 _ . -`. Ignored without `source`. |
| `events[].name` | `view`, `engagement`, or a name in the app's catalogue (`catalogue.schema.json`). |
| `events[].location` | A path or screen name starting with `/`. Query and fragment are removed; identifier segments (numbers, UUIDs, long hexadecimal, tokens, long random codes) become `:id`. Longer than 1024 characters as sent is dropped. |
| `events[].ago_ms` | Age of the event when sent, at most 10 minutes. There is no client clock time. |
| `events[].ms` | Duration, at most 1 hour. Required for `engagement`; allowed where the catalogue says `duration`. |
| `events[].props` | Declared properties only. `view` and `engagement` have none. |

Limits: 16 KB body, 25 events, 8 properties, 64-character values, 128-character location.

## What a client counts

- Nothing is sent for a page that has not been shown (a background tab, a prerendered page).
- A page restored from the back/forward cache is a new `view`.
- `engagement` measures time the page was both visible and focused. Focus inside an embedded frame counts.
- A `view` more than 30 minutes after the page was last visible starts a new `session`, without referrer or campaign.
- An automated browser sends nothing.

Unknown fields are ignored and never stored. A change that alters meaning needs `"v": 2`.

`fixtures/` holds example requests and the rows each must produce. Every server must pass them.

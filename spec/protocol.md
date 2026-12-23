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

## Who may send

- A page of the app's own host (`Origin`, else `Sec-Fetch-Site`, else `Referer`).
- A page of an origin the app lists (`allowOrigins`). The server answers with `access-control-allow-origin`, and
  answers a preflight for `POST` with `content-type`. Sent as `text/plain`, no preflight is needed.
- An installed app the server lists (`allowApps`): it sends neither `Origin` nor `Sec-Fetch-Site`, and its
  `User-Agent` is the listed name, or starts with the name and `/` or a space: `ShopApp/1.0 (Android 15)`. The name is
  stored as the browser. A version written straight after the name and `/` (`1.0`, starting with a digit, up to 24
characters) is stored with the app's views.

Anything else is `dropped:origin`. `GET ?stats` is never shared with another origin.

## Fields

| Field | Rule |
|---|---|
| `session` | Random, held in memory only. A server that counts visitors may file a batch under that visitor's visit of the last 30 minutes instead. |
| `context.device` | `mobile`, `tablet` or `desktop`. |
| `context.width` | The page's width in CSS pixels. A server stores only the group it falls in: `<360`, `360-389`, `390-429`, `430-599`, `600-1023`, `1024-1439`, `1440+`. |
| `context.model` | The device's model, up to 40 of `A-Z a-z 0-9 space . _ + ( ) / , -`. Stored only where the app set `deviceModels`, and not with DNT or GPC. |
| `context.referrer` | Host name only. |
| `context.automated` | `true`: a program is driving the browser. Nothing is stored; the server answers `dropped:automated`. |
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
- An automated browser sends one body per page load, with `context.automated` and no events, so that the server can
  say how many there were.

## What a server counts of what it turns away

In production only, one number per day and reason: `bot`, `automated`, `excluded`, `origin`, `body`, `signal`,
`limit`. It is the daily total `_dropped`, and nothing else about the request is kept.

Unknown fields are ignored and never stored. A change that alters meaning needs `"v": 2`.

`fixtures/` holds example requests and the rows each must produce. Every server must pass them.

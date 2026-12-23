# Changelog

## Unreleased

- The statistics screen lists what was not counted, and why: robots, automated browsers, other sites, the limit.
  Automated browsers now tell the server they were there.
- Browsers inside other apps are named "In-app browser" or "X app" instead of "Other".
- "Visitors" is now "Daily visitors", which is what the number is.
- The backup warning is gone from the statistics screen: there is no backup to set up.
- Fixed: a property called `screen`, `device`, `country` or `language` had its values renamed on the screen.
- Fixed: the statistics screen ignored `lang` or `endpoint` when the attribute was added after the screen was on the
  page.

## 0.1.0 (2026-12-23)

The first tagged version.

- Browser SDK under 2 KB gzipped: page views, route changes, time on page and declared events, with no cookie.
- Server for Next.js, Astro, Express and Vercel Functions, storing in PostgreSQL or MongoDB, with daily totals kept
  for five years.
- Statistics screen as a web component, in English and Japanese, with CSV download.
- `telemoe init`, `migrate`, `check` and `import`, and `AGENTS.md` for setup by a coding agent.
- Phones and computers, screen widths and, if turned on, device models.
- Other sites and installed apps you list may send events; app versions are counted.
- A Flutter client in `clients/flutter`.

Not built yet: backups. Not published to the npm registry.

# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, open an issue first so we can agree on it
before you write it. Report vulnerabilities privately, as in [SECURITY.md](SECURITY.md).

## Run it

Node 22 or newer.

```sh
npm install
npm test            # builds, then runs the tests with an in-memory PostgreSQL
npm run typecheck
npm run demo        # the statistics screen with made-up data, on http://localhost:4180
```

The tests against real databases run when you name one. Use a throwaway database, never one with real data:
`TELEMOE_TEST_DATABASE_URL` (PostgreSQL) and `TELEMOE_TEST_MONGODB_URL`.

The Flutter client is in `clients/flutter`: `flutter test` and `flutter analyze`.

## What a change needs

- A test that fails without it.
- No new runtime dependency in the Node package.
- Privacy by default. A change to what is collected or stored needs a fixture in `spec/fixtures` and an update to
  "What is stored" in the README.
- The same numbers from PostgreSQL and MongoDB.
- Do not edit `src/server/*.generated.ts`: the build writes them.

[docs/DESIGN.md](docs/DESIGN.md) explains how it fits together, and [spec/protocol.md](spec/protocol.md) is the wire
format.

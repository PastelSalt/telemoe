# TeleMoe

Shared telemetry package for Moeko Works apps. TypeScript, Node 22+, no runtime dependencies. Read `docs/DESIGN.md`
first; `spec/protocol.md` is the wire format.

- Check: `npm test` (builds, then Vitest with PGlite) and `npm run typecheck`. Demo: `npm run demo`.
- `src/server/script.generated.ts` is written by the build. Do not edit it.
- A change to what is collected or stored needs a fixture in `spec/fixtures` and the README's privacy section.
- `docs/ARCHITECTURE-PROPOSAL.md` is private and ignored by Git.
- No writes to a live database without the owner's yes.

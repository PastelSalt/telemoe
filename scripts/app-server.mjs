// A TeleMoe server on this computer alone, for trying an app client against the real thing (needs npm run build):
//   node scripts/app-server.mjs
//   TELEMOE_TEST_ENDPOINT=http://127.0.0.1:4181/api/t flutter test      (in clients/flutter)
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { createTeleMoe } from '../dist/server/index.js';

const db = new PGlite();
await db.exec(readFileSync(new URL('../migrations/0001_telemoe.sql', import.meta.url), 'utf8'));

const telemoe = createTeleMoe({
  catalogue: { app: 'demo', events: { tap: {} } },
  query: async (sql, params) => (await db.query(sql, params)).rows,
  timeZone: 'UTC',
  environment: 'production',
  allowApps: ['ShopApp'],
  authorize: () => true, // only because this listens on this computer alone
});

const port = Number(process.env.PORT ?? 4181);
createServer(telemoe.node).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/api/t`));

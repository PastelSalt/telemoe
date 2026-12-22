// Against a real PostgreSQL through a real driver. It writes to the database named, so name only a throwaway one.
import { describe, expect, it } from 'vitest';
import { connect, migrate } from '../src/cli/db.js';
import { createTeleMoe } from '../src/server/index.js';
import { beacon } from './db.js';

const address = process.env.TELEMOE_TEST_DATABASE_URL;

describe.skipIf(!address)('a real PostgreSQL', () => {
  it('takes the tables, two views of one visitor, the daily roll-up and the statistics', async () => {
    const db = (await connect(process.cwd(), address!))!;
    try {
      await migrate(db.query);
      await migrate(db.query); // and takes them again
      let clock = new Date(Date.now() - 24 * 60 * 60_000);
      const telemoe = createTeleMoe({
        catalogue: { app: `test-${Date.now().toString(36)}`, events: {} },
        query: db.query,
        timeZone: 'UTC',
        environment: 'production',
        visitors: true,
        clientIp: () => '203.0.113.1',
        now: () => clock,
      });
      const view = () => telemoe.handle(beacon([{ name: 'view', location: '/' }]));
      expect((await view()).headers.get('x-telemoe')).toBe('ok:1');
      const from = clock.toISOString().slice(0, 10);
      clock = new Date();
      expect((await view()).headers.get('x-telemoe')).toBe('ok:1');

      await telemoe.maintain();
      const summary = await telemoe.summary({ from, to: clock.toISOString().slice(0, 10) });
      expect(summary.totals.views).toBe(2);
      expect(summary.days.map((d) => d.views)).toEqual([1, 1]);
      expect(summary.top.location).toEqual([{ value: '/', count: 2 }]);
    } finally {
      await db.close();
    }
  });
});

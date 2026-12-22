// The shared examples every TeleMoe server has to pass (spec/fixtures).
import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeleMoe } from '../src/server/index.js';
import { database } from './db.js';

const folder = new URL('../spec/fixtures/', import.meta.url);
const fixtures = readdirSync(folder).map((name) => ({
  name,
  ...JSON.parse(readFileSync(new URL(name, folder), 'utf8')),
}));
let db: Awaited<ReturnType<typeof database>>;
beforeAll(async () => {
  db = await database();
});
beforeEach(() => db.reset());

describe('fixtures', () => {
  it.each(fixtures)('$name', async (f) => {
    // a fixture that counts visitors takes their address from x-forwarded-for
    const config = { ...f.config, clientIp: (h: Headers) => h.get('x-forwarded-for') ?? '' };
    const post = ({ now, request }: typeof f) =>
      createTeleMoe({ catalogue: f.catalogue, query: db.query, now: () => new Date(now), ...config }).handle(
        new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(request.body) }),
      );
    for (const earlier of f.before ?? []) await post(earlier);
    const response = await post(f);
    expect(response.headers.get('x-telemoe')).toBe(f.expect.outcome);
    const rows = await db.all('telemoe_events');
    expect(rows).toHaveLength(f.expect.rows.length);
    expect(rows.map((r) => ({ ...r, occurred_at: r.occurred_at.toISOString() }))).toMatchObject(f.expect.rows);
    if (!f.expect.daily) return;
    // what is left once the day has ended and been totalled
    const later = createTeleMoe({
      catalogue: f.catalogue, query: db.query, now: () => new Date(f.maintainAt), ...config,
    });
    await later.maintain();
    const daily = (await db.all('telemoe_daily')).filter((r) => r.metric !== '_rolled');
    const totals = daily.map((r) => `${r.metric} ${r.dimension} ${r.value}`.replace('  ', ' ')).sort();
    expect(totals).toEqual(f.expect.daily);
  });
});

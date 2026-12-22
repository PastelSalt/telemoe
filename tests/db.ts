// An in-memory PostgreSQL with the real migration.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { Query } from '../src/postgres/store.js';

export async function database() {
  const db = new PGlite();
  await db.exec(readFileSync(new URL('../migrations/0001_telemoe.sql', import.meta.url), 'utf8'));
  const query: Query = async (sql, params) => (await db.query<Record<string, unknown>>(sql, params)).rows;
  const all = async (table: string) => (await db.query<Record<string, any>>(`select * from ${table} order by 1, 2`)).rows;
  const reset = () => db.exec('truncate telemoe_events, telemoe_daily, telemoe_salts restart identity');
  return { db, query, all, reset };
}

export const UA = {
  phone: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
};

export function beacon(
  events: unknown[],
  { session = 'session-1', context = {}, headers = {} as Record<string, string> } = {},
) {
  return new Request('https://app.test/api/t', {
    method: 'POST',
    headers: { host: 'app.test', origin: 'https://app.test', 'user-agent': UA.phone, ...headers },
    body: JSON.stringify({ v: 1, session, context, events }),
  });
}

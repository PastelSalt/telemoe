// The app's own database driver, so TeleMoe needs none of its own.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Query } from '../postgres/store.js';

export type Database = { query: Query; close: () => Promise<void> };

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

/** The packaged migration files, in order, as one text. */
export function migrationSql(): string {
  return readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(new URL(name, MIGRATIONS), 'utf8'))
    .join('\n');
}

export async function migrate(query: Query): Promise<void> {
  const statements = migrationSql().replace(/^\s*--.*$/gm, '').split(';');
  for (const statement of statements) if (statement.trim()) await query(statement, []);
}

/** Where an address points, without the user name or password. */
export function hostOf(address: string): string {
  try {
    const { host, pathname } = new URL(address);
    return `${host}${pathname}`;
  } catch {
    return '(unreadable address)';
  }
}

async function load(root: string, name: string): Promise<any> {
  try {
    const path = createRequire(join(root, 'package.json')).resolve(name);
    return await import(pathToFileURL(path).href);
  } catch {
    return null;
  }
}

export async function connect(root: string, address: string): Promise<Database | null> {
  const neon = await load(root, '@neondatabase/serverless');
  if (neon) {
    const sql = (neon.neon ?? neon.default.neon)(address);
    return { query: (text, params) => sql.query(text, params), close: async () => {} };
  }
  const pg = await load(root, 'pg');
  if (pg) {
    const Pool = pg.Pool ?? pg.default.Pool;
    const pool = new Pool({ connectionString: address });
    return { query: async (text, params) => (await pool.query(text, params)).rows, close: () => pool.end() };
  }
  const postgres = await load(root, 'postgres');
  if (postgres) {
    const sql = (postgres.default ?? postgres)(address);
    return { query: (text, params) => sql.unsafe(text, params), close: () => sql.end() };
  }
  return null;
}

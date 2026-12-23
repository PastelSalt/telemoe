// The setup commands: what an agent runs to put TeleMoe into an app and to prove it works.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { check, type Finding } from '../src/cli/check.js';
import { connect, hostOf, migrate } from '../src/cli/db.js';
import { detect, init } from '../src/cli/init.js';
import { parseCatalogue } from '../src/protocol/catalogue.js';
import { createTeleMoe, type Config } from '../src/server/index.js';
import type { Query } from '../src/postgres/store.js';
import { beacon, database } from './db.js';

test('writes work with drivers that JSON-encode jsonb parameters themselves, as postgres.js does', async () => {
  const db = await database();
  const query: Query = (sql, params) => {
    const cast = (i: number) => new RegExp('\\$' + (i + 1) + '::jsonb').test(sql);
    return db.query(sql, params.map((p, i) => (cast(i) ? JSON.stringify(p) : p)));
  };
  const telemoe = createTeleMoe({ catalogue: { app: 'x', events: {} }, query, timeZone: 'UTC' });
  const response = await telemoe.handle(beacon([{ name: 'view', location: '/', ago_ms: 0 }]));
  expect(response.headers.get('x-telemoe')).toBe('ok:1');
  await expect(telemoe.maintain()).resolves.toBeUndefined();
});

const made: string[] = [];
function project(pkg: object, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'telemoe-cli-'));
  made.push(root);
  for (const [path, content] of Object.entries({ 'package.json': JSON.stringify(pkg), ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
afterAll(() => made.forEach((root) => rmSync(root, { recursive: true, force: true })));

const neon = { '@neondatabase/serverless': '^1.2.0' };
const hanon = () => project({ name: 'hanon-fansite', type: 'module', dependencies: neon }, {
  'vercel.json': '{}',
  'api/public.js': '',
  'public/index.html': '',
});

describe('detect', () => {
  test('tells the frameworks and database drivers apart', () => {
    expect(detect(project({ dependencies: { next: '16', ...neon } }))).toMatchObject({ framework: 'next', driver: 'neon' });
    expect(detect(project({ dependencies: { astro: '7', pg: '8' } }))).toMatchObject({ framework: 'astro', driver: 'pg' });
    // a Vite front end with an Express API, like kotoha-fansite
    expect(detect(project({ dependencies: { express: '4', vite: '6', postgres: '3' } }))).toMatchObject({
      framework: 'express',
      driver: 'postgres',
    });
    expect(detect(hanon())).toMatchObject({ framework: 'vercel', driver: 'neon', vercel: true });
    expect(detect(project({ dependencies: {} }))).toMatchObject({ framework: null, driver: null });
  });
});

describe('MongoDB apps', () => {
  const express = (dependencies: object) => project({ name: 'api', type: 'module', dependencies: { express: '5', ...dependencies } });

  test('are told apart, and SQL wins where an app has both', () => {
    expect(detect(express({ mongoose: '9' })).driver).toBe('mongoose');
    expect(detect(express({ mongodb: '7' })).driver).toBe('mongodb');
    expect(detect(express({ mongoose: '9', pg: '8' })).driver).toBe('pg');
  });

  test('get a MongoDB configuration and no SQL file', () => {
    const root = express({ mongoose: '9' });
    const result = init(root, { timeZone: 'UTC' });
    expect(result.written.sort()).toEqual(['lib/telemoe.js', 'telemoe.catalogue.json']);
    const module = read(root, 'lib/telemoe.js');
    expect(module).toContain("import { mongoStore } from 'telemoe/mongodb'");
    expect(module).toContain('mongoose.connection.db');
    expect(module).not.toContain('DATABASE_URL');
    expect(result.next.join('\n')).toContain('indexes');
    expect(result.next.join('\n')).not.toContain('npm install');
  });

  test('that use the driver itself get a client made from MONGODB_URI', () => {
    const root = express({ mongodb: '7' });
    init(root, { timeZone: 'UTC' });
    expect(read(root, 'lib/telemoe.js')).toContain('new MongoClient(process.env.MONGODB_URI');
  });

  test('are named without their password, on one host or several', () => {
    expect(hostOf('mongodb+srv://user:secret@cluster0.example.net/app?retryWrites=true')).toBe('cluster0.example.net/app');
    expect(hostOf('mongodb://user:secret@a.test:27017,b.test:27017/app?replicaSet=x')).toBe('a.test:27017,b.test:27017/app');
  });
});

describe('init', () => {
  test('writes the catalogue, endpoint, statistics page and tables for plain Vercel functions', () => {
    const root = hanon();
    const result = init(root, { timeZone: 'Asia/Tokyo' });

    expect(result.written.sort()).toEqual(
      ['api/t.js', 'db/telemoe.sql', 'lib/telemoe.js', 'public/admin/statistics.html', 'telemoe.catalogue.json'],
    );
    expect(parseCatalogue(JSON.parse(read(root, 'telemoe.catalogue.json')))).toEqual({ app: 'hanon-fansite', events: {} });
    expect(read(root, 'api/t.js')).toContain('export default telemoe.node');
    const server = read(root, 'lib/telemoe.js');
    expect(server).toContain("import catalogue from '../telemoe.catalogue.json' with { type: 'json' };");
    expect(server).toContain("timeZone: 'Asia/Tokyo'");
    expect(server).toContain('x-vercel-ip-country');
    expect(server).toContain('authorize: () => false, // TELEMOE-TODO');
    expect(read(root, 'public/admin/statistics.html')).toContain('<telemoe-dashboard endpoint="/api/t">');
    expect(read(root, 'db/telemoe.sql')).toContain('create table if not exists telemoe_events');
    expect(result.next.join('\n')).toContain('telemoe check');
  });

  test('uses each framework’s own places, and src/ when the app has one', () => {
    const astro = project({ name: 'aqua', type: 'module', dependencies: { astro: '7', ...neon } }, { 'src/pages/index.astro': '' });
    expect(init(astro, { timeZone: 'Asia/Manila' }).written.sort()).toEqual([
      'db/telemoe.sql', 'src/lib/telemoe.ts', 'src/pages/admin/statistics.astro', 'src/pages/api/t.ts', 'telemoe.catalogue.json',
    ]);
    expect(read(astro, 'src/pages/api/t.ts')).toContain('export const prerender = false');
    expect(read(astro, 'src/lib/telemoe.ts')).toContain("from '../../telemoe.catalogue.json'");

    const next = project({ name: '@kyle/Portfolio Site', dependencies: { next: '16', ...neon } }, { 'src/app/layout.tsx': '' });
    expect(init(next, { timeZone: 'Asia/Manila' }).written.sort()).toEqual([
      'db/telemoe.sql', 'src/app/admin/statistics/page.tsx', 'src/app/api/t/route.ts', 'src/lib/telemoe.ts', 'telemoe.catalogue.json',
    ]);
    expect(read(next, 'src/app/api/t/route.ts')).toContain("from '../../../lib/telemoe'");
    expect(read(next, 'src/lib/telemoe.ts')).toContain("from '../../telemoe.catalogue.json'");
    // the loose ReturnType<typeof neon> does not type-check against the Query type
    expect(read(next, 'src/lib/telemoe.ts')).toContain('let sql: NeonQueryFunction<false, false> | undefined;');
    expect(JSON.parse(read(next, 'telemoe.catalogue.json')).app).toBe('portfolio-site');
  });

  test('leaves wiring an Express app to the agent, and says how', () => {
    const root = project({ name: 'api', type: 'module', dependencies: { express: '4', pg: '8' } });
    const result = init(root, { timeZone: 'UTC' });
    expect(result.written.sort()).toEqual(['db/telemoe.sql', 'lib/telemoe.js', 'telemoe.catalogue.json']);
    expect(result.next.join('\n')).toContain("app.all('/api/t', telemoe.node)");
    expect(read(root, 'lib/telemoe.js')).toContain("from 'pg'");
    expect(read(root, 'lib/telemoe.js')).not.toContain('x-vercel-ip-country');
  });

  test('limits each visitor by default on Vercel, and elsewhere says to', () => {
    const line = "clientIp: (headers) => headers.get('x-real-ip') ?? ''";
    const vercel = hanon();
    expect(init(vercel, { timeZone: 'UTC' }).next.join('\n')).not.toContain('clientIp');
    expect(read(vercel, 'lib/telemoe.js')).toContain(line);

    const elsewhere = project({ name: 'api', type: 'module', dependencies: { express: '4', pg: '8' } });
    expect(init(elsewhere, { timeZone: 'UTC' }).next.join('\n')).toContain('clientIp');
    expect(read(elsewhere, 'lib/telemoe.js')).not.toContain(line);
  });

  test('never overwrites a file, and a dry run writes nothing', () => {
    const root = hanon();
    writeFileSync(join(root, 'telemoe.catalogue.json'), '{"app":"mine","events":{}}');

    const dry = init(root, { timeZone: 'UTC', dryRun: true });
    expect(dry.written).toContain('api/t.js');
    expect(existsSync(join(root, 'api/t.js'))).toBe(false);

    const result = init(root, { timeZone: 'UTC' });
    expect(result.kept).toEqual(['telemoe.catalogue.json']);
    expect(read(root, 'telemoe.catalogue.json')).toBe('{"app":"mine","events":{}}');
  });

  test('asks for a framework it cannot find, and for a driver that is missing', () => {
    expect(() => init(project({ dependencies: {} }), { timeZone: 'UTC' })).toThrow(/--framework/);
    const result = init(project({ name: 'x', type: 'module', dependencies: {} }), { timeZone: 'UTC', framework: 'vercel' });
    expect(result.next.join('\n')).toContain('npm install @neondatabase/serverless');
  });

  test('refuses a time zone that does not exist', () => {
    expect(() => init(hanon(), { timeZone: 'Mars/Olympus' })).toThrow();
  });
});

describe('database', () => {
  test('migrate creates the tables, and can run again', async () => {
    const db = new PGlite();
    const query = async (sql: string, params: unknown[]) => (await db.query<Record<string, unknown>>(sql, params)).rows;
    await migrate(query);
    await migrate(query);
    const [row] = await query("select to_regclass('telemoe_salts') as t", []);
    expect(row?.t).toBe('telemoe_salts');
  });

  test('uses the database driver the app already has installed', async () => {
    const root = project({ dependencies: { pg: '8' } }, {
      'node_modules/pg/package.json': '{"name":"pg","main":"index.js"}',
      'node_modules/pg/index.js':
        'class Pool { constructor(o) { this.o = o } async query(sql, params) { return { rows: [{ sql, params, url: this.o.connectionString }] } } async end() {} } module.exports = { Pool };',
    });
    const db = await connect(root, 'postgres://user:secret@db.example.test/app');
    expect(await db!.query('select $1', [1])).toEqual([
      { sql: 'select $1', params: [1], url: 'postgres://user:secret@db.example.test/app' },
    ]);
    await db!.close();
  });

  test('names a database without its password', () => {
    expect(hostOf('postgres://user:secret@db.example.test:5432/app?sslmode=require')).toBe('db.example.test:5432/app');
    expect(hostOf('not a url')).toBe('(unreadable address)');
  });

  test('gives up cleanly without a driver', async () => {
    expect(await connect(project({ dependencies: {} }), 'postgres://x')).toBeNull();
  });
});

describe('check', () => {
  let db: Awaited<ReturnType<typeof database>>;
  let server: Server | undefined;
  let root: string;
  beforeAll(async () => {
    db = await database();
  });
  afterEach(async () => {
    server?.close();
    server = undefined;
    await db.reset();
  });

  async function serve(config: Partial<Config> = {}) {
    root = hanon();
    init(root, { timeZone: 'UTC' });
    const telemoe = createTeleMoe({
      catalogue: JSON.parse(read(root, 'telemoe.catalogue.json')),
      query: db.query,
      timeZone: 'UTC',
      ...config,
    });
    server = createServer((req, res) => void telemoe.node(req, res));
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}/api/t`;
  }
  const of = (findings: Finding[], level: Finding['level']) => findings.filter((f) => f.level === level).map((f) => f.text).join('\n');

  test('passes on a working app, warns about what only the owner can finish, and leaves no test data', async () => {
    const url = await serve();
    const findings = await check({ root, url, query: db.query });

    expect(of(findings, 'fail')).toBe('');
    expect(of(findings, 'ok')).toMatch(/stored/);
    expect(of(findings, 'ok')).toMatch(/strangers/);
    expect(of(findings, 'warn')).toMatch(/authorize/);
    expect(of(findings, 'warn')).toMatch(/backup/i);
    expect(await db.all('telemoe_events')).toEqual([]);
  });

  test('stops warning about sign-in once authorize is wired', async () => {
    const url = await serve();
    const path = join(root, 'lib/telemoe.js');
    writeFileSync(path, read(root, 'lib/telemoe.js').replace(/authorize: .*TELEMOE-TODO.*/, 'authorize: isOwner,'));
    expect(of(await check({ root, url, query: db.query }), 'warn')).not.toMatch(/authorize/);
  });

  test('fails when anyone can read the statistics', async () => {
    const url = await serve({ authorize: () => true });
    expect(of(await check({ root, url, query: db.query }), 'fail')).toMatch(/anyone/i);
  });

  test('fails when the tables are missing', async () => {
    const empty = new PGlite();
    const query = async (sql: string, params: unknown[]) => (await empty.query<Record<string, unknown>>(sql, params)).rows;
    const url = await serve({ query });
    const failed = of(await check({ root, url, query }), 'fail');
    expect(failed).toMatch(/telemoe migrate/);
  });

  test('fails when the app writes somewhere else than the database being checked', async () => {
    const other = await database();
    const url = await serve({ query: other.query });
    expect(of(await check({ root, url, query: db.query }), 'fail')).toMatch(/different database/);
  });

  test('says what it could not confirm without a database address', async () => {
    const url = await serve();
    const findings = await check({ root, url });
    expect(of(findings, 'fail')).toBe('');
    expect(of(findings, 'warn')).toMatch(/DATABASE_URL/);
  });

  test('finds its test event when visitor counting files it under an earlier visit', async () => {
    const url = await serve({ visitors: true, clientIp: () => '203.0.113.9' });
    await check({ root, url }); // without a database address the test event stays
    const findings = await check({ root, url, query: db.query });
    expect(of(findings, 'fail')).toBe('');
    expect(of(findings, 'ok')).toMatch(/stored/);
    expect(await db.all('telemoe_events')).toEqual([]);
  });

  test('warns when collection is switched off', async () => {
    const url = await serve({ enabled: false });
    expect(of(await check({ root, url, query: db.query }), 'warn')).toMatch(/switched off/);
  });

  test('fails when nothing answers at the address', async () => {
    root = hanon();
    init(root, { timeZone: 'UTC' });
    expect(of(await check({ root, url: 'http://127.0.0.1:9/api/t' }), 'fail')).toMatch(/could not reach/i);
  });

  test('fails when old events were never added into daily totals', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.query(
      `insert into telemoe_events (app, environment, occurred_at, name) values ($1, 'production', now() - interval '5 days', 'view')`,
      ['hanon-fansite'],
    );
    // a server that cannot do its housekeeping
    const url = await serve({
      query: (sql, params) => (sql.includes('_rolled') ? Promise.reject(new Error('no')) : db.query(sql, params)),
    });
    expect(of(await check({ root, url, query: db.query }), 'fail')).toMatch(/maintenance/i);
    quiet.mockRestore();
  });
});

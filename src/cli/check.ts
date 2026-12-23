// `telemoe check`: asks the running app, then its database, whether statistics really work.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mongoStore, type MongoDatabase } from '../mongodb/store.js';
import { postgresStore, type Query } from '../postgres/store.js';
import { parseCatalogue } from '../protocol/catalogue.js';
import { NOOP_SCRIPT } from '../server/index.js';
import { addDays } from '../server/time.js';
import { CATALOGUE, detect, isMongoDriver, modulePath, TODO } from './init.js';

export type Finding = { level: 'ok' | 'warn' | 'fail'; text: string };

const AGENT = 'Mozilla/5.0 (TeleMoe check)';

/** What has to be read and tidied in the database itself; the rest goes through the running app. */
function reader(query?: Query, mongo?: MongoDatabase) {
  const where = `from telemoe_events where location = '/telemoe-check'`;
  if (query)
    return {
      store: postgresStore(query),
      async ready() {
        const [tables] = await query(
          `select to_regclass('telemoe_events') is not null and to_regclass('telemoe_daily') is not null
             and to_regclass('telemoe_salts') is not null as present`,
          [],
        );
        return !!tables?.present;
      },
      async takeTestEvents() {
        const [row] = await query(`select count(*)::int as n ${where}`, []);
        if (row?.n) await query(`delete ${where}`, []);
        return Number(row?.n ?? 0);
      },
    };
  if (!mongo) return null;
  const events = () => mongo.collection('telemoe_events');
  return {
    store: mongoStore(mongo),
    // collections appear with the first event, so only the connection can be wrong
    async ready() {
      await events().findOne({});
      return true;
    },
    async takeTestEvents(): Promise<number> {
      return (await events().deleteMany({ location: '/telemoe-check' })).deletedCount;
    },
  };
}

export async function check(options: {
  root: string;
  url: string;
  query?: Query;
  mongo?: MongoDatabase;
}): Promise<Finding[]> {
  const { root, url } = options;
  const database = reader(options.query, options.mongo);
  const findings: Finding[] = [];
  const ok = (text: string) => findings.push({ level: 'ok', text });
  const warn = (text: string) => findings.push({ level: 'warn', text });
  const fail = (text: string) => findings.push({ level: 'fail', text });

  let app = '';
  try {
    app = parseCatalogue(JSON.parse(readFileSync(join(root, CATALOGUE), 'utf8'))).app;
    ok('the event list is valid');
  } catch (error) {
    fail(`${CATALOGUE}: ${(error as Error).message}`);
  }

  const project = detect(root);
  const module = modulePath(project);
  const variable = options.mongo || isMongoDriver(project.driver) ? 'MONGODB_URI' : 'DATABASE_URL';
  if (existsSync(join(root, module)) && readFileSync(join(root, module), 'utf8').includes(TODO))
    warn(`nobody can see the statistics yet: make authorize in ${module} return true for the signed-in owner`);
  warn('no backup of the statistics is set up (TeleMoe cannot do it yet; a free database plan keeps little history)');

  const ask = (address: string, init: RequestInit = {}) =>
    fetch(address, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
      headers: { 'user-agent': AGENT, ...init.headers },
    });

  let script: Response;
  try {
    script = await ask(url);
  } catch (error) {
    const why = ((error as Error).cause as Error | undefined)?.message ?? (error as Error).message;
    fail(`could not reach ${url}: is the app running? (${why})`);
    return findings;
  }
  const code = await script.text();
  if (script.status !== 200 || !script.headers.get('content-type')?.startsWith('text/javascript')) {
    fail(`${url} does not serve TeleMoe (status ${script.status}): mount telemoe.handle or .node there for GET and POST`);
    return findings;
  }
  ok('the app serves TeleMoe');

  const dashboard = await ask(`${url}?dashboard`);
  if (dashboard.status !== 200) fail(`the statistics screen is not served (status ${dashboard.status})`);

  const stats = await ask(`${url}?stats`);
  if (stats.status === 403) ok('strangers cannot read the statistics');
  else if (stats.status === 200) fail('ANYONE can read the statistics: authorize must refuse visitors who are not signed in');
  else fail(`the statistics answered with status ${stats.status}`);

  if (database) {
    try {
      if (!(await database.ready())) {
        fail('the database tables are missing: run `npx telemoe migrate`');
        return findings;
      }
    } catch (error) {
      fail(`could not read the database at ${variable}: ${(error as Error).message}`);
      return findings;
    }
  }

  if (code === NOOP_SCRIPT) {
    warn('collection is switched off (enabled: false), so no test event was sent');
    return findings;
  }

  const session = `telemoe-check-${randomBytes(8).toString('hex')}`;
  const sent = await ask(url, {
    method: 'POST',
    headers: { origin: new URL(url).origin, 'content-type': 'text/plain' },
    body: JSON.stringify({ v: 1, session, events: [{ name: 'view', location: '/telemoe-check', ago_ms: 0 }] }),
  });
  const outcome = sent.headers.get('x-telemoe') ?? `status ${sent.status}`;

  if (outcome === 'dropped:error')
    fail('the app could not store a test event: run `npx telemoe migrate`, then read the server log');
  else if (outcome !== 'ok:1') fail(`the app refused a test event (${outcome})`);
  else if (!database)
    warn(`a test page view was accepted but not confirmed or removed: set ${variable} to the app’s database`);
  // by address, not session: with visitor counting the server may file it under an earlier check's visit
  else if (await database.takeTestEvents()) ok('a test event was stored, read back and removed');
  else fail(`the app accepted a test event, but it is not here: the app uses a different database than ${variable}`);

  if (database) {
    // two days of grace: the day boundary here is UTC, not the app's own
    const before = addDays(new Date().toISOString().slice(0, 10), -2);
    if (await database.store.overdue(app, before, 'UTC', await database.store.lastRolledDay(app)))
      fail('maintenance is not running: old events were never added into daily totals; look for "TeleMoe maintenance failed" in the server log');
  }
  return findings;
}

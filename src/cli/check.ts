// `telemoe check`: asks the running app, then its database, whether statistics really work.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Query } from '../postgres/store.js';
import { parseCatalogue } from '../protocol/catalogue.js';
import { NOOP_SCRIPT } from '../server/index.js';
import { CATALOGUE, detect, modulePath, TODO } from './init.js';

export type Finding = { level: 'ok' | 'warn' | 'fail'; text: string };

const AGENT = 'Mozilla/5.0 (TeleMoe check)';

export async function check({ root, url, query }: { root: string; url: string; query?: Query }): Promise<Finding[]> {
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

  const module = modulePath(detect(root));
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

  if (query) {
    try {
      const [tables] = await query(
        `select to_regclass('telemoe_events') is not null and to_regclass('telemoe_daily') is not null
           and to_regclass('telemoe_salts') is not null as present`,
        [],
      );
      if (!tables?.present) {
        fail('the database tables are missing: run `npx telemoe migrate`');
        return findings;
      }
    } catch (error) {
      fail(`could not read the database at DATABASE_URL: ${(error as Error).message}`);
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
  else if (!query)
    warn('a test page view was accepted but not confirmed or removed: set DATABASE_URL to the app’s database');
  else {
    // by address, not session: with visitor counting the server may file it under an earlier check's visit
    const where = `from telemoe_events where location = '/telemoe-check'`;
    const [row] = await query(`select count(*)::int as n ${where}`, []);
    if (row?.n) {
      await query(`delete ${where}`, []);
      ok('a test event was stored, read back and removed');
    } else
      fail('the app accepted a test event, but it is not here: the app uses a different database than DATABASE_URL');
  }

  if (query) {
    const [row] = await query(
      `select exists (select 1 from telemoe_events where app = $1::text and environment = 'production'
         and occurred_at < now() - interval '2 days'
         and occurred_at >= coalesce((select (max(day) + 1)::timestamptz from telemoe_daily
           where app = $1::text and metric = '_rolled'), '-infinity'::timestamptz)) as stale`,
      [app],
    );
    if (row?.stale)
      fail('maintenance is not running: old events were never added into daily totals; look for "TeleMoe maintenance failed" in the server log');
  }
  return findings;
}

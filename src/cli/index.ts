#!/usr/bin/env node
// The `telemoe` command. It is written to be run by a coding agent as much as by a person.
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseCatalogue } from '../protocol/catalogue.js';
import { check } from './check.js';
import { connect, hostOf, migrate } from './db.js';
import { importHistory, type ImportReport } from './import.js';
import { init, type Framework } from './init.js';

const USAGE = `telemoe init [--framework next|astro|express|vercel] [--time-zone Area/City] [--app name] [--dry-run]
telemoe migrate [--yes]
telemoe check --url http://localhost:3000/api/t
telemoe import [--map telemoe.import.json] [--before YYYY-MM-DD] [--replace] [--yes]

Run in the app's folder. Setup steps for an agent: node_modules/telemoe/AGENTS.md`;

/** DATABASE_URL from the environment, else from the app's env files. Its value is never printed. */
function databaseUrl(): string | undefined {
  for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
  return process.env.DATABASE_URL;
}

/** A JSON file of the app's, with its name in the message when it is missing. */
function json(path: string): any {
  if (!existsSync(path)) throw new Error(`TeleMoe: ${path} is missing (see node_modules/telemoe/AGENTS.md)`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function printImport(report: ImportReport) {
  const totals = (t: { views: number; visits: number; visitors: number }) =>
    `${t.views}/${t.visits}/${t.visitors}`.padEnd(16);
  console.log(`\nviews/visits/visitors, days before ${report.before}\n${'day'.padEnd(12)}${'old'.padEnd(16)}new`);
  let different = 0;
  for (const d of report.days) {
    const same = totals(d.old) === totals(d.new);
    if (!same) different++;
    console.log(`${d.day.padEnd(12)}${totals(d.old)}${totals(d.new)}${same ? '' : 'DIFFERENT'}`);
  }
  console.log(`\n${report.days.length} days, ${different} different. ${report.events} raw events.`);
  if (report.skipped.length)
    console.log(`${report.skipped.length} days were imported before and are left as they are (--replace copies them again).`);
  for (const [type, n] of Object.entries(report.left)) console.log(`left behind: ${n} ${type} (not in the map or catalogue)`);
  for (const warning of report.warnings) console.log(`WARN  ${warning}`);
  return different;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      framework: { type: 'string' },
      'time-zone': { type: 'string' },
      app: { type: 'string' },
      'dry-run': { type: 'boolean' },
      url: { type: 'string' },
      map: { type: 'string' },
      before: { type: 'string' },
      replace: { type: 'boolean' },
      yes: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const root = process.cwd();
  const [command] = positionals;

  if (command === 'init') {
    const framework = values.framework as Framework | undefined;
    if (framework && !['next', 'astro', 'express', 'vercel'].includes(framework)) throw new Error(USAGE);
    const timeZone = values['time-zone'] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const result = init(root, { timeZone, framework, app: values.app, dryRun: values['dry-run'] });
    for (const path of result.written) console.log(`${values['dry-run'] ? 'would write' : 'wrote'}  ${path}`);
    for (const path of result.kept) console.log(`kept   ${path} (already there)`);
    console.log(`\nDays are counted in ${timeZone}.\n\nNext:`);
    result.next.forEach((step, i) => console.log(`${i + 1}. ${step}`));
    return 0;
  }

  if (command === 'migrate' || (command === 'check' && values.url)) {
    const address = databaseUrl();
    const db = address ? await connect(root, address) : null;
    if (command === 'migrate') {
      if (!db) throw new Error('TeleMoe: set DATABASE_URL, and install the app’s database driver first');
      console.log(`Database: ${hostOf(address!)}`);
      if (!values.yes) {
        console.log('Nothing was changed. This creates the three telemoe_ tables if they are missing.');
        console.log('Ask the owner, then run again with --yes.');
        return 1;
      }
      await migrate(db.query);
      await db.close();
      console.log('The tables are ready.');
      return 0;
    }
    if (address) console.log(`Database: ${hostOf(address)}`);
    const findings = await check({ root, url: values.url!, query: db?.query });
    await db?.close();
    for (const f of findings) console.log(`${{ ok: 'ok  ', warn: 'WARN', fail: 'FAIL' }[f.level]}  ${f.text}`);
    return findings.some((f) => f.level === 'fail') ? 1 : 0;
  }

  if (command === 'import') {
    if (values.before && !/^\d{4}-\d{2}-\d{2}$/.test(values.before)) throw new Error(USAGE);
    const catalogue = parseCatalogue(json('telemoe.catalogue.json'));
    const map = json(values.map ?? 'telemoe.import.json');
    const address = databaseUrl();
    const db = address ? await connect(root, address) : null;
    if (!db) throw new Error('TeleMoe: set DATABASE_URL, and install the app’s database driver first');
    console.log(`Database: ${hostOf(address!)}`);
    const options = { query: db.query, catalogue, map, before: values.before, replace: values.replace };
    // always look first, and write only when every day matches
    const different = printImport(await importHistory(options));
    if (different) console.log('\nNothing was changed. Days differ, so fix the map before importing.');
    else if (!values.yes)
      console.log('\nNothing was changed. The old tables are only read. Ask the owner, then run again with --yes.');
    else {
      await importHistory({ ...options, apply: true });
      console.log('\nCopied. The old tables were not touched.');
    }
    await db.close();
    return different ? 1 : 0;
  }

  console.log(USAGE);
  return values.help ? 0 : 1;
}

main().then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  },
);

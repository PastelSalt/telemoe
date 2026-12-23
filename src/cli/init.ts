// `telemoe init`: works out what kind of app this is and writes the files TeleMoe needs. It never overwrites.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, posix, resolve } from 'node:path';
import { migrationSql } from './db.js';

export type Framework = 'next' | 'astro' | 'express' | 'vercel';
export type Driver = 'neon' | 'pg' | 'postgres' | 'mongoose' | 'mongodb';
export type Project = {
  framework: Framework | null;
  driver: Driver | null;
  /** hosted on Vercel */
  vercel: boolean;
  name: string;
  /** package.json says "type": "module" */
  esm: boolean;
  srcDir: '' | 'src/';
  publicDir: boolean;
};

export const CATALOGUE = 'telemoe.catalogue.json';
export const isMongoDriver = (driver: Driver | null) => driver === 'mongoose' || driver === 'mongodb';

/** left in the generated module until someone decides who may see the statistics */
export const TODO = 'TELEMOE-TODO';

export function detect(root: string, framework?: Framework): Project {
  const has = (path: string) => existsSync(join(root, path));
  const pkg = has('package.json') ? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) : {};
  const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };
  const found =
    framework ??
    (deps.next ? 'next' : deps.astro ? 'astro' : deps.express ? 'express' : has('vercel.json') || has('api') ? 'vercel' : null);
  // an app with both kinds of database keeps its statistics in the SQL one
  const driver: Driver | null = deps['@neondatabase/serverless']
    ? 'neon'
    : deps.pg
      ? 'pg'
      : deps.postgres
        ? 'postgres'
        : deps.mongoose
          ? 'mongoose'
          : deps.mongodb
            ? 'mongodb'
            : null;
  return {
    framework: found,
    driver,
    vercel: found === 'vercel' || has('vercel.json') || !!deps['@astrojs/vercel'],
    name: appName(pkg.name ?? basename(resolve(root))),
    esm: pkg.type === 'module',
    srcDir: found === 'astro' || (found === 'next' && (has('src/app') || has('src/pages'))) ? 'src/' : '',
    publicDir: has('public'),
  };
}

function appName(name: string) {
  const short = name
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return short || 'app';
}

/** The file that configures TeleMoe for this app. */
export function modulePath(project: Project): string {
  if (project.framework === 'next' || project.framework === 'astro') return `${project.srcDir}lib/telemoe.ts`;
  return `lib/telemoe.${project.esm ? 'js' : 'mjs'}`;
}

function importFrom(file: string, target: string) {
  const path = posix.relative(posix.dirname(file), target);
  return path.startsWith('.') ? path : `./${path}`;
}

function serverModule(project: Project, timeZone: string): string {
  const file = modulePath(project);
  const ts = file.endsWith('.ts');
  const mongo = isMongoDriver(project.driver);
  const variable = mongo ? 'MONGODB_URI' : 'DATABASE_URL';
  const url =
    project.framework === 'astro' ? `(process.env.${variable} ?? import.meta.env.${variable})` : `process.env.${variable}`;
  const bang = ts ? '!' : '';
  const driver = {
    neon: {
      load: `import { neon${ts ? ', type NeonQueryFunction' : ''} } from '@neondatabase/serverless';`,
      query: `let sql${ts ? ': NeonQueryFunction<false, false> | undefined' : ''};
const query${ts ? ': Query' : ''} = (text, params) => (sql ??= neon(${url}${bang})).query(text, params);`,
    },
    pg: {
      load: "import pg from 'pg';",
      query: `let pool${ts ? ': pg.Pool | undefined' : ''};
const query${ts ? ': Query' : ''} = async (text, params) =>
  (await (pool ??= new pg.Pool({ connectionString: ${url} })).query(text, params)).rows;`,
    },
    postgres: {
      load: "import postgres from 'postgres';",
      query: `let sql${ts ? ': postgres.Sql | undefined' : ''};
const query${ts ? ': Query' : ''} = (text, params) => (sql ??= postgres(${url}${bang})).unsafe(text, params${ts ? ' as never[]' : ''});`,
    },
    mongoose: {
      load: "import mongoose from 'mongoose';",
      query: `// joins the app's connection, and opens it only if nothing has yet (a serverless function may be the first)
const store = mongoStore(async () => {
  if (mongoose.connection.readyState === 0) await mongoose.connect(${url}${bang});
  await mongoose.connection.asPromise();
  return mongoose.connection.db${bang};
});`,
    },
    mongodb: {
      load: "import { MongoClient } from 'mongodb';",
      query: `let client${ts ? ': Promise<MongoClient> | undefined' : ''};
const store = mongoStore(async () => {
  client ??= new MongoClient(${url}${bang}).connect().catch((error) => {
    client = undefined; // try again with the next request
    throw error;
  });
  return (await client).db();
});`,
    },
  }[project.driver ?? 'neon'];
  // bundlers take a plain JSON import; Node itself wants to be told it is JSON
  const attributes = ts ? '' : " with { type: 'json' }";
  const env = project.vercel
    ? "process.env.VERCEL_ENV ?? (process.env.NODE_ENV === 'production' ? 'production' : 'development')"
    : "process.env.NODE_ENV === 'production' ? 'production' : 'development'";
  return `// TeleMoe: this app's own visit statistics. Written by \`telemoe init\`; yours to edit.
// The rest of the setup: node_modules/telemoe/AGENTS.md
${driver.load}
${mongo ? "import { mongoStore } from 'telemoe/mongodb';\n" : ''}import { createTeleMoe${ts && !mongo ? ', type Query' : ''} } from 'telemoe/server';
import catalogue from '${importFrom(file, CATALOGUE)}'${attributes};

// connects on first use, so building the app needs no database
${driver.query}

export const telemoe = createTeleMoe({
  catalogue,
  ${mongo ? 'store' : 'query'},
  timeZone: '${timeZone}', // what counts as a day; changing it later does not recount old days
  environment: ${ts ? `(${env}) as 'production' | 'preview' | 'development'` : env},
${project.vercel ? "  clientIp: (headers) => headers.get('x-real-ip') ?? '', // set by Vercel; limits each visitor on their own\n  country: (headers) => headers.get('x-vercel-ip-country'),\n" : ''}  authorize: () => false, // ${TODO}: return true only for the signed-in owner, or nobody sees the statistics
});
`;
}

const STATS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Statistics</title>
</head>
<body>
  <telemoe-dashboard endpoint="/api/t"></telemoe-dashboard>
  <script type="module" src="/api/t?dashboard"></script>
</body>
</html>
`;

function appFiles(project: Project): Record<string, string> {
  const { framework, srcDir } = project;
  const module = modulePath(project);
  if (framework === 'astro') {
    const endpoint = 'src/pages/api/t.ts';
    return {
      [endpoint]: `import type { APIRoute } from 'astro';
import { telemoe } from '${importFrom(endpoint, module.slice(0, -3))}';

export const prerender = false;
export const GET: APIRoute = ({ request }) => telemoe.handle(request);
export const POST = GET;
`,
      // is:inline keeps Astro from trying to bundle a script the app serves itself
      'src/pages/admin/statistics.astro': STATS_HTML.replace('<script ', '<script is:inline '),
    };
  }
  if (framework === 'next') {
    const endpoint = `${srcDir}app/api/t/route.ts`;
    return {
      [endpoint]: `import { telemoe } from '${importFrom(endpoint, module.slice(0, -3))}';

export const dynamic = 'force-dynamic';
export const GET = (request: Request) => telemoe.handle(request);
export const POST = GET;
`,
      [`${srcDir}app/admin/statistics/page.tsx`]: `import Script from 'next/script';

export const metadata = { title: 'Statistics', robots: { index: false } };

export default function Statistics() {
  return (
    <main>
      <div dangerouslySetInnerHTML={{ __html: '<telemoe-dashboard endpoint="/api/t"></telemoe-dashboard>' }} />
      <Script type="module" src="/api/t?dashboard" />
    </main>
  );
}
`,
    };
  }
  const page = project.publicDir ? 'public/admin/statistics.html' : 'admin/statistics.html';
  if (framework === 'express') return project.publicDir ? { [page]: STATS_HTML } : {};
  return {
    'api/t.js': `import { telemoe } from '${importFrom('api/t.js', module)}';

export default telemoe.node;
`,
    [page]: STATS_HTML,
  };
}

function nextSteps(project: Project): string[] {
  const module = modulePath(project);
  const bundled = project.framework === 'next' || project.framework === 'astro';
  return [
    ...(project.driver ? [] : ['Install the database driver: npm install @neondatabase/serverless']),
    ...(project.framework === 'express'
      ? [
          `In the Express app, before any catch-all route: import { telemoe } from './${module}'; app.all('/api/t', telemoe.node);`,
          ...(project.publicDir
            ? []
            : ['Put <telemoe-dashboard endpoint="/api/t"> and <script type="module" src="/api/t?dashboard"> on an admin page.']),
        ]
      : []),
    `In ${module}, make authorize return true only for the signed-in owner.`,
    ...(project.vercel
      ? []
      : [`In ${module}, set clientIp to read the header your host or proxy puts the visitor's address in. Without it, all visitors share one limit.`]),
    bundled
      ? "Count pages in the site layout: import { init } from 'telemoe/browser'; init({ endpoint: '/api/t', auto: true });"
      : "Count pages in each page's script: import { init } from '/api/t'; init({ endpoint: '/api/t' }).view();",
    isMongoDriver(project.driver)
      ? `The address is read from MONGODB_URI; if the app keeps it under another name, change ${module}. Create the indexes: npx telemoe migrate (it names the database first; ask the owner, then add --yes).`
      : 'Create the tables: npx telemoe migrate (it names the database first; ask the owner, then add --yes).',
    'Prove it works: npx telemoe check --url http://localhost:PORT/api/t',
    'Tell the owner: nothing backs these statistics up yet. Update the privacy page (see AGENTS.md).',
  ];
}

export function init(
  root: string,
  options: { timeZone: string; app?: string; framework?: Framework; dryRun?: boolean },
) {
  new Intl.DateTimeFormat('en', { timeZone: options.timeZone }); // throws on an unknown time zone
  const project = detect(root, options.framework);
  if (!project.framework)
    throw new Error('TeleMoe could not tell what kind of app this is. Say which: --framework next|astro|express|vercel');
  const files: Record<string, string> = {
    [CATALOGUE]: `${JSON.stringify({ app: options.app ?? project.name, events: {} }, null, 2)}\n`,
    [modulePath(project)]: serverModule(project, options.timeZone),
    ...appFiles(project),
    // MongoDB has no tables to keep a file of: `telemoe migrate` makes the indexes
    ...(isMongoDriver(project.driver) ? {} : { 'db/telemoe.sql': migrationSql() }),
  };
  const written: string[] = [];
  const kept: string[] = [];
  for (const [path, content] of Object.entries(files)) {
    if (existsSync(join(root, path))) {
      kept.push(path);
      continue;
    }
    written.push(path);
    if (options.dryRun) continue;
    mkdirSync(join(root, posix.dirname(path)), { recursive: true });
    writeFileSync(join(root, path), content, { flag: 'wx' });
  }
  return { written, kept, next: nextSteps(project) };
}

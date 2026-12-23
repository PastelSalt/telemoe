// A one-page app using the built package, with an in-memory database: npm run demo, then open the address.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { createTeleMoe } from '../dist/server/index.js';

const db = new PGlite();
await db.exec(readFileSync(new URL('../migrations/0001_telemoe.sql', import.meta.url), 'utf8'));

// made-up history, so the statistics screen has something to draw
await db.exec(`
  insert into telemoe_daily (app, day, metric, dimension, value)
  select 'demo', d, metric, dimension,
    greatest(1, round(share * (20 + 10 * sin(n / 9.0) + (n % 7) * 2 + (400 - n) / 20.0)))
  from generate_series(1, 400) as n
  cross join lateral (select current_date - n as d) day
  cross join (values
    ('views', '', 2.4), ('visits', '', 1.0), ('bounces', '', 0.4), ('visits_timed', '', 0.8),
    ('engaged_ms', '', 52000), ('location', '/', 1.2), ('location', '/news', 0.8), ('location', '/gallery', 0.4),
    ('referrer', 'search.example', 0.3), ('referrer', 'social.example', 0.2), ('country', 'JP', 0.5),
    ('country', 'PH', 0.3), ('country', 'US', 0.1), ('device', 'mobile', 0.7), ('device', 'desktop', 0.3),
    ('platform', 'iOS:mobile', 0.4), ('platform', 'Android:mobile', 0.3), ('platform', 'Windows:desktop', 0.2),
    ('platform', 'macOS:desktop', 0.1), ('screen', '390-429', 0.5), ('screen', '360-389', 0.2), ('screen', '1440+', 0.3),
    ('model', 'SM-A546E', 0.15), ('model', 'Pixel 8', 0.05),
    ('version', '1.4.2', 0.2), ('version', '1.3.0', 0.05),
    ('browser', 'Chrome', 0.6), ('browser', 'Safari', 0.3), ('os', 'Android', 0.5), ('os', 'iOS', 0.3),
    ('language', 'ja', 0.6), ('language', 'en', 0.4), ('hour', '1:9', 0.2), ('hour', '3:12', 0.5),
    ('hour', '5:20', 0.9), ('hour', '6:21', 0.7), ('event', 'button_click', 0.2),
    ('prop', 'button_click.which=hello', 0.2), ('event', 'section_time', 1.5), ('event_ms', 'section_time', 61000),
    ('prop', 'section_time.section=home', 0.9), ('prop_ms', 'section_time.section=home', 43000),
    ('prop', 'section_time.section=news', 0.6), ('prop_ms', 'section_time.section=news', 18000), ('_dropped', 'bot', 0.3), ('_dropped', 'automated', 0.1),
    ('_rolled', '', 0)
  ) as sample(metric, dimension, share)`);

const telemoe = createTeleMoe({
  catalogue: {
    app: 'demo',
    events: {
      button_click: { props: { which: { type: 'enum', values: ['hello'] } } },
      section_time: { duration: true, props: { section: { type: 'enum', values: ['home', 'news'] } } },
    },
  },
  query: async (sql, params) => (await db.query(sql, params)).rows,
  timeZone: 'Asia/Manila',
  environment: 'production',
  authorize: () => true, // only because this listens on this computer alone
});

const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TeleMoe demo</title>
<link rel="stylesheet" href="/demo.css">
<h1>TeleMoe demo</h1><p>The history below is made-up sample data.</p><p><button id="hello">Count me</button> <button id="dark">Light or dark</button></p>
<telemoe-dashboard endpoint="/api/t"></telemoe-dashboard>
<script type="module" src="/api/t?dashboard"></script>
<script type="module" src="/demo.js"></script>`;
const style = `body { font: 15px/1.5 Georgia, serif; max-width: 60rem; margin: 2rem auto; padding: 0 1rem;
  background: #fff; color: #222; }
body.dark { background: #161418; color: #eee; --telemoe-accent: #e0699c; }`;
const script = `import { init } from '/api/t';
if (location.search === '?dark') document.body.classList.add('dark');
const telemoe = init({ endpoint: '/api/t', debug: true });
telemoe.view();
document.getElementById('hello').onclick = () => telemoe.track('button_click', { which: 'hello' });
document.getElementById('dark').onclick = () => document.body.classList.toggle('dark');`;

const port = Number(process.env.PORT ?? 4180);
createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/api/t') return void telemoe.node(req, res);
  const files = { '/': ['text/html', page], '/demo.js': ['text/javascript', script], '/demo.css': ['text/css', style] };
  const [type, body] = files[path] ?? ['text/plain', 'Not found'];
  res.writeHead(files[path] ? 200 : 404, {
    'content-type': `${type}; charset=utf-8`,
    'content-security-policy': "default-src 'self'",
  });
  res.end(body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));

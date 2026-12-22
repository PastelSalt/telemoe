// A one-page app using the built package, with an in-memory database: npm run demo, then open the address.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { createTeleMoe } from '../dist/server/index.js';

const db = new PGlite();
await db.exec(readFileSync(new URL('../migrations/0001_telemoe.sql', import.meta.url), 'utf8'));

const telemoe = createTeleMoe({
  catalogue: { app: 'demo', events: { button_click: { props: { which: { type: 'enum', values: ['hello'] } } } } },
  query: async (sql, params) => (await db.query(sql, params)).rows,
  timeZone: 'Asia/Manila',
  environment: 'production',
  authorize: () => true, // only because this listens on this computer alone
});

const page = `<!doctype html><meta charset="utf-8"><title>TeleMoe demo</title>
<h1>TeleMoe demo</h1><button id="hello">Count me</button> <a href="/api/t?stats">statistics</a>
<script type="module" src="/demo.js"></script>`;
const script = `import { init } from '/api/t';
const telemoe = init({ endpoint: '/api/t', debug: true });
telemoe.view();
document.getElementById('hello').onclick = () => telemoe.track('button_click', { which: 'hello' });`;

const port = Number(process.env.PORT ?? 4180);
createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/api/t') return void telemoe.node(req, res);
  const [type, body] = path === '/demo.js' ? ['text/javascript', script] : ['text/html', page];
  res.writeHead(path === '/' || path === '/demo.js' ? 200 : 404, {
    'content-type': `${type}; charset=utf-8`,
    'content-security-policy': "default-src 'self'",
  });
  res.end(body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));

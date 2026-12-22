// The same handler for Node's (req, res): Express, plain Vercel functions, http.createServer.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { MAX_BODY_BYTES } from '../protocol/limits.js';

export type NodeRequest = IncomingMessage & { body?: unknown };

export function nodeAdapter(handle: (request: Request) => Promise<Response>) {
  return async (req: NodeRequest, res: ServerResponse) => {
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (value !== undefined && !name.startsWith(':'))
          headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      const method = req.method ?? 'GET';
      const body = method === 'POST' ? await readBody(req) : undefined;
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const response = await handle(new Request(url, { method, headers, body }));
      res.statusCode = response.status;
      response.headers.forEach((value, name) => res.setHeader(name, value));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.statusCode = 400;
      res.end();
    }
  };
}

/** Uses a body the framework has already read, otherwise reads it, stopping once it is too long. */
async function readBody(req: NodeRequest): Promise<string> {
  const parsed = req.body;
  if (typeof parsed === 'string') return parsed;
  if (Buffer.isBuffer(parsed)) return parsed.toString('utf8');
  if (parsed && typeof parsed === 'object' && Object.keys(parsed).length) return JSON.stringify(parsed);
  if (req.readableEnded) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
    size += chunks.at(-1)!.length;
    if (size > MAX_BODY_BYTES) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

import { MAX_LOCATION } from './limits.js';

const SAFE = /^\/[A-Za-z0-9\-._~%/:]*$/;
const IDENTIFIER = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,})$/i;

/** A page path or screen name with nothing personal that can be recognised from its shape, or null. */
export function cleanLocation(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const path = v.split(/[?#]/, 1)[0] ?? '';
  if (!SAFE.test(path)) return null;
  try {
    if (decodeURIComponent(path).includes('@')) return null;
  } catch {
    return null;
  }
  const out =
    path
      .split('/')
      .map((s) => (IDENTIFIER.test(s) ? ':id' : s))
      .join('/')
      .replace(/(?!^)\/+$/, '') || '/';
  return out.length <= MAX_LOCATION ? out : null;
}

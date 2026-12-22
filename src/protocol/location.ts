import { MAX_LOCATION, MAX_RAW_LOCATION } from './limits.js';

const SAFE = /^\/[A-Za-z0-9\-._~%/:]*$/;
const IDENTIFIER = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,})$/i;

/** A signed token, or an unbroken run long and mixed enough to be a random code. */
const isToken = (s: string) =>
  (s.startsWith('eyJ') && s.length >= 20) ||
  (s.match(/[A-Za-z0-9]{16,}/g) ?? []).some((run) => /[A-Za-z].*[A-Za-z]/.test(run) && /\d.*\d/.test(run));

/** A page path or screen name with nothing personal that can be recognised from its shape, or null. */
export function cleanLocation(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const path = v.split(/[?#]/, 1)[0] ?? '';
  if (path.length > MAX_RAW_LOCATION || !SAFE.test(path)) return null;
  try {
    if (decodeURIComponent(path).includes('@')) return null;
  } catch {
    return null;
  }
  const out =
    path
      .split('/')
      .map((s) => (IDENTIFIER.test(s) || isToken(s) ? ':id' : s))
      .join('/')
      .replace(/(?!^)\/+$/, '') || '/';
  return out.length <= MAX_LOCATION ? out : null;
}

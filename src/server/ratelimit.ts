/** A best-effort limit for one server instance. Keys are already hashed by the caller. */
export function rateLimiter(windowMs = 5 * 60_000) {
  const windows = new Map<string, { used: number; until: number }>();
  return (key: string, cost: number, max: number, now: number) => {
    let w = windows.get(key);
    if (!w || w.until <= now) {
      if (windows.size >= 10_000) windows.clear();
      windows.set(key, (w = { used: 0, until: now + windowMs }));
    }
    if (w.used + cost > max) return false;
    w.used += cost;
    return true;
  };
}

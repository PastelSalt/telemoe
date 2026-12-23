// Who may send events besides the app's own pages: sites and installed apps the owner has listed. This keeps other
// websites out of the statistics. It is not authentication: any script can send these headers.

const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#*\s]+$/;
const APP = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/** Exact origins, such as "https://example.com" or "tauri://localhost". No wildcards. */
export function listedOrigins(entries: string[] = []): Set<string> {
  return new Set(
    entries.map((entry) => {
      const origin = entry.toLowerCase().replace(/\/$/, '');
      if (!ORIGIN.test(origin))
        throw new Error(`TeleMoe: allowOrigins takes origins like "https://example.com", not "${entry}"`);
      return origin;
    }),
  );
}

export function listedApps(entries: string[] = []): string[] {
  for (const entry of entries)
    if (!APP.test(entry)) throw new Error(`TeleMoe: allowApps takes plain app names like "MyApp", not "${entry}"`);
  return entries;
}

/**
 * The listed app a request says it is, by the start of its User-Agent ("MyApp/1.0 (Android 15)"). A browser's POST
 * always carries Origin or Sec-Fetch-Site, so a request with either is judged as a page, whatever it calls itself.
 */
export function appOf(headers: Headers, agent: string, apps: string[]): string | null {
  if (headers.has('origin') || headers.has('sec-fetch-site')) return null;
  return apps.find((name) => agent === name || agent.startsWith(`${name}/`) || agent.startsWith(`${name} `)) ?? null;
}

export function appDevice(agent: string) {
  if (/iPad|Tablet/i.test(agent)) return 'tablet';
  return /Android|iPhone|\biOS\b/.test(agent) ? 'mobile' : 'desktop';
}

/** The version in a listed app's User-Agent: the "1.4.2" of "MyApp/1.4.2 (Android)". */
export function appVersion(agent: string, app: string) {
  if (!agent.startsWith(`${app}/`)) return null;
  return /^[0-9][0-9A-Za-z.+_-]{0,23}(?= |$)/.exec(agent.slice(app.length + 1))?.[0] ?? null;
}

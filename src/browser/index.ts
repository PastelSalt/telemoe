// TeleMoe browser SDK. Keeps nothing on the device except the opt-out choice.
const OPT_OUT = 'telemoe:optout';
const WAIT_MS = 4000;
const MAX_BATCH = 25;

export type Options = {
  /** The app's TeleMoe path, for example "/api/t". */
  endpoint: string;
  /** The current page. Return a route shape such as "/notes/:id" where the address holds anything private. */
  location?: () => string;
  enabled?: boolean;
  debug?: boolean;
};
export type Tracker = {
  view(location?: string): void;
  track(name: string, props?: Record<string, string | number | boolean>, extra?: { ms?: number }): void;
  optOut(): void;
  optIn(): void;
  isOptedOut(): boolean;
  /** Removes the page listeners, after sending what is queued. */
  stop(): void;
};

type Queued = { name: string; location: string; at: number; ms?: number; props?: object };

export function init({ endpoint, location, enabled = true, debug = false }: Options): Tracker {
  const noop = () => {};
  if (typeof window === 'undefined' || !enabled)
    return { view: noop, track: noop, optOut: noop, optIn: noop, isOptedOut: () => false, stop: noop };

  let optedOut = false;
  try {
    optedOut = localStorage.getItem(OPT_OUT) === '1';
  } catch {
    /* storage is blocked */
  }

  const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const context = readContext();
  let queue: Queued[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let page = '';
  let visibleSince: number | null = null;

  const now = () => Math.round(performance.now());
  const here = () => {
    try {
      return location ? location() : window.location.pathname;
    } catch {
      return '/';
    }
  };

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!queue.length) return;
    const sentAt = now();
    const events = queue.map(({ at, ...e }) => ({ ...e, ago_ms: sentAt - at }));
    queue = [];
    const body = JSON.stringify({ v: 1, sdk: 'browser/0.1.0', session, context, events });
    if (debug) console.debug('telemoe', body);
    try {
      const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
      if (navigator.sendBeacon?.(endpoint, blob)) return;
      fetch(endpoint, { method: 'POST', body: blob, keepalive: true }).catch(noop);
    } catch (error) {
      if (debug) console.debug('telemoe', error);
    }
  }

  function push(event: Omit<Queued, 'at'>) {
    queue.push({ ...event, at: now() });
    if (queue.length >= MAX_BATCH) flush();
    // the page may be closing, and then a timer never runs: send once this handler has finished
    else if (document.visibilityState === 'hidden') queueMicrotask(flush);
    else timer ??= setTimeout(flush, WAIT_MS);
  }

  /** Visible time since the last report, as an event for the page it was spent on. */
  function report() {
    const ms = visibleSince === null ? 0 : now() - visibleSince;
    visibleSince = null;
    if (ms > 0 && page && !optedOut) push({ name: 'engagement', location: page, ms });
  }
  const resume = () => {
    if (document.visibilityState !== 'hidden') visibleSince ??= now();
  };
  const leave = () => {
    report();
    flush();
  };
  const onVisibility = () => (document.visibilityState === 'hidden' ? leave() : resume());

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', resume);

  return {
    view(next) {
      if (optedOut) return;
      report();
      page = next ?? here();
      resume();
      push({ name: 'view', location: page });
      flush();
    },
    track(name, props, extra) {
      if (!optedOut) push({ name, location: page || here(), ms: extra?.ms, props });
    },
    optOut() {
      optedOut = true;
      queue = [];
      try {
        localStorage.setItem(OPT_OUT, '1');
      } catch {
        /* the choice lasts for this page only */
      }
    },
    optIn() {
      optedOut = false;
      try {
        localStorage.removeItem(OPT_OUT);
      } catch {
        /* storage is blocked */
      }
    },
    isOptedOut: () => optedOut,
    stop() {
      leave();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', resume);
    },
  };
}

/** Coarse facts about the visit. The referrer is a host name only, and never the app's own. */
function readContext() {
  const width = window.innerWidth;
  const context: Record<string, unknown> = {
    device: width < 768 ? 'mobile' : width < 1100 ? 'tablet' : 'desktop',
    locale: navigator.language?.split('-').slice(0, 2).join('-'),
  };
  try {
    const host = document.referrer && new URL(document.referrer).hostname;
    if (host && host !== window.location.hostname) context.referrer = host;
    const query = new URLSearchParams(window.location.search);
    const source = query.get('utm_source') ?? query.get('ref');
    if (source)
      context.campaign = { source, medium: query.get('utm_medium'), name: query.get('utm_campaign') };
  } catch {
    /* an unusual referrer or address is left out */
  }
  return context;
}

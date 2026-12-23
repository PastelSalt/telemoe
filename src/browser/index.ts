// TeleMoe browser SDK. Keeps nothing on the device except the opt-out choice.
const OPT_OUT = 'telemoe:optout';
const WAIT_MS = 4000;
const SDK = 'browser/0.1.0';
const MAX_BATCH = 25;
/** Back after this long away, the next view starts a new visit. */
const AWAY_MS = 30 * 60_000;
/** A touch screen whose shorter side is under this is a phone. */
const TABLET_PX = 600;

export type Options = {
  /** The app's TeleMoe path, for example "/api/t". */
  endpoint: string;
  /** The current page. Return a route shape such as "/notes/:id" where the address holds anything private. */
  location?: () => string;
  /** Count this page, and every change of address made without loading a page. No view() calls are needed. */
  auto?: boolean;
  enabled?: boolean;
  debug?: boolean;
  /**
   * Also send the phone's model, which only Chrome and its relatives on Android tell. The server stores it only
   * when its own `deviceModels` is on.
   */
  deviceModels?: boolean;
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

type Hinted = { userAgentData?: { getHighEntropyValues?: (names: string[]) => Promise<{ model?: string }> } };
type Queued = { name: string; location: string; at: number; ms?: number; props?: object };

export function init(options: Options): Tracker {
  const { endpoint, location, auto = false, enabled = true, debug = false, deviceModels = false } = options;
  const noop = () => {};
  if (typeof window === 'undefined' || !enabled)
    return { view: noop, track: noop, optOut: noop, optIn: noop, isOptedOut: () => false, stop: noop };

  let optedOut = false;
  try {
    optedOut = localStorage.getItem(OPT_OUT) === '1';
  } catch {
    /* storage is blocked */
  }

  let session = newSession();
  let context = readContext();
  let queue: Queued[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let page = '';
  /** the address the last view was counted at */
  let path = '';
  // the clock runs while the page is visible and focused; `seen` is what it has counted and not yet reported
  let since: number | null = null;
  let seen = 0;
  let shown = false;
  let hiddenAt = 0;
  let away = false;
  const robot = navigator.webdriver === true;
  const prerendering = () => (document as { prerendering?: boolean }).prerendering === true;

  const now = () => Math.round(performance.now());
  const here = () => {
    try {
      return location ? location() : window.location.pathname;
    } catch {
      return '/';
    }
  };

  // the model takes a moment to come, and the first view waits for it
  let asking = false;
  const hints = deviceModels ? (navigator as Hinted).userAgentData : undefined;
  if (hints?.getHighEntropyValues) {
    asking = true;
    const answered = (model?: string) => {
      asking = false;
      if (model) context.model = model;
      flush();
    };
    hints.getHighEntropyValues(['model']).then(
      (values) => answered(values.model),
      () => answered(),
    );
  }

  function send(body: string) {
    if (debug) console.debug('telemoe', body);
    try {
      const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
      if (navigator.sendBeacon?.(endpoint, blob)) return;
      fetch(endpoint, { method: 'POST', body: blob, keepalive: true }).catch(noop);
    } catch (error) {
      if (debug) console.debug('telemoe', error);
    }
  }

  /** An automated browser is not a visitor: the server hears of it once, so that it can say how many there were. */
  let told = false;
  function admit() {
    if (told) return;
    told = true;
    send(JSON.stringify({ v: 1, sdk: SDK, session, context: { automated: true }, events: [] }));
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!shown || !queue.length) return;
    const sentAt = now();
    const events = queue.map(({ at, ...e }) => ({ ...e, ago_ms: sentAt - at }));
    queue = [];
    send(JSON.stringify({ v: 1, sdk: SDK, session, context, events }));
  }

  function push(event: Omit<Queued, 'at'>) {
    // automated browsers are not visitors; a page nobody has seen keeps one batch, and only until it is seen
    if (robot || (!shown && queue.length >= MAX_BATCH)) return;
    queue.push({ ...event, at: now() });
    if (queue.length >= MAX_BATCH) flush();
    // the page may be closing, and then a timer never runs: send once this handler has finished
    else if (document.visibilityState === 'hidden') queueMicrotask(flush);
    else timer ??= setTimeout(flush, WAIT_MS);
  }

  /** Starts or pauses the clock. Focus inside an embedded frame still counts as focus. */
  function watch() {
    if (document.visibilityState !== 'hidden' && document.hasFocus()) since ??= now();
    else if (since !== null) {
      seen += now() - since;
      since = null;
    }
  }
  /** Time on the page since the last report, as an event for the page it was spent on. */
  function report() {
    const ms = seen + (since === null ? 0 : now() - since);
    seen = 0;
    since = null;
    if (ms > 0 && page && !optedOut) push({ name: 'engagement', location: page, ms });
  }
  /** The first time the page can be seen: what it queued until now counts from this moment. */
  function show() {
    if (shown || prerendering() || document.visibilityState === 'hidden') return;
    shown = true;
    for (const event of queue) event.at = now();
    if (!asking) flush();
  }
  function returned() {
    if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) away = true;
    hiddenAt = 0;
  }
  // focus on its way into a frame is briefly nowhere, so look once it has arrived
  const blurred = () => void setTimeout(watch);
  const leave = () => {
    report();
    flush();
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      leave();
      hiddenAt = Date.now();
    } else {
      returned();
      show();
      watch();
    }
  };

  function view(next?: string) {
    if (optedOut) return;
    if (robot) return admit();
    // with auto, the app's own view() for the page just counted adds nothing
    if (auto && !away && path === window.location.pathname && (next ?? here()) === page) return;
    path = window.location.pathname;
    report();
    if (document.visibilityState !== 'hidden') returned();
    if (away) {
      away = false;
      flush(); // what was queued belongs to the earlier visit
      session = newSession();
      context = { ...context, referrer: undefined, campaign: undefined };
    }
    page = next ?? here();
    watch();
    push({ name: 'view', location: page });
    if (!asking) flush();
  }
  /** Back from the back/forward cache, the page is seen again without loading again. */
  const onPageShow = (event: PageTransitionEvent) => {
    show();
    if (event.persisted && page) {
      path = ''; // seen again, so counted again
      view(page);
    } else watch();
  };

  const listeners: [EventTarget, string, (event: never) => void][] = [
    [document, 'visibilitychange', onVisibility],
    [document, 'prerenderingchange', onVisibility],
    [window, 'focus', watch],
    [window, 'blur', blurred],
    [window, 'pagehide', leave],
    [window, 'pageshow', onPageShow],
  ];
  // apps that change pages without loading them go through the history
  const unwrap: Array<() => void> = [];
  const changed = () => {
    if (window.location.pathname !== path) view();
  };
  if (auto) {
    listeners.push([window, 'popstate', changed]);
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = history[method];
      let on = true;
      const counting = function (this: History, ...args: Parameters<History['pushState']>) {
        original.apply(this, args);
        if (on) changed();
      };
      history[method] = counting;
      unwrap.push(() => {
        on = false; // someone may have wrapped ours since, and then it has to stay
        if (history[method] === counting) history[method] = original;
      });
    }
  }
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener as EventListener);
  show();
  if (auto) view();

  return {
    view,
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
      for (const undo of unwrap) undo();
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener as EventListener);
    },
  };
}

const newSession = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Coarse facts about the visit. The referrer is a host name only, and never the app's own. */
function readContext() {
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  const side = Math.min(window.screen.width, window.screen.height);
  const context: Record<string, unknown> = {
    device: !touch ? 'desktop' : side < TABLET_PX ? 'mobile' : 'tablet',
    locale: navigator.language?.split('-').slice(0, 2).join('-'),
    width: window.innerWidth,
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

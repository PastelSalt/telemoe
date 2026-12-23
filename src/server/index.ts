// TeleMoe inside an app's own backend: one handler that serves the browser SDK, takes events and answers
// statistics requests.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { parseBeacon } from '../protocol/beacon.js';
import { checkProps, droppedProps, keptProps, parseCatalogue, type Catalogue, type Props } from '../protocol/catalogue.js';
import { MAX_AGENT, MAX_BODY_BYTES } from '../protocol/limits.js';
import { postgresStore, type Query } from '../postgres/store.js';
import { BOT, browserOf, deviceOf, osOf, screenOf } from './classify.js';
import { nodeAdapter } from './node.js';
import { rateLimiter } from './ratelimit.js';
import { appDevice, appOf, appVersion, listedApps, listedOrigins } from './sources.js';
import dashboard from './dashboard.generated.js';
import script from './script.generated.js';
import type { EventRow, Metric, Store } from './store.js';
import { readSummary, type Summary } from './summary.js';
import { addDays, dayClock, daysBetween, isDay } from './time.js';

export type { Catalogue, EventRow, Metric, Query, Store, Summary };

export type Config = {
  /** the app's event list (spec/catalogue.schema.json) */
  catalogue: unknown;
  /** PostgreSQL: how to run one statement. Give this or `store`. */
  query?: Query;
  /** another database, for example `mongoStore(db)` from "telemoe/mongodb" */
  store?: Store;
  /** defines a "day", for example "Asia/Tokyo" */
  timeZone: string;
  environment?: 'production' | 'preview' | 'development';
  enabled?: boolean;
  rawDays?: number;
  dailyYears?: number;
  /** count daily visitors with a salted hash; needs clientIp */
  visitors?: boolean;
  privacySignals?: 'no-visitor' | 'drop';
  clientIp?: (headers: Headers) => string;
  country?: (headers: Headers) => string | null | undefined;
  exclude?: (headers: Headers) => boolean;
  /** other sites whose pages may send events, as exact origins: "https://example.com", "tauri://localhost" */
  allowOrigins?: string[];
  /** installed apps that may send events, by the name their User-Agent starts with: "MyApp/1.0 (Android 15)" */
  allowApps?: string[];
  /**
   * keep the device's model ("SM-A546E"). Browsers give it only when the SDK is started with `deviceModels` too.
   * Off by default: a rare phone can help to tell who someone is.
   */
  deviceModels?: boolean;
  /** who may read statistics; nobody unless this says yes */
  authorize?: (request: Request) => boolean | Promise<boolean>;
  now?: () => Date;
};

export const NOOP_SCRIPT =
  'export function init(){const n=()=>{};return{view:n,track:n,optOut:n,optIn:n,isOptedOut:()=>false,stop:n}}';
const tagOf = (body: string) => `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
const TAGS = new Map([script, dashboard, NOOP_SCRIPT].map((body) => [body, tagOf(body)]));
/** page loads of one daily visitor this close together are one visit */
const VISIT_MS = 30 * 60_000;
const PER_ADDRESS = 200;
const PER_INSTANCE = 2000;
/** the refusals worth a count; "disabled" and "empty" say nothing about who was missed */
const SKIPPED = new Set(['bot', 'automated', 'excluded', 'origin', 'body', 'signal', 'limit']);
/** counts written per instance in five minutes, so that a flood cannot write without end */
const SKIP_WRITES = 100;
/** an event may be this late, so a day is rolled up only this long after it ends */
const GRACE_MS = 15 * 60_000;

export function createTeleMoe(config: Config) {
  const {
    timeZone, environment = 'production', enabled = true, rawDays = 90, dailyYears = 5,
    visitors = false, privacySignals = 'no-visitor', clientIp, country, exclude, authorize,
    now = () => new Date(),
  } = config;
  if (!config.query === !config.store) throw new Error('TeleMoe: give it a database, as query or as store');
  const store = config.store ?? postgresStore(config.query!);
  const catalogue = parseCatalogue(config.catalogue);
  const app = catalogue.app;
  const localDay = dayClock(timeZone); // throws on an unknown time zone
  const origins = listedOrigins(config.allowOrigins);
  const apps = listedApps(config.allowApps);
  const originOf = (headers: Headers) => headers.get('origin')?.toLowerCase() ?? '';
  /** lets a listed site's browser accept the answer; `vary` keeps caches from mixing sites up */
  const shared = (headers: Headers): Record<string, string> => {
    const origin = originOf(headers);
    if (origins.has(origin)) return { 'access-control-allow-origin': origin, vary: 'origin' };
    return origins.size ? { vary: 'origin' } : {};
  };
  if (visitors && !clientIp) throw new Error('TeleMoe: visitors needs clientIp');
  if (!(rawDays >= 1 && dailyYears >= 1)) throw new Error('TeleMoe: retention must be at least 1');

  const limit = rateLimiter();
  const skipLimit = rateLimiter();
  let warnedUntil = 0;
  const limitKey = randomBytes(32);
  let salt: { day: string; value: string } | null = null;
  let maintained = { openDay: '', triedAt: 0 };

  async function visitorOf(ip: string, ua: string, at: Date) {
    const day = localDay(at);
    if (salt?.day !== day) salt = { day, value: await store.daySalt(app, day, randomBytes(32).toString('hex')) };
    return createHmac('sha256', salt.value).update(`${ip}|${ua}`).digest('hex').slice(0, 32);
  }

  async function ingest(request: Request): Promise<string> {
    if (!enabled) return 'dropped:disabled';
    const { headers } = request;
    const ua = (headers.get('user-agent') ?? '').slice(0, MAX_AGENT);
    const installed = appOf(headers, ua, apps);
    if (!ua || (!installed && BOT.test(ua))) return 'dropped:bot';
    if (exclude?.(headers)) return 'dropped:excluded';
    const host = headers.get('host') ?? new URL(request.url).host;
    const listed = origins.has(originOf(headers));
    if (!installed && !listed && !sameOrigin(headers, host)) return 'dropped:origin';
    const text = await readCapped(request);
    if (text === null) return 'dropped:body';
    const beacon = parseBeacon(safeJson(text), catalogue);
    if (!beacon) return 'dropped:body';
    if (beacon.context.automated) return 'dropped:automated';
    const signal = headers.get('dnt') === '1' || headers.get('sec-gpc') === '1';
    if (signal && privacySignals === 'drop') return 'dropped:signal';

    const at = now();
    const ip = clientIp?.(headers) ?? '';
    const key = ip ? createHmac('sha256', limitKey).update(ip).digest('hex') : 'all';
    if (!limit(key, beacon.events.length || 1, ip ? PER_ADDRESS : PER_INSTANCE, at.getTime())) {
      if (at.getTime() >= warnedUntil) {
        warnedUntil = at.getTime() + 5 * 60_000;
        console.warn(
          ip
            ? 'TeleMoe: events refused, one address is over the limit'
            : 'TeleMoe: events refused, the app is over the limit. Set clientIp so that each visitor has their own.',
        );
      }
      return 'dropped:limit';
    }
    if (!beacon.events.length) return 'dropped:empty';

    const visitor = visitors && !signal && ip ? await visitorOf(ip, ua, at) : null;
    const { context } = beacon;
    const code = country?.(headers) ?? '';
    const bare = (name: string) => name.split(':')[0]!.toLowerCase().replace(/^www\./, '');
    const ownHosts = [bare(host), ...(listed ? [bare(originOf(headers).split('//')[1]!)] : [])];
    const referrer = context.referrer && ownHosts.includes(context.referrer) ? null : context.referrer;
    const device = context.device ?? (installed ? appDevice(ua) : deviceOf(ua));
    // only views are counted by these, so only views keep them
    const facts = {
      referrer,
      campaign: context.campaign,
      device,
      browser: installed ?? browserOf(ua),
      os: osOf(ua, device),
      language: context.language?.split('-')[0] ?? null,
      country: /^[A-Z]{2}$/.test(code) ? code : null,
    };
    const none = { referrer: null, campaign: null, device: null, browser: null, os: null, language: null, country: null };
    // views take no declared properties, so theirs hold details of the device, with no change to the database
    const screen = context.width ? screenOf(context.width) : null;
    const model = config.deviceModels && !signal ? context.model : null;
    const version = installed ? appVersion(ua, installed) : null;
    const details =
      screen || model || version
        ? { ...(screen && { screen }), ...(model && { model }), ...(version && { version }) }
        : null;
    const rows: EventRow[] = beacon.events.map((e) => ({
      app,
      environment,
      occurred_at: new Date(at.getTime() - e.agoMs).toISOString(),
      name: e.name,
      session: beacon.session,
      visitor,
      location: e.location,
      ...(e.name === 'view' ? facts : none),
      duration_ms: e.durationMs,
      props: e.name === 'view' ? details : e.props,
    }));
    const ago = (ms: number) => new Date(at.getTime() - ms).toISOString();
    const hasView = beacon.events.some((e) => e.name === 'view');
    // visitor codes change daily, so a day back is as far as a visit can reach
    const visit = visitor && beacon.session
      ? {
          app, environment, visitor, session: beacon.session,
          ownSince: hasView ? null : ago(86_400_000),
          activeSince: ago(hasView ? VISIT_MS : 86_400_000),
        }
      : null;
    await store.insertEvents(rows, visit);
    return `ok:${rows.length}`;
  }

  /** How many requests were turned away each day, and why. Nothing else about them is kept. */
  async function countSkipped(outcome: string) {
    const reason = outcome.slice('dropped:'.length);
    // the daily totals hold the live app only
    if (environment !== 'production' || !SKIPPED.has(reason)) return;
    const at = now();
    if (!skipLimit('all', 1, SKIP_WRITES, at.getTime())) return;
    try {
      await store.countSkipped(app, localDay(at), reason);
    } catch (error) {
      console.error('TeleMoe could not count a refused request:', (error as Error).message);
    }
  }

  async function maintain() {
    const at = now();
    const today = localDay(at);
    await store.maintain({
      app,
      timeZone,
      openDay: localDay(new Date(at.getTime() - GRACE_MS)),
      rawBefore: new Date(at.getTime() - rawDays * 86_400_000).toISOString(),
      detailFrom: addDays(today, -rawDays),
      dailyFrom: addDays(today, -Math.round(dailyYears * 365.25)),
      saltFrom: addDays(today, -1),
      keptProps: keptProps(catalogue),
      droppedProps: droppedProps(catalogue),
    });
  }

  /**
   * The first request of a day does the housekeeping; a failure is retried an hour later. Only the production copy
   * does it by itself: a preview or a local copy may hold another event list or retention than the live app.
   */
  async function maintainWhenDue() {
    if (environment !== 'production') return;
    const at = now().getTime();
    const openDay = localDay(new Date(at - GRACE_MS));
    if (maintained.openDay === openDay || at - maintained.triedAt < 3_600_000) return;
    maintained = { openDay: maintained.openDay, triedAt: at };
    try {
      // another instance may have done it already
      if (((await store.lastRolledDay(app)) ?? '') < addDays(openDay, -1)) await maintain();
      maintained = { openDay, triedAt: 0 };
    } catch (error) {
      console.error('TeleMoe maintenance failed:', (error as Error).message);
    }
  }

  async function summary(range: { from: string; to: string; environment?: string }) {
    const { from, to } = range;
    const at = now();
    const longest = Math.ceil(dailyYears * 366);
    if (!isDay(from) || !isDay(to) || from > to || daysBetween(from, to) > longest)
      throw new RangeError('TeleMoe: "from" and "to" must be YYYY-MM-DD, in order, within the retention period');
    const days = Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => addDays(from, i));
    return readSummary(store, {
      app,
      timeZone,
      environment: range.environment ?? 'production',
      days,
      dayAfter: addDays(to, 1),
      activeSince: new Date(at.getTime() - 5 * 60_000).toISOString(),
      overdueBefore: addDays(localDay(at), -1),
      visitors,
      retention: { rawDays, dailyYears },
    });
  }

  async function stats(request: Request, params: URLSearchParams) {
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    // only `true` opens them: a refusal returned as an object must not count as a yes
    if ((await authorize?.(request)) !== true) return new Response(null, { status: 403, headers });
    await maintainWhenDue();
    const today = localDay(now());
    const to = params.get('to') ?? today;
    // "days" counts back from "to", so a viewer in another time zone need not know what today is here
    const count = Number(params.get('days') ?? 30);
    const span = Number.isInteger(count) && count >= 1 && count <= 4000 ? count : 0;
    try {
      const result = await summary({
        from: params.get('from') ?? (isDay(to) && span ? addDays(to, 1 - span) : ''),
        to,
        environment: params.get('environment') ?? undefined,
      });
      return Response.json(result, { headers });
    } catch (error) {
      return new Response(null, { status: error instanceof RangeError ? 400 : 500, headers });
    }
  }

  async function handle(request: Request): Promise<Response> {
    if (request.method === 'POST') {
      let outcome: string;
      try {
        outcome = await ingest(request);
      } catch (error) {
        console.error('TeleMoe could not record events:', (error as Error).message);
        outcome = 'dropped:error';
      }
      if (outcome.startsWith('ok:')) await maintainWhenDue();
      else await countSkipped(outcome);
      const headers = { 'x-telemoe': outcome, 'cache-control': 'no-store', ...shared(request.headers) };
      return new Response(null, { status: 204, headers });
    }
    if (request.method === 'OPTIONS' && origins.has(originOf(request.headers))) {
      const headers = {
        ...shared(request.headers),
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      };
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });
    const params = new URL(request.url).searchParams;
    if (params.has('stats')) return stats(request, params);
    // the dashboard holds no data; it stays available when collection is switched off
    const body = params.has('dashboard') ? dashboard : enabled ? script : NOOP_SCRIPT;
    const etag = TAGS.get(body)!;
    const headers = {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      etag,
      ...shared(request.headers),
    };
    if (request.headers.get('if-none-match')?.includes(etag)) return new Response(null, { status: 304, headers });
    return new Response(body, { headers });
  }

  /** An event from the app's own server code. No session, device or visitor. */
  async function track(name: string, props?: Props): Promise<boolean> {
    if (!enabled || !Object.hasOwn(catalogue.events, name)) return false;
    try {
      await store.insertEvents([
        {
          app, environment, occurred_at: now().toISOString(), name, session: null, visitor: null, location: null,
          referrer: null, campaign: null, device: null, browser: null, os: null, language: null, country: null,
          duration_ms: null, props: checkProps(catalogue.events[name]!, props),
        },
      ]);
      return true;
    } catch (error) {
      console.error('TeleMoe could not record an event:', (error as Error).message);
      return false;
    }
  }

  return { handle, node: nodeAdapter(handle), track, maintain, summary };
}

function sameOrigin(headers: Headers, host: string) {
  const hostOf = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  };
  const origin = headers.get('origin');
  if (origin) return hostOf(origin) === host;
  const site = headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  return hostOf(headers.get('referer') ?? '') === host;
}

/** The body as text, or null as soon as it passes the limit, whatever its headers say. */
async function readCapped(request: Request): Promise<string | null> {
  if (!request.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

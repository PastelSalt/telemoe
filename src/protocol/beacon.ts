// Protocol version 1: one request body into events that are safe to store (spec/protocol.md).
import { checkProps, type Catalogue, type EventDef, type Props } from './catalogue.js';
import { MAX_AGO_MS, MAX_DURATION_MS, MAX_EVENTS, PROTOCOL_VERSION } from './limits.js';
import { cleanLocation } from './location.js';

export type BeaconEvent = {
  name: string;
  location: string | null;
  agoMs: number;
  durationMs: number | null;
  props: Props | null;
};
export type BeaconContext = {
  device: 'mobile' | 'tablet' | 'desktop' | null;
  /** the page's width in CSS pixels; only its group is stored */
  width: number | null;
  /** the device's model as the client names it; stored only when the app asks for models */
  model: string | null;
  language: string | null;
  referrer: string | null;
  campaign: string | null;
  /** the browser says a program is driving it */
  automated: boolean;
};
export type Beacon = { session: string; context: BeaconContext; events: BeaconEvent[] };

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const whole = (v: unknown, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : null;
const matching = (v: unknown, pattern: RegExp): string | null => (typeof v === 'string' && pattern.test(v) ? v : null);

function parseContext(input: unknown): BeaconContext {
  const c = record(input);
  const campaign = record(c.campaign);
  const [source, medium, name] = ['source', 'medium', 'name'].map(
    (k) => matching(campaign[k], /^[A-Za-z0-9_.-]{1,60}$/) ?? '',
  );
  const referrer = typeof c.referrer === 'string' ? c.referrer.toLowerCase().replace(/^www\./, '') : null;
  return {
    device: matching(c.device, /^(mobile|tablet|desktop)$/) as BeaconContext['device'],
    width: whole(c.width, 20_000) || null,
    model: matching(c.model, /^[A-Za-z0-9][A-Za-z0-9 ._+()\/,-]{0,39}$/),
    language: matching(c.locale, /^[a-z]{2,3}(-[A-Za-z0-9]{2,4})?$/),
    referrer: matching(referrer, /^[a-z0-9.-]{1,100}$/),
    campaign: source ? [source, medium, name].join('|').replace(/\|+$/, '') : null,
    automated: c.automated === true,
  };
}

function parseEvent(input: unknown, catalogue: Catalogue): BeaconEvent | null {
  const e = record(input);
  const name = typeof e.name === 'string' ? e.name : '';
  let def: EventDef;
  if (name === 'view') def = {};
  else if (name === 'engagement') def = { duration: true };
  else if (Object.hasOwn(catalogue.events, name)) def = catalogue.events[name]!;
  else return null;
  const durationMs = def.duration ? whole(e.ms, MAX_DURATION_MS) : null;
  if (name === 'engagement' && !durationMs) return null;
  return {
    name,
    location: cleanLocation(e.location),
    agoMs: whole(e.ago_ms, MAX_AGO_MS) ?? 0,
    durationMs,
    props: checkProps(def, e.props),
  };
}

/** Null when the body is not a version 1 beacon. Unusable events are dropped, the rest are kept. */
export function parseBeacon(body: unknown, catalogue: Catalogue): Beacon | null {
  const b = record(body);
  const session = matching(b.session, /^[A-Za-z0-9_-]{8,64}$/);
  if (b.v !== PROTOCOL_VERSION || !session || !Array.isArray(b.events)) return null;
  return {
    session,
    context: parseContext(b.context),
    events: b.events
      .slice(0, MAX_EVENTS)
      .map((e) => parseEvent(e, catalogue))
      .filter((e) => e !== null),
  };
}

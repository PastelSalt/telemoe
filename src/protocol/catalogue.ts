// The event catalogue: what an app declares it collects. Anything not declared here is never stored.
import { MAX_PROPS, MAX_VALUE } from './limits.js';

export type PropDef =
  | { type: 'bool'; keep?: boolean }
  | { type: 'int'; keep?: boolean }
  | { type: 'enum'; values: string[]; keep?: boolean }
  | { type: 'id'; pattern: string; keep?: boolean };
export type EventDef = { duration?: boolean; props?: Record<string, PropDef> };
export type Catalogue = { app: string; events: Record<string, EventDef> };
export type Props = Record<string, string | number | boolean>;

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const APP = /^[a-z][a-z0-9_-]{0,39}$/;
export const BUILT_IN = ['view', 'engagement'];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (why: string): never => {
  throw new Error(`TeleMoe catalogue: ${why}`);
};

export function parseCatalogue(input: unknown): Catalogue {
  if (!isObject(input)) return fail('not an object');
  if (typeof input.app !== 'string' || !APP.test(input.app)) fail('"app" must be a short lower-case name');
  if (!isObject(input.events)) return fail('"events" must be an object');
  for (const [name, def] of Object.entries(input.events)) {
    if (!NAME.test(name) || BUILT_IN.includes(name)) fail(`bad or reserved event name "${name}"`);
    if (!isObject(def)) return fail(`event "${name}" must be an object`);
    if (def.duration !== undefined && typeof def.duration !== 'boolean') fail(`"${name}".duration must be true or false`);
    if (def.props === undefined) continue;
    if (!isObject(def.props)) return fail(`"${name}".props must be an object`);
    const props = Object.entries(def.props);
    if (props.length > MAX_PROPS) fail(`"${name}" has more than ${MAX_PROPS} properties`);
    for (const [key, p] of props) checkDef(`${name}.${key}`, key, p);
  }
  return input as Catalogue;
}

function checkDef(at: string, key: string, p: unknown) {
  if (!NAME.test(key)) fail(`bad property name "${at}"`);
  if (!isObject(p)) return fail(`"${at}" must be an object`);
  if (p.keep !== undefined && typeof p.keep !== 'boolean') fail(`"${at}".keep must be true or false`);
  if (p.type === 'bool' || p.type === 'int') return;
  if (p.type === 'enum') {
    const ok =
      Array.isArray(p.values) &&
      p.values.length > 0 &&
      p.values.every((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_VALUE);
    return ok ? undefined : fail(`"${at}" needs a list of values`);
  }
  if (p.type === 'id') {
    if (typeof p.pattern !== 'string' || !p.pattern.startsWith('^') || !p.pattern.endsWith('$'))
      return fail(`"${at}" needs a pattern from ^ to $`);
    new RegExp(p.pattern); // throws on a broken pattern
    return;
  }
  fail(`"${at}" has an unknown type (bool, int, enum or id)`);
}

function valid(def: PropDef, v: unknown): boolean {
  if (def.type === 'bool') return typeof v === 'boolean';
  if (def.type === 'int') return Number.isSafeInteger(v);
  if (typeof v !== 'string' || v.length > MAX_VALUE) return false;
  if (def.type === 'enum') return def.values.includes(v);
  // the match must be the whole value, whatever the pattern's own anchors cover
  return new RegExp(def.pattern).exec(v)?.[0] === v;
}

/** The declared properties of the right type, or null when there are none. */
export function checkProps(def: EventDef, input: unknown): Props | null {
  if (!def.props || !isObject(input)) return null;
  const out: Props = {};
  for (const [key, p] of Object.entries(def.props))
    if (Object.hasOwn(input, key) && valid(p, input[key])) out[key] = input[key] as string | number | boolean;
  return Object.keys(out).length ? out : null;
}

/** `event.property` names whose values are kept in the daily totals. */
export function keptProps(catalogue: Catalogue): string[] {
  return Object.entries(catalogue.events).flatMap(([name, def]) =>
    Object.entries(def.props ?? {})
      .filter(([, p]) => p.keep ?? (p.type === 'enum' || p.type === 'bool'))
      .map(([key]) => `${name}.${key}`),
  );
}

/** Properties that are declared and not kept: their counts go when the raw events would. */
export function droppedProps(catalogue: Catalogue): string[] {
  const kept = new Set(keptProps(catalogue));
  return Object.entries(catalogue.events)
    .flatMap(([name, def]) => Object.keys(def.props ?? {}).map((key) => `${name}.${key}`))
    .filter((prop) => !kept.has(prop));
}

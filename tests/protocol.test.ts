import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { describe, expect, it } from 'vitest';
import { parseBeacon } from '../src/protocol/beacon.js';
import { checkProps, parseCatalogue } from '../src/protocol/catalogue.js';
import { cleanLocation } from '../src/protocol/location.js';

const catalogue = parseCatalogue({
  app: 'demo',
  events: {
    video_play: { props: { video: { type: 'id', pattern: '^[0-9]{1,10}$', keep: true } } },
    mixed: {
      props: {
        lang: { type: 'enum', values: ['ja', 'en'] },
        on: { type: 'bool' },
        n: { type: 'int' },
      },
    },
    section_time: { duration: true },
  },
});

const beacon = (events: unknown[], extra: Record<string, unknown> = {}) =>
  parseBeacon({ v: 1, session: 'abcdefgh', context: {}, events, ...extra }, catalogue);

describe('cleanLocation', () => {
  it('drops query, fragment and trailing slash', () => {
    expect(cleanLocation('/news/?q=secret#top')).toBe('/news');
    expect(cleanLocation('/')).toBe('/');
  });
  it('replaces identifier segments', () => {
    expect(cleanLocation('/notes/12345')).toBe('/notes/:id');
    expect(cleanLocation('/u/3f2b8c1a-1111-2222-3333-444455556666/x')).toBe('/u/:id/x');
    expect(cleanLocation(`/reset/${'a1'.repeat(20)}`)).toBe('/reset/:id');
  });
  it('refuses addresses, unsafe text and long values', () => {
    expect(cleanLocation('/u/me@example.com')).toBeNull();
    expect(cleanLocation('/u/me%40example.com')).toBeNull();
    expect(cleanLocation('/a b')).toBeNull();
    expect(cleanLocation('https://x.test/a')).toBeNull();
    expect(cleanLocation(`/${'z'.repeat(200)}`)).toBeNull();
    expect(cleanLocation('/%E0%A4%A')).toBeNull();
  });
  it('masks tokens and leaves ordinary long addresses', () => {
    expect(cleanLocation('/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9')).toBe('/reset/:id');
    expect(cleanLocation('/invite/Xk9fQ2mP7vLr4TzW8aBc')).toBe('/invite/:id');
    for (const path of ['/blog/my-guide-to-2026-releases', '/wiki/internationalization2', '/Release-Notes-For-Version-2'])
      expect(cleanLocation(path)).toBe(path);
  });
  it('gives up on a very long address before working through it', () => {
    expect(cleanLocation(`/${'ab'.repeat(600)}`)).toBeNull();
    const started = performance.now();
    expect(cleanLocation(`${'/'.repeat(16_000)}a`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe('parseBeacon', () => {
  it('rejects a wrong version, session or shape', () => {
    expect(parseBeacon({ v: 2, session: 'abcdefgh', events: [] }, catalogue)).toBeNull();
    expect(beacon([], { session: 'x' })).toBeNull();
    expect(parseBeacon('nope', catalogue)).toBeNull();
  });

  it('drops undeclared events, including prototype names', () => {
    const out = beacon([{ name: 'nope' }, { name: 'constructor' }, { name: '__proto__' }, { name: 'view' }]);
    expect(out?.events.map((e) => e.name)).toEqual(['view']);
  });

  it('keeps only declared properties of the right type', () => {
    const [e] = beacon([
      { name: 'mixed', props: { lang: 'fr', on: true, n: 1.5, typed: 'hello', constructor: 'x' } },
    ])!.events;
    expect(e?.props).toEqual({ on: true });
    expect(beacon([{ name: 'video_play', props: { video: '12x' } }])!.events[0]?.props).toBeNull();
    expect(beacon([{ name: 'view', props: { lang: 'ja' } }])!.events[0]?.props).toBeNull();
  });

  it('applies the limits', () => {
    expect(beacon(Array(40).fill({ name: 'view' }))!.events).toHaveLength(25);
    const out = beacon([
      { name: 'engagement', ms: 9e9, ago_ms: 9e9 },
      { name: 'engagement' },
      { name: 'section_time', ms: 50 },
      { name: 'video_play', ms: 50 },
    ])!.events;
    expect(out.map((e) => [e.name, e.durationMs, e.agoMs])).toEqual([
      ['engagement', 3_600_000, 600_000],
      ['section_time', 50, 0],
      ['video_play', null, 0],
    ]);
  });

  it('reads context strictly', () => {
    const out = beacon([], {
      context: {
        device: 'toaster',
        locale: 'ja-JP',
        referrer: 'WWW.Example.com',
        campaign: { source: 'x', name: 'has space' },
      },
    });
    expect(out?.context).toEqual({
      device: null, width: null, model: null, language: 'ja-JP', referrer: 'example.com', campaign: 'x',
      automated: false,
    });
    expect(beacon([], { context: { automated: 'yes' } })?.context.automated).toBe(false);
    expect(beacon([], { context: { automated: true } })?.context.automated).toBe(true);
  });
});

describe('catalogue', () => {
  const schema = JSON.parse(readFileSync(new URL('../spec/catalogue.schema.json', import.meta.url), 'utf8'));
  const validate = new Ajv({ strict: false }).compile(schema);
  const bad: [string, unknown][] = [
    ['no app', { events: {} }],
    ['reserved name', { app: 'a', events: { view: {} } }],
    ['bad name', { app: 'a', events: { 'Bad-Name': {} } }],
    ['free text type', { app: 'a', events: { e: { props: { q: { type: 'string' } } } } }],
    ['unanchored pattern', { app: 'a', events: { e: { props: { q: { type: 'id', pattern: '[0-9]+' } } } } }],
    ['enum without values', { app: 'a', events: { e: { props: { q: { type: 'enum' } } } } }],
  ];

  it.each(bad)('refuses %s, in the parser and the schema', (_name, input) => {
    expect(() => parseCatalogue(input)).toThrow();
    expect(validate(input)).toBe(false);
  });

  it('accepts the same good catalogue in both', () => {
    expect(validate({ app: 'demo', events: { a: { duration: true, props: { b: { type: 'bool' } } } } })).toBe(true);
  });

  it('matches an id pattern against the whole value', () => {
    const def = { props: { x: { type: 'id' as const, pattern: '^a|b$' } } };
    expect(checkProps(def, { x: 'a-private-note' })).toBeNull();
  });
});

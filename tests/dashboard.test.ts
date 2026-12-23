// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buckets, toCsv, weekHours } from '../src/dashboard/data.js';
import '../src/dashboard/index.js';
import type { Summary } from '../src/server/summary.js';

const day = (d: string, visits: number) => ({ day: d, views: visits * 2, visits, visitors: null });
const summary = (extra: Partial<Summary> = {}): Summary => ({
  totals: { views: 6, visits: 3, visitors: null, bounces: 1, avgVisitMs: 65_000 },
  days: [day('2026-11-30', 1), day('2026-12-01', 2)],
  top: {
    location: [{ value: '/<img src=x onerror=alert(1)>', count: 4 }],
    referrer: [], campaign: [], country: [{ value: 'JP', count: 2 }], device: [{ value: 'mobile', count: 3 }],
    platform: [], screen: [], model: [], version: [], browser: [], os: [], language: [], hour: [{ value: '1:9', count: 4 }],
  },
  events: [{ name: 'video_play', count: 2, ms: 0, props: { video: [{ value: '=HYPERLINK(1)', count: 2 }] } }],
  activeNow: 1,
  maintainedThrough: '2026-11-30',
  maintenanceOverdue: false,
  timeZone: 'Asia/Tokyo',
  retention: { rawDays: 90, dailyYears: 5 },
  backupAt: null,
  skipped: [],
  ...extra,
});

const show = async (response: (url: string) => Response, attributes: Record<string, string> = {}) => {
  const fetch = vi.fn(async (url: string) => response(url));
  vi.stubGlobal('fetch', fetch);
  const element = document.createElement('telemoe-dashboard');
  element.setAttribute('endpoint', '/api/t');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.append(element);
  await vi.waitFor(() => expect(element.shadowRoot!.querySelector('[data-loading]')).toBeNull());
  return { element, root: element.shadowRoot!, fetch, text: () => element.shadowRoot!.textContent! };
};
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('dashboard data', () => {
  it('adds days into weeks that start on Monday, and into months', () => {
    const days = [day('2026-11-29', 1), day('2026-11-30', 2), day('2026-12-01', 4)];
    expect(buckets(days, 'week', 'visits')).toEqual([
      { key: '2026-11-23', value: 1 },
      { key: '2026-11-30', value: 6 },
    ]);
    expect(buckets(days, 'month', 'views')).toEqual([
      { key: '2026-11', value: 6 },
      { key: '2026-12', value: 8 },
    ]);
  });

  it('puts hours in a week that starts on Monday', () => {
    const week = weekHours([{ value: '1:9', count: 4 }, { value: '0:23', count: 1 }]);
    expect(week[0]![9]).toBe(4);
    expect(week[6]![23]).toBe(1);
  });

  it('neutralises spreadsheet formulas in the CSV', () => {
    const csv = toCsv(summary({ events: [{ name: 'e', count: 1, ms: 0, props: {} }] }));
    expect(csv).toContain('location,/<img src=x onerror=alert(1)>,count,4');
    const formula = toCsv(summary({ top: { ...summary().top, referrer: [{ value: '=1+1,a', count: 1 }] } }));
    expect(formula).toContain(`referrer,"'=1+1,a",count,1`);
  });
});

describe('<telemoe-dashboard>', () => {
  it('shows the numbers, asking for 30 days', async () => {
    const { text, fetch } = await show(() => Response.json(summary()));
    expect(fetch.mock.calls[0]![0]).toBe('/api/t?stats&days=30');
    for (const part of ['Visits', '33%', '1m 5s', 'Japan', 'Mobile', 'video_play', 'Telemetry powered by TeleMoe'])
      expect(text()).toContain(part);
    expect(text()).not.toContain('Daily visitors');
    expect(text()).not.toContain('Not counted');
  });

  const devices = summary({
    top: {
      ...summary().top,
      platform: ['iOS:mobile', 'iOS:tablet', 'Android:mobile', 'Windows:desktop', 'macOS:desktop', 'ChromeOS:desktop'].map(
        (value) => ({ value, count: 1 }),
      ),
      screen: [{ value: '390-429', count: 2 }],
      model: [{ value: 'SM-A546E', count: 1 }],
      version: [{ value: '1.4.2', count: 1 }],
    },
  });

  it('names each kind of device plainly, in either language and in the CSV', async () => {
    const { text } = await show(() => Response.json(devices));
    for (const part of ['App versions', '1.4.2', 'iPhone', 'iPad', 'Android phone', 'Windows computer', 'Mac', 'Chromebook', '390-429 px', 'SM-A546E'])
      expect(text()).toContain(part);
    expect(text()).not.toContain('iOS:mobile');
    const japanese = await show(() => Response.json(devices), { lang: 'ja' });
    expect(japanese.text()).toContain('Android スマートフォン');
    expect(toCsv(devices)).toContain('platform,iPhone,count,1');
  });

  it('shows no card for models where none are collected', async () => {
    const { text } = await show(() => Response.json(summary()));
    expect(text()).not.toContain('Device models');
  });

  it('shows the time spent on each value of a timed event', async () => {
    const events = [{ name: 'section_time', count: 3, ms: 9000, props: { section: [{ value: 'home', count: 2, ms: 6000 }] } }];
    const { text } = await show(() => Response.json(summary({ events })));
    expect(text()).toContain('2 · 6s');
    expect(toCsv(summary({ events }))).toContain('event,section_time.section=home,ms,6000');
  });

  it('treats everything it shows as text', async () => {
    const { root, text } = await show(() => Response.json(summary()));
    expect(root.querySelector('img')).toBeNull();
    expect(text()).toContain('<img src=x onerror=alert(1)>');
  });

  it('asks for another range when one is chosen', async () => {
    const { root, fetch } = await show(() => Response.json(summary()));
    [...root.querySelectorAll('button')].find((b) => b.textContent === '5 years')!.click();
    await vi.waitFor(() => expect(root.querySelector('[data-loading]')).toBeNull());
    expect(fetch.mock.calls.map((c) => c[0])).toContain('/api/t?stats&days=1826');
    const month = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Month')!;
    expect(month.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.readout')!.textContent).toBe('Highest: 2026-12: 2');
  });

  it('warns about overdue maintenance, and not about a backup nobody can set up', async () => {
    const { text } = await show(() => Response.json(summary({ maintenanceOverdue: true })));
    expect(text()).toContain('Maintenance is overdue');
    expect(text()).not.toMatch(/backup/i);
  });

  it('shows what was not counted, by reason', async () => {
    const skipped = [{ value: 'automated', count: 7 }, { value: 'excluded', count: 2 }];
    const { text } = await show(() => Response.json(summary({ skipped })));
    expect(text()).toContain('Not counted');
    expect(text()).toContain('Automated browsers');
    expect(toCsv(summary({ skipped }))).toContain('not counted,automated,count,7');
  });

  it('calls the visitor total what it is, a sum of each day’s visitors', async () => {
    const totals = { views: 6, visits: 3, visitors: 3, bounces: 1, avgVisitMs: 65_000 };
    const { text } = await show(() => Response.json(summary({ totals })));
    expect(text()).toContain('Daily visitors');
  });

  it('shows a property’s values as they are, whatever the property is called', async () => {
    const value = (v: string) => [{ value: v, count: 1 }];
    const props = { screen: value('settings'), device: value('failed'), language: value('ja') };
    const { root } = await show(() => Response.json(summary({ events: [{ name: 'e', count: 3, ms: 0, props }] })));
    const rows = [...root.querySelectorAll('li span:first-of-type')].map((s) => s.textContent);
    expect(rows).toEqual(expect.arrayContaining(['settings', 'failed', 'ja']));
    expect(rows).not.toContain('settings px');
  });

  it('says when the viewer is not allowed, or loading fails', async () => {
    expect((await show(() => new Response(null, { status: 403 }))).text()).toContain('not signed in');
    expect((await show(() => new Response(null, { status: 500 }))).text()).toContain('Could not load');
  });

  it('leaves this browser out when asked, and counts it again', async () => {
    const { root } = await show(() => Response.json(summary()));
    const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!;
    button("Don't count this browser").click();
    expect(localStorage.getItem('telemoe:optout')).toBe('1');
    button('Count this browser again').click();
    expect(localStorage.getItem('telemoe:optout')).toBeNull();
    expect(button("Don't count this browser")).toBeDefined();
  });

  it('offers no opt-out where the browser stores nothing', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    const { root } = await show(() => Response.json(summary()));
    expect(root.textContent).not.toContain('this browser');
  });

  const press = (root: ShadowRoot, label: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === label)!.click();

  it('offers to try again after a failed load', async () => {
    let fail = true;
    const { root, fetch, text } = await show(() =>
      fail ? new Response(null, { status: 500 }) : Response.json(summary()),
    );
    fail = false;
    press(root, 'Try again');
    await vi.waitFor(() => expect(text()).toContain('Visits'));
    expect(fetch.mock.calls.filter((c) => !c[0].includes('to='))).toHaveLength(2);
  });

  it('keeps the numbers on screen while another range loads', async () => {
    const { root, fetch, text } = await show(() => Response.json(summary()));
    let answer: (response: Response) => void = () => {};
    fetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    press(root, '7 days');
    const holder = root.querySelector('[part=root]')!;
    expect(holder.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('.tiles')).not.toBeNull();
    answer(Response.json(summary({ totals: { ...summary().totals, visits: 99 } })));
    await vi.waitFor(() => expect(holder.getAttribute('aria-busy')).toBe('false'));
    expect(text()).toContain('99');
  });

  it('shows ten rows of a long list until asked for all', async () => {
    const referrer = Array.from({ length: 30 }, (_, i) => ({ value: `site${i}.example`, count: 30 - i }));
    const { root, text } = await show(() => Response.json(summary({ top: { ...summary().top, referrer } })));
    expect(text()).toContain('site9.example');
    expect(text()).not.toContain('site10.example');
    press(root, 'Show all');
    expect(text()).toContain('site29.example');
  });

  const before = summary({ totals: { views: 3, visits: 6, visitors: null, bounces: 3, avgVisitMs: 65_000 } });
  const tiles = (root: ShadowRoot) => [...root.querySelectorAll('.tile')].map((tile) => tile.textContent);

  it('compares each number with the same number of days just before', async () => {
    const { root, fetch, text } = await show((url) => Response.json(url.includes('to=') ? before : summary()));
    await vi.waitFor(() => expect(text()).toContain('+100%'));
    expect(fetch.mock.calls[1]![0]).toBe('/api/t?stats&days=2&to=2026-11-29');
    expect(tiles(root)).toEqual([
      'Visits3-50%', 'Page views6+100%', 'Bounce rate33%-17 pts', 'Average visit1m 5s0%', 'On the site now1',
    ]);
    expect(text()).toContain('2 days before');
  });

  it('compares nothing when the period before is empty, or for today', async () => {
    const empty = summary({ totals: { views: 0, visits: 0, visitors: null, bounces: 0, avgVisitMs: null }, events: [] });
    const first = await show((url) => Response.json(url.includes('to=') ? empty : summary()));
    await vi.waitFor(() => expect(first.fetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve));
    expect(tiles(first.root)[0]).toBe('Visits3');
    expect(first.text()).not.toContain('before');

    const today = await show(() => Response.json(summary({ days: [day('2026-12-01', 2)] })));
    await new Promise((resolve) => setTimeout(resolve));
    expect(today.fetch).toHaveBeenCalledTimes(1);
  });

  it('says which time zone the hours are in', async () => {
    const { text } = await show(() => Response.json(summary()));
    expect(text()).toContain('Asia/Tokyo');
  });

  it('speaks Japanese, and lets the app rename things', async () => {
    const { element, text } = await show(() => Response.json(summary()), { lang: 'ja' });
    expect(text()).toContain('訪問');
    (element as HTMLElement & { labels: object }).labels = { 'event.video_play': '動画再生' };
    expect(text()).toContain('動画再生');
  });

  it('follows a language or an address given after it is on the page', async () => {
    const { element, text, fetch } = await show(() => Response.json(summary()));
    element.setAttribute('lang', 'ja');
    expect(text()).toContain('訪問');
    element.setAttribute('endpoint', '/admin/t');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/admin/t?stats&days=30', expect.anything()));
  });
});

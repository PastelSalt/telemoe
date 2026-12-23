// <telemoe-dashboard>: the statistics screen. Everything it shows is added as text, never as HTML, because
// page addresses, referrers and values come from visitors.
import type { Count, Summary } from '../server/summary.js';
import { buckets, platformName, toCsv, weekHours, type Metric, type Unit } from './data.js';
import { en, ja, type Labels } from './labels.js';
import css from './styles.js';

type Child = Node | string | number | null | undefined | false;
type Attributes = Record<string, string | number | boolean | ((event: Event) => void)>;

function h(tag: string, attributes: Attributes = {}, ...children: (Child | Child[])[]): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, String(value));
  }
  for (const child of children.flat())
    if (child !== null && child !== undefined && child !== false)
      element.append(typeof child === 'number' ? String(child) : child);
  return element;
}

/** The browser SDK reads this and then sends nothing. */
const OPT_OUT = 'telemoe:optout';
/** Whether this browser is left out; null where it stores nothing, so there is no choice to offer. */
function leftOut(): boolean | null {
  try {
    return localStorage.getItem(OPT_OUT) === '1';
  } catch {
    return null;
  }
}

const RANGES = [['today', 1], ['d7', 7], ['d30', 30], ['d90', 90], ['y1', 365], ['y5', 1826]] as const;
const LISTS = ['location', 'referrer', 'campaign', 'country', 'platform', 'device', 'browser', 'os', 'screen', 'model', 'version', 'language'] as const;
const unitsFor = (days: number): Unit[] =>
  days <= 14 ? ['day'] : days <= 90 ? ['day', 'week'] : days <= 366 ? ['day', 'week', 'month'] : ['week', 'month'];

function define() {
  class Dashboard extends HTMLElement {
    static observedAttributes = ['endpoint', 'lang'];
    #days = 30;
    #unit: Unit = 'day';
    #metric: Metric = 'visits';
    #summary: Summary | null = null;
    /** the same number of days just before, to compare with */
    #before: Summary | null = null;
    #problem: 'denied' | 'failed' | null = null;
    #loading = true;
    #request = 0;
    /** the lists asked to show every row */
    #whole = new Set<string>();
    #labels: Record<string, string> = {};

    /** Replaces any wording. Event and property names use "event.<name>" and "prop.<name>". */
    set labels(labels: Record<string, string>) {
      this.#labels = labels;
      this.#render();
    }
    get labels() {
      return this.#labels;
    }

    connectedCallback() {
      if (!this.shadowRoot) {
        const root = this.attachShadow({ mode: 'open' });
        try {
          // a constructed sheet works under a Content-Security-Policy that forbids inline styles
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          root.adoptedStyleSheets = [sheet];
        } catch {
          root.append(h('style', {}, css));
        }
        root.append(h('div', { part: 'root' }));
      }
      void this.#load();
    }

    attributeChangedCallback(name: string) {
      // no shadow root yet: the attribute came with the element, and connecting it reads it
      if (!this.shadowRoot) return;
      if (name === 'endpoint') {
        this.#summary = this.#before = null; // another app's numbers
        void this.#load();
      } else this.#render();
    }

    async #load() {
      const request = ++this.#request;
      this.#loading = true;
      this.#render();
      let summary: Summary | null = null;
      let problem: 'denied' | 'failed' | null = null;
      try {
        const response = await fetch(`${this.getAttribute('endpoint') ?? '/api/t'}?stats&days=${this.#days}`, {
          headers: { accept: 'application/json' },
        });
        if (response.ok) summary = (await response.json()) as Summary;
        else problem = response.status === 403 || response.status === 401 ? 'denied' : 'failed';
      } catch {
        problem = 'failed';
      }
      if (request !== this.#request) return; // a newer choice is on its way
      this.#summary = summary;
      this.#before = null;
      this.#problem = problem;
      this.#loading = false;
      this.#render();
      const before = summary && (await this.#previous(summary));
      if (!before || request !== this.#request || !before.totals.views) return;
      this.#before = before;
      this.#render();
    }

    async #previous(s: Summary): Promise<Summary | null> {
      const days = s.days.length;
      // today is unfinished, and nothing is kept long enough to compare the longest ranges
      if (days < 2 || days * 2 > s.retention.dailyYears * 366) return null;
      const to = new Date(Date.parse(s.days[0]!.day) - 86_400_000).toISOString().slice(0, 10);
      try {
        const response = await fetch(`${this.getAttribute('endpoint') ?? '/api/t'}?stats&days=${days}&to=${to}`, {
          headers: { accept: 'application/json' },
        });
        return response.ok ? ((await response.json()) as Summary) : null;
      } catch {
        return null; // the numbers stand on their own
      }
    }

    get #language() {
      return (this.getAttribute('lang') || document.documentElement.lang || 'en').toLowerCase().startsWith('ja')
        ? 'ja'
        : 'en';
    }

    #word(key: string): string {
      const words: Record<string, string> = this.#language === 'ja' ? ja : en;
      return this.#labels[key] ?? words[key] ?? key;
    }

    #number(n: number) {
      return n.toLocaleString(this.#language);
    }

    #duration(ms: number) {
      const s = Math.round(ms / 1000);
      return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
        : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
    }

    #name(dimension: string, value: string) {
      if (dimension === 'device') return this.#word(value);
      if (dimension === 'platform') return platformName(value, (key) => this.#word(key));
      if (dimension === 'screen') return `${value} px`;
      if (dimension === 'country' || dimension === 'language') {
        try {
          const type = dimension === 'country' ? 'region' : 'language';
          return new Intl.DisplayNames([this.#language], { type }).of(value) ?? value;
        } catch {
          return value;
        }
      }
      return value;
    }

    #choices<T extends string | number>(options: (readonly [T, string])[], current: T, choose: (value: T) => void) {
      return h(
        'div',
        { class: 'group', role: 'group' },
        options.map(([value, key]) =>
          h('button', { type: 'button', part: 'button', 'aria-pressed': value === current, onclick: () => choose(value) },
            this.#word(key)),
        ),
      );
    }

    #render() {
      const holder = this.shadowRoot?.querySelector('[part=root]');
      if (!holder) return;
      const s = this.#summary;
      const years = s?.retention.dailyYears ?? 5;
      const ranges = RANGES.filter(([, days]) => days <= years * 366).map(([key, days]) => [days, key] as const);
      // numbers already on screen stay there until their replacements arrive
      holder.setAttribute('aria-busy', String(this.#loading));
      holder.replaceChildren(h('div', {},
        h('header', {},
          h('h2', {}, this.#word('title')),
          this.#choices(ranges, this.#days, (days) => {
            this.#days = days;
            // the coarsest sensible bars for the range; the viewer can change it
            this.#unit = days > 366 ? 'month' : days > 90 ? 'week' : 'day';
            void this.#load();
          }),
        ),
        ...(s
          ? this.#body(s)
          : this.#loading
            ? [h('p', { 'data-loading': '', role: 'status' }, this.#word('loading'))]
            : [
                h('p', { class: 'warning', role: 'alert' }, this.#word(this.#problem ?? 'failed')),
                this.#problem === 'denied' ? null
                  : h('button', { type: 'button', part: 'button', onclick: () => void this.#load() }, this.#word('retry')),
              ]),
      ));
    }

    #body(s: Summary): Child[] {
      const warning = (key: string) => h('p', { class: 'warning', part: 'warning' }, this.#word(key));
      const t = s.totals;
      const years = s.retention.dailyYears;
      const was = this.#before?.totals;
      const signed = (n: number, options: Intl.NumberFormatOptions = {}) =>
        n.toLocaleString(this.#language, { ...options, signDisplay: 'exceptZero' });
      const change = (now: number | null, then: number | null | undefined) =>
        now === null || !then ? null : signed((now - then) / then, { style: 'percent', maximumFractionDigits: 0 });
      const rate = (totals: Summary['totals']) =>
        totals.visits ? Math.round((totals.bounces / totals.visits) * 100) : null;
      const bounce = rate(t);
      const bounced = was ? rate(was) : null;
      const tile = (key: string, value: string, delta: string | null = null) =>
        h('div', { class: 'tile', part: 'tile' }, h('span', {}, this.#word(key)), h('strong', {}, value),
          delta === null ? null : h('small', {}, delta));
      const out = leftOut();
      const lists = LISTS.filter((d) => s.top[d].length).map((d) => this.#card(this.#word(d), this.#list(d, d, s.top[d])));
      if (s.skipped.length) {
        const rows = s.skipped.map(({ value, count }) => ({ value: this.#word(`skip_${value}`), count }));
        const note = h('p', { class: 'muted' }, this.#word('skippedNote'));
        lists.push(this.#card(this.#word('skipped'), this.#list('_skipped', '', rows), note));
      }
      return [
        s.maintenanceOverdue ? warning('overdue') : null,
        h('div', { class: 'tiles' },
          t.visitors === null ? null
            : tile('visitors', this.#number(t.visitors), change(t.visitors, was?.visitors)),
          tile('visits', this.#number(t.visits), change(t.visits, was?.visits)),
          tile('views', this.#number(t.views), change(t.views, was?.views)),
          tile('bounce', bounce === null ? '–' : `${bounce}%`,
            bounce === null || bounced === null ? null : `${signed(bounce - bounced)} ${this.#word('points')}`),
          tile('time', t.avgVisitMs === null ? '–' : this.#duration(t.avgVisitMs),
            change(t.avgVisitMs, was?.avgVisitMs)),
          tile('active', this.#number(s.activeNow)),
        ),
        this.#before
          ? h('p', { class: 'muted' }, this.#word('compared').replace('{days}', String(this.#before.days.length)))
          : null,
        t.views || s.events.length ? null : h('p', { class: 'muted' }, this.#word('empty')),
        this.#trend(s),
        h('div', { class: 'cards' }, lists),
        s.top.hour.length ? this.#week(s.top.hour, s.timeZone) : null,
        s.events.length
          ? h('section', {}, h('h3', {}, this.#word('events')),
              h('div', { class: 'cards' }, s.events.map((e) => this.#event(e))))
          : null,
        h('div', { class: 'row' },
          h('div', { class: 'group' },
            h('button', { type: 'button', part: 'button', onclick: () => void this.#load() }, this.#word('refresh')),
            h('button', { type: 'button', part: 'button', onclick: () => this.#download(s) }, this.#word('csv')),
            out === null ? null
              : h('button', { type: 'button', part: 'button', onclick: () => this.#leaveOut(!out) },
                  this.#word(out ? 'countMe' : 'leaveMeOut')),
          ),
          h('footer', {},
            this.#word('kept').replace('{days}', String(s.retention.rawDays)).replace('{years}', String(years)),
            ' Telemetry powered by TeleMoe',
          ),
        ),
      ];
    }

    #card(title: string, ...content: Child[]) {
      return h('section', { class: 'card', part: 'card' }, h('h3', {}, title), content);
    }

    #list(key: string, dimension: string, rows: Count[]) {
      const most = rows[0]?.count || 1;
      const shown = this.#whole.has(key) ? rows : rows.slice(0, 10);
      return h('div', {},
        h('ol', {},
          shown.map(({ value, count, ms }) => {
            const bar = h('i');
            bar.style.width = `${(count / most) * 100}%`;
            const figure = ms ? `${this.#number(count)} · ${this.#duration(ms)}` : this.#number(count);
            return h('li', {}, bar, h('span', {}, this.#name(dimension, value)), h('span', {}, figure));
          }),
        ),
        shown.length < rows.length
          ? h('button', { type: 'button', part: 'button', onclick: () => {
              this.#whole.add(key);
              this.#render();
            } }, this.#word('showAll'))
          : null,
      );
    }

    #trend(s: Summary) {
      const metrics: Metric[] = s.totals.visitors === null ? ['visits', 'views'] : ['visitors', 'visits', 'views'];
      const units = unitsFor(this.#days);
      const bars = buckets(s.days, this.#unit, this.#metric);
      const most = Math.max(1, ...bars.map((b) => b.value));
      const label = (b: { key: string; value: number }) => `${b.key}: ${this.#number(b.value)}`;
      // until a bar is pointed at, the highest one gives the chart its scale
      const peak = bars.find((b) => b.value === most);
      const readout = h('div', { class: 'readout', 'aria-live': 'polite' },
        peak ? `${this.#word('peak')}: ${label(peak)}` : '');
      return h('section', { class: 'card', part: 'chart' },
        h('div', { class: 'row' },
          this.#choices(metrics.map((m) => [m, m] as const), this.#metric, (m) => {
            this.#metric = m;
            this.#render();
          }),
          this.#choices(units.map((u) => [u, u] as const), this.#unit, (u) => {
            this.#unit = u;
            this.#render();
          }),
        ),
        readout,
        h('div', { class: bars.length > 90 ? 'plot dense' : 'plot' },
          bars.map((b) => {
            const bar = h('div', { class: 'bar' });
            bar.style.height = `${(b.value / most) * 100}%`;
            const show = () => (readout.textContent = label(b));
            // days can number in the hundreds: only short charts are stepped through by keyboard
            const tab: Attributes = bars.length <= 31 ? { tabindex: 0 } : {};
            return h('div',
              { class: 'slot', title: label(b), 'aria-label': label(b), role: 'img', onmouseenter: show, onfocus: show, ...tab },
              bar);
          }),
        ),
        h('div', { class: 'axis' }, h('span', {}, bars[0]?.key), h('span', {}, bars.at(-1)?.key)),
        h('details', {},
          h('summary', {}, this.#word('table')),
          h('div', { class: 'scroll' },
            h('table', {},
              h('tr', {}, h('th', {}, this.#word('date')), h('th', {}, this.#word(this.#metric))),
              bars.map((b) => h('tr', {}, h('td', {}, b.key), h('td', {}, this.#number(b.value)))),
            ),
          ),
        ),
      );
    }

    #week(hours: Count[], timeZone: string) {
      const week = weekHours(hours);
      const most = Math.max(1, ...week.flat());
      // 2026-06-01 is a Monday
      const dayName = (i: number) =>
        new Date(Date.UTC(2026, 5, 1 + i)).toLocaleDateString(this.#language, { weekday: 'short', timeZone: 'UTC' });
      return this.#card(
        this.#word('hours'),
        h('p', { class: 'muted' }, timeZone),
        h('div', { class: 'week' },
          h('b'),
          Array.from({ length: 24 }, (_, hour) => h('b', {}, hour % 6 === 0 ? hour : '')),
          week.map((row, i) => [
            h('b', {}, dayName(i)),
            ...row.map((count, hour) => {
              const fill = h('i');
              fill.style.opacity = String(count / most);
              const label = `${dayName(i)} ${hour}:00 · ${this.#number(count)}`;
              return h('div', { title: label, 'aria-label': label, role: 'img' }, fill);
            }),
          ]).flat(),
        ),
      );
    }

    #event(e: Summary['events'][number]) {
      return this.#card(
        this.#labels[`event.${e.name}`] ?? e.name,
        h('p', {}, this.#number(e.count), e.ms ? ` · ${this.#word('total')} ${this.#duration(e.ms)}` : ''),
        ...Object.entries(e.props).map(([prop, rows]) =>
          h('div', {},
            h('p', { class: 'muted' }, this.#labels[`prop.${prop}`] ?? prop),
            // the app's own words, whatever the property is called
            this.#list(`${e.name}.${prop}`, '', rows),
          ),
        ),
      );
    }

    #leaveOut(out: boolean) {
      try {
        if (out) localStorage.setItem(OPT_OUT, '1');
        else localStorage.removeItem(OPT_OUT);
      } catch {
        /* storage filled up or was blocked since: the button keeps its old label */
      }
      this.#render();
    }

    #download(s: Summary) {
      // the byte-order mark makes Excel read the file as UTF-8
      const url = URL.createObjectURL(new Blob(['\uFEFF', toCsv(s)], { type: 'text/csv;charset=utf-8' }));
      const link = h('a', { href: url, download: 'telemoe.csv' });
      link.click();
      URL.revokeObjectURL(url);
    }
  }
  customElements.define('telemoe-dashboard', Dashboard);
}

// nothing happens where there is no page, as during server rendering
if (typeof customElements !== 'undefined' && !customElements.get('telemoe-dashboard')) define();

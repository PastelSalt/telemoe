// The dashboard's arithmetic, apart from the page so it can be tested.
import type { Count, Summary } from '../server/summary.js';
import { en } from './labels.js';

export type Unit = 'day' | 'week' | 'month';
export type Metric = 'views' | 'visits' | 'visitors';

/** The Monday of a day's week. */
function monday(day: string) {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
  return at.toISOString().slice(0, 10);
}

const ON: Record<string, string> = { mobile: 'onPhone', tablet: 'onTablet', desktop: 'onComputer' };

/** "Android:mobile", a system and a kind of device, as a person would say it. */
export function platformName(value: string, word: (key: string) => string) {
  const [os = '', device = ''] = value.split(':');
  if (os === 'iOS') return device === 'tablet' ? 'iPad' : 'iPhone';
  if (os === 'macOS' && device === 'desktop') return 'Mac';
  if (os === 'ChromeOS') return 'Chromebook';
  return `${os} ${word(ON[device] ?? device)}`;
}

/** Days added up into the chart's bars. */
export function buckets(days: Summary['days'], unit: Unit, metric: Metric) {
  const out = new Map<string, number>();
  for (const d of days) {
    const key = unit === 'day' ? d.day : unit === 'week' ? monday(d.day) : d.day.slice(0, 7);
    out.set(key, (out.get(key) ?? 0) + (d[metric] ?? 0));
  }
  return [...out].map(([key, value]) => ({ key, value }));
}

/** "weekday:hour" counts (0 is Sunday) as 7 rows of 24, Monday first. */
export function weekHours(hours: Count[]) {
  const week = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const { value, count } of hours) {
    const [weekday = 0, hour = 0] = value.split(':').map(Number);
    const row = week[(weekday + 6) % 7];
    if (row && hour < 24) row[hour]! += count;
  }
  return week;
}

/** A leading quote stops a spreadsheet from running a visitor's text as a formula. */
function cell(value: string | number) {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(s: Summary) {
  const rows: (string | number)[][] = [['section', 'name', 'metric', 'value']];
  for (const d of s.days) {
    rows.push(['day', d.day, 'views', d.views], ['day', d.day, 'visits', d.visits]);
    if (d.visitors !== null) rows.push(['day', d.day, 'visitors', d.visitors]);
  }
  for (const [dimension, list] of Object.entries(s.top))
    for (const { value, count } of list) {
      const name = dimension === 'platform' ? platformName(value, (key) => en[key as keyof typeof en]) : value;
      rows.push([dimension, name, 'count', count]);
    }
  for (const { value, count } of s.skipped) rows.push(['not counted', value, 'count', count]);
  for (const e of s.events) {
    rows.push(['event', e.name, 'count', e.count]);
    for (const [prop, list] of Object.entries(e.props))
      for (const { value, count, ms } of list) {
        rows.push(['event', `${e.name}.${prop}=${value}`, 'count', count]);
        if (ms) rows.push(['event', `${e.name}.${prop}=${value}`, 'ms', ms]);
      }
  }
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

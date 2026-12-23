// What a database has to do for TeleMoe. postgres/store.ts and mongodb/store.ts are the two that exist.
export type EventRow = {
  app: string;
  environment: string;
  occurred_at: string;
  name: string;
  session: string | null;
  visitor: string | null;
  location: string | null;
  referrer: string | null;
  campaign: string | null;
  device: string | null;
  browser: string | null;
  os: string | null;
  language: string | null;
  country: string | null;
  duration_ms: number | null;
  props: object | null;
};

/** A counted visitor's batch from one page, so that it can join the visit the visitor is already on. */
export type Visit = {
  app: string;
  environment: string;
  visitor: string;
  session: string;
  /** where to look for the page's own code: null for a batch with a view, which starts from the latest visit */
  ownSince: string | null;
  /** the latest visit counts only if it did something after this instant */
  activeSince: string;
};

export type Maintenance = {
  app: string;
  timeZone: string;
  /** days before this one are finished and may be rolled up */
  openDay: string;
  /** raw rows older than this instant are past retention */
  rawBefore: string;
  /** non-kept property totals older than this day are removed */
  detailFrom: string;
  /** daily totals older than this day are removed */
  dailyFrom: string;
  saltFrom: string;
  keptProps: string[];
  droppedProps: string[];
};

/** One number of one day. `dimension` says of what: a page, a referrer, a property value, or nothing. */
export type Metric = { day: string; metric: string; dimension: string; value: number };

/** The events of one app and environment on the days from `from` up to, not including, `after`, in `timeZone`. */
export type Range = { app: string; timeZone: string; environment: string; from: string; after: string };

export type Store = {
  /** with a `visit`, the rows take the code of the visit they belong to */
  insertEvents(rows: EventRow[], visit?: Visit | null): Promise<void>;
  /** the day's salt, made by whoever asks first; salts older than yesterday go */
  daySalt(app: string, day: string, fresh: string): Promise<string>;
  lastRolledDay(app: string): Promise<string | null>;
  /** rolls finished days into daily totals, then deletes what is past retention; safe to repeat */
  maintain(options: Maintenance): Promise<void>;
  /** the numbers of a range, counted from its events */
  aggregate(range: Range): Promise<Metric[]>;
  /**
   * The daily totals from `from` to before `after`, up to `through`. Views, visits and visitors keep their day; the
   * rest come added up, with day "".
   */
  totals(app: string, from: string, after: string, through: string): Promise<Metric[]>;
  /** adds one to the day's count of requests turned away for this reason */
  countSkipped(app: string, day: string, reason: string): Promise<void>;
  /** those counts from `from` to before `after`, added up by reason */
  skipped(app: string, from: string, after: string): Promise<{ value: string; count: number }[]>;
  /** how many visits did something after `since` */
  activeSessions(app: string, environment: string, since: string): Promise<number>;
  /** whether a production event of a day before `before` is not yet in the daily totals */
  overdue(app: string, before: string, timeZone: string, rolled: string | null): Promise<boolean>;
};

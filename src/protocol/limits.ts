export const PROTOCOL_VERSION = 1;
export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_EVENTS = 25;
export const MAX_PROPS = 8;
export const MAX_VALUE = 64;
export const MAX_LOCATION = 128;
/** Longer text is refused, or cut, before any pattern runs over it: some patterns slow down badly on long input. */
export const MAX_RAW_LOCATION = 1024;
export const MAX_AGENT = 1024;
/** Different pages, referrers, or values of one property, kept per day; the rest are counted as (other). */
export const MAX_DISTINCT_PER_DAY = 1000;
export const MAX_DURATION_MS = 60 * 60_000;
export const MAX_AGO_MS = 10 * 60_000;

// Coarse facts from a User-Agent string, which is then thrown away. After aqua-iro-archive.
// CUBOT is a phone maker, not a robot.
export const BOT =
  /(?<! cu)bot|crawl|spider|slurp|headless|phantomjs|lighthouse|pagespeed|pingdom|preview|facebookexternalhit|embedly|curl|wget|python|node-fetch|axios|go-http|okhttp|apache-httpclient|\bjava\/|playwright/i;

export function browserOf(ua: string) {
  if (/\bLine\//i.test(ua)) return 'LINE app';
  if (/Instagram/i.test(ua)) return 'Instagram app';
  if (/FBAN|FBAV/.test(ua)) return 'Facebook app';
  if (/Twitter/i.test(ua)) return 'X app';
  // Android marks the web view inside an app
  if (/;\s*wv\)/.test(ua)) return 'In-app browser';
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS/.test(ua)) return 'Firefox';
  if (/CriOS|Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  // Apple's web view inside an app (or a site saved to the home screen) leaves "Safari" out
  if (/(iPhone|iPad|iPod|Macintosh).*AppleWebKit/.test(ua)) return 'In-app browser';
  return 'Other';
}

/** `device` is what the client saw: an iPad calls itself a Mac, but has a touch screen. */
export function osOf(ua: string, device?: string | null) {
  if (/iPhone|iPad|iPod|\biOS\b/.test(ua)) return 'iOS';
  // no Mac has a touch screen: an iPad, or an iPhone asking for the desktop site
  if (device && device !== 'desktop' && /Macintosh/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X|\bmacOS\b/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Other';
}

export function deviceOf(ua: string) {
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'mobile';
  return 'desktop';
}

/** The lower edges, in CSS pixels, of the page widths kept together: where layouts usually change. */
const WIDTHS = [1440, 1024, 600, 430, 390, 360];

export function screenOf(width: number) {
  const i = WIDTHS.findIndex((edge) => width >= edge);
  if (i < 0) return `<${WIDTHS.at(-1)}`;
  return i === 0 ? `${WIDTHS[0]}+` : `${WIDTHS[i]}-${WIDTHS[i - 1]! - 1}`;
}

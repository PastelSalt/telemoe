// Coarse facts from a User-Agent string, which is then thrown away. After aqua-iro-archive.
// CUBOT is a phone maker, not a robot.
export const BOT =
  /(?<! cu)bot|crawl|spider|slurp|headless|phantomjs|lighthouse|pagespeed|pingdom|preview|facebookexternalhit|embedly|curl|wget|python|node-fetch|axios|go-http|okhttp|apache-httpclient|\bjava\/|playwright/i;

export function browserOf(ua: string) {
  if (/\bLine\//i.test(ua)) return 'LINE app';
  if (/Instagram/i.test(ua)) return 'Instagram app';
  if (/FBAN|FBAV/.test(ua)) return 'Facebook app';
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS/.test(ua)) return 'Firefox';
  if (/CriOS|Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Other';
}

/** `device` is what the client saw: an iPad calls itself a Mac, but has a touch screen. */
export function osOf(ua: string, device?: string | null) {
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (device === 'tablet' && /Macintosh/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Other';
}

export function deviceOf(ua: string) {
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'mobile';
  return 'desktop';
}

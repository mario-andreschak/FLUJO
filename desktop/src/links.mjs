// Which addresses open inside the app, in a window of their own, or in the person's browser.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function parse(url) {
  try { return new URL(url.startsWith('blob:') ? url.slice('blob:'.length) : url); } catch { return null; }
}

/** FLUJO's own pages. The same server answers as localhost and 127.0.0.1, and sign-in pages return to either. */
export function isFlujo(url, appUrl) {
  const target = parse(url);
  const app = appUrl ? parse(appUrl) : null;
  return Boolean(target && app && target.protocol === 'http:' && LOOPBACK.has(target.hostname) && target.port === app.port);
}

const isWeb = (url) => ['http:', 'https:'].includes(parse(url)?.protocol);
const isMail = (url) => parse(url)?.protocol === 'mailto:';

/**
 * What a page that opens a window gets: 'app' (a FLUJO page), 'popup' (a sign-in window FLUJO's page follows until it
 * comes back), 'browser' or 'deny'.
 */
export function windowFor({ url, disposition = '', features = '' }, appUrl) {
  if (isFlujo(url, appUrl)) return 'app';
  if (url === 'about:blank') return 'popup';
  if (isWeb(url)) return disposition === 'new-window' && !/noopener/.test(features) ? 'popup' : 'browser';
  return isMail(url) ? 'browser' : 'deny';
}

/** What a window does when its page wants to go to another address: 'stay' inside it, 'browser' or 'deny'. */
export function navigationFor(url, appUrl, { popup = false } = {}) {
  if (isFlujo(url, appUrl)) return 'stay';
  if (popup && (isWeb(url) || url === 'about:blank')) return 'stay';
  return isWeb(url) || isMail(url) ? 'browser' : 'deny';
}

/** What FLUJO's own pages may use without asking; pages from elsewhere, such as a sign-in window, get nothing. */
const ALLOWED = new Set(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'fileSystem', 'pointerLock']);
export const mayUse = (permission, url, appUrl) => ALLOWED.has(permission) && isFlujo(url ?? '', appUrl);

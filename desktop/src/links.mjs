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

const FLEET_VIEW_HOST = /^m_[a-z2-7]{26}\.localhost$/;

/** Another of the person's machines, shown through this FLUJO's Fleet view at `http://<machine id>.localhost:<port>`. */
export function isFleetView(url) {
  const target = parse(url);
  return Boolean(target && target.protocol === 'http:' && FLEET_VIEW_HOST.test(target.hostname) && target.port !== '');
}

const isWeb = (url) => ['http:', 'https:'].includes(parse(url)?.protocol);
const isMail = (url) => parse(url)?.protocol === 'mailto:';

/** The same machine's view: the same `<machine id>.localhost:<port>` as the page `from` shows. */
const sameView = (url, from) => isFleetView(url) && isFleetView(from) && parse(url).host === parse(from).host;

/**
 * What a page (at `from`) that opens a window gets: 'app' (a FLUJO page, or another machine in the Fleet view when
 * FLUJO's own page or that machine's view opens it), 'popup' (a sign-in window FLUJO's page follows until it comes
 * back), 'browser' or 'deny'.
 */
export function windowFor({ url, disposition = '', features = '' }, appUrl, from = '') {
  if (isFlujo(url, appUrl)) return 'app';
  if (isFleetView(url) && (isFlujo(from, appUrl) || sameView(url, from))) return 'app';
  if (url === 'about:blank') return 'popup';
  if (isWeb(url)) return disposition === 'new-window' && !/noopener/.test(features) ? 'popup' : 'browser';
  return isMail(url) ? 'browser' : 'deny';
}

/**
 * What a window does when its page (at `from`) wants to go to another address: 'stay' inside it, 'browser' or
 * 'deny'. A window showing another machine keeps to that machine's own view (the same host and port) and FLUJO's
 * own pages.
 */
export function navigationFor(url, appUrl, { popup = false, from = '' } = {}) {
  if (isFlujo(url, appUrl)) return 'stay';
  if (sameView(url, from)) return 'stay';
  if (popup && (isWeb(url) || url === 'about:blank')) return 'stay';
  return isWeb(url) || isMail(url) ? 'browser' : 'deny';
}

/** What FLUJO's own pages may use without asking; pages from elsewhere, such as a sign-in window, get nothing. */
const ALLOWED = new Set(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'fileSystem', 'pointerLock']);
export const mayUse = (permission, url, appUrl) => ALLOWED.has(permission) && isFlujo(url ?? '', appUrl);

/**
 * The address of a call this FLUJO makes to `origin` for `path`: protocol, host and port come from `origin` alone, and
 * the path and query are set as path and query, never resolved as an address. So no path a caller sends (`//host/x`,
 * `/\host`, `http://host/x`, dot segments) can send the call to another computer, another port or another protocol.
 * Use it whenever any part of the path came from a request.
 */
export function urlOn(origin: string, path: string): URL {
  const fixed = new URL(origin);
  const target = new URL(fixed.origin);
  const query = path.indexOf('?');
  target.pathname = query < 0 ? path : path.slice(0, query);
  target.search = query < 0 ? '' : path.slice(query);
  if (target.origin !== fixed.origin) throw new Error(`A call meant for ${fixed.origin} would leave it.`);
  return target;
}

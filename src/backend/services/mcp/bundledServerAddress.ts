type Environment = Readonly<Record<string, string | undefined>>;

const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]']);

/** An address FLUJO gives itself: this computer, any port, nothing behind it. */
function flujoLocalUrl(value: string | undefined): URL | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && THIS_COMPUTER.has(url.hostname)
    && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
    ? url
    : undefined;
}

/**
 * The address a bundled server reaches FLUJO at: where FLUJO runs now.
 *
 * Never store the result. FLUJO can start on another port next time, and a
 * stored address then points at nothing. `saved` is what the server's record
 * holds. An address on this computer is FLUJO's own from an earlier start, so
 * only its port can be out of date; any other address was chosen by a person
 * and is kept.
 */
export function bundledServerAddress(
  saved: string | undefined,
  env: Environment = process.env,
): string | undefined {
  const current = env.FLUJO_BASE_URL?.trim() || undefined;
  const address = saved?.trim();
  if (!address) return current;
  const own = flujoLocalUrl(address);
  if (!own) return address;
  if (flujoLocalUrl(current)) return current;
  if (!env.PORT) return address;
  own.port = env.PORT;
  return own.origin;
}

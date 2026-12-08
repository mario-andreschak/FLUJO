const BASE = 'http://flujo.invalid';

/**
 * The page to go back to after editing an agent from a Persona's setup, or null. Only a Persona page
 * of this app qualifies; dot segments are resolved first, so `/personas/../api/flow` does not pass.
 */
export function personaReturnPath(requested: string | null | undefined): string | null {
  if (!requested || !requested.startsWith('/') || requested.startsWith('//') || requested.includes('\\')) return null;
  let url: URL;
  try {
    url = new URL(requested, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || !/^\/personas\/[^/]+/.test(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Public `/api/*` allow-list for the fail-closed origin guard middleware (#142).
 *
 * `src/proxy.ts` runs the exposure Host boundary against every `/api/:path*`
 * request, then applies the same-Origin / DNS-rebinding check by default. The
 * only routes that must stay reachable from another origin are enumerated here.
 *
 * This list is the central review artifact: adding an entry exempts a route
 * from the same-Origin half (never the selected exposure Host scope), so every
 * addition must be a deliberate, reviewed diff.
 * `__tests__/security/routeGuardDrift.test.ts` snapshots this set and asserts
 * every entry maps to a real route file, so a new sensitive route can never be
 * made public by accident (and a stale entry can never silently open nothing).
 *
 * `/mcp-proxy/*` and `/mcp-flows` are intentionally absent: another website never uses them.
 *
 * `/v1` split (#143): the middleware matcher now ALSO covers `/v1/:path*`. Only
 * the genuinely-public OpenAI-compatible surface (`/v1/chat/completions`,
 * `/v1/models`) is public — see `PUBLIC_OPENAI_EXACT_PATHS`/`isPublicOpenAiPath`
 * below. Everything else under `/v1` (notably the internal
 * `/v1/chat/conversations/**` control-plane) is fail-closed by the same
 * localhost / DNS-rebinding guard as `/api`.
 */

/**
 * Routes matched EXACTLY. Use exact matching (not prefix) so an entry can never
 * accidentally open a sibling route (e.g. `/api/oauth/callback` must not also
 * match `/api/oauth/callback-evil`).
 */
export const PUBLIC_API_EXACT_PATHS: readonly string[] = [
  // External OAuth provider redirect target (top-level browser redirect).
  '/api/oauth/callback',
  // Registry-account OAuth sign-in callback (#207): the hosted registry redirects
  // the browser here cross-origin. Exact-path only, so `...callback-evil` and the
  // local-only `.../oauth/initiate` are NOT opened. State/PKCE are validated
  // server-side and no token is ever returned in the response body.
  '/api/registry/oauth/callback',
];

/**
 * Routes matched by PREFIX (a trailing-`/` bounded prefix, so only genuine
 * sub-paths match). Used for dynamic segments like `[id]`.
 */
export const PUBLIC_API_PREFIXES: readonly string[] = [
  // Inbound external webhook triggers (`/api/webhooks/[id]`). Gated by a
  // per-execution `X-Flujo-Token` and the trigger's `allowExternal` flag.
  '/api/webhooks/',
];

/** Strip a single trailing slash (but keep the root "/"). */
function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

/**
 * Whether `pathname` is an intentionally-public `/api` route that the origin
 * guard middleware must let through regardless of Origin, after Host exposure
 * policy has passed.
 */
export function isPublicApiPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  if (PUBLIC_API_EXACT_PATHS.includes(p)) return true;
  for (const prefix of PUBLIC_API_PREFIXES) {
    // `prefix` ends with '/'. Match either the exact base (prefix without the
    // trailing slash) or any bounded sub-path under it.
    if (p === prefix.slice(0, -1) || p.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * The OpenAI-compatible endpoints for other programs (#143). Everything else
 * under `/v1/*` — notably the internal `/v1/chat/conversations/**` control-plane
 * (list / respond-approve / PATCH / DELETE / debug / edit-state / breakpoints) —
 * is an internal control-plane and must pass the localhost origin guard.
 *
 * Exact paths plus one model-id segment keep `/v1/chat/conversations`,
 * `/v1/models-evil` and deeper model paths closed.
 */
export const PUBLIC_OPENAI_EXACT_PATHS: readonly string[] = [
  '/v1/a2a',
  '/v1/a2a/card',
  '/v1/chat/completions',
  '/v1/messages',
  '/v1/messages/count_tokens',
  '/v1/models',
  '/v1/responses',
];

const PUBLIC_OPENAI_MODEL_PATH = /^\/v1\/models\/[^/]+$/;

export const PUBLIC_WELL_KNOWN_EXACT_PATHS: readonly string[] = [
  '/.well-known/agent-card.json',
];

export function isPublicWellKnownPath(pathname: string): boolean {
  return PUBLIC_WELL_KNOWN_EXACT_PATHS.includes(normalizePath(pathname));
}

/**
 * Whether `pathname` is one of the OpenAI-compatible `/v1` endpoints that
 * programs use, and other websites when the person allowed them.
 */
export function isPublicOpenAiPath(pathname: string): boolean {
  const normalized = normalizePath(pathname);
  return PUBLIC_OPENAI_EXACT_PATHS.includes(normalized) || PUBLIC_OPENAI_MODEL_PATH.test(normalized);
}

/** Addresses that look into the folder they are given. It may lie on another computer, which then learns who asks. */
const LOOKS_INTO: Readonly<Record<string, string>> = { '/api/browse': 'path', '/api/data-folder': 'look', '/api/projects': 'folder' };

function decoded(pathname: string): string {
  try { return decodeURI(pathname); } catch { return pathname; }
}

/** Whether it is enough to open this address: it gives an agent work, or looks into a folder that somebody named. */
export function actsWhenOpened(address: string): boolean {
  const { pathname, searchParams } = new URL(address);
  const place = normalizePath(decoded(pathname));
  return place === '/v1/chat/completions' || (place in LOOKS_INTO && searchParams.has(LOOKS_INTO[place]));
}

/** The addresses other programs use for the AIs and agents of this FLUJO. `services/websites` says which websites may. */
export function isAiOrAgentPath(pathname: string): boolean {
  return isPublicOpenAiPath(pathname) || isPublicWellKnownPath(pathname);
}

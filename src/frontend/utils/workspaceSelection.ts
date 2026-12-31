import { earlyAnswerOr } from './earlyAnswers';

/**
 * Client-side workspace selection (#406).
 *
 * Three responsibilities, deliberately kept in one small module so there is a
 * single source of truth for "which workspace is the UI looking at":
 *
 *  1. Persist the selection per browser (SSR-safe, synchronous, same
 *     `flujo-` localStorage convention as useUiPreference).
 *  2. Attach the selection to every same-origin API request, by wrapping
 *     `window.fetch` the same way the encryption-lock interceptor does. Doing it
 *     centrally is what makes "every workspace-sensitive client request includes
 *     the selection" true by construction instead of by 200 call-site edits that
 *     one future feature will forget.
 *  3. Notify subscribers when the selection changes, so views can drop the
 *     previous workspace's data instead of showing it under the new tab.
 */

import type { WorkspaceOwnerName, WorkspaceRight } from '@/shared/types/accounts';

export const DEFAULT_WORKSPACE = 'default-workspace';
export const WORKSPACE_STORAGE_KEY = 'flujo-ui:workspace';
export const WORKSPACE_CHANGED_EVENT = 'flujo:workspace-changed';
export const WORKSPACE_QUERY_PARAM = 'workspace';
/** Per-tab (sessionStorage) workspace of a tab that stayed put while another tab switched. */
export const TAB_WORKSPACE_STORAGE_KEY = 'flujo-ui:tab-workspace';

const WORKSPACE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED_WORKSPACE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Workspace owned by the UI currently mounted in THIS browsing context.
 *
 * localStorage is shared by every tab. It is useful as the preference for the
 * next page load, but it must never be the live request-routing authority: tab
 * B changing that preference while tab A is still rendering A-owned ids would
 * otherwise retag A's next fetch as B. WorkspaceBootstrap freezes this value
 * before any data-bearing provider mounts and a real navigation replaces it.
 */
let activeWorkspace: string | null = null;

/** The workspace another tab switched to while this one stays on its own, until the person decides. */
let switchedElsewhere: string | null = null;
const switchedElsewhereListeners = new Set<() => void>();
const testResetListeners = new Set<() => void>();

export function onWorkspaceTestReset(listener: () => void): void {
  testResetListeners.add(listener);
}

function announceSwitchedElsewhere(workspace: string | null): void {
  if (switchedElsewhere === workspace) return;
  switchedElsewhere = workspace;
  for (const listener of switchedElsewhereListeners) listener();
}

function readTabWorkspace(): string | null {
  try {
    const raw = window.sessionStorage.getItem(TAB_WORKSPACE_STORAGE_KEY);
    return isValidWorkspaceName(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeTabWorkspace(workspace: string | null): void {
  try {
    if (workspace) window.sessionStorage.setItem(TAB_WORKSPACE_STORAGE_KEY, workspace);
    else window.sessionStorage.removeItem(TAB_WORKSPACE_STORAGE_KEY);
  } catch {
    /* without sessionStorage the tab still stays put until it reloads */
  }
}

/** Mirrors the server-side allowlist so a corrupted preference can't be sent. */
export function isValidWorkspaceName(value: unknown): value is string {
  return typeof value === 'string'
    && WORKSPACE_NAME_PATTERN.test(value)
    && !WINDOWS_RESERVED_WORKSPACE_NAME.test(value);
}

/**
 * The tab-local active workspace, read synchronously so the first render already
 * has the right value (no flash of the default workspace's data). Before
 * initialization it falls back to the persisted preference, or to default on
 * the server, for a missing/corrupt entry, or in private mode.
 */
export function getSelectedWorkspace(): string {
  if (typeof window === 'undefined') return DEFAULT_WORKSPACE;
  if (activeWorkspace) return activeWorkspace;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    return isValidWorkspaceName(raw) ? raw : DEFAULT_WORKSPACE;
  } catch {
    return DEFAULT_WORKSPACE;
  }
}

/**
 * Add an explicit workspace query parameter to a URL. Unlike the fetch
 * interceptor this is also used for URLs that escape the page (EventSource,
 * clipboard values, OAuth redirects and external MCP configs), so it always
 * writes the workspace — including default-workspace — to keep the link stable.
 */
export function withWorkspaceUrl(
  input: string,
  workspace: string = getSelectedWorkspace(),
): string {
  if (!isValidWorkspaceName(workspace)) workspace = DEFAULT_WORKSPACE;
  const absolute = /^[A-Za-z][A-Za-z\d+.-]*:/.test(input) || input.startsWith('//');
  try {
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
    const url = new URL(input, base);
    url.searchParams.set(WORKSPACE_QUERY_PARAM, workspace);
    return absolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return input;
  }
}

export type WorkspacePageRequest =
  | { kind: 'none' }
  | { kind: 'valid'; workspace: string }
  | { kind: 'invalid'; raw: string };

/**
 * Read workspace intent from the browser's top-level page URL. This is used
 * only by WorkspaceBootstrap; API/fetch URLs must never change UI selection.
 */
export function readWorkspacePageRequest(
  href: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): WorkspacePageRequest {
  try {
    const values = new URL(href, 'http://localhost').searchParams.getAll(WORKSPACE_QUERY_PARAM);
    if (values.length === 0) return { kind: 'none' };
    // The same name twice (a link pasted together) still names one workspace.
    if (new Set(values).size !== 1 || !isValidWorkspaceName(values[0])) {
      return { kind: 'invalid', raw: values.join(',') };
    }
    return { kind: 'valid', workspace: values[0] };
  } catch {
    return { kind: 'invalid', raw: '' };
  }
}

/** Preserve the current deep link while changing its authoritative workspace. */
export function workspacePageUrl(
  workspace: string,
  href: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  const safeWorkspace = isValidWorkspaceName(workspace) ? workspace : DEFAULT_WORKSPACE;
  const url = new URL(href, 'http://localhost');
  url.searchParams.set(WORKSPACE_QUERY_PARAM, safeWorkspace);
  return url.toString();
}

/**
 * Where somebody lands who changes the workspace: this page there. An open chat stays behind, because its address leads
 * back to the workspace it lies in.
 */
export function pageInOtherWorkspace(
  workspace: string,
  href: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  const { pathname, searchParams } = new URL(href, 'http://localhost');
  return workspacePageUrl(workspace, searchParams.has('conversation') ? new URL(pathname, href).href : href);
}

/** The workspace the next page load opens, ignoring the one this tab is frozen on. */
export function getStoredWorkspacePreference(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    return isValidWorkspaceName(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * This page without the link's workspace. The parameter is kept, set to
 * `workspace`, only when the browser could not remember that choice.
 */
export function workspaceLinkRecoveryUrl(
  workspace: string,
  href: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string {
  const url = new URL(href, 'http://localhost');
  url.searchParams.delete(WORKSPACE_QUERY_PARAM);
  if (getStoredWorkspacePreference() !== workspace) {
    url.searchParams.set(WORKSPACE_QUERY_PARAM, isValidWorkspaceName(workspace) ? workspace : DEFAULT_WORKSPACE);
  }
  return url.toString();
}

/** Workspace-specific browser-storage key for content or secret state. */
export function workspaceStorageKey(key: string): string {
  return `${key}:${getSelectedWorkspace()}`;
}

export const workspaceSessionKey = workspaceStorageKey;
export const workspaceLocalStorageKey = workspaceStorageKey;

/**
 * Persist and broadcast the preference for the next navigation. This deliberately
 * does not mutate the mounted tab's active request workspace. Invalid names are
 * ignored rather than stored, so a bad value cannot wedge the UI.
 */
export function setSelectedWorkspace(workspace: string): void {
  if (typeof window === 'undefined' || !isValidWorkspaceName(workspace)) return;
  writeTabWorkspace(null);
  announceSwitchedElsewhere(null);
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspace);
  } catch {
    /* a workspace selection we can't persist is still usable this session */
  }
  window.dispatchEvent(
    new CustomEvent(WORKSPACE_CHANGED_EVENT, { detail: { workspace } }),
  );
}

/** Subscribe to selection changes. Returns an unsubscribe function. */
export function onWorkspaceChanged(listener: (workspace: string) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ workspace?: string }>).detail;
    listener(detail?.workspace ?? getSelectedWorkspace());
  };
  window.addEventListener(WORKSPACE_CHANGED_EVENT, handler);
  return () => window.removeEventListener(WORKSPACE_CHANGED_EVENT, handler);
}

let installed = false;
let storageListenerInstalled = false;
let repairedCorruptSelection = false;
let fetchBeforeWorkspaceInterceptor: typeof window.fetch | null = null;
let workspaceFetchInterceptor: typeof window.fetch | null = null;
let workspaceStorageListener: ((event: StorageEvent) => void) | null = null;
interface PhoneHostRequestScope {
  readonly csrf: string;
  readonly workspace: string;
  readonly signal: AbortSignal;
  readonly onAccessEnded: () => void;
}
let phoneHostMode = false;
let phoneHostScope: PhoneHostRequestScope | undefined;

/** Set only by the opted-in same-origin phone host before providers mount. */
export function bindPhoneHostRequests(scope?: PhoneHostRequestScope): void {
  phoneHostMode = true;
  phoneHostScope = scope ? Object.freeze({ ...scope }) : undefined;
}

/**
 * Which requests carry the workspace: same-origin `/api/...` and `/v1/...`
 * calls. Cross-origin requests (model providers, the MCP registry) must never
 * receive FLUJO's internal workspace name, and static assets don't care.
 */
function shouldAnnotate(url: URL): boolean {
  if (typeof window === 'undefined') return false;
  if (url.origin !== window.location.origin) return false;
  return url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/v1/')
    || url.pathname === '/mcp-flows'
    || url.pathname.startsWith('/mcp-proxy/');
}

function resolveUrl(input: RequestInfo | URL): URL | null {
  try {
    if (typeof input === 'string') return new URL(input, window.location.href);
    if (input instanceof URL) return input;
    if (typeof Request !== 'undefined' && input instanceof Request) {
      return new URL(input.url, window.location.href);
    }
  } catch {
    /* opaque or malformed URL: leave the request untouched */
  }
  return null;
}

/**
 * Install the workspace fetch interceptor. Idempotent, and a no-op on the
 * server. An explicit `?workspace=` normally wins. The opted-in phone host
 * requires the server-admitted workspace and rejects conflicting callers.
 */
export function installWorkspaceInterceptor(): void {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  installed = true;

  fetchBeforeWorkspaceInterceptor = window.fetch;
  const originalFetch = fetchBeforeWorkspaceInterceptor.bind(window);
  workspaceFetchInterceptor = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const workspace = getSelectedWorkspace();
    const url = resolveUrl(input);
    if (!url || !shouldAnnotate(url)) {
      return originalFetch(input, init);
    }

    if (phoneHostMode) {
      const scope = phoneHostScope;
      const requested = url.searchParams.getAll(WORKSPACE_QUERY_PARAM);
      const source = typeof Request !== 'undefined' && input instanceof Request ? input : null;
      const headers = new Headers(init?.headers ?? source?.headers);
      if (!scope || scope.signal.aborted || workspace !== scope.workspace || requested.length > 1
        || requested.some(value => value !== scope.workspace)
        || (headers.has('x-flujo-workspace') && headers.get('x-flujo-workspace') !== scope.workspace)) {
        return Promise.reject(new DOMException('Phone workspace access ended.', 'AbortError'));
      }
      url.searchParams.set(WORKSPACE_QUERY_PARAM, scope.workspace);
      headers.set('x-flujo-workspace', scope.workspace);
      const method = (init?.method ?? source?.method ?? 'GET').toUpperCase();
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) headers.set('x-phone-csrf', scope.csrf);
      const signal = AbortSignal.any([scope.signal, ...(source?.signal ? [source.signal] : []), ...(init?.signal ? [init.signal] : [])]);
      const options = { ...init, headers, signal, credentials: 'same-origin' as const, redirect: 'error' as const };
      const forwarded = source ? new Request(new Request(url.toString(), source), options) : url.toString();
      return originalFetch(forwarded, source ? undefined : options).then(async response => {
        if (signal.aborted) { await response.body?.cancel().catch(() => {}); throw signal.reason; }
        if (response.status === 401 || response.status === 403) scope.onAccessEnded();
        return response;
      });
    }

    const isNamed = url.searchParams.has(WORKSPACE_QUERY_PARAM);
    if (!isNamed) url.searchParams.set(WORKSPACE_QUERY_PARAM, workspace);
    if (typeof Request !== 'undefined' && input instanceof Request) {
      // Rebuild the Request so body/method/headers/signal survive the rewrite.
      return originalFetch(isNamed ? input : new Request(url.toString(), input), init);
    }
    const ask = () => originalFetch(isNamed ? input : url.toString(), init);
    return (init?.method ?? 'GET') === 'GET' && !init?.signal ? earlyAnswerOr(url.pathname + url.search, ask) : ask();
  };
  window.fetch = workspaceFetchInterceptor;
}

/**
 * Where this tab goes when the person follows another tab's switch: the same
 * page in the new workspace. The active workspace is passed explicitly for
 * deterministic tests; in production it is the frozen workspace of this tab.
 */
export function workspaceStorageNavigationUrl(
  storedValue: string | null,
  currentWorkspace: string = getSelectedWorkspace(),
  href: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
): string | null {
  const nextWorkspace = isValidWorkspaceName(storedValue)
    ? storedValue
    : DEFAULT_WORKSPACE;
  return nextWorkspace === currentWorkspace
    ? null
    : pageInOtherWorkspace(nextWorkspace, href);
}

/**
 * Install all browser-side workspace guards before any data provider mounts.
 * The URL wins for a deep link and is frozen as this tab's active request
 * workspace. Corrupt localStorage is repaired synchronously when there is no
 * URL override. A native `storage` event is emitted only in *other* tabs; those
 * tabs keep their frozen workspace (also for their own reloads) and offer to
 * follow the switch, so nothing typed there is lost (#1552).
 */
export function initializeWorkspaceSelection(): { repaired: boolean } {
  if (typeof window === 'undefined') return { repaired: false };

  const pageRequest = readWorkspacePageRequest();
  let storedWorkspace = DEFAULT_WORKSPACE;
  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (isValidWorkspaceName(raw)) {
      storedWorkspace = raw;
    } else if (raw !== null && pageRequest.kind !== 'valid') {
      window.localStorage.setItem(WORKSPACE_STORAGE_KEY, DEFAULT_WORKSPACE);
      repairedCorruptSelection = true;
    }
  } catch {
    /* URL/default selection remains usable when localStorage is unavailable. */
  }

  if (activeWorkspace === null) {
    activeWorkspace = pageRequest.kind === 'valid'
      ? pageRequest.workspace
      : readTabWorkspace() ?? storedWorkspace;
  }

  installWorkspaceInterceptor();
  if (!storageListenerInstalled) {
    storageListenerInstalled = true;
    workspaceStorageListener = (event: StorageEvent) => {
      if (event.key !== WORKSPACE_STORAGE_KEY || event.oldValue === event.newValue) return;
      // The phone host and frames inside a tab follow their own admission or their parent.
      if (phoneHostMode || window.self !== window.top) return;
      if (event.storageArea) {
        try {
          if (event.storageArea !== window.localStorage) return;
        } catch {
          // A privacy/security policy may block the localStorage getter. There
          // is no trustworthy shared preference to follow in that environment.
          return;
        }
      }
      // Never reload this tab from under the person (#1552): it keeps working
      // in its own workspace, remembers it for its own reloads, and offers the switch.
      const current = getSelectedWorkspace();
      const next = isValidWorkspaceName(event.newValue) ? event.newValue : DEFAULT_WORKSPACE;
      writeTabWorkspace(next === current ? null : current);
      announceSwitchedElsewhere(next === current ? null : next);
    };
    window.addEventListener('storage', workspaceStorageListener);
  }

  const repaired = repairedCorruptSelection;
  repairedCorruptSelection = false;
  return { repaired };
}

/** True while this tab deliberately stays on its own workspace after another tab switched. */
export function isTabApartFromSharedWorkspace(): boolean {
  return typeof window !== 'undefined' && readTabWorkspace() !== null;
}

/**
 * Make a confirmed link workspace the next-load choice. A tab that stays on its
 * own workspace, or a frame inside a tab, keeps the other tabs' choice instead
 * of announcing a switch nobody made.
 */
export function rememberLinkWorkspace(workspace: string): void {
  if (typeof window === 'undefined') return;
  if (window.self !== window.top || readTabWorkspace() === workspace) return;
  setSelectedWorkspace(workspace);
}

/** The workspace another tab switched to, while this tab stays on its own; null when they agree. */
export function getWorkspaceSwitchedElsewhere(): string | null {
  return switchedElsewhere;
}

export function onWorkspaceSwitchedElsewhere(listener: () => void): () => void {
  switchedElsewhereListeners.add(listener);
  return () => switchedElsewhereListeners.delete(listener);
}

/** The person chose to keep this tab where it is; ask again only on the next switch. */
export function dismissWorkspaceSwitchedElsewhere(): void {
  announceSwitchedElsewhere(null);
}

/** Follow the other tab into the workspace it switched to. */
export function followWorkspaceSwitchedElsewhere(): void {
  const next = switchedElsewhere;
  if (!next || typeof window === 'undefined') return;
  const destination = workspaceStorageNavigationUrl(next);
  if (!destination) {
    announceSwitchedElsewhere(null);
    return;
  }
  writeTabWorkspace(null);
  window.location.assign(destination);
}

/** Test seam for the module-level browsing-context guards. */
export function __resetWorkspaceSelectionForTests(): void {
  for (const listener of testResetListeners) listener();
  phoneHostMode = false; phoneHostScope = undefined;
  activeWorkspace = null;
  switchedElsewhere = null;
  switchedElsewhereListeners.clear();
  repairedCorruptSelection = false;
  if (typeof window === 'undefined') return;
  if (workspaceStorageListener) {
    window.removeEventListener('storage', workspaceStorageListener);
  }
  workspaceStorageListener = null;
  storageListenerInstalled = false;
  if (
    workspaceFetchInterceptor
    && fetchBeforeWorkspaceInterceptor
    && window.fetch === workspaceFetchInterceptor
  ) {
    window.fetch = fetchBeforeWorkspaceInterceptor;
  }
  workspaceFetchInterceptor = null;
  fetchBeforeWorkspaceInterceptor = null;
  installed = false;
}

/**
 * Deterministic tab colors. Must stay in sync with `workspaceColor` in
 * `src/utils/workspace.ts` — the server sends the color in /api/workspaces, but
 * this keeps the UI correct before that response lands.
 */
export const WORKSPACE_COLORS = [
  '#6656E8',
  '#10A8C3',
  '#2E9E5B',
  '#D2761B',
  '#C2417E',
  '#7A57C9',
  '#1F86D0',
  '#B4453A',
] as const;

export function workspaceColor(workspace: string): string {
  if (workspace === DEFAULT_WORKSPACE) return WORKSPACE_COLORS[0];
  let hash = 0x811c9dc5;
  for (let i = 0; i < workspace.length; i++) {
    hash ^= workspace.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return WORKSPACE_COLORS[hash % WORKSPACE_COLORS.length];
}

export interface WorkspaceInfo {
  /** The stable folder name; links and saved choices use it. */
  name: string;
  /** What people call it, when that differs from `name`. */
  title?: string;
  color: string;
  isDefault: boolean;
  /** The workspace's projects (folders exposed to every MCP server). */
  roots: string[];
  /** The project new chats start in. */
  activeProject?: string;
  /** What the person may do here. Left out where nobody signs in with an own account. */
  may?: readonly WorkspaceRight[];
  /** Who can give a right, by name. */
  admins?: readonly string[];
  /** Whose it is. Left out where nobody signs in with an own account, and while it is nobody's. */
  owner?: WorkspaceOwnerName;
}

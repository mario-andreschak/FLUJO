"use client";

import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { Alert, Box, Button, CircularProgress, Typography, useTheme } from '@mui/material';
import {
  AppBridge,
  PostMessageTransport,
  buildAllowAttribute,
  McpUiResourceCspSchema,
  McpUiResourcePermissionsSchema,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import type {
  McpUiHostContext,
  McpUiDisplayMode,
  McpUiResourceCsp,
  McpUiResourcePermissions,
  McpUiUpdateModelContextRequest,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { CallToolResultSchema } from '@modelcontextprotocol/core';
import type {
  CallToolResult,
  JSONRPCMessage,
  MessageExtraInfo,
  Tool,
  Transport,
  TransportSendOptions,
} from '@modelcontextprotocol/client';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf, reasonText, ToldError } from '@/frontend/utils/request';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { mcpService } from '@/frontend/services/mcp';
import { routeMcpAppRequests } from './mcpAppClient';
import {
  canonicalizeLoopbackCspOrigin,
  extractUiResourceUri,
  isMcpAppMimeType,
} from '@/shared/utils/mcpApps';
import { isValidMcpAppDomain } from '@/shared/utils/mcpAppOrigin';
import { resolveMcpAppOwnerScope } from '@/shared/utils/mcpAppOwnerScope';
import { getSelectedWorkspace, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { createLogger } from '@/utils/logger';
import packageMetadata from '../../../../package.json';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useLatest } from '@/frontend/hooks/useLatest';
import AppFrameError from './AppFrameError';
import { APP_VIEW_ADDRESS_PROBLEM, sandboxEndpointCache, type SandboxEndpointResponse } from './appViewEndpoints';
import { withDeadline } from './deadline';

const log = createLogger('frontend/components/Chat/McpAppFrame');

/** Must match backend/mcpApps/sandboxServer.ts. */
const SANDBOX_PROXY_READY = 'ui/notifications/sandbox-proxy-ready';
const HOST_INFO = { name: 'FLUJO', version: packageMetadata.version };
const PROXY_READY_TIMEOUT_MS = 10_000;
const RESOURCE_TEARDOWN_TIMEOUT_MS = 1_000;
const SAFE_OPEN_LINK_PROTOCOLS = new Set(['https:', 'http:']);
const ALL_DISPLAY_MODES: McpUiDisplayMode[] = ['inline', 'fullscreen', 'pip'];
// The backend currently serializes app context into a synthetic text message;
// only text blocks and structuredContent survive that pipeline losslessly.
const SUPPORTED_CONTEXT_BLOCK_TYPES = new Set(['text']);
export const MAX_MCP_APP_CONTEXT_BYTES = 256 * 1024;
const MAX_APP_DIMENSION_PX = 6_000;

const asRecord = (value: unknown): Record<string, unknown> | undefined => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
);

interface TextMessageBlock {
  type: 'text';
  text: string;
}

const isTextMessageBlock = (value: unknown): value is TextMessageBlock => {
  const record = asRecord(value);
  return record?.type === 'text' && typeof record.text === 'string';
};


export interface McpAppFrameHandle {
  /** The app gets its moment to put away its work, at most a second. Then its page is gone. */
  stop: () => Promise<void>;
  /** Begins again with the same call. The tool is not called a second time. */
  reload: () => void;
}

export interface McpAppFrameProps {
  ref?: Ref<McpAppFrameHandle>;
  /** The chat whose work it is: what it begins belongs to this chat. Another one would start it anew. */
  conversationId?: string;
  /** Whose work it is without a chat. This is an ownership namespace, not authorization. */
  ownerScopeId?: string;
  /** Server that owns the `ui://` resource. */
  serverName: string;
  /** What the person knows it by. Without it, what the app calls itself. */
  name?: string;
  /** The `ui://…` resource URI to read and render. */
  uri: string;
  /** Raw tool name that triggered this app (for sendToolInput labeling / context). */
  toolName?: string;
  /** JSON string of the arguments the tool was called with (pushed as tool-input). */
  toolArgs?: string;
  /** JSON string of the tool result content (pushed as tool-result). */
  toolResultContent?: string;
  /** Host-authored transcript provenance, also present when result text was bounded. */
  toolOwnerScope?: string;
  /** Stable identity of this call, so that a later one is another one also when it says the same. */
  toolUpdateId?: string | number;
  /** Why the call was cancelled: the app hears this instead of a result. */
  toolCancelledReason?: string;
  /** Whether the triggering tool invocation failed. */
  toolIsError?: boolean;
  /**
   * What fits the place it stands in: `inline` in the talk, where it is as high as the app asks for, `pip` beside
   * something and `fullscreen` when it is large. There the place says how large it is. An app that does not know this
   * mode is told the next best one (`fittingDisplayMode`).
   */
  displayMode: McpUiDisplayMode;
  /** The app says something for the person (`ui/message`). False: nobody took it. */
  onAppMessage: (text: string) => boolean | Promise<boolean>;
  /** The app tells the AI something with the next message (`ui/update-model-context`). It replaces what it told before. */
  onUpdateModelContext: (
    appKey: string,
    context: McpUiUpdateModelContextRequest['params'],
  ) => boolean | Promise<boolean>;
  /** The app asks for another place. The answer is what fits the place it stands in from now on. */
  onRequestDisplayMode?: (mode: McpUiDisplayMode) => McpUiDisplayMode | Promise<McpUiDisplayMode>;
  /** The app closed itself. */
  onRequestClose?: () => void;
  /** The app answered: what it calls itself and the places it knows. */
  onKnown?: (known: { title?: string; displayModes: readonly McpUiDisplayMode[] }) => void;
}

/**
 * Flatten stable single-block (and SDK-array compatibility) ui/message text.
 * The host advertises text only, so mixed/unsupported or empty content is
 * rejected instead of being acknowledged and silently discarded.
 */
export function contentToText(params: unknown): string {
  const request = asRecord(params);
  if (request?.role !== 'user') {
    throw new Error('This host accepts ui/message only with role "user"');
  }
  const content = request.content;
  const blocks = Array.isArray(content)
    ? content
    : content && typeof content === 'object'
      ? [content]
      : [];
  if (
    blocks.length === 0
    || !blocks.every(isTextMessageBlock)
  ) {
    throw new Error('This host accepts text-only ui/message content');
  }
  const text = blocks.map((block) => block.text).join('\n').trim();
  if (!text) throw new Error('ui/message text must not be empty');
  return text;
}

/** UTF-8 byte length of a JSON payload, or Infinity when it cannot serialize. */
export function jsonUtf8ByteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Infinity;
  }
}

/** Validate the modalities and byte cap this host advertises and preserves. */
export function validateModelContext(
  context: unknown,
): string | null {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return 'ui/update-model-context params must be an object';
  }
  const candidate = context as {
    content?: unknown;
    structuredContent?: unknown;
  };
  if (candidate.content !== undefined) {
    if (!Array.isArray(candidate.content)) {
      return 'Model context content must be an array';
    }
    for (const block of candidate.content) {
      if (
        !block
        || typeof block !== 'object'
        || Array.isArray(block)
        || !SUPPORTED_CONTEXT_BLOCK_TYPES.has((block as { type?: unknown }).type as string)
      ) {
        return 'Model context contains a modality this host did not advertise';
      }
    }
  }
  if (
    candidate.structuredContent !== undefined
    && (
      !candidate.structuredContent
      || typeof candidate.structuredContent !== 'object'
      || Array.isArray(candidate.structuredContent)
    )
  ) {
    return 'Model structuredContent must be an object';
  }
  if (jsonUtf8ByteLength(context) > MAX_MCP_APP_CONTEXT_BYTES) {
    return `Model context exceeds ${MAX_MCP_APP_CONTEXT_BYTES} bytes`;
  }
  return null;
}

/**
 * Stable SEP-1865 uses one ContentBlock for ui/message while ext-apps 1.x/2.x
 * validates its compatibility array shape. Normalize at the transport boundary
 * before AppBridge schema validation so conforming Views reach the handler.
 */
export function normalizeStableAppMessage<T extends JSONRPCMessage>(message: T): T {
  const request = message as T & {
    method?: unknown;
    params?: { content?: unknown };
  };
  if (
    request.method !== 'ui/message'
    || !request.params
    || Array.isArray(request.params.content)
    || !request.params.content
    || typeof request.params.content !== 'object'
  ) return message;
  return {
    ...message,
    params: {
      ...request.params,
      content: [request.params.content],
    },
  } as T;
}

const webSocketOrigin = (origin: string) => origin.replace(/^http/, 'ws');

/**
 * An App's own server knows one lasting address, `<app>.localhost`, which only
 * the computer FLUJO runs on can open. A phone or a hosted dashboard reaches the
 * same server through its own sandbox address, so everything the App gets here
 * names that one instead. App pages of one server can share the address one of
 * them registered, so the address of another App is swapped the same way.
 */
export function withBrowserAppOrigin<T>(value: T, appOrigin: string, browserOrigin: string): T {
  if (appOrigin === browserOrigin) return value;
  const [ownKey, host] = appOrigin.slice('http://'.length).split('.');
  const text = JSON.stringify(value);
  if (!text?.includes(`.${host}`)) return value;
  const appAddress = new RegExp(`(http|ws)://(app[0-9a-f]{60})[.]${host}(?![0-9])`, 'g');
  return JSON.parse(text.replace(appAddress, (_address, scheme: string, key: string) => (
    (scheme === 'ws' ? webSocketOrigin(browserOrigin) : browserOrigin).replace(ownKey, key)
  ))) as T;
}

function createStablePostMessageTransport(
  eventTarget: Window,
  eventSource: MessageEventSource,
  outgoing: (message: JSONRPCMessage) => JSONRPCMessage,
): Transport {
  const inner = new PostMessageTransport(eventTarget, eventSource);
  const wrapper: Transport = {
    start: async () => {
      inner.onmessage = <T extends JSONRPCMessage>(
        message: T,
        extra?: MessageExtraInfo,
      ) => {
        wrapper.onmessage?.(normalizeStableAppMessage(message), extra);
      };
      inner.onerror = (transportError) => wrapper.onerror?.(transportError);
      inner.onclose = () => wrapper.onclose?.();
      await inner.start();
    },
    send: (message: JSONRPCMessage, options?: TransportSendOptions) => (
      inner.send(outgoing(message), options)
    ),
    close: () => inner.close(),
    setProtocolVersion: (version: string) => inner.setProtocolVersion?.(version),
  };
  return wrapper;
}

/** CSP + permission policy a UI resource declares under `_meta.ui`. */
interface AppResource {
  html: string;
  csp?: McpUiResourceCsp;
  /**
   * The resource's declared CSP before sanitization. Kept so the grant can be
   * re-derived once sandbox discovery reports this browser's sandbox address and
   * the server-side allow-all escape hatch (a literal '*' is otherwise dropped
   * by the strict mirror).
   */
  rawCsp?: McpUiResourceCsp;
  permissions?: McpUiResourcePermissions;
  // `_meta.ui.prefersBorder: false` means the app paints its own frame (a
  // workbench, a browser window). Drawing FLUJO's decorative border on top of
  // one is what makes those apps look like a debug harness.
  prefersBorder?: boolean;
}

interface BrowserLocation {
  origin: string;
  protocol: string;
}

/** Validate discovery data and build the authenticated browser-visible URL. */
export function buildSandboxUrl(
  data: SandboxEndpointResponse,
  host: BrowserLocation,
): string {
  if (typeof data.shared !== 'boolean') {
    throw new Error('Sandbox endpoint discovery did not describe its origin mode');
  }
  if (!isValidMcpAppDomain(data.originKey)) {
    throw new Error('Sandbox endpoint discovery returned an invalid origin key');
  }
  if (typeof data.token !== 'string' || data.token.length === 0) {
    throw new Error('Sandbox endpoint discovery returned invalid credentials');
  }

  if (typeof data.url !== 'string') {
    throw new Error('Sandbox endpoint discovery did not return an isolated app URL');
  }
  let sandboxUrl: URL;
  try {
    sandboxUrl = new URL(data.url);
  } catch {
    throw new Error('Sandbox endpoint discovery returned an invalid public URL');
  }
  if (
    (sandboxUrl.protocol !== 'http:' && sandboxUrl.protocol !== 'https:')
    || sandboxUrl.username
    || sandboxUrl.password
  ) {
    throw new Error('Sandbox public URL must be an absolute HTTP(S) URL without credentials');
  }
  if (host.protocol === 'https:' && sandboxUrl.protocol !== 'https:') {
    throw new Error('HTTPS FLUJO deployments require an HTTPS MCP Apps sandbox URL');
  }
  if (data.shared) {
    if (sandboxUrl.searchParams.get('originKey') !== data.originKey) {
      throw new Error('Shared sandbox URL is not bound to the verified app origin key');
    }
  } else if (!sandboxUrl.hostname.split('.').includes(data.originKey)) {
    throw new Error('Sandbox URL is not bound to the verified app origin key');
  }

  if (sandboxUrl.origin === host.origin) {
    throw new Error('MCP Apps sandbox must use a distinct origin from FLUJO');
  }
  sandboxUrl.searchParams.set('token', data.token);
  return sandboxUrl.href;
}

/** Unambiguous tuple encoding for identities containing URI punctuation. */
export function mcpAppSandboxCacheKey(
  workspace: string,
  serverName: string,
  uri: string,
  conversationId?: string,
): string {
  return JSON.stringify([workspace, serverName, uri, conversationId ?? null]);
}

async function resolveSandboxBaseUrl(
  serverName: string,
  uri: string,
  conversationId?: string,
): Promise<{ href: string; allowAll: boolean; appOrigin: string }> {
  const workspace = getSelectedWorkspace();
  const cacheKey = mcpAppSandboxCacheKey(workspace, serverName, uri, conversationId);
  if (!sandboxEndpointCache.has(cacheKey)) {
    const params = new URLSearchParams();
    params.set('serverName', serverName);
    params.set('uri', uri);
    if (conversationId) params.set('conversationId', conversationId);
    const url = withWorkspaceUrl(
      `/api/mcp/app-sandbox${params.toString() ? `?${params}` : ''}`,
      workspace,
    );
    const promise = fetch(url)
      .then(async (response) => {
        if (!response.ok) {
          let detail = '';
          try {
            const payload = await response.json() as { error?: unknown; code?: unknown };
            if (payload.code === APP_VIEW_ADDRESS_PROBLEM) detail = APP_VIEW_ADDRESS_PROBLEM;
            else if (typeof payload.error === 'string' && payload.error.trim()) {
              detail = `: ${payload.error.trim()}`;
            }
          } catch {
            // Preserve the status-only fallback for non-JSON proxy errors.
          }
          if (detail === APP_VIEW_ADDRESS_PROBLEM) throw new Error(APP_VIEW_ADDRESS_PROBLEM);
          throw new Error(`Sandbox endpoint discovery failed (${response.status})${detail}`);
        }
        return await response.json() as SandboxEndpointResponse;
      })
      .catch((error) => {
        // Allow a later mount to retry a transient startup failure.
        sandboxEndpointCache.delete(cacheKey);
        throw error;
      });
    sandboxEndpointCache.set(cacheKey, promise);
  }
  const response = await sandboxEndpointCache.get(cacheKey)!;
  return {
    href: buildSandboxUrl(response, window.location),
    allowAll: response.allowAll === true,
    appOrigin: `http://${response.originKey}.localhost:${response.port}`,
  };
}

function decodeBase64Utf8(blob: string): string {
  const bytes = Uint8Array.from(atob(blob), (character) => character.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function sanitizeCspOrigins(
  values: string[] | undefined,
  schemes: Array<'https' | 'wss'>,
  allowLoopback = false,
  allowStar = false,
  ownOrigin?: string,
): string[] {
  const isSecureOrigin = (value: string): boolean => {
    const match = /^(https|wss):\/\/(\*\.)?([^/:?#]+)(?::(\d{1,5}))?$/i.exec(value);
    if (!match || !schemes.includes(match[1].toLowerCase() as 'https' | 'wss')) return false;
    const labels = match[3].split('.');
    if (
      match[3].length > 253
      || labels.some((label) => (
        label.length === 0
        || label.length > 63
        || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
      ))
    ) return false;
    const port = match[4] ? Number(match[4]) : undefined;
    return port === undefined || (Number.isInteger(port) && port >= 1 && port <= 65_535);
  };
  const sanitized: string[] = [];
  const seen = new Set<string>();
  for (const value of values ?? []) {
    if (value.length === 0 || value.length > 2_048 || /[^\x21-\x7e]/.test(value)) continue;
    // Escape hatch mirror: the sandbox enforcer honors a literal '*' only when
    // the server-side allow-all setting is on; the discovery response reports
    // that state, so this stays faithful to the applied policy.
    if (value === '*') {
      if (allowStar) return ['*'];
      continue;
    }
    // ws: may widen only connect-style directives, mirroring wss:.
    // Keep the exact declared port, matching the sandbox server's policy and
    // the grant advertised in ui/initialize. Restart recovery reads the resource
    // again and replaces the document instead of widening this live policy.
    const loopback = allowLoopback
      ? canonicalizeLoopbackCspOrigin(value, schemes.includes('wss') ? ['http', 'ws'] : ['http'])
      : undefined;
    const own = ownOrigin !== undefined
      && (value === ownOrigin || (schemes.includes('wss') && value === webSocketOrigin(ownOrigin)));
    if (!loopback && !own && !isSecureOrigin(value)) continue;
    const normalized = loopback ?? value;
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    sanitized.push(normalized);
    if (sanitized.length >= 64) break;
  }
  return sanitized;
}

/**
 * Mirror of the sandbox server's loopback allowance gate
 * (allowLoopbackCspOrigins in backend/mcpApps/sandboxServer.ts, which admits
 * loopback HTTP/WS CSP origins in every exposure mode except `public`). The
 * browser cannot read the server's exposure setting directly, so the closest
 * faithful signal is used: FLUJO itself being served over plain HTTP, which a
 * public deployment never is.
 *
 * The hostname is deliberately NOT restricted to loopback spellings: a
 * `network`-mode install is reached by its LAN name or address
 * (`http://192.168.1.20:4200`) while its MCP App servers still bind loopback,
 * and demanding a loopback FLUJO origin here stripped those grants before they
 * could ever reach the sandbox's `?csp=` parameter. HTTPS/hosted deployments
 * keep the strict secure-origin-only grant, and any divergence still fails
 * closed at the sandbox server's enforcer.
 */
export function allowLoopbackCspGrant(
  location: { protocol: string; hostname: string } | undefined
    = typeof window === 'undefined' ? undefined : window.location,
): boolean {
  if (!location) return false;
  return location.protocol === 'http:';
}

/**
 * Mirror the sandbox server's fail-closed CSP grant so ui/initialize advertises
 * the policy actually applied, not the app's broader untrusted request.
 */
export function sanitizeGrantedCsp(
  csp: McpUiResourceCsp,
  allowLoopback: boolean = allowLoopbackCspGrant(),
  allowStar = false,
  ownOrigin?: string,
): McpUiResourceCsp {
  return {
    connectDomains: sanitizeCspOrigins(csp.connectDomains, ['https', 'wss'], allowLoopback, allowStar, ownOrigin),
    resourceDomains: sanitizeCspOrigins(csp.resourceDomains, ['https'], allowLoopback, allowStar, ownOrigin),
    frameDomains: sanitizeCspOrigins(csp.frameDomains, ['https'], allowLoopback, allowStar, ownOrigin),
    baseUriDomains: sanitizeCspOrigins(csp.baseUriDomains, ['https'], allowLoopback, allowStar, ownOrigin),
  };
}

/**
 * The inner View intentionally has an opaque origin. Origin-bound browser
 * capabilities (camera, microphone, and geolocation) therefore cannot be
 * granted truthfully. Clipboard write remains available through the explicit
 * Permission Policy delegation and still requires the browser's user-activation
 * checks.
 */
export function sanitizeGrantedPermissions(
  permissions: McpUiResourcePermissions,
): McpUiResourcePermissions | undefined {
  return permissions.clipboardWrite ? { clipboardWrite: {} } : undefined;
}

/**
 * Pull the exact requested MCP App HTML resource and its granted sandbox
 * policy out of a ReadResourceResult. Arbitrary text/blob fallback is
 * intentionally forbidden: a server must return the requested URI with the
 * stable MCP Apps MIME type.
 */
export function extractAppResource(readData: unknown, expectedUri: string): AppResource {
  const contents = (readData as { contents?: Array<Record<string, unknown>> } | null | undefined)?.contents;
  if (!Array.isArray(contents) || contents.length === 0) {
    throw new Error('Resource has no contents');
  }
  const entry = contents.find((content) => (
    content.uri === expectedUri
    && typeof content.mimeType === 'string'
    && isMcpAppMimeType(content.mimeType)
    && (typeof content.text === 'string' || typeof content.blob === 'string')
  ));
  if (!entry) {
    throw new Error(`Resource ${expectedUri} did not return MCP App HTML`);
  }

  let html: string;
  try {
    if (typeof entry.text === 'string') {
      html = entry.text;
    } else if (typeof entry.blob === 'string') {
      html = decodeBase64Utf8(entry.blob);
    } else {
      throw new Error('Missing app resource body');
    }
  } catch {
    throw new Error(`Resource ${expectedUri} contains invalid base64 UTF-8 HTML`);
  }
  const entryMeta = asRecord(entry._meta ?? entry.meta);
  const uiMeta = asRecord(entryMeta?.ui);
  const csp = McpUiResourceCspSchema.safeParse(uiMeta?.csp);
  if (uiMeta?.csp !== undefined && !csp.success) {
    throw new Error(`Resource ${expectedUri} declares an invalid CSP policy`);
  }
  const permissions = McpUiResourcePermissionsSchema.safeParse(uiMeta?.permissions);
  if (uiMeta?.permissions !== undefined && !permissions.success) {
    throw new Error(`Resource ${expectedUri} declares invalid sandbox permissions`);
  }
  return {
    html,
    csp: csp.success ? sanitizeGrantedCsp(csp.data) : undefined,
    rawCsp: csp.success ? csp.data : undefined,
    permissions: permissions.success
      ? sanitizeGrantedPermissions(permissions.data)
      : undefined,
    prefersBorder: typeof uiMeta?.prefersBorder === 'boolean' ? uiMeta.prefersBorder : undefined,
  };
}

/** Validate an app-provided external link against FLUJO's narrow allowlist. */
export function getSafeOpenLinkUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!SAFE_OPEN_LINK_PROTOCOLS.has(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function safeParse(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}

function buildToolArguments(raw: string | undefined): Record<string, unknown> {
  const parsed = safeParse(raw);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
}

/**
 * Normalize a stored tool-result string into a valid MCP CallToolResult for the
 * bridge: pass a real `{content:[…]}` through, otherwise wrap the raw text.
 * Returns null when there is nothing to push.
 */
export function buildToolResult(
  raw: string | undefined,
  isError: boolean | undefined = undefined,
): CallToolResult | null {
  if (raw === undefined) {
    return isError === true ? { content: [], isError: true } : null;
  }
  const parsedResult = CallToolResultSchema.safeParse(safeParse(raw));
  if (parsedResult.success) {
    return {
      ...parsedResult.data,
      ...(isError === true ? { isError: true } : {}),
    };
  }
  return {
    content: [{ type: 'text', text: raw }],
    ...(isError === true ? { isError: true } : {}),
  };
}

/** Deliver one complete invocation in the protocol-mandated input-first order. */
export async function deliverToolOutcome(
  bridge: Pick<AppBridge, 'sendToolInput' | 'sendToolResult' | 'sendToolCancelled'>,
  args: string | undefined,
  resultContent: string | undefined,
  cancelledReason: string | undefined,
  isError: boolean | undefined = undefined,
): Promise<void> {
  await bridge.sendToolInput({ arguments: buildToolArguments(args) });
  if (cancelledReason !== undefined) {
    await bridge.sendToolCancelled({ reason: cancelledReason });
    return;
  }
  const result = buildToolResult(resultContent, isError);
  if (result) await bridge.sendToolResult(result);
}

const FITTING_MODES: Record<McpUiDisplayMode, readonly McpUiDisplayMode[]> = {
  inline: ['inline'],
  pip: ['pip', 'fullscreen'],
  fullscreen: ['fullscreen', 'pip'],
};

/** What an app is told about its place: of the modes it knows the one that fits best. Every app knows `inline`. */
export function fittingDisplayMode(
  place: McpUiDisplayMode,
  appModes: readonly McpUiDisplayMode[],
): McpUiDisplayMode {
  return FITTING_MODES[place].find(mode => appModes.includes(mode)) ?? 'inline';
}

export interface InlineSize {
  width?: number;
  height?: number;
}

/** Clamp finite View size requests to the inline host's real bounds. */
export function clampInlineSize(
  requested: InlineSize,
  containerWidth: number,
): InlineSize {
  const result: InlineSize = {};
  if (Number.isFinite(requested.width) && (requested.width as number) > 0) {
    const finiteContainer = Number.isFinite(containerWidth) && containerWidth > 0
      ? containerWidth
      : MAX_APP_DIMENSION_PX;
    result.width = Math.min(requested.width as number, finiteContainer, MAX_APP_DIMENSION_PX);
  }
  if (Number.isFinite(requested.height) && (requested.height as number) > 0) {
    result.height = Math.min(requested.height as number, MAX_APP_DIMENSION_PX);
  }
  return result;
}

/**
 * A Stable MCP App View receives one tool invocation context. Selecting a
 * different linked tool is therefore a new delivery even when there are no
 * arguments/results yet (as with a Quick Actions launch).
 */
export function mcpAppDeliveryIdentity(
  toolName: string | undefined,
  updateId: string | number | undefined,
  args: string | undefined,
  resultContent: string | undefined,
  cancelledReason: string | undefined,
  isError: boolean | undefined,
): string {
  const invocation = updateId === undefined
    ? `${args ?? ''}\u0000${resultContent ?? ''}\u0000${cancelledReason ?? ''}\u0000${isError ?? ''}`
    : `${typeof updateId}:${String(updateId)}`;
  return `${toolName ?? ''}\u0000${invocation}`;
}

function measureHostDimensions(
  element: HTMLElement,
  fills: boolean,
): McpUiHostContext['containerDimensions'] {
  const bounds = element.getBoundingClientRect();
  const width = Math.max(1, Math.round(bounds.width || element.clientWidth || 1));
  if (fills) {
    const height = Math.max(1, Math.round(bounds.height || element.clientHeight || 1));
    return { width, height };
  }
  return { width, maxHeight: MAX_APP_DIMENSION_PX };
}

/** The iframe follows its place: it fills it, or is as high as the app asked for. */
function dressIframe({ style }: HTMLIFrameElement, fills: boolean, inlineHeight: number, chromeless: boolean): void {
  style.width = '100%';
  style.height = fills ? '100%' : `${inlineHeight}px`;
  style.minHeight = fills ? '0' : '120px';
  style.borderRadius = fills || chromeless ? '0' : '4px';
  style.display = 'block';
}

export async function resolveHostToolInfo(
  serverName: string,
  uri: string,
  triggeringToolName: string | undefined,
): Promise<{ tool: Tool } | undefined> {
  try {
    const listed = await mcpService.listServerTools(serverName);
    const tools = Array.isArray(listed.tools) ? listed.tools : [];
    const tool = triggeringToolName
      ? tools.find((candidate) => candidate?.name === triggeringToolName)
      : tools.find((candidate) => extractUiResourceUri(candidate?._meta) === uri);
    if (
      tool?.name
      && tool?.inputSchema
      && extractUiResourceUri(tool._meta) === uri
    ) {
      return { tool: tool as Tool };
    }
  } catch (toolInfoError) {
    log.debug('Could not resolve the full MCP App tool definition', toolInfoError);
  }
  return undefined;
}

/**
 * The live view of an app: its `ui://` page in a double iframe on an origin of its own (backend/mcpApps/sandboxServer.ts),
 * connected with the app through the official host bridge, so it never shares FLUJO's origin, cookies, storage or page.
 * The bridge hands over the call the view belongs to and answers the view's own `tools/call` and `resources/read` through
 * FLUJO, for the same app only.
 *
 * It has no frame: what stands around it belongs to the place it stands in (src/frontend/appViews).
 */
export default function McpAppFrame({
  ref, conversationId, ownerScopeId, serverName, name, uri, toolName, toolArgs, toolResultContent, toolOwnerScope, toolUpdateId,
  toolCancelledReason, toolIsError, displayMode, onAppMessage, onUpdateModelContext, onRequestDisplayMode, onRequestClose, onKnown,
}: McpAppFrameProps) {
  const { t, locale } = useI18n();
  const { settings, settingsHydrated } = useStorage();
  // Do not race an automatic mount against the persisted policy read. Test and
  // lightweight hosts that predate settingsHydrated omit it and are considered
  // ready; the real provider explicitly reports false while locked/loading.
  const consentPolicyReady = settingsHydrated !== false;
  const consentRequired = settings?.mcp?.requireAppLaunchClick === true;
  const theme = useTheme();
  const frameInstanceId = useId();
  // A model-created resource belongs to its originating run. The transcript's
  // host-stamped result retains that owner across hydration and later runs.
  const ownerScope = useMemo(
    () => resolveMcpAppOwnerScope({
      toolOwnerScope, toolResultContent, conversationId, ownerScopeId, serverName, uri, frameInstanceId,
    }),
    [conversationId, frameInstanceId, ownerScopeId, serverName, toolOwnerScope, toolResultContent, uri],
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each app, conversation and policy answer asks for consent from scratch.
  const consentKey = JSON.stringify([consentPolicyReady, consentRequired, conversationId ?? null, serverName, uri]);
  const [consentStatus, setConsentStatus] = useKeyedState<'loading' | 'internal' | 'granted' | 'prompt' | 'denied'>(
    consentKey,
    consentPolicyReady && !consentRequired ? 'granted' : 'loading',
  );
  const [consentSaving, setConsentSaving] = useState(false);
  const [consentError, setConsentError] = useKeyedState<string | null>(consentKey, null);
  const isAllowed = consentPolicyReady && (consentStatus === 'internal' || consentStatus === 'granted');
  useEffect(() => {
    if (!consentPolicyReady || !consentRequired) return undefined;
    let active = true;
    const params = new URLSearchParams({ serverName, uri });
    if (conversationId) params.set('conversationId', conversationId);
    void fetch(`/api/mcp/app-consent?${params}`)
      .then(async (response) => response.ok ? response.json() : Promise.reject(new Error('Consent lookup failed')))
      .then((data: { status?: string }) => {
        if (active && ['internal', 'granted', 'prompt', 'denied'].includes(data.status ?? '')) {
          setConsentStatus(data.status as 'internal' | 'granted' | 'prompt' | 'denied');
        }
      })
      .catch(() => { if (active) setConsentStatus('denied'); });
    return () => { active = false; };
  }, [consentKey]);
  const decideConsent = useCallback(async (decision: 'allow-once' | 'allow-always' | 'deny-always') => {
    setConsentSaving(true);
    setConsentError(null);
    try {
      const response = await fetch('/api/mcp/app-consent', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverName, uri, conversationId, decision }),
      });
      if (!response.ok) throw new Error('Unable to save MCP App consent');
      const data = await response.json() as { status?: 'granted' | 'denied' };
      setConsentStatus(data.status === 'granted' ? 'granted' : 'denied');
    } catch {
      setConsentError(t('chat.app.consentSaveFailed'));
    } finally {
      setConsentSaving(false);
    }
  }, [conversationId, serverName, t, uri]);
  const resetConsent = useCallback(async () => {
    setConsentSaving(true);
    setConsentError(null);
    try {
      const params = new URLSearchParams({ serverName, uri });
      const response = await fetch(`/api/mcp/app-consent?${params}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Unable to reset MCP App consent');
      setConsentStatus('prompt');
    } catch {
      setConsentError(t('chat.app.consentSaveFailed'));
    } finally {
      setConsentSaving(false);
    }
  }, [serverName, t, uri]);
  // Apps that paint their own window opt out of FLUJO's background and round corners.
  const [chromeless, setChromeless] = useState(false);
  const [ownTitle, setOwnTitle] = useState<string>();
  const title = name ?? ownTitle ?? serverName;
  const fills = displayMode !== 'inline';
  /** What the bridge and everything that ends later read: always as of the last commit. */
  const latest = useLatest({
    title, fills, displayMode, isAllowed, ownerScope, toolName, onAppMessage, onUpdateModelContext, onRequestDisplayMode, onRequestClose, onKnown,
    delivery: {
      toolName,
      args: toolArgs,
      resultContent: toolResultContent,
      cancelledReason: toolCancelledReason,
      isError: toolIsError,
      updateId: toolUpdateId,
    },
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const inlineHeightRef = useRef(200);
  const bridgeRef = useRef<AppBridge | null>(null);
  const mountedRef = useRef(false);
  // Invalidates every async continuation from an older mount. This prevents a
  // slow resource read/handshake (or a late event from its bridge) from
  // resurrecting a closed app or tearing down a newer replacement.
  const mountGenerationRef = useRef(0);
  const initializedRef = useRef(false);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const teardownPromiseRef = useRef<Promise<void> | null>(null);
  const componentAliveRef = useRef(true);
  const appDisplayModesRef = useRef<readonly McpUiDisplayMode[]>([]);
  /** What the app was told last. */
  const toldModeRef = useRef<McpUiDisplayMode>('inline');
  const previousToolNameRef = useRef(toolName);
  const previousOwnerScopeRef = useRef(ownerScope);
  const toolDeliveryChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastDeliveryRef = useRef<string | number | undefined>(undefined);

  /**
   * Graceful shutdown is asynchronous, while React effect cleanup cannot be.
   * Capture and detach the instance refs synchronously, then keep the captured
   * iframe alive for at most one second while the view handles
   * `ui/resource-teardown`. A newer mount cannot be closed by the old cleanup.
   */
  const teardown = useCallback((): Promise<void> => {
    if (teardownPromiseRef.current) return teardownPromiseRef.current;
    mountGenerationRef.current += 1;
    const bridge = bridgeRef.current;
    const iframe = iframeRef.current;
    const wasInitialized = initializedRef.current;
    bridgeRef.current = null;
    iframeRef.current = null;
    initializedRef.current = false;
    mountedRef.current = false;
    appDisplayModesRef.current = [];
    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;

    const pending = (async () => {
      if (bridge && wasInitialized) {
        try {
          await withDeadline<unknown>(
            bridge.teardownResource({}, { timeout: RESOURCE_TEARDOWN_TIMEOUT_MS }),
            RESOURCE_TEARDOWN_TIMEOUT_MS,
            () => undefined,
          );
        } catch (teardownError) {
          log.debug('MCP App did not acknowledge resource teardown', teardownError);
        }
      }

      try { await bridge?.close(); } catch { /* best effort */ }
      iframe?.remove();
    })();
    teardownPromiseRef.current = pending;
    void pending.finally(() => {
      if (teardownPromiseRef.current === pending) teardownPromiseRef.current = null;
    });
    return pending;
  }, []);

  const queueToolDelivery = useCallback((
    bridge: AppBridge,
    args: string | undefined,
    resultContent: string | undefined,
    cancelledReason: string | undefined,
    isError: boolean | undefined,
  ) => {
    toolDeliveryChainRef.current = toolDeliveryChainRef.current
      .catch(() => undefined)
      .then(async () => {
        if (bridgeRef.current !== bridge || !initializedRef.current) return;
        await deliverToolOutcome(bridge, args, resultContent, cancelledReason, isError);
      })
      .catch((deliveryError) => {
        log.warn('MCP App tool delivery failed', deliveryError);
      });
  }, []);

  const mount = useCallback(async () => {
    if (teardownPromiseRef.current) await teardownPromiseRef.current;
    if (mountedRef.current || !containerRef.current) return;
    const generation = mountGenerationRef.current + 1;
    mountGenerationRef.current = generation;
    const isCurrentMount = () => (
      mountGenerationRef.current === generation
      && mountedRef.current
    );
    mountedRef.current = true;
    setLoading(true);
    setError(null);
    try {
      // 1. Read the app HTML + CSP/permissions.
      const [read, toolInfo] = await Promise.all([
        mcpService.readResourceFromApp(serverName, uri),
        resolveHostToolInfo(serverName, uri, latest.current.toolName),
      ]);
      if (!isCurrentMount()) return;
      if (read?.httpStatus === 403) {
        throw new ToldError(t('chat.app.accessDisabled'), read.error);
      }
      if (!read || read.success === false) throw new ToldError(t('chat.app.readFailed'), read?.error);
      const app = extractAppResource(read.data, uri);
      setChromeless(app.prefersBorder === false);

      // 2. Ask the backend to verify the same resource and derive its
      // workspace-scoped browser origin. The View never selects its own origin.
      const sandboxBase = await resolveSandboxBaseUrl(serverName, uri, conversationId);
      if (!isCurrentMount() || !containerRef.current) return;
      const sandboxUrl = new URL(sandboxBase.href);
      const forThisBrowser = <T,>(value: T): T => (
        withBrowserAppOrigin(value, sandboxBase.appOrigin, sandboxUrl.origin)
      );
      // Re-derive the grant now that discovery reported this browser's sandbox
      // address and the server-side allow-all escape hatch (a declared literal
      // '*' may then survive), matching exactly what the sandbox enforcer applies.
      if (app.rawCsp) {
        app.csp = sanitizeGrantedCsp(
          forThisBrowser(app.rawCsp), allowLoopbackCspGrant(), sandboxBase.allowAll, sandboxUrl.origin,
        );
      }

      // 3. Create the OUTER (sandbox-proxy) iframe.
      const iframe = document.createElement('iframe');
      iframe.title = t('chat.app.frameTitle', { app: latest.current.title });
      // `allow-scripts allow-same-origin` is required and safe here: the proxy
      // is served from a DIFFERENT origin (the sandbox listener), so it is only
      // same-origin with that throwaway origin and never with FLUJO. Chrome logs
      // a generic "can escape its sandboxing" notice for this combination — that
      // is expected; the isolation boundary is the origin, not the sandbox flag.
      // Removing allow-same-origin would break the relay (it needs DOM access to
      // the inner View it writes) so do not "fix" the console notice here.
      iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      iframe.referrerPolicy = 'origin'; // the sandbox validates the embedder via referrer
      const allow = buildAllowAttribute(app.permissions);
      if (allow) iframe.setAttribute('allow', allow);
      // A self-framing app supplies its own background; forcing #fff on the
      // iframe flashes white over a dark workbench or browser window until it
      // paints, and the rounded corner cuts into its own chrome.
      iframe.style.cssText = `border:none;background:${app.prefersBorder === false ? 'transparent' : '#fff'};`;
      dressIframe(iframe, latest.current.fills, inlineHeightRef.current, app.prefersBorder === false);
      containerRef.current.appendChild(iframe);
      iframeRef.current = iframe;

      // 4. Wait for the proxy to signal readiness, then point it at the sandbox.
      // Pin both WindowProxy and origin: a redirect (or a misconfigured public
      // endpoint) must not be able to impersonate FLUJO's trusted relay.
      if (app.csp) sandboxUrl.searchParams.set('csp', JSON.stringify(app.csp));
      const expectedSandboxOrigin = sandboxUrl.origin;
      let onProxyMessage: ((ev: MessageEvent) => void) | undefined;
      const proxyReady = withDeadline(
        new Promise<void>((resolve) => {
          onProxyMessage = (ev: MessageEvent) => {
            if (
              ev.source === iframe.contentWindow
              && ev.origin === expectedSandboxOrigin
              && ev.data?.jsonrpc === '2.0'
              && ev.data?.method === SANDBOX_PROXY_READY
            ) resolve();
          };
          window.addEventListener('message', onProxyMessage);
        }),
        PROXY_READY_TIMEOUT_MS,
        () => {
          sandboxEndpointCache.delete(mcpAppSandboxCacheKey(getSelectedWorkspace(), serverName, uri, conversationId));
          throw window.location.protocol === 'https:' ? new Error(APP_VIEW_ADDRESS_PROBLEM) : new ToldError(t('chat.app.proxyTimeout'));
        },
      ).finally(() => {
        if (onProxyMessage) window.removeEventListener('message', onProxyMessage);
      });

      iframe.src = sandboxUrl.href;
      await proxyReady;
      if (!isCurrentMount() || iframeRef.current !== iframe) return;

      // 5. Build the bridge and wire host callbacks BEFORE connecting.
      // The app has not said yet which places it knows. Every fresh View begins
      // in the protocol's inline baseline and is told its place once it has.
      toldModeRef.current = 'inline';
      const revokeAccess = (message: string) => {
        if (
          mountGenerationRef.current !== generation
          || bridgeRef.current !== bridge
        ) return;
        setError(message);
        setLoading(false);
        void teardown();
      };
      const bridge = new AppBridge(
        null,
        HOST_INFO,
        {
          openLinks: {},
          serverTools: {},
          serverResources: {},
          logging: {},
          message: { text: {} },
          updateModelContext: {
            text: {},
            structuredContent: {},
          },
          sandbox: {
            csp: app.csp,
            permissions: app.permissions,
          },
        },
        {
          hostContext: {
            ...(toolInfo ? { toolInfo } : {}),
            theme: theme.palette.mode === 'dark' ? 'dark' : 'light',
            platform: 'web',
            displayMode: toldModeRef.current,
            availableDisplayModes: [...ALL_DISPLAY_MODES],
            containerDimensions: measureHostDimensions(
              containerRef.current,
              latest.current.fills,
            ),
            locale,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            userAgent: navigator.userAgent,
            deviceCapabilities: {
              touch: navigator.maxTouchPoints > 0,
              hover: window.matchMedia?.('(hover: hover)').matches ?? false,
            },
          },
        },
      );
      routeMcpAppRequests(bridge, serverName, latest.current.ownerScope, revokeAccess, mcpService,
        tool => log.info(`MCP App tools/call: ${serverName}/${tool}`));
      bridgeRef.current = bridge;
      const isActiveBridge = () => (
        isCurrentMount()
        && bridgeRef.current === bridge
      );

      bridge.onopenlink = async ({ url }) => {
        if (!isActiveBridge()) return { isError: true };
        const safeUrl = getSafeOpenLinkUrl(url);
        if (!safeUrl) {
          log.warn('MCP App open-link rejected by URL policy', { serverName, uri });
          return { isError: true };
        }
        const opened = window.open(safeUrl, '_blank', 'noopener,noreferrer');
        // noopener intentionally returns null even when the destination opens.
        // A missing WindowProxy cannot distinguish that success from a blocker.
        if (opened) opened.opener = null;
        return {};
      };
      // Sandboxed iframes can't trigger downloads; the app delegates to the host
      // (this runs in FLUJO's origin). Save each embedded resource's text/blob.
      bridge.ondownloadfile = async ({ contents }) => {
        if (!isActiveBridge()) return { isError: true };
        try {
          for (const content of (contents as unknown[]) ?? []) {
            const resource = asRecord(asRecord(content)?.resource);
            if (!resource) continue;
            const name = (typeof resource.uri === 'string' ? resource.uri.split('/').pop() : '') || 'download';
            const mime = typeof resource.mimeType === 'string' ? resource.mimeType : 'application/octet-stream';
            let blob: Blob;
            if (typeof resource.blob === 'string') {
              const bytes = Uint8Array.from(atob(resource.blob), (ch) => ch.charCodeAt(0));
              blob = new Blob([bytes], { type: mime });
            } else {
              blob = new Blob([String(resource.text ?? '')], { type: mime });
            }
            const objUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = objUrl;
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            // eslint-disable-next-line flujo/no-raw-timers -- the browser needs the object URL until the download has started, it must outlive this View, and no event says when that is
            setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
          }
          return {};
        } catch (e) {
          log.warn('MCP App download failed', e);
          return { isError: true };
        }
      };
      bridge.onloggingmessage = (params) => {
        if (isActiveBridge()) log.debug('MCP App log', params?.data);
      };
      // Human-in-the-loop: the app hands a message/selection back to the model.
      bridge.onmessage = async (params) => {
        if (!isActiveBridge()) return {};
        const delivered = await latest.current.onAppMessage(contentToText(params));
        if (!delivered) throw new Error('ui/message was not delivered');
        return {};
      };
      bridge.onupdatemodelcontext = async (params) => {
        if (!isActiveBridge()) return {};
        const validationError = validateModelContext(params);
        if (validationError) throw new Error(validationError);
        const accepted = await latest.current.onUpdateModelContext(`${serverName}::${uri}`, params);
        if (!accepted) throw new Error('MCP App model context was not stored');
        return {};
      };
      bridge.onsizechange = async ({ width, height }) => {
        if (!isActiveBridge()) return;
        const containerWidth = containerRef.current?.getBoundingClientRect().width
          || containerRef.current?.clientWidth
          || 0;
        const clamped = clampInlineSize({ width, height }, containerWidth);
        if (clamped.height !== undefined) inlineHeightRef.current = clamped.height;
        if (latest.current.fills) return; // its place says how large it is
        if (clamped.height !== undefined) iframe.style.height = `${clamped.height}px`;
        if (clamped.width !== undefined) {
          iframe.style.width = `${clamped.width}px`;
          iframe.style.maxWidth = '100%';
        }
      };
      bridge.onrequestdisplaymode = async ({ mode }) => {
        if (!isActiveBridge() || !appDisplayModesRef.current.includes(mode)) return { mode: toldModeRef.current };
        const moved = await latest.current.onRequestDisplayMode?.(mode);
        const actual = fittingDisplayMode(moved ?? latest.current.displayMode, appDisplayModesRef.current);
        if (actual !== toldModeRef.current) {
          toldModeRef.current = actual;
          await bridge.sendHostContextChange({ displayMode: actual });
        }
        return { mode: actual };
      };
      bridge.onrequestteardown = () => {
        if (!isActiveBridge()) return;
        // App-initiated close gets the full graceful window before its place is removed.
        void teardown().finally(() => latest.current.onRequestClose?.());
      };

      // 6. Handshake, then push the triggering tool's input + result.
      bridge.oninitialized = () => {
        if (!isActiveBridge()) return;
        const title = bridge.getAppVersion()?.title;
        setOwnTitle(title);
        const declaredModes = bridge.getAppCapabilities()?.availableDisplayModes;
        const modes = Array.isArray(declaredModes)
          ? [...new Set(declaredModes.filter(
              (mode): mode is McpUiDisplayMode => ALL_DISPLAY_MODES.includes(mode),
            ))]
          : [];
        appDisplayModesRef.current = modes;
        initializedRef.current = true;
        const mode = fittingDisplayMode(latest.current.displayMode, modes);
        if (mode !== toldModeRef.current) {
          toldModeRef.current = mode;
          void bridge.sendHostContextChange({ displayMode: mode });
        }
        latest.current.onKnown?.({ title, displayModes: modes });

        const dimensionsTarget = containerRef.current;
        if (dimensionsTarget && typeof ResizeObserver !== 'undefined') {
          const sendMeasuredDimensions = () => {
            if (!isActiveBridge() || !initializedRef.current) return;
            const bounds = dimensionsTarget.getBoundingClientRect();
            if (
              bounds.width <= 0
              || (latest.current.fills && bounds.height <= 0)
            ) return;
            void bridge.sendHostContextChange({
              containerDimensions: measureHostDimensions(
                dimensionsTarget,
                latest.current.fills,
              ),
            });
          };
          resizeObserverRef.current?.disconnect();
          resizeObserverRef.current = new ResizeObserver(sendMeasuredDimensions);
          resizeObserverRef.current.observe(dimensionsTarget);
          sendMeasuredDimensions();
        }

        const { delivery } = latest.current;
        lastDeliveryRef.current = mcpAppDeliveryIdentity(
          delivery.toolName,
          delivery.updateId,
          delivery.args,
          delivery.resultContent,
          delivery.cancelledReason,
          delivery.isError,
        );
        if (
          delivery.args !== undefined
          || delivery.resultContent !== undefined
          || delivery.cancelledReason !== undefined
          || delivery.isError === true
        ) {
          queueToolDelivery(
            bridge,
            delivery.args,
            delivery.resultContent,
            delivery.cancelledReason,
            delivery.isError,
          );
        }
        setLoading(false);
      };

      await bridge.connect(createStablePostMessageTransport(
        iframe.contentWindow!,
        iframe.contentWindow!,
        forThisBrowser,
      ));
      if (!isActiveBridge()) return;
      await bridge.sendSandboxResourceReady({ html: app.html, csp: app.csp, permissions: app.permissions });
    } catch (e) {
      if (!isCurrentMount()) return;
      log.warn(`Failed to mount MCP App ${uri} from ${serverName}`, e);
      setError(reasonOf(e));
      setLoading(false);
      void teardown();
    }
  }, [conversationId, latest, queueToolDelivery, serverName, teardown, theme.palette.mode, uri, t, locale]);

  // Every restart reads the latest tool and owner once the shared teardown settled.
  const restart = useCallback(() => {
    void teardown().then(() => {
      if (componentAliveRef.current && latest.current.isAllowed) void mount();
    });
  }, [latest, mount, teardown]);

  // A restart can change an App's ephemeral port. Re-read its HTML/metadata and
  // replace both iframes so the response header, inner policy and initialized
  // grant agree. Never rerun the tool that originally opened this View.
  const reload = useCallback(() => {
    if (loading || !latest.current.isAllowed) return;
    setLoading(true);
    setError(null);
    sandboxEndpointCache.delete(mcpAppSandboxCacheKey(getSelectedWorkspace(), serverName, uri, conversationId));
    restart();
  }, [conversationId, latest, loading, restart, serverName, uri]);
  useImperativeHandle(ref, () => ({ stop: teardown, reload }), [teardown, reload]);

  useEffect(() => {
    if (isAllowed && !mountedRef.current) void mount();
  }, [isAllowed, mount]);

  // Large and small, in the talk and beside it: the same iframe follows its place.
  useEffect(() => {
    if (iframeRef.current) dressIframe(iframeRef.current, fills, inlineHeightRef.current, chromeless);
  }, [chromeless, fills]);

  // A linked-tool or originating-owner switch can happen while the handshake is
  // in flight. Restart that in-flight View as well as an initialized one.
  useEffect(() => {
    if (previousToolNameRef.current === toolName && previousOwnerScopeRef.current === ownerScope) return;
    previousToolNameRef.current = toolName;
    previousOwnerScopeRef.current = ownerScope;
    if (mountedRef.current || teardownPromiseRef.current) restart();
  }, [ownerScope, restart, toolName]);

  // Stable MCP Apps delivers at most one input/outcome pair to a View. A later
  // invocation therefore gets a fresh View, after the prior one completes its
  // bounded graceful teardown.
  useEffect(() => {
    const deliveryKey = mcpAppDeliveryIdentity(
      toolName,
      toolUpdateId,
      toolArgs,
      toolResultContent,
      toolCancelledReason,
      toolIsError,
    );
    if (!initializedRef.current || !bridgeRef.current) return;
    if (deliveryKey === lastDeliveryRef.current) return;
    lastDeliveryRef.current = deliveryKey;
    restart();
  }, [restart, toolArgs, toolCancelledReason, toolIsError, toolName, toolResultContent, toolUpdateId]);

  useEffect(() => {
    if (!initializedRef.current || !bridgeRef.current) return;
    const mode = fittingDisplayMode(displayMode, appDisplayModesRef.current);
    if (mode === toldModeRef.current) return;
    toldModeRef.current = mode;
    void bridgeRef.current.sendHostContextChange({ displayMode: mode });
  }, [displayMode]);

  // Keep the app's theme and language in sync with FLUJO's.
  useEffect(() => {
    if (!initializedRef.current || !bridgeRef.current) return;
    void bridgeRef.current?.sendHostContextChange({
      theme: theme.palette.mode === 'dark' ? 'dark' : 'light',
      locale,
    });
  }, [theme.palette.mode, locale]);

  // A server can revoke MCP Apps while a historical View is open. React to the
  // successful config mutation immediately; backend app-origin routes also
  // enforce the same gate for every subsequent resource/tool request.
  useEffect(() => {
    const onServerConfigChanged = (event: Event) => {
      const detail = (event as CustomEvent<{
        serverName?: string;
        config?: { enableMcpApps?: boolean; disabled?: boolean };
      }>).detail;
      if (
        detail?.serverName !== serverName
        || (
          detail.config?.enableMcpApps !== false
          && detail.config?.disabled !== true
        )
      ) return;
      setError(reasonText(t('chat.app.accessDisabled')));
      setLoading(false);
      void teardown();
    };
    window.addEventListener('flujo:mcp-server-config-changed', onServerConfigChanged);
    return () => {
      window.removeEventListener('flujo:mcp-server-config-changed', onServerConfigChanged);
    };
  }, [serverName, teardown, t]);

  // Tear down on unmount and prevent pending restart continuations.
  useEffect(() => {
    componentAliveRef.current = true;
    return () => {
      componentAliveRef.current = false;
      void teardown();
    };
  }, [teardown]);

  return (
    <Box sx={{ position: 'relative', width: '100%', minHeight: isAllowed && loading ? 120 : 0, ...(fills ? { height: '100%', display: 'flex', flexDirection: 'column' } : {}) }}>
      {consentPolicyReady && consentRequired && consentStatus === 'loading' && <Typography variant="body2" sx={{ p: 2 }}>{t('chat.app.consentChecking')}</Typography>}
      {consentStatus === 'prompt' && (
        <Box sx={{ p: 2 }}>
          <Typography variant="body2" sx={{ mb: 1 }}>{t('chat.app.consentPrompt')}</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1, overflowWrap: 'anywhere' }}>{serverName} — {uri}</Typography>
          <Button size="small" disabled={consentSaving} onClick={() => { void decideConsent('allow-once'); }}>{t('chat.app.consentAllowOnce')}</Button>
          <Button size="small" disabled={consentSaving} onClick={() => { void decideConsent('allow-always'); }}>{t('chat.app.consentAllowAlways')}</Button>
          <Button size="small" disabled={consentSaving} color="inherit" onClick={() => { void decideConsent('deny-always'); }}>{t('chat.app.consentNeverAllow')}</Button>
        </Box>
      )}
      {consentStatus === 'denied' && (
        <Box sx={{ p: 2 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t('chat.app.consentBlocked')}</Typography>
          <Button size="small" disabled={consentSaving} onClick={() => { void decideConsent('allow-always'); }}>{t('chat.app.consentAllowAlways')}</Button>
          <Button size="small" disabled={consentSaving} color="inherit" onClick={() => { void resetConsent(); }}>{t('chat.app.consentAskAgain')}</Button>
        </Box>
      )}
      {consentError && <Alert severity="error" sx={{ m: 1 }}>{consentError}</Alert>}
      {isAllowed && loading && (
        <Box role="status" sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', gap: 1, justifyContent: 'center', bgcolor: 'background.default' }}>
          <CircularProgress size={16} thickness={6} />
          <Typography variant="body2" color="text.secondary">{t('chat.app.loading')}</Typography>
        </Box>
      )}
      {error && <AppFrameError message={error} onReload={reload} sx={{ m: 1 }} />}
      <Box ref={containerRef} sx={{ width: '100%', minHeight: 0, ...(fills ? { flex: 1 } : {}), display: error ? 'none' : 'block' }} />
    </Box>
  );
}

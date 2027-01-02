"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Typography, Button, Collapse, CircularProgress, Alert, IconButton, Tooltip, useTheme } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import WidgetsIcon from '@mui/icons-material/Widgets';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import KeyboardArrowDownRounded from '@mui/icons-material/KeyboardArrowDownRounded';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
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
import {
  clampFloatingPosition,
  constrainFloatingRect,
  FloatingResizeHandles,
  PointerDragShield,
  resizeFloatingRect,
  useFixedOriginOffset,
  usePointerDrag,
  type FloatingRect,
  type ResizeDirection,
} from './floatingPanel';
import { useKeyboardHeight } from '@/frontend/chat/box/useKeyboardHeight';
import { useIsAlone } from '@/frontend/hooks/useIsAlone';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { useCoversPage } from '@/frontend/hooks/useOnTop';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { CutText } from '@/frontend/components/ui';
import AppFrameError from './AppFrameError';
import { APP_VIEW_ADDRESS_PROBLEM, sandboxEndpointCache, type SandboxEndpointResponse } from './appViewEndpoints';
import { withDeadline } from './deadline';
import { useTimeout } from '@/frontend/hooks/timing';

const log = createLogger('frontend/components/Chat/McpAppFrame');

/** The fullscreen app window before it is moved: centered, most of the viewport. */
function centeredFloatingRect(viewportWidth: number, viewportHeight: number): FloatingRect {
  const width = Math.min(Math.max(520, Math.round(viewportWidth * 0.86)), viewportWidth - 24);
  const height = Math.min(Math.max(360, Math.round(viewportHeight * 0.84)), viewportHeight - 24);
  return {
    x: Math.round((viewportWidth - width) / 2),
    y: Math.round((viewportHeight - height) / 2),
    width,
    height,
  };
}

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


export interface McpAppFrameProps {
  /** Conversation that owns app-created server state, when hosted from chat. */
  conversationId?: string;
  /**
   * Stable host-local identity for a standalone app instance. This preserves
   * server-backed state across the intentional inline -> pip View handoff; it
   * is an ownership namespace, not authorization or a chat attachment.
   */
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
  /**
   * Stable identity for this particular tool delivery. Persistent hosts use it
   * to deliver a new input/result pair even when the serialized values happen
   * to be identical to the previous invocation.
   */
  toolUpdateId?: string | number;
  /**
   * Cancellation outcome for the current tool delivery. When present, the host
   * sends tool-input followed by tool-cancelled instead of a tool result.
   */
  toolCancelledReason?: string;
  /** Whether the triggering tool invocation failed. */
  toolIsError?: boolean;
  /**
   * Human-in-the-loop return channel for `ui/message`. The chat submits the
   * text as a follow-up user message, resuming a waiting model.
   */
  onAppMessage?: (text: string) => boolean | Promise<boolean>;
  /**
   * Future-turn-only channel for `ui/update-model-context`. Each callback
   * carries the host-owned app identity and the untouched protocol payload;
   * callers replace the prior value for that identity without starting a turn.
   */
  onUpdateModelContext?: (
    appKey: string,
    context: McpUiUpdateModelContextRequest['params'],
  ) => boolean | Promise<boolean>;
  /**
   * #216: when the app requests the `pip` display mode (or the user pops it
   * out), the parent is asked to claim it into the docked canvas surface.
   * Optional — when omitted (inline chat timeline), pip is treated like inline.
   */
  onRequestDock?: () => void;
  /**
   * #216: fired once after handshake with whether the app advertised `pip`
   * support (`availableDisplayModes` includes `pip`). Lets the parent surface a
   * "dock this" affordance passively — no server metadata required.
   */
  onDockable?: (dockable: boolean) => void;
  /** Reports the complete display-mode declaration discovered at handshake. */
  onAvailableDisplayModes?: (modes: McpUiDisplayMode[]) => void;
  /**
   * Controlled display mode for a persistent host. DevCanvasDock uses this to
   * keep the app informed when its verified fullscreen/pip presentation changes.
   */
  hostDisplayMode?: McpUiDisplayMode;
  /**
   * Ask the owning surface to perform a display transition. The callback must
   * return the mode actually applied (which may remain unchanged).
   */
  onRequestDisplayMode?: (
    mode: McpUiDisplayMode,
    appModes: McpUiDisplayMode[],
  ) => McpUiDisplayMode | Promise<McpUiDisplayMode>;
  /** Close the owning surface after an app-initiated teardown request. */
  onRequestClose?: () => void;
  /**
   * Parent-owned teardown registry. Canvas owners use this to await the View's
   * acknowledgement (bounded to one second) before removing its React subtree.
   */
  onRegisterTeardown?: (
    appKey: string,
    teardown: (() => Promise<void>) | null,
  ) => void;
  /** Optional owner-unique registry key (defaults to `serverName::uri`). */
  teardownRegistrationKey?: string;
  /**
   * #216: render as a persistent host inside the DevCanvasDock. The frame
   * auto-mounts after the trust/consent decision (a bubble click for external
   * apps, or the first-party policy for built-ins), drops its own collapse
   * chrome, and fills its container. It is shown/hidden via CSS only (`visible`)
   * — NEVER unmounted on tab switch — so the live iframe/bridge is never
   * reparented (the load-bearing invariant).
   */
  docked?: boolean;
  /** #216: CSS-only visibility for a docked host (tab switch / collapse). */
  visible?: boolean;
  /**
   * Mount and reveal the app immediately. The server-level `enableMcpApps`
   * permission remains the trust gate; this only removes the extra launch
   * click after that permission has already been granted.
   */
  defaultExpanded?: boolean;
  /** Promote a revealed app to the persistent canvas as soon as it declares pip support. */
  autoDock?: boolean;
  /**
   * The app has the whole window of a phone to itself, like a page of its own. Folded away it goes on without being
   * seen, and the owner shows a way back to it. Without this the person opens a view of a phone large by hand.
   */
  page?: { isOpen: boolean; onFold: () => void };
  /** Number of tool invocations represented by this resource-centric launcher. */
  linkedToolCallCount?: number;
  /** Fired only for an explicit user expansion, never for automatic reveal. */
  onUserOpen?: () => void;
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

/** A transition is valid only when both the host and the app declared it. */
export function canUseDisplayMode(
  mode: McpUiDisplayMode,
  hostModes: McpUiDisplayMode[],
  appModes: McpUiDisplayMode[],
): boolean {
  return hostModes.includes(mode) && appModes.includes(mode);
}

/**
 * Every fresh View starts in the protocol's inline baseline. Once its own
 * capabilities are known, a canvas host may promote it to pip/fullscreen.
 * `null` means a canvas View cannot be represented because pip was not
 * declared by the app.
 */
export function getVerifiedPostHandshakeDisplayMode(
  requestedMode: McpUiDisplayMode,
  docked: boolean,
  hostModes: McpUiDisplayMode[],
  appModes: McpUiDisplayMode[],
): McpUiDisplayMode | null {
  if (docked) {
    if (!canUseDisplayMode('pip', hostModes, appModes)) return null;
    if (
      requestedMode === 'fullscreen'
      && canUseDisplayMode('fullscreen', hostModes, appModes)
    ) {
      return 'fullscreen';
    }
    return 'pip';
  }
  return requestedMode === 'fullscreen'
    && canUseDisplayMode('fullscreen', hostModes, appModes)
    ? 'fullscreen'
    : 'inline';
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
  docked: boolean,
): McpUiHostContext['containerDimensions'] {
  const bounds = element.getBoundingClientRect();
  const width = Math.max(1, Math.round(bounds.width || element.clientWidth || 1));
  if (docked) {
    const height = Math.max(1, Math.round(bounds.height || element.clientHeight || 1));
    return { width, height };
  }
  return { width, maxHeight: MAX_APP_DIMENSION_PX };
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
 * MCP Apps (SEP-1865 / spec 2026-01-26, #97) — Phase 2 interactive renderer.
 *
 * Renders a tool's linked `ui://` UI resource as a LIVE, bidirectionally
 * connected app inside the chat tool-call timeline, using the official
 * `@modelcontextprotocol/ext-apps` host bridge. The app runs inside a
 * double-iframe sandbox: FLUJO embeds a foreign-origin sandbox proxy (served by
 * backend/mcpApps/sandboxServer.ts) which in turn hosts the app HTML — so the
 * app never shares FLUJO's origin, cookies, storage, or DOM. The bridge pushes
 * the tool input/result to the app and brokers the app's own `tools/call` /
 * `resources/read` back through FLUJO's MCP layer (same server only).
 */
const McpAppFrame: React.FC<McpAppFrameProps> = ({
  conversationId,
  ownerScopeId,
  serverName,
  uri,
  toolName,
  toolArgs,
  toolResultContent,
  toolOwnerScope,
  toolUpdateId,
  toolCancelledReason,
  toolIsError,
  onAppMessage,
  onUpdateModelContext,
  onRequestDock,
  onDockable,
  onAvailableDisplayModes,
  hostDisplayMode,
  onRequestDisplayMode,
  onRequestClose,
  onRegisterTeardown,
  teardownRegistrationKey,
  docked = false,
  visible = true,
  defaultExpanded = false,
  autoDock = false,
  name,
  page,
  linkedToolCallCount = 1,
  onUserOpen,
}) => {
  const { t } = useI18n();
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
  const [expanded, setExpanded] = useState(defaultExpanded);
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
  const reloadAllowed = consentPolicyReady
    && (consentStatus === 'internal' || consentStatus === 'granted')
    && (docked || expanded);
  // Async continuations read the latest answer; it is copied after each commit, never while rendering.
  const reloadAllowedRef = useRef(reloadAllowed);
  useLayoutEffect(() => { reloadAllowedRef.current = reloadAllowed; });
  // #375: mirrors `error` without triggering re-renders, so async continuations
  // (handshake handoff) can cheaply check "did this frame already fail?".
  const errorRef = useRef<string | null>(null);
  useEffect(() => { errorRef.current = error; }, [error]);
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
  const [displayMode, setDisplayMode] = useState<McpUiDisplayMode>(docked ? 'pip' : 'inline');
  // Where the person moved or resized the fullscreen window; until then it is centered.
  const [placedFloatingRect, setFloatingRect] = useState<FloatingRect | null>(null);
  const [appDisplayModes, setAppDisplayModes] = useState<McpUiDisplayMode[]>([]);
  // Apps that paint their own window chrome opt out of FLUJO's decorative frame.
  const [chromeless, setChromeless] = useState(false);
  // Set by a bridge request that moves the View to the dock; the hand-off runs
  // once that request has been answered.
  const [dockHandoffRequested, setDockHandoffRequested] = useState(false);
  const previousDefaultExpandedRef = useRef(defaultExpanded);
  const { activeCursor, startPointerDrag } = usePointerDrag();
  const effectiveDisplayMode = hostDisplayMode ?? displayMode;
  const [ownTitle, setOwnTitle] = useState<string>();
  const title = name ?? ownTitle ?? serverName;
  const titleRef = useRef(title);
  const titleId = useId();
  useLayoutEffect(() => { titleRef.current = title; });
  const isPhone = useIsSmallWindow();
  const keyboardHeight = useKeyboardHeight();
  const [isWantedLarge, setIsWantedLarge] = useState(false);
  const isPage = !docked && expanded && (page ? page.isOpen : isPhone && (isWantedLarge || displayMode === 'fullscreen'));
  const isWindow = !docked && !isPage && displayMode === 'fullscreen';
  const isLarge = isPage || isWindow;
  const fillsItsPlace = docked || isPage || effectiveDisplayMode === 'fullscreen';
  const fillsItsPlaceRef = useRef(fillsItsPlace);
  useLayoutEffect(() => { fillsItsPlaceRef.current = fillsItsPlace; });
  const floatingRect = placedFloatingRect
    ?? (!docked && effectiveDisplayMode === 'fullscreen' && typeof window !== 'undefined'
      ? centeredFloatingRect(window.innerWidth, window.innerHeight)
      : null);
  const hostDisplayModes = useMemo<McpUiDisplayMode[]>(
    () => docked
      ? ['pip', 'fullscreen']
      : ['inline', 'fullscreen', ...(onRequestDock ? ['pip' as const] : [])],
    [docked, onRequestDock],
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const frameRootRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const inlineHeightRef = useRef(200);
  const bridgeRef = useRef<AppBridge | null>(null);
  const mountedRef = useRef(false);
  // Invalidates every async continuation from an older mount. This prevents a
  // slow resource read/handshake (or a late event from its bridge) from
  // resurrecting a collapsed app or tearing down a newer replacement.
  const mountGenerationRef = useRef(0);
  const initializedRef = useRef(false);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const teardownPromiseRef = useRef<Promise<void> | null>(null);
  const dockHandoffRef = useRef(false);
  const componentAliveRef = useRef(true);
  const appDisplayModesRef = useRef<McpUiDisplayMode[]>([]);
  const displayModeRef = useRef<McpUiDisplayMode>(effectiveDisplayMode);
  const hostDisplayModesRef = useRef(hostDisplayModes);
  const toolNameRef = useRef(toolName);
  const previousToolNameRef = useRef(toolName);
  const ownerScopeRef = useRef(ownerScope);
  const previousOwnerScopeRef = useRef(ownerScope);
  useLayoutEffect(() => { ownerScopeRef.current = ownerScope; });
  const toolDeliveryChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastDeliveryRef = useRef<string | number | undefined>(undefined);
  const latestToolDeliveryRef = useRef({
    toolName,
    args: toolArgs,
    resultContent: toolResultContent,
    cancelledReason: toolCancelledReason,
    isError: toolIsError,
    updateId: toolUpdateId,
  });

  useEffect(() => {
    if (docked || effectiveDisplayMode !== 'fullscreen' || typeof window === 'undefined') return undefined;
    const constrainToViewport = () => {
      const minimum = {
        width: Math.min(480, window.innerWidth),
        height: Math.min(320, window.innerHeight),
      };
      setFloatingRect((current) => current ? constrainFloatingRect(
        current,
        { width: window.innerWidth, height: window.innerHeight },
        minimum,
      ) : current);
    };
    constrainToViewport();
    window.addEventListener('resize', constrainToViewport);
    return () => window.removeEventListener('resize', constrainToViewport);
  }, [docked, effectiveDisplayMode]);

  const startFullscreenDrag = useCallback((event: React.PointerEvent) => {
    if (effectiveDisplayMode !== 'fullscreen' || !frameRootRef.current) return;
    if ((event.target as HTMLElement).closest('button,[role="button"]')) return;
    event.preventDefault();
    // Pointer coordinates and getBoundingClientRect are both viewport based, so
    // `floatingRect` stays in viewport space; the render step translates it into
    // the containing block (#371).
    const rect = frameRootRef.current.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    startPointerDrag(event, 'move', (move) => {
      const position = clampFloatingPosition(
        { x: rect.left + move.clientX - startX, y: rect.top + move.clientY - startY },
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setFloatingRect({ ...position, width: rect.width, height: rect.height });
    });
  }, [effectiveDisplayMode, startPointerDrag]);

  const startFullscreenResize = useCallback((
    event: React.PointerEvent<HTMLElement>,
    direction: ResizeDirection,
    cursor: React.CSSProperties['cursor'],
  ) => {
    if (effectiveDisplayMode !== 'fullscreen' || !frameRootRef.current) return;
    const bounds = frameRootRef.current.getBoundingClientRect();
    const start = {
      x: bounds.left,
      y: bounds.top,
      width: bounds.width,
      height: bounds.height,
    };
    const startX = event.clientX;
    const startY = event.clientY;
    startPointerDrag(event, cursor, (move) => {
      setFloatingRect(resizeFloatingRect(
        start,
        direction,
        move.clientX - startX,
        move.clientY - startY,
        { width: window.innerWidth, height: window.innerHeight },
        {
          width: Math.min(480, window.innerWidth),
          height: Math.min(320, window.innerHeight),
        },
      ));
    });
  }, [effectiveDisplayMode, startPointerDrag]);

  // #371: the floating panel may live inside a `backdrop-filter` surface (MUI's
  // glass Dialog paper), which becomes the containing block for `position:
  // fixed`. Translate the stored viewport geometry into that space so the panel
  // lands exactly where the pointer is.
  const fixedOffset = useFixedOriginOffset(frameRootRef, isLarge);

  // The bridge reads the newest tool delivery after its handshake settles.
  useLayoutEffect(() => {
    latestToolDeliveryRef.current = {
      toolName,
      args: toolArgs,
      resultContent: toolResultContent,
      cancelledReason: toolCancelledReason,
      isError: toolIsError,
      updateId: toolUpdateId,
    };
    toolNameRef.current = toolName;
  });
  // Always call the latest callback without remounting the bridge on prop change.
  const onAppMessageRef = useRef(onAppMessage);
  useEffect(() => { onAppMessageRef.current = onAppMessage; }, [onAppMessage]);
  const onUpdateModelContextRef = useRef(onUpdateModelContext);
  useEffect(() => { onUpdateModelContextRef.current = onUpdateModelContext; }, [onUpdateModelContext]);
  const onRequestDockRef = useRef(onRequestDock);
  useEffect(() => { onRequestDockRef.current = onRequestDock; }, [onRequestDock]);
  const autoDockRef = useRef(autoDock);
  // A live-result auto-launch is a one-shot command, not continuously controlled
  // state. Latch the positive edge so clearing the transient parent signal while
  // the sandbox handshake is in flight cannot cancel the eventual canvas handoff.
  useEffect(() => {
    if (autoDock) autoDockRef.current = true;
  }, [autoDock]);
  const onDockableRef = useRef(onDockable);
  useEffect(() => { onDockableRef.current = onDockable; }, [onDockable]);
  const onAvailableDisplayModesRef = useRef(onAvailableDisplayModes);
  useEffect(() => {
    onAvailableDisplayModesRef.current = onAvailableDisplayModes;
  }, [onAvailableDisplayModes]);
  const onRequestDisplayModeRef = useRef(onRequestDisplayMode);
  useEffect(() => { onRequestDisplayModeRef.current = onRequestDisplayMode; }, [onRequestDisplayMode]);
  const onRequestCloseRef = useRef(onRequestClose);
  useEffect(() => { onRequestCloseRef.current = onRequestClose; }, [onRequestClose]);
  const dockedRef = useRef(docked);
  useEffect(() => { dockedRef.current = docked; }, [docked]);
  useEffect(() => {
    displayModeRef.current = effectiveDisplayMode;
  }, [effectiveDisplayMode]);
  useEffect(() => {
    hostDisplayModesRef.current = hostDisplayModes;
  }, [hostDisplayModes]);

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

  /**
   * A pip transition changes View ownership. Finish the old inline View's
   * graceful teardown before asking the parent to create the fresh canvas
   * View, so two live bridges never claim the same app instance.
   */
  const handoffToDock = useCallback(() => {
    // #375: a frame that has already errored (unsupported display mode, access
    // revoked, server config changed) must never be handed off to the canvas —
    // it would only pop the dock open to show an error alert.
    if (dockHandoffRef.current || !onRequestDockRef.current || errorRef.current) return;
    dockHandoffRef.current = true;
    void teardown()
      .then(() => {
        if (!componentAliveRef.current) return;
        onRequestDockRef.current?.();
        setExpanded(false);
      })
      .finally(() => {
        dockHandoffRef.current = false;
      });
  }, [teardown]);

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
    setAppDisplayModes([]);
    setLoading(true);
    setError(null);
    try {
      // 1. Read the app HTML + CSP/permissions.
      const [read, toolInfo] = await Promise.all([
        mcpService.readResourceFromApp(serverName, uri),
        resolveHostToolInfo(serverName, uri, toolNameRef.current),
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
      iframe.title = t('chat.app.frameTitle', { app: titleRef.current });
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
      const surface = app.prefersBorder === false ? 'transparent' : '#fff';
      iframe.style.cssText = fillsItsPlaceRef.current
        ? `width:100%;height:100%;border:none;background:${surface};`
        : `width:100%;min-height:120px;height:200px;border:none;background:${surface};`
          + (app.prefersBorder === false ? '' : 'border-radius:4px;');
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

      // 6. Build the bridge and wire host callbacks BEFORE connecting.
      // The app has not declared any display-mode capability yet. Initialize
      // every fresh View in the protocol's inline baseline, then promote it
      // only after its ui/initialize declaration has been verified.
      const requestedDisplayMode = displayModeRef.current;
      const initialDisplayMode: McpUiDisplayMode = 'inline';
      displayModeRef.current = initialDisplayMode;
      const revokeAccess = (message: string) => {
        if (
          mountGenerationRef.current !== generation
          || bridgeRef.current !== bridge
        ) return;
        setError(message);
        setLoading(false);
        // #375: a revoked/errored docked frame must not linger in the canvas.
        void teardown().finally(() => {
          if (dockedRef.current) onRequestCloseRef.current?.();
        });
      };
      const bridge = new AppBridge(
        null,
        HOST_INFO,
        {
          openLinks: {},
          serverTools: {},
          serverResources: {},
          logging: {},
          ...(onAppMessageRef.current ? { message: { text: {} } } : {}),
          ...(onUpdateModelContextRef.current
            ? {
                updateModelContext: {
                  text: {},
                  structuredContent: {},
                },
              }
            : {}),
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
            displayMode: initialDisplayMode,
            availableDisplayModes: hostDisplayModesRef.current,
            containerDimensions: measureHostDimensions(
              containerRef.current,
              fillsItsPlaceRef.current,
            ),
            locale: navigator.language,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            userAgent: navigator.userAgent,
            deviceCapabilities: {
              touch: navigator.maxTouchPoints > 0,
              hover: window.matchMedia?.('(hover: hover)').matches ?? false,
            },
          },
        },
      );
      routeMcpAppRequests(bridge, serverName, ownerScopeRef.current, revokeAccess, mcpService,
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
        if (!onAppMessageRef.current) {
          throw new Error('This host cannot deliver ui/message in this surface');
        }
        const text = contentToText(params);
        const delivered = await onAppMessageRef.current(text);
        if (!delivered) throw new Error('ui/message was not delivered');
        return {};
      };
      bridge.onupdatemodelcontext = async (params) => {
        if (!isActiveBridge()) return {};
        const validationError = validateModelContext(params);
        if (validationError) throw new Error(validationError);
        const appKey = `${serverName}::${uri}`;
        if (!onUpdateModelContextRef.current) {
          throw new Error('This host cannot preserve model context in this surface');
        }
        const accepted = await onUpdateModelContextRef.current(appKey, params);
        if (!accepted) throw new Error('MCP App model context was not stored');
        return {};
      };
      bridge.onsizechange = async ({ width, height }) => {
        if (!isActiveBridge()) return;
        if (dockedRef.current) return; // a docked host fills its container height
        const containerWidth = containerRef.current?.getBoundingClientRect().width
          || containerRef.current?.clientWidth
          || 0;
        const clamped = clampInlineSize({ width, height }, containerWidth);
        if (clamped.height !== undefined) {
          inlineHeightRef.current = clamped.height;
          if (!fillsItsPlaceRef.current) iframe.style.height = `${clamped.height}px`;
        }
        if (clamped.width !== undefined) {
          iframe.style.width = `${clamped.width}px`;
          iframe.style.maxWidth = '100%';
        }
      };
      bridge.onrequestdisplaymode = async ({ mode }) => {
        if (!isActiveBridge()) return { mode: displayModeRef.current };
        const current = displayModeRef.current;
        const appModes = appDisplayModesRef.current;
        if (!canUseDisplayMode(mode, hostDisplayModesRef.current, appModes)) {
          return { mode: current };
        }


        // Moving an inline View into the canvas is a handoff to a different
        // View, not a display-mode mutation of this bridge. Return the old
        // View's truthful current mode, then tear it down before creating the
        // canvas owner.
        if (
          mode === 'pip'
          && !dockedRef.current
          && onRequestDockRef.current
        ) {
          setDockHandoffRequested(true);
          return { mode: current };
        }
        let actual = current;
        if (onRequestDisplayModeRef.current) {
          actual = await onRequestDisplayModeRef.current(mode, [...appModes]);
        } else {
          actual = mode;
        }

        // A parent must not be able to accidentally return an undeclared mode.
        if (
          actual !== current
          && !canUseDisplayMode(actual, hostDisplayModesRef.current, appModes)
        ) {
          actual = current;
        }
        if (actual !== current) {
          displayModeRef.current = actual;
        setDisplayMode(actual);
        await bridge.sendHostContextChange({ displayMode: actual });
        }
        return { mode: actual };
      };
      bridge.onrequestteardown = () => {
        if (!isActiveBridge()) return;
        // App-initiated close gets the full graceful window before its owning
        // surface is removed. User/React unmounts use the same best-effort
        // teardown path from effect cleanup.
        void teardown().finally(() => {
          if (onRequestCloseRef.current) onRequestCloseRef.current();
          else {
            displayModeRef.current = 'inline';
            setDisplayMode('inline');
            setExpanded(false);
          }
        });
      };

      // 6. Handshake, then push the triggering tool's input + result.
      bridge.oninitialized = () => {
        if (!isActiveBridge()) return;
        setOwnTitle(bridge.getAppVersion()?.title);
        const declaredModes = bridge.getAppCapabilities()?.availableDisplayModes;
        const modes = Array.isArray(declaredModes)
          ? [...new Set(declaredModes.filter(
              (mode): mode is McpUiDisplayMode => ALL_DISPLAY_MODES.includes(mode),
            ))]
          : [];
        appDisplayModesRef.current = modes;
        setAppDisplayModes(modes);
        onDockableRef.current?.(modes.includes('pip'));
        onAvailableDisplayModesRef.current?.([...modes]);

        initializedRef.current = true;
        // #375: validate BEFORE scheduling any auto-dock handoff — an errored /
        // unsupported frame must never reach the canvas just to show an alert.
        const verifiedDisplayMode = getVerifiedPostHandshakeDisplayMode(
          requestedDisplayMode,
          dockedRef.current,
          hostDisplayModesRef.current,
          modes,
        );
        if (verifiedDisplayMode === null) {
          setError(reasonText(t('chat.app.canvasUnsupported')));
          setLoading(false);
          void teardown();
          return;
        }

        if (
          autoDockRef.current
          && modes.includes('pip')
          && !dockedRef.current
          && onRequestDockRef.current
        ) {
          setDockHandoffRequested(true);
        }

        displayModeRef.current = verifiedDisplayMode;
        setDisplayMode(verifiedDisplayMode);
        if (verifiedDisplayMode !== initialDisplayMode) {
          void bridge.sendHostContextChange({ displayMode: verifiedDisplayMode });
        }

        const dimensionsTarget = containerRef.current;
        if (dimensionsTarget && typeof ResizeObserver !== 'undefined') {
          const sendMeasuredDimensions = () => {
            if (!isActiveBridge() || !initializedRef.current) return;
            const bounds = dimensionsTarget.getBoundingClientRect();
            if (
              bounds.width <= 0
              || (fillsItsPlaceRef.current && bounds.height <= 0)
            ) return;
            void bridge.sendHostContextChange({
              containerDimensions: measureHostDimensions(
                dimensionsTarget,
                fillsItsPlaceRef.current,
              ),
            });
          };
          resizeObserverRef.current?.disconnect();
          resizeObserverRef.current = new ResizeObserver(sendMeasuredDimensions);
          resizeObserverRef.current.observe(dimensionsTarget);
          sendMeasuredDimensions();
        }

        const delivery = latestToolDeliveryRef.current;
        const deliveryKey = mcpAppDeliveryIdentity(
          delivery.toolName,
          delivery.updateId,
          delivery.args,
          delivery.resultContent,
          delivery.cancelledReason,
          delivery.isError,
        );
        lastDeliveryRef.current = deliveryKey;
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
  }, [
    handoffToDock,
    ownerScope,
    queueToolDelivery,
    serverName,
    teardown,
    theme.palette.mode,
    uri,
    t,
  ]);

  // A restart can change an App's ephemeral port. Re-read its HTML/metadata and
  // replace both iframes so the response header, inner policy and initialized
  // grant agree. Never rerun the tool that originally opened this View.
  const reloadApp = useCallback(() => {
    if (loading || !reloadAllowedRef.current) return;
    setLoading(true);
    setError(null);
    errorRef.current = null;
    void teardown().then(() => {
      if (!componentAliveRef.current || !reloadAllowedRef.current) return;
      sandboxEndpointCache.delete(mcpAppSandboxCacheKey(
        getSelectedWorkspace(), serverName, uri, conversationId,
      ));
      void mount();
    });
  }, [conversationId, loading, mount, serverName, teardown, uri]);

  const showAs = useCallback((mode: McpUiDisplayMode) => {
    if (displayModeRef.current === mode || !canUseDisplayMode(mode, hostDisplayModesRef.current, appDisplayModesRef.current)) return;
    displayModeRef.current = mode;
    setDisplayMode(mode);
    void bridgeRef.current?.sendHostContextChange({ displayMode: mode });
  }, []);
  const showLarge = useCallback(() => {
    setIsWantedLarge(true);
    showAs('fullscreen');
  }, [showAs]);
  const showSmall = useCallback(() => {
    if (page) page.onFold();
    setIsWantedLarge(false);
    showAs('inline');
  }, [page, showAs]);
  useCoversPage(isLarge, showSmall);
  useIsAlone(frameRootRef, isPage);

  const handleToggle = useCallback(() => {
    const next = !expanded;
    if (!next) showSmall();
    if (next) onUserOpen?.();
    // Opening with consent mounts through the auto-mount below, once the
    // Collapse has rendered its container.
    setExpanded(next);
  }, [expanded, onUserOpen, showSmall]);

  // Existing transcript launchers normally hydrate collapsed. When a newly
  // completed live result is later marked eligible for auto-launch, react to the
  // false -> true command without requiring the launcher to remount.
  useEffect(() => {
    const previous = previousDefaultExpandedRef.current;
    previousDefaultExpandedRef.current = defaultExpanded;
    if (!docked && defaultExpanded && !previous && !expanded) setExpanded(true);
  }, [defaultExpanded, docked, expanded]);

  // #216: a docked host auto-mounts after the upstream trust/consent decision
  // and then stays mounted for the life of the tab — visibility is CSS-only,
  // so the live iframe/bridge is never reparented.
  useEffect(() => {
    if (docked && (consentStatus === 'internal' || consentStatus === 'granted') && !mountedRef.current) void mount();
  }, [consentStatus, docked, mount]);

  // An opened app (by a click or because it opted in) should be visible
  // without a second consent-like click. Mount right after the expanded
  // container exists. The docked path above remains independently auto-mounted.
  useTimeout(
    () => { if (!mountedRef.current) void mount(); },
    !docked && (consentStatus === 'internal' || consentStatus === 'granted') && expanded ? 0 : null,
    mount,
  );

  // The bridge answers the View's request first; the hand-off to the dock follows.
  useTimeout(() => {
    setDockHandoffRequested(false);
    handoffToDock();
  }, dockHandoffRequested ? 0 : null);

  // The proxy iframe used to keep its original 200px inline height after the
  // host entered fullscreen, leaving a large blank panel around terminals and
  // other fixed-height apps. Make the live iframe follow its presentation and
  // restore the last app-requested inline height when fullscreen closes.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    if (fillsItsPlace) {
      iframe.style.width = '100%';
      iframe.style.height = '100%';
      iframe.style.minHeight = '0';
      iframe.style.borderRadius = '0';
      return;
    }
    iframe.style.width = '100%';
    iframe.style.height = `${inlineHeightRef.current}px`;
    iframe.style.minHeight = '120px';
    iframe.style.borderRadius = chromeless ? '0' : '4px';
  }, [chromeless, fillsItsPlace]);

  // A linked-tool or originating-owner switch can happen while the handshake is
  // flight. Restart that in-flight View as well as an initialized one; every
  // (even older) restart callback reads toolNameRef and ownerScopeRef for the latest
  // requested tool context after the shared teardown settles.
  useEffect(() => {
    if (previousToolNameRef.current === toolName && previousOwnerScopeRef.current === ownerScope) return;
    previousToolNameRef.current = toolName;
    previousOwnerScopeRef.current = ownerScope;
    if (!mountedRef.current && !teardownPromiseRef.current) return;
    void teardown().then(() => {
      if (!componentAliveRef.current) return;
      if (dockedRef.current || expanded) void mount();
    });
  }, [expanded, mount, ownerScope, teardown, toolName]);

  // Stable MCP Apps delivers at most one input/outcome pair to a View. A later
  // invocation for the same canvas identity therefore gets a fresh View, after
  // the prior one completes its bounded graceful teardown.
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
    void teardown().then(() => {
      if (!componentAliveRef.current) return;
      if (dockedRef.current || expanded) void mount();
    });
  }, [
    expanded,
    mount,
    teardown,
    toolArgs,
    toolCancelledReason,
    toolIsError,
    toolName,
    toolResultContent,
    toolUpdateId,
  ]);

  // The dock owns its presentation. Only propagate parent transitions that the
  // app itself declared; unsupported state changes are ignored fail-closed.
  useEffect(() => {
    if (!hostDisplayMode || !initializedRef.current || !bridgeRef.current) return;
    if (displayModeRef.current === hostDisplayMode) return;
    if (!canUseDisplayMode(
      hostDisplayMode,
      hostDisplayModesRef.current,
      appDisplayModesRef.current,
    )) return;
    displayModeRef.current = hostDisplayMode;
    setDisplayMode(hostDisplayMode);
    void bridgeRef.current.sendHostContextChange({ displayMode: hostDisplayMode });
  }, [hostDisplayMode]);

  // Keep the app's theme in sync with FLUJO's.
  useEffect(() => {
    if (!initializedRef.current || !bridgeRef.current) return;
    void bridgeRef.current?.sendHostContextChange({
      theme: theme.palette.mode === 'dark' ? 'dark' : 'light',
    });
  }, [theme.palette.mode]);

  useEffect(() => {
    const appKey = teardownRegistrationKey ?? `${serverName}::${uri}`;
    onRegisterTeardown?.(appKey, teardown);
    return () => onRegisterTeardown?.(appKey, null);
  }, [onRegisterTeardown, serverName, teardown, teardownRegistrationKey, uri]);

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
      void teardown().finally(() => {
        if (dockedRef.current) onRequestCloseRef.current?.();
      });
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

  const reloadControl = (consentStatus === 'internal' || consentStatus === 'granted') && (
    <Button disabled={loading} onClick={reloadApp} sx={{ minHeight: 44, flexShrink: 0 }}>
      {t('chat.app.reload')}
    </Button>
  );

  // #216: docked host — no collapse chrome (the dock owns the tab UI), fills its
  // container, and toggles visibility via CSS only (never unmounts on switch).
  if (docked) {
    return (
      <Box
        sx={{
          height: '100%',
          width: '100%',
          minHeight: 0,
          display: 'flex',
          visibility: visible ? 'visible' : 'hidden',
          pointerEvents: visible ? 'auto' : 'none',
          flexDirection: 'column',
        }}
      >
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', flexShrink: 0 }}>{reloadControl}</Box>
        {consentPolicyReady && consentRequired && consentStatus === 'loading' && <Typography variant="body2" sx={{ p: 2 }}>{t('chat.app.consentChecking')}</Typography>}
        {consentStatus === 'prompt' && (
          <Box sx={{ p: 2 }}>
            <Typography variant="body2" sx={{ mb: 1 }}>{t('chat.app.consentPrompt')}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block",  mb: 1 }}>{serverName} — {uri}</Typography>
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
        {(consentStatus === 'internal' || consentStatus === 'granted') && loading && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 2, justifyContent: 'center' }}>
            <CircularProgress size={16} thickness={6} />
            <Typography variant="body2" color="text.secondary">{t('chat.app.loading')}</Typography>
          </Box>
        )}
        {error && <AppFrameError message={error} sx={{ m: 1 }} />}
        <Box ref={containerRef} sx={{ flex: 1, minHeight: 0, width: '100%', display: error ? 'none' : 'block' }} />
      </Box>
    );
  }

  const canToggleFullscreen = appDisplayModes.includes('inline')
    && appDisplayModes.includes('fullscreen')
    && hostDisplayModes.includes('fullscreen');
  const canRequestDock = appDisplayModes.includes('inline')
    && appDisplayModes.includes('pip')
    && hostDisplayModes.includes('pip')
    && Boolean(onRequestDock);

  return (
    <>
    <Box
      ref={frameRootRef}
      data-fullscreen={isLarge}
      {...(isPage ? { role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, tabIndex: -1 } : {})}
      sx={{
        mt: 1,
        ...(chromeless || isPage
          ? { border: 0, borderRadius: 0 }
          : { border: '1px solid', borderColor: 'divider', borderRadius: 1 }),
        overflow: 'hidden',
        ...(page && !isPage ? { display: 'none' } : {}),
        ...(isPage
          ? {
              // eslint-disable-next-line flujo/no-floating-over-content -- a page of its own on a phone; moved into a Sheet the app would start anew
              position: 'fixed',
              left: -fixedOffset.x,
              top: -fixedOffset.y,
              width: '100vw',
              height: `calc(100dvh - ${keyboardHeight}px)`,
              m: 0,
              zIndex: 1300,
              bgcolor: 'background.paper',
              display: 'flex',
              flexDirection: 'column',
              outline: 'none',
            }
          : {}),
        ...(isWindow
          ? {
              // eslint-disable-next-line flujo/no-floating-over-content -- an app asked for the whole window; moved into a Sheet it would start anew
              position: 'fixed',
              left: (floatingRect?.x ?? 16) - fixedOffset.x,
              top: (floatingRect?.y ?? 16) - fixedOffset.y,
              width: floatingRect?.width ?? 'calc(100vw - 32px)',
              height: floatingRect?.height ?? 'calc(100vh - 32px)',
              maxWidth: '100vw',
              maxHeight: '100vh',
              zIndex: 1300,
              bgcolor: 'background.paper',
              boxShadow: 6,
              display: 'flex',
              flexDirection: 'column',
            }
          : {}),
      }}
    >
      {isWindow && (
        <FloatingResizeHandles
          label={t('chat.canvas.resize')}
          onResizeStart={startFullscreenResize}
        />
      )}
      {isPage ? (
        <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, minHeight: 48, pl: page ? 0 : 2, borderBottom: 1, borderColor: 'divider' }}>
          {page && (
            <IconButton aria-label={t('chat.canvas.fold')} onClick={page.onFold}><KeyboardArrowDownRounded /></IconButton>
          )}
          <CutText id={titleId} component="h2" variant="subtitle1" sx={{ flex: 1 }}>{title}</CutText>
          {(consentStatus === 'internal' || consentStatus === 'granted') && (
            <IconButton aria-label={t('chat.app.reload')} disabled={loading} onClick={reloadApp}><ActionIcon.Refresh /></IconButton>
          )}
          <IconButton aria-label={t('common.close')} onClick={page ? onRequestClose : showSmall}><CloseRounded /></IconButton>
        </Box>
      ) : (
      <Box
        onPointerDown={startFullscreenDrag}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1,
          py: 0.5,
          bgcolor: 'action.hover',
          cursor: isWindow ? 'move' : 'default',
          userSelect: 'none',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <WidgetsIcon fontSize="small" color="primary" />
        <Typography variant="body2" sx={{ fontWeight: 500 }}>
          {title}
        </Typography>
        {linkedToolCallCount > 1 && (
          <Typography variant="caption" color="text.secondary">
            ×{linkedToolCallCount}
          </Typography>
        )}
        <Tooltip title={t('chat.app.sandboxHelp')}>
          <ShieldOutlinedIcon fontSize="small" color="action" />
        </Tooltip>
        <Box sx={{ flex: 1 }} />
        {expanded && reloadControl}
        {expanded && canRequestDock && !isPhone && (
          <Button
            size="small"
            onClick={handoffToDock}
          >
            {t('chat.app.canvas')}
          </Button>
        )}
        {expanded && (canToggleFullscreen || isPhone) && (
          <Tooltip title={isLarge ? t('chat.app.exitFullscreen') : t('chat.app.fullscreen')}>
            <Button
              size="small"
              aria-label={isLarge ? t('chat.app.exitFullscreen') : t('chat.app.fullscreen')}
              onClick={isLarge ? showSmall : showLarge}
              sx={{ minWidth: 0 }}
            >
              {isLarge ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />}
            </Button>
          </Tooltip>
        )}
        <Button
          size="small"
          onClick={handleToggle}
          startIcon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
        >
          {expanded ? t('chat.app.hide') : t('chat.app.open')}
        </Button>
      </Box>
      )}

      {expanded && consentStatus === 'prompt' && (
        <Box sx={{ p: 1 }}>
          <Typography variant="body2" sx={{ mb: 1 }}>{t('chat.app.consentPrompt')}</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block",  mb: 1 }}>{uri}</Typography>
          <Button size="small" disabled={consentSaving} onClick={() => { void decideConsent('allow-once'); }}>{t('chat.app.consentAllowOnce')}</Button>
          <Button size="small" disabled={consentSaving} onClick={() => { void decideConsent('allow-always'); }}>{t('chat.app.consentAllowAlways')}</Button>
          <Button size="small" disabled={consentSaving} color="inherit" onClick={() => { void decideConsent('deny-always'); }}>{t('chat.app.consentNeverAllow')}</Button>
        </Box>
      )}
      {expanded && consentStatus === 'denied' && (
        <Box sx={{ p: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t('chat.app.consentBlocked')}</Typography>
          <Button size="small" disabled={consentSaving} onClick={() => { void decideConsent('allow-always'); }}>{t('chat.app.consentAllowAlways')}</Button>
          <Button size="small" disabled={consentSaving} color="inherit" onClick={() => { void resetConsent(); }}>{t('chat.app.consentAskAgain')}</Button>
        </Box>
      )}
      {expanded && consentError && <Alert severity="error" sx={{ m: 1 }}>{consentError}</Alert>}
      <Collapse
        in={expanded && (consentStatus === 'internal' || consentStatus === 'granted')}
        onExited={() => { void teardown(); }}
        sx={isLarge ? {
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          '& .MuiCollapse-wrapper, & .MuiCollapse-wrapperInner': {
            height: '100%',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
          },
        } : undefined}
      >
        <Box sx={{ p: isPage ? 0 : 1, height: isLarge ? '100%' : 'auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {loading && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 2, justifyContent: 'center' }}>
              <CircularProgress size={16} thickness={6} />
              <Typography variant="body2" color="text.secondary">{t('chat.app.loading')}</Typography>
            </Box>
          )}
          {error && <AppFrameError message={error} sx={{ my: 1 }} />}
          <Box ref={containerRef} sx={{ width: '100%', flex: isLarge ? 1 : undefined, minHeight: 0, height: isLarge ? '100%' : 'auto', display: error ? 'none' : 'block' }} />
        </Box>
      </Collapse>
    </Box>
    <PointerDragShield cursor={activeCursor} />
    </>
  );
};

export default McpAppFrame;

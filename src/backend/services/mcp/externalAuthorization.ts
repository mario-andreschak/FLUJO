import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import {
  createStdioOAuthClient,
  validateElicitationUrl,
  type StdioOAuthClient,
  type StdioOAuthMcpClient,
  type StdioOAuthMrtrController,
  type ValidatedUrlElicitationRequest,
} from "mcp-stdio-oauth/client";
import type {
  MCPServiceResponse,
  MCPStdioOAuthAuthorization,
  MCPStdioOAuthStatus,
} from "@/shared/types/mcp";
import { createLogger } from "@/utils/logger";
import { tellChange } from "@/utils/workspaceChanges";
import { bindToCurrentWorkspace, getCurrentWorkspace } from "@/utils/workspace";
import { BundledFlujoWorkloadError } from "../security/bundledFlujoWorkload";
import { connectionCacheKey, isSameApp } from "./connectionNames";

const log = createLogger("backend/services/mcp/externalAuthorization");

type CachedStatus = {
  value?: MCPStdioOAuthStatus;
  /** Why the app did not answer. */
  problem?: Error;
  timestamp: number;
};

export interface ExternalAuthorizationPrompt {
  sessionId: string;
  authorizationId: string;
  url: string;
  origin: string;
  hasPunycode: boolean;
  message?: string;
  alreadyReady?: boolean;
}

type PendingSession = {
  workspace: string;
  sessionId: string;
  serverName: string;
  authorizationId: string;
  createdAt: number;
  prompt?: ExternalAuthorizationPrompt;
  resolvePrompt: (prompt: ExternalAuthorizationPrompt) => void;
  rejectPrompt: (error: Error) => void;
  promptPromise: Promise<ExternalAuthorizationPrompt>;
  resolveElicitation?: (result: ElicitResult) => void;
  elicitationResponded?: boolean;
  abortController: AbortController;
  closed: PromiseWithResolvers<void>;
  timer?: ReturnType<typeof setTimeout>;
};

declare global {
  var __mcp_external_authorization_status:
    Map<string, CachedStatus> | undefined;
  var __mcp_external_authorization_sessions:
    Map<string, PendingSession> | undefined;
  var __mcp_stdio_oauth_clients: WeakMap<object, StdioOAuthClient> | undefined;
}

const statusCache =
  global.__mcp_external_authorization_status ??
  (global.__mcp_external_authorization_status = new Map());
const pendingSessions =
  global.__mcp_external_authorization_sessions ??
  (global.__mcp_external_authorization_sessions = new Map());
const stdioOAuthClients =
  global.__mcp_stdio_oauth_clients ??
  (global.__mcp_stdio_oauth_clients = new WeakMap());

const STATUS_CACHE_MS = 2_000;
const STATUS_TIMEOUT_MS = 8_000;
const PREPARE_TIMEOUT_MS = 30_000;
const CLOSES_BY_ITSELF_MS = 2_000;
const SESSION_TIMEOUT_MS = 5 * 60_000;

function statusKey(serverName: string): string {
  return connectionCacheKey(serverName);
}

function sessionKey(workspace: string, sessionId: string): string {
  return `${workspace}\0${sessionId}`;
}

function currentSessionKey(sessionId: string): string {
  return sessionKey(getCurrentWorkspace(), sessionId);
}

/**
 * Bind the package helper to a client before connect. Calling this function is
 * also FLUJO's record that it advertised the extension. Only local stdio
 * clients are bound; a remote server cannot opt FLUJO into the contract by
 * advertising the server capability unilaterally.
 */
export function registerExternalAuthorizationClient(
  client: Client,
  serverName: string,
  mrtrController?: StdioOAuthMrtrController,
): void {
  if (stdioOAuthClients.has(client)) return;

  const oauth = createStdioOAuthClient({
    mcpClient: client as StdioOAuthMcpClient,
    installElicitationHandler: false,
    ...(mrtrController ? { mrtrController } : {}),
    onUrlElicitation: bindToCurrentWorkspace(async (request: ValidatedUrlElicitationRequest) => {
      const result = await captureExternalAuthorizationElicitation(serverName, {
        mode: request.mode,
        url: request.target.href,
        message: request.message,
      });
      return result ?? { action: "cancel" };
    }),
  });

  stdioOAuthClients.set(client, oauth);
}

function externalAuthorizationClient(client: Client): StdioOAuthClient {
  const oauth = stdioOAuthClients.get(client);
  if (!oauth) {
    throw new Error("This MCP client did not negotiate mcp-stdio-oauth.");
  }
  return oauth;
}

export function serverSupportsExternalAuthorization(
  client: Client | undefined,
): boolean {
  if (!client) return false;
  return Boolean(stdioOAuthClients.get(client)?.isSupported());
}

function blockingAuthorization(
  authorizations: MCPStdioOAuthAuthorization[],
): MCPStdioOAuthAuthorization | undefined {
  return authorizations.find(
    (authorization) =>
      authorization.blocksUnattendedUse && authorization.state !== "ready",
  );
}

export async function getExternalAuthorizationStatus(
  client: Client | undefined,
  serverName: string,
  options: { force?: boolean } = {},
): Promise<MCPStdioOAuthStatus> {
  if (!serverSupportsExternalAuthorization(client)) {
    return { supported: false, authorizations: [] };
  }

  const key = statusKey(serverName);
  const cached = statusCache.get(key);
  if (
    !options.force &&
    cached?.value &&
    Date.now() - cached.timestamp < STATUS_CACHE_MS
  ) {
    return cached.value;
  }

  const result = await externalAuthorizationClient(client!).getStatus({
    timeout: STATUS_TIMEOUT_MS,
  }).catch((problem: Error) => {
    remember(key, { problem });
    throw problem;
  });
  const authorizations = result.authorizations.map((authorization) => ({
    id: authorization.id,
    ...(authorization.provider ? { provider: authorization.provider } : {}),
    label: authorization.label,
    state: authorization.state,
    blocksUnattendedUse: authorization.blocksUnattendedUse,
    ...(authorization.message ? { message: authorization.message } : {}),
  }));
  const value: MCPStdioOAuthStatus = {
    supported: true,
    authorizations,
    blockingAuthorization: blockingAuthorization(authorizations),
  };
  remember(key, { value });
  return value;
}

function remember(key: string, answer: Omit<CachedStatus, "timestamp">): void {
  const before = statusCache.get(key);
  statusCache.set(key, { ...answer, timestamp: Date.now() });
  const said = (status?: Omit<CachedStatus, "timestamp">) =>
    JSON.stringify([status?.value, status?.problem?.message]);
  if (said(before) !== said(answer)) tellChange("servers");
}

const asking = new Set<string>();

/**
 * What the app said last, for a page that never waits for an app. It is asked
 * again meanwhile, and the pages hear when its answer is different.
 */
export async function knownExternalAuthorizationStatus(
  client: Client | undefined,
  serverName: string,
): Promise<MCPStdioOAuthStatus | undefined> {
  const key = statusKey(serverName);
  if (!asking.has(key)) {
    asking.add(key);
    void getExternalAuthorizationStatus(client, serverName)
      .catch((error) => log.debug(`${serverName} did not say whether it is signed in`, error))
      .finally(() => asking.delete(key));
  }
  const known = statusCache.get(key);
  if (known?.problem) throw known.problem;
  return known?.value;
}

export function invalidateExternalAuthorizationStatus(
  serverName: string,
): void {
  statusCache.delete(statusKey(serverName));
  tellChange("servers");
}

function publishPrompt(
  session: PendingSession,
  rawUrl: string,
  message?: string,
): ExternalAuthorizationPrompt {
  if (session.prompt) return session.prompt;
  const target = validateElicitationUrl(rawUrl);
  const prompt: ExternalAuthorizationPrompt = {
    sessionId: session.sessionId,
    authorizationId: session.authorizationId,
    url: target.href,
    origin: target.origin,
    hasPunycode: target.hasPunycode,
    ...(message ? { message } : {}),
  };
  session.prompt = prompt;
  session.resolvePrompt(prompt);
  return prompt;
}

function findPendingSession(serverName: string): PendingSession | undefined {
  const workspace = getCurrentWorkspace();
  return Array.from(pendingSessions.values())
    .filter((session) => session.workspace === workspace && isSameApp(session.serverName, serverName))
    .sort((a, b) => b.createdAt - a.createdAt)[0];
}

function removeSession(session: PendingSession): void {
  if (session.timer) clearTimeout(session.timer);
  pendingSessions.delete(sessionKey(session.workspace, session.sessionId));
  session.closed.resolve();
}

async function closesWithin(session: PendingSession, ms: number): Promise<boolean> {
  const tooLate = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => tooLate.resolve(false), ms);
  try {
    return await Promise.race([session.closed.promise.then(() => true), tooLate.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ends an earlier sign-in of this app, so that the next one starts at the first
 * click. The app gets a moment to end it by itself before it is broken off.
 */
async function endEarlierSession(session: PendingSession): Promise<void> {
  if (!session.elicitationResponded) cancelExternalAuthorization(session.serverName, session.sessionId);
  if (await closesWithin(session, CLOSES_BY_ITSELF_MS)) return;
  cancelExternalAuthorization(session.serverName, session.sessionId);
  if (await closesWithin(session, PREPARE_TIMEOUT_MS)) return;
  throw new Error(
    "The previous authorization request is still closing. Try again in a moment.",
  );
}

export function cancelExternalAuthorization(
  serverName: string,
  sessionId?: string,
): boolean {
  const session = sessionId
    ? pendingSessions.get(currentSessionKey(sessionId))
    : findPendingSession(serverName);
  if (!session || !isSameApp(session.serverName, serverName)) return false;
  if (session.resolveElicitation) {
    const resolve = session.resolveElicitation;
    session.resolveElicitation = undefined;
    session.elicitationResponded = true;
    resolve({ action: "cancel" });
  } else if (session.elicitationResponded) {
    // The consent response was already returned, but the enclosing start
    // request has not settled. Abort it and keep the correlation record until
    // its promise finalizer runs; otherwise a late input request from this
    // start could be mistaken for a new session.
    session.abortController.abort();
  } else {
    // If start has not produced an input request yet, cancel the MCP request so
    // a late URL cannot survive this UI session and attach to a later one.
    // Keep the tombstone until the start promise settles: correlation is by
    // server/client helper, so removing it early could let that late URL attach
    // to a replacement session.
    session.abortController.abort();
  }
  session.rejectPrompt(new Error("Authorization was cancelled."));
  return true;
}

export function declineExternalAuthorization(
  serverName: string,
  sessionId: string,
): boolean {
  const session = pendingSessions.get(currentSessionKey(sessionId));
  if (
    !session ||
    !isSameApp(session.serverName, serverName) ||
    !session.prompt ||
    !session.resolveElicitation
  ) {
    return false;
  }

  const resolve = session.resolveElicitation;
  session.resolveElicitation = undefined;
  session.elicitationResponded = true;
  resolve({ action: "decline" });
  invalidateExternalAuthorizationStatus(serverName);
  return true;
}

/**
 * Captures URL-mode elicitation while a user-started account sign-in is
 * pending. Any other link request is left (`undefined`) to the ordinary
 * elicitation flow, which shows it only in the run that called the tool and
 * never opens it by itself.
 */
export async function captureExternalAuthorizationElicitation(
  serverName: string,
  params: {
    mode?: string;
    url?: string;
    message?: string;
  },
): Promise<ElicitResult | undefined> {
  if (params.mode !== "url") return undefined;
  const session = findPendingSession(serverName);
  if (!session) return undefined;

  if (typeof params.url !== "string" || params.url.length === 0) {
    session.rejectPrompt(
      new Error("The MCP server supplied a malformed authorization URL."),
    );
    session.abortController.abort();
    return { action: "cancel" };
  }

  if (session.abortController.signal.aborted) {
    log.warn(`Rejected URL elicitation from cancelled start on ${serverName}`);
    return { action: "cancel" };
  }

  // One URL consent decision is allowed per explicit start. A repeated or
  // concurrent URL request must not overwrite the resolver for the first one
  // or create a prompt after the user already responded.
  if (session.resolveElicitation || session.elicitationResponded) {
    log.warn(`Rejected duplicate URL elicitation from ${serverName}`);
    return { action: "cancel" };
  }

  try {
    publishPrompt(session, params.url, params.message);
  } catch (error) {
    session.rejectPrompt(
      error instanceof Error ? error : new Error(String(error)),
    );
    session.abortController.abort();
    return { action: "cancel" };
  }

  return new Promise<ElicitResult>((resolve) => {
    session.resolveElicitation = resolve;
  });
}

/**
 * Begins the fixed extension start request and returns as soon as its URL has
 * been captured. The MCP request itself may remain suspended in URL-mode
 * elicitation until confirmExternalAuthorization() records the second click.
 */
export async function prepareExternalAuthorization(
  client: Client,
  serverName: string,
  authorizationId: string,
  options: { signal?: AbortSignal } = {},
): Promise<ExternalAuthorizationPrompt> {
  options.signal?.throwIfAborted();
  if (!serverSupportsExternalAuthorization(client)) {
    throw new Error(
      "This MCP server did not negotiate external authorization support.",
    );
  }

  // Refresh immediately before start so the opaque ID is guaranteed to come
  // from this helper's latest successful status result, even if a caller did
  // not arrive through the HTTP route's earlier UI-oriented status check.
  const latestStatus = await getExternalAuthorizationStatus(
    client,
    serverName,
    {
      force: true,
    },
  );
  const latestAuthorization = latestStatus.authorizations.find(
    (authorization) => authorization.id === authorizationId,
  );
  if (!latestAuthorization) {
    throw new Error(
      "The OAuth authorization is no longer available. Refresh and try again.",
    );
  }
  if (latestAuthorization.state === "ready") {
    return {
      sessionId: crypto.randomUUID(),
      authorizationId,
      url: "",
      origin: "",
      hasPunycode: false,
      alreadyReady: true,
    };
  }

  for (let earlier = findPendingSession(serverName); earlier; earlier = findPendingSession(serverName)) {
    await endEarlierSession(earlier);
  }

  options.signal?.throwIfAborted();

  let resolvePrompt!: (prompt: ExternalAuthorizationPrompt) => void;
  let rejectPrompt!: (error: Error) => void;
  const promptPromise = new Promise<ExternalAuthorizationPrompt>(
    (resolve, reject) => {
      resolvePrompt = resolve;
      rejectPrompt = reject;
    },
  );
  const session: PendingSession = {
    workspace: getCurrentWorkspace(),
    sessionId: crypto.randomUUID(),
    serverName,
    authorizationId,
    createdAt: Date.now(),
    resolvePrompt,
    rejectPrompt,
    promptPromise,
    abortController: new AbortController(),
    closed: Promise.withResolvers<void>(),
  };
  session.timer = setTimeout(bindToCurrentWorkspace(() => {
    const resolve = session.resolveElicitation;
    session.resolveElicitation = undefined;
    session.elicitationResponded = true;
    resolve?.({ action: "cancel" });
    session.abortController.abort();
    session.rejectPrompt(new Error("Authorization request timed out."));
  }), SESSION_TIMEOUT_MS);
  pendingSessions.set(sessionKey(session.workspace, session.sessionId), session);

  const cancelFromCaller = bindToCurrentWorkspace((): void => {
    cancelExternalAuthorization(serverName, session.sessionId);
  });
  options.signal?.addEventListener("abort", cancelFromCaller, { once: true });

  const handleStarted = bindToCurrentWorkspace(async (result: { state: string }) => {
      invalidateExternalAuthorizationStatus(serverName);
      if (result.state === "ready") {
        session.resolvePrompt({
          sessionId: session.sessionId,
          authorizationId,
          url: "",
          origin: "",
          hasPunycode: false,
          alreadyReady: true,
        });
        removeSession(session);
        return;
      }

      const status = await getExternalAuthorizationStatus(client, serverName, {
        force: true,
      });
      const requestedAuthorization = status.authorizations.find(
        (authorization) => authorization.id === authorizationId,
      );
      if (requestedAuthorization?.state === "ready") {
        session.resolvePrompt({
          sessionId: session.sessionId,
          authorizationId,
          url: "",
          origin: "",
          hasPunycode: false,
          alreadyReady: true,
        });
        removeSession(session);
        return;
      }

      session.rejectPrompt(
        new Error(
          "The MCP server completed OAuth start without URL elicitation or ready status.",
        ),
      );
      removeSession(session);
    });
  const handleStartError = bindToCurrentWorkspace((error: unknown) => {
    session.rejectPrompt(
      error instanceof Error ? error : new Error(String(error)),
    );
  });
  const handleStartFinally = bindToCurrentWorkspace(() => removeSession(session));

  void externalAuthorizationClient(client)
    .start(authorizationId, {
      timeout: SESSION_TIMEOUT_MS,
      signal: session.abortController.signal,
    })
    .then(handleStarted)
    .catch(handleStartError)
    .finally(handleStartFinally);

  let prepareTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promptPromise,
      new Promise<never>((_resolve, reject) => {
        prepareTimer = setTimeout(
          () =>
            reject(
              new Error(
                "The MCP server did not present an authorization URL in time.",
              ),
            ),
          PREPARE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    // Do not leave a late server response able to create a browser prompt after
    // the initiating HTTP request has already timed out and the UI moved on.
    cancelExternalAuthorization(serverName, session.sessionId);
    throw error;
  } finally {
    if (prepareTimer) clearTimeout(prepareTimer);
    options.signal?.removeEventListener("abort", cancelFromCaller);
  }
}

export function confirmExternalAuthorization(
  serverName: string,
  sessionId: string,
): ExternalAuthorizationPrompt {
  const session = pendingSessions.get(currentSessionKey(sessionId));
  if (!session || !isSameApp(session.serverName, serverName) || !session.prompt) {
    throw new Error(
      "The authorization request is no longer active. Start it again.",
    );
  }
  if (!session.resolveElicitation || session.elicitationResponded) {
    throw new Error(
      "The authorization request is no longer awaiting consent. Start it again.",
    );
  }
  const resolve = session.resolveElicitation;
  session.resolveElicitation = undefined;
  session.elicitationResponded = true;
  resolve({ action: "accept" });
  invalidateExternalAuthorizationStatus(serverName);
  const prompt = session.prompt;
  // Keep the session record until the underlying start request settles. This
  // prevents a delayed response from the old request from being correlated
  // with a newly-created session for the same server. The URL is returned only
  // for this consent response and is never cached as readiness.
  return prompt;
}

export async function checkExternalAuthorizationForToolCall(
  client: Client | undefined,
  serverName: string,
  toolName: string,
): Promise<MCPServiceResponse | null> {
  if (!client || !serverSupportsExternalAuthorization(client)) return null;
  try {
    const authorization = await getExternalAuthorizationStatus(client, serverName, { force: true });
    if (!authorization.blockingAuthorization) return null;
    const requiredAuthorization = authorization.blockingAuthorization;
    const error =
      requiredAuthorization.message ||
      `${requiredAuthorization.label} authorization is required. Open the MCP page to authenticate before running this flow.`;
    log.warn(`callTool: blocked ${serverName}/${toolName}: ${error}`);
    return {
      success: false,
      error,
      errorType: "stdio-oauth-required",
      statusCode: 428,
      requiresAuthentication: true,
    };
  } catch (authorizationError) {
    if (authorizationError instanceof BundledFlujoWorkloadError) throw authorizationError;
    const detail = authorizationError instanceof Error ? authorizationError.message : String(authorizationError);
    log.warn(`callTool: mcp-stdio-oauth readiness check failed for ${serverName}: ${detail}`);
    return {
      success: false,
      error: `Could not verify account readiness for '${serverName}': ${detail}`,
      errorType: "stdio-oauth-status",
      statusCode: 503,
    };
  }
}

export function clearExternalAuthorizationState(serverName: string): void {
  invalidateExternalAuthorizationStatus(serverName);
  const workspace = getCurrentWorkspace();
  for (const session of Array.from(pendingSessions.values())) {
    if (session.workspace !== workspace || !isSameApp(session.serverName, serverName)) continue;
    session.resolveElicitation?.({ action: "cancel" });
    session.abortController.abort();
    session.rejectPrompt(
      new Error(
        "Authorization was cancelled because the MCP connection closed.",
      ),
    );
    removeSession(session);
  }
}

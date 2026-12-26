import { randomBytes } from 'node:crypto';
import type { AccountPrincipal, BackgroundActor } from '@/shared/types/accounts';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { isBuiltInFlujoServer } from '@/backend/services/fleet/fleetCaller';
import { getCurrentWorkspace } from '@/utils/workspace';
import { currentActor } from './context';
import type { RoutePattern } from './routeCapabilities';

/**
 * The sign FLUJO's own tool server (the app `flujo`) shows when it calls FLUJO back. Every request FLUJO sends to that
 * program carries a new one, and it is worth something only until the program has answered that request: it stands for
 * the person or the automation the request works for, in one workspace, with the rights they have at that moment.
 * It lives in memory only.
 */
interface SignedRequest {
  readonly actor: AccountPrincipal | BackgroundActor;
  readonly workspace: string;
}

const host = globalThis as typeof globalThis & { __flujoRunSigns?: Map<string, SignedRequest> };
const signs = (): Map<string, SignedRequest> => (host.__flujoRunSigns ??= new Map());

export const RUN_SIGN_HEADER = 'x-flujo-run-sign';

/** The only routes a sign opens: those the tools of the app `flujo` call. */
const OPENED = ['/api/mcp/flujo/', '/api/fleet/', '/api/a2a/peers'] as const;

export const runSignOpens = (pattern: RoutePattern | undefined): boolean =>
  pattern !== undefined && OPENED.some(prefix => pattern.startsWith(prefix));

export const signedRequest = (sign: string): SignedRequest | undefined => signs().get(sign);

interface Message {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

interface SignedTransport {
  send(message: never, options?: never): Promise<void>;
  onmessage?: ((message: never, extra?: never) => void) | undefined;
  start(): Promise<void>;
  onclose?: (() => void) | undefined;
  close(): Promise<void>;
}

/** Puts a sign on every request to the app `flujo` and takes it back with the answer. Attach before the client connects. */
export function attachRunSigns(transport: SignedTransport, config: MCPServerConfig): void {
  if (!isBuiltInFlujoServer(config)) return;
  const send = transport.send.bind(transport) as (message: Message, options?: unknown) => Promise<void>;
  const start = transport.start.bind(transport);
  const close = transport.close.bind(transport);
  const open = new Map<string | number, string>();
  const end = (id: unknown) => {
    const sign = open.get(id as string | number);
    if (sign === undefined) return;
    open.delete(id as string | number);
    signs().delete(sign);
  };
  const endAll = () => { for (const id of [...open.keys()]) end(id); };
  const signed = async (message: Message, options?: unknown) => {
    if (message.method === 'notifications/cancelled') end(message.params?.requestId);
    if (message.id === undefined || message.method === undefined) return send(message, options);
    const sign = randomBytes(32).toString('base64url');
    open.set(message.id, sign);
    signs().set(sign, { actor: currentActor() ?? { kind: 'background' }, workspace: getCurrentWorkspace() });
    const meta = message.params?._meta as { flujo?: Record<string, unknown> } | undefined;
    try {
      await send({ ...message, params: { ...message.params, _meta: { ...meta, flujo: { ...meta?.flujo, runSign: sign } } } }, options);
    } catch (error) {
      end(message.id);
      throw error;
    }
  };
  transport.send = signed as SignedTransport['send'];
  const received = transport.onmessage as ((message: Message, extra?: unknown) => void) | undefined;
  transport.onmessage = ((message: Message, extra?: unknown) => {
    if (message.method === undefined) end(message.id);
    received?.(message, extra);
  }) as SignedTransport['onmessage'];
  transport.start = async () => {
    const closed = transport.onclose;
    transport.onclose = () => { endAll(); closed?.(); };
    await start();
  };
  transport.close = async () => {
    endAll();
    await close();
  };
}

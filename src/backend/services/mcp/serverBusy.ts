/**
 * A server that runs work of its own between calls says so (#1776).
 *
 * The built-in Bash server keeps background commands and terminals running
 * after the call that started them; closing the server for being idle would
 * kill them. It sends `notifications/io.flujo/busy` with `{ busy: true }` when
 * such work starts and `{ busy: false }` once none is left. A busy server is
 * pinned, so the idle sweep and capacity eviction leave it running. The pin
 * goes with the connection: a new process starts with no work of its own.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';
import { createLogger } from '@/utils/logger';
import { peekRuntime } from './lifecycleCoordinator';
import { pinServer, unpinServer } from './mcpLeasePool';

const log = createLogger('backend/services/mcp/serverBusy');

export const SERVER_BUSY_METHOD = 'notifications/io.flujo/busy';
const BUSY_PIN = 'server-busy';

const ServerBusyNotificationSchema = z.object({
  method: z.literal(SERVER_BUSY_METHOD),
  params: z.unknown().optional(),
}).passthrough();

/** Pin or unpin the server, unless the notice comes from a replaced connection. */
export function receiveServerBusy(serverName: string, params: unknown, isCurrent: () => boolean): void {
  if (!isCurrent()) return;
  if ((params as { busy?: unknown } | undefined)?.busy === true) pinServer(serverName, BUSY_PIN);
  else unpinServer(serverName, BUSY_PIN);
}

/** A call runs, or work of the server's own. Who only listens or shows its views goes on with the next connection. */
export function isAtWork(serverName: string): boolean {
  const runtime = peekRuntime(serverName);
  return runtime !== undefined && (runtime.leases > 0 || runtime.pins.has(BUSY_PIN));
}

/** The server's connection is gone, and with it any work of its own. */
export function forgetServerBusy(serverName: string): void {
  unpinServer(serverName, BUSY_PIN);
}

/** Listen on a classic client, before it connects. */
export function registerServerBusyHandler(client: Client, serverName: string, handler: (params: unknown) => void): void {
  try {
    client.setNotificationHandler(ServerBusyNotificationSchema, (notification) => handler(notification.params));
  } catch (error) {
    log.warn(`Could not listen for busy notices from ${serverName}`, error);
  }
}

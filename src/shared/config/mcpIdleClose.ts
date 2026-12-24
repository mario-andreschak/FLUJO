/**
 * When an unused tool server closes (Settings, "Apps that stay ready"). A closed
 * server starts again on its next use, so every choice recovers by itself.
 */
export const DEFAULT_IDLE_CLOSE_MINUTES = 10;

/** The choices the Settings page offers; 0 keeps servers running. */
export const IDLE_CLOSE_CHOICES = [5, 10, 30, 60, 0] as const;

/**
 * A tool server a page may offer: running, or switched on and waiting for its
 * next use ("disconnected" while enabled), which starts it.
 */
export function serverIsUsable(server: { status?: string; disabled?: boolean }): boolean {
  return server.status === 'connected' || (server.status === 'disconnected' && server.disabled !== true);
}

/** The idle time in milliseconds, or undefined when servers stay running. */
export function idleCloseMs(minutes: unknown): number | undefined {
  if (minutes === 0) return undefined;
  const chosen = typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0
    ? minutes
    : DEFAULT_IDLE_CLOSE_MINUTES;
  return chosen * 60_000;
}

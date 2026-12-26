/**
 * FLUJO is closing and ends the apps and AI programs it started. What they answer now is no result of
 * their work, so the chats keep what they had. They go on from there after the next start, as after a crash.
 */
export function isClosing(): boolean {
  return globalThis.__flujo_shutdown_promise !== undefined;
}

export function afterClosing(): Promise<never> {
  return new Promise(() => undefined);
}

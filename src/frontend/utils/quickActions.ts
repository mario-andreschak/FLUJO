/** A concrete app View that the persistent app-shell host can start directly. */
export interface GlobalMcpAppLaunchRequest {
  serverName: string;
  /** What the person knows it by. */
  name?: string;
  /** The `ui://…` view to show. */
  uri: string;
  /** The tool that belongs to the view. */
  toolName?: string;
}

// The app-shell host is loaded asynchronously. A click made before its effect
// subscribes waits here and is replayed instead of disappearing.
const pendingGlobalLaunches: GlobalMcpAppLaunchRequest[] = [];
const globalLaunchHandlers = new Set<(request: GlobalMcpAppLaunchRequest) => void>();

/** Start/focus an MCP App in the persistent app-shell surface. */
export function emitLaunchGlobalMcpApp(request: GlobalMcpAppLaunchRequest): void {
  if (globalLaunchHandlers.size === 0) {
    pendingGlobalLaunches.push(request);
    return;
  }
  for (const handler of globalLaunchHandlers) handler(request);
}

/** Subscribe from the single app-shell owner of globally running MCP Apps. */
export function subscribeLaunchGlobalMcpApp(
  handler: (request: GlobalMcpAppLaunchRequest) => void,
): () => void {
  globalLaunchHandlers.add(handler);
  if (pendingGlobalLaunches.length > 0) {
    const pending = pendingGlobalLaunches.splice(0, pendingGlobalLaunches.length);
    for (const request of pending) handler(request);
  }
  return () => globalLaunchHandlers.delete(handler);
}

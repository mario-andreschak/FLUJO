const USUAL_PORT = 4201;
const PORTS_TO_TRY = 9;

/** Next loads parts of the server more than once in one process. All of them find the one listener for app views here. */
export const SANDBOX_RUNTIME_STATE_KEY = Symbol.for('flujo.mcpApps.sandboxRuntimeState.v2');

interface Views {
  entries: Map<string, { port: number; status: string }>;
  sharedListenerStart?: Promise<boolean>;
}

const views = () => (globalThis as { [key: symbol]: unknown })[SANDBOX_RUNTIME_STATE_KEY] as Views | undefined;

/** The ports app views ask for, the wanted one first. */
export function sandboxPorts(): number[] {
  const chosen = Number.parseInt(process.env.FLUJO_MCP_APP_SANDBOX_PORT ?? '', 10);
  const first = chosen > 0 && chosen < 65_536 ? chosen : USUAL_PORT;
  return Array.from({ length: PORTS_TO_TRY }, (_, next) => first + next).filter(port => port < 65_536);
}

/** The port app views are served on. Until they are, the one they ask for first. */
export function getSandboxPort(): number {
  const listener = views()?.entries.get('');
  return listener?.status === 'listening' ? listener.port : sandboxPorts()[0];
}

/** The same, for whoever passes the port on and cannot correct it later. */
export async function settledSandboxPort(): Promise<number> {
  await views()?.sharedListenerStart;
  return getSandboxPort();
}

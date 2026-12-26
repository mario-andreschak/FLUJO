/**
 * Who calls FLUJO in Docker. Outside of a container FLUJO listens on 127.0.0.1, so everybody who calls is at this computer.
 * In a container it has to listen to all, and a caller can write anything into a header. There
 * src/backend/services/security/containerCallers.ts notes the end of every connection itself, and finds out what a call looks
 * like that a person at this computer makes through the port Docker passes on.
 */
interface ContainerCallers {
  /** Written beside the caller's address, so that a request which came before the noting began is told apart. */
  mark: string;
  thisComputer?: {
    /** The addresses Docker's own end of the network calls from. */
    addresses: ReadonlySet<string>;
    /** The port of this computer that Docker passes on. */
    port: string;
  };
}

export const CALLER_MARK_HEADER = 'x-flujo-caller-noted';

const host = globalThis as typeof globalThis & { __flujoContainerCallers?: ContainerCallers };

export const containerCallers = (): ContainerCallers | undefined => host.__flujoContainerCallers;
export const noteContainerCallers = (callers: ContainerCallers | undefined): void => { host.__flujoContainerCallers = callers; };

/** False where the address in `x-forwarded-for` may be one the caller wrote. */
export function isCallerNoted(request: Request): boolean {
  const callers = containerCallers();
  return !callers || request.headers.get(CALLER_MARK_HEADER) === callers.mark;
}

/** Whether Docker passes on a call that FLUJO's own page, or a program, made to localhost on this computer. */
export function isPassedOnFromThisComputer(request: Request, address: string): boolean {
  const own = containerCallers()?.thisComputer;
  if (!own?.addresses.has(address.trim().replace(/^::ffff:/i, ''))) return false;
  const name = request.headers.get('host')?.trim().toLowerCase() ?? '';
  if (name !== `localhost:${own.port}` && name !== `127.0.0.1:${own.port}`) return false;
  const origin = request.headers.get('origin');
  if (origin !== null && origin.toLowerCase() !== `http://${name}`) return false;
  const site = request.headers.get('sec-fetch-site');
  return site === null || site === 'same-origin' || site === 'none';
}

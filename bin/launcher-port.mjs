import { connect, createServer } from 'node:net';
import process from 'node:process';
import { isPortNumber } from './port-number.mjs';

/** One canonical port for Next, instance discovery and browser opening in every exposure mode. */
export function launcherPort(value) {
  if (typeof value !== 'string' || !isPortNumber(value)) throw new Error('Invalid FLUJO port.');
  return String(Number(value));
}

const LOOPBACK = ['127.0.0.1', '::1'];

function answers(host, port) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (value) => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1_000, () => finish(true));
  });
}

/** Mac and Linux keep some ports for the administrator. Windows says the same of a port another program holds. */
function whyNotListen(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', ({ code }) => resolve(code === 'EACCES' && process.platform !== 'win32' ? 'notAllowed' : 'taken'));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(undefined)));
  });
}

/**
 * Why FLUJO cannot be reached on this port, or nothing. Windows lets a program listen on 127.0.0.1 while another one holds the
 * same port on every address or on ::1, and "localhost" would then reach either of them. So a port counts as free only when
 * nothing answers on it.
 * @param {string} port @returns {Promise<'invalid' | 'taken' | 'notAllowed' | undefined>}
 */
export async function portProblem(port) {
  try { launcherPort(port); } catch { return 'invalid'; }
  const taken = await Promise.all(LOOPBACK.map((host) => answers(host, port)));
  return taken.includes(true) ? 'taken' : whyNotListen(port);
}

/** Whether no other program holds it. */
export const isPortFree = async (port) => await portProblem(String(port)) !== 'taken';

/** Below it Mac and Linux let only the administrator open a port. */
const FIRST_FOR_EVERYONE = 1024;

/** The wanted port, or the next one FLUJO can open. After the last one it goes on with the first. */
export async function nextFreePort(wanted, { isFree = async (port) => !await portProblem(String(port)) } = {}) {
  const first = Number(launcherPort(wanted));
  for (let port = first; port <= 65535; port += 1) if (await isFree(port)) return String(port);
  for (let port = FIRST_FOR_EVERYONE; port < first; port += 1) if (await isFree(port)) return String(port);
  throw new Error('No free port was found.');
}

import { connect, createServer } from 'node:net';
import process from 'node:process';

/** One canonical port for Next, instance discovery and browser opening in every exposure mode. */
export function launcherPort(value) {
  if (typeof value !== 'string' || value.length === 0 || /[^0-9]/.test(value)) {
    throw new Error('Invalid FLUJO port.');
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid FLUJO port.');
  }
  return String(port);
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

function canListen(port) {
  return new Promise((resolve) => {
    const server = createServer();
    // Mac and Linux keep some ports for the administrator. Windows says the same of a port another program holds.
    server.once('error', ({ code }) => resolve(code === 'EACCES' && process.platform !== 'win32'));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * Windows lets a program listen on 127.0.0.1 while another one holds the same port on every address or on ::1, and
 * "localhost" would then reach either of them. So a port counts as free only when nothing answers on it.
 */
export async function isPortFree(port) {
  const taken = await Promise.all(LOOPBACK.map((host) => answers(host, port)));
  return !taken.includes(true) && canListen(port);
}

/** The wanted port, or the next free one after it when another program holds it. */
export async function nextFreePort(wanted, { isFree = isPortFree, attempts = 100 } = {}) {
  const first = Number(launcherPort(wanted));
  for (let port = first; port < first + attempts && port <= 65535; port += 1) {
    if (await isFree(port)) return String(port);
  }
  throw new Error(`No free port was found from ${first} on.`);
}

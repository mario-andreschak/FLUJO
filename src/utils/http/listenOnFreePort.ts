import type { Server } from 'node:http';
import net from 'node:net';
import { fileErrorCode } from '@/utils/transientFileRetry';

const ANSWERS_WITHIN_MS = 1_000;
const LOOPBACK = ['127.0.0.1', '::1'];

/** Connecting asks no firewall question. */
function isAnswered(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(ANSWERS_WITHIN_MS, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function listen(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as net.AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ port, host, exclusive: true });
  });
}

/**
 * Listen on the first of these ports that no other program has, else on any free one. Some systems let two programs
 * listen on one port at different addresses, and "localhost" then reaches either of them: a port that is answered on
 * this computer counts as taken.
 */
export async function listenOnFreePort(server: Server, host: string, ports: readonly number[]): Promise<number> {
  for (const port of ports) {
    const answered = await Promise.all(LOOPBACK.map(address => isAnswered(address, port)));
    if (answered.includes(true)) continue;
    try {
      return await listen(server, host, port);
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(fileErrorCode(error) ?? '')) throw error;
    }
  }
  return listen(server, host, 0);
}

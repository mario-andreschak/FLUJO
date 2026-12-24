import { mcpProtocolError, isMcpRequestTimeout } from './protocolErrors';

const SILENCE_BEFORE_CHECK_MS = 60_000;
const ANSWER_WAIT_MS = 30_000;
/** A server that runs one thing at a time cannot answer while its tool works, so only a long silence counts. */
export const NO_SIGN_OF_LIFE_MINUTES = 60;
const LOST_CHECKS = 3;
const CONNECTION_CLOSED_CODE = -32000;
const LOST_CONNECTION = /ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|fetch failed|not connected|connection closed|send failed|NOT_CONNECTED|SEND_FAILED|CONNECTION_CLOSED|session not found|\b404\b/i;

export interface PingableServer {
  ping(options?: { timeout?: number }): Promise<unknown>;
}

type Sign = 'alive' | 'silent' | 'lost';

function connectionText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { code } = error as { code?: unknown };
  return `${code ?? ''} ${error.message} ${error.cause instanceof Error ? connectionText(error.cause) : ''}`;
}

/** Any answer is life, also a refusal of the question itself. */
async function askForLife(client: PingableServer): Promise<Sign> {
  try {
    await client.ping({ timeout: ANSWER_WAIT_MS });
    return 'alive';
  } catch (error) {
    if (isMcpRequestTimeout(error)) return 'silent';
    const answered = mcpProtocolError(error);
    if (answered && answered.code !== CONNECTION_CLOSED_CODE) return 'alive';
    return LOST_CONNECTION.test(connectionText(error)) ? 'lost' : 'alive';
  }
}

/**
 * Watches one running tool call. A call may take as long as it needs while its
 * server shows life: progress, or an answer to a ping. `onGone` runs once when
 * the connection is lost, or after a long silence with no answer to any ping.
 */
export function watchServerLife(client: PingableServer, onGone: () => void): { alive(): void; stop(): void } {
  let lastLifeAt = Date.now();
  let lostInARow = 0;
  let stopped = false;
  let timer: NodeJS.Timeout;
  const check = async () => {
    if (Date.now() - lastLifeAt >= SILENCE_BEFORE_CHECK_MS) {
      const sign = await askForLife(client);
      if (stopped) return;
      if (sign === 'alive') lastLifeAt = Date.now();
      lostInARow = sign === 'lost' ? lostInARow + 1 : 0;
      if (lostInARow >= LOST_CHECKS || Date.now() - lastLifeAt >= NO_SIGN_OF_LIFE_MINUTES * 60_000) {
        stopped = true;
        onGone();
        return;
      }
    }
    schedule();
  };
  const schedule = () => {
    timer = setTimeout(() => { void check(); }, SILENCE_BEFORE_CHECK_MS);
    timer.unref?.();
  };
  schedule();
  return {
    alive: () => { lastLifeAt = Date.now(); },
    stop: () => { stopped = true; clearTimeout(timer); },
  };
}

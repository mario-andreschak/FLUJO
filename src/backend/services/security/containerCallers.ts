import { Resolver } from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { createLogger } from '@/utils/logger';
import { containerGateway, isInOwnNetwork } from '@/utils/containerNetwork';
import { CALLER_MARK_HEADER, containerCallers, noteContainerCallers } from '@/utils/http/callers';
import { getExposureMode } from '@/utils/http/exposureMode';
import { getInstallMode } from '@/utils/paths';

const log = createLogger('backend/services/security/containerCallers');
const ANSWERS_WITHIN_MS = 1_000;
const LOOKS_AGAIN_MS = 100;

/**
 * Next writes who calls into `x-forwarded-for`, but keeps what the caller wrote there. In a container the end of the
 * connection itself is added behind it, as every proxy does.
 */
function noteEveryCaller(): string {
  const known = containerCallers();
  if (known) return known.mark;
  const mark = randomUUID();
  const { emit } = http.Server.prototype;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...rest: unknown[]) {
    if (event === 'request') {
      const { headers, socket } = rest[0] as http.IncomingMessage;
      headers['x-forwarded-for'] = [headers['x-forwarded-for'], socket.remoteAddress ?? 'unknown'].flat().filter(Boolean).join(', ');
      headers[CALLER_MARK_HEADER] = mark;
    }
    return Reflect.apply(emit, this, [event, ...rest]) as boolean;
  } as typeof emit;
  noteContainerCallers({ mark });
  return mark;
}

function answers(address: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host: address, port, timeout: ANSWERS_WITHIN_MS });
    const end = (does: boolean) => { socket.destroy(); resolve(does); };
    socket.once('connect', () => end(true)).once('error', () => end(false)).once('timeout', () => end(false));
  });
}

/** Docker Desktop passes calls on from an address of its own, which its name server tells every container. */
async function dockerDesktop(): Promise<string | undefined> {
  const [address] = await new Resolver({ timeout: ANSWERS_WITHIN_MS }).resolve4('gateway.docker.internal').catch(() => []);
  return address && !isInOwnNetwork(address) ? address : undefined;
}

/**
 * docker-compose.yml passes FLUJO's port on at 127.0.0.1 of this computer only, and says so in FLUJO_PORT_ON_THIS_COMPUTER.
 * Whoever calls it there is at this computer, as without Docker.
 */
export async function learnWhoCallsTheContainer(): Promise<void> {
  if (getInstallMode() !== 'container') return;
  const mark = noteEveryCaller();
  const said = process.env.FLUJO_PORT_ON_THIS_COMPUTER?.trim();
  if (!said || getExposureMode() !== 'localhost') return;
  const port = /^127\.0\.0\.1:(\d{1,5})$/.exec(said)?.[1];
  if (!port) {
    log.warn(`FLUJO_PORT_ON_THIS_COMPUTER is "${said}". It has to be what stands in front of FLUJO's own port in docker-compose.yml, such as 127.0.0.1:4200. Until then everybody is a stranger for FLUJO.`);
    return;
  }
  const gateway = await containerGateway();
  if (!gateway) return;
  // Docker may lead a call to its own end back here, where nobody answers before FLUJO does.
  const own = Number(new URL(localOrigin()).port);
  while (!await answers('127.0.0.1', own)) await setTimeout(LOOKS_AGAIN_MS);
  if (await answers(gateway, Number(port))) {
    log.warn(`Docker passes port ${port} on to more than this computer, although FLUJO_PORT_ON_THIS_COMPUTER says "${said}". Until the line of the port in docker-compose.yml starts with 127.0.0.1 again, everybody is a stranger for FLUJO.`);
    return;
  }
  noteContainerCallers({ mark, thisComputer: { port, addresses: new Set([gateway]) } });
  const desktop = await dockerDesktop();
  if (desktop) noteContainerCallers({ mark, thisComputer: { port, addresses: new Set([gateway, desktop]) } });
}

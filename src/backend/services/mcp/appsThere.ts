// Apps of other computers (docs/features/fleet.md, "Use here"). Their calls go through the relay of this FLUJO, whose
// answer says in `problem` why the other computer cannot be called.
import { setTimeout as sleep } from 'node:timers/promises';
import { FleetError, lockedThere } from '@/backend/services/fleet/errors';
import { localOrigin } from '@/backend/services/fleet/localOrigin';
import { urlOn } from '@/backend/services/fleet/targetUrl';
import { problemInBody } from '@/backend/services/fleet/wire';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import type { MCPServerConfig, MCPServiceResponse } from '@/shared/types/mcp';
import type { AppAway } from '@/shared/types/mcp/missingApp';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/mcp/appsThere');

const LOOK_WHETHER_IT_IS_THERE_MS = 5_000;

/** Ends a call once its computer does not answer. */
async function endWhenGone(machineId: string | null, call: AbortController, answered: AbortSignal): Promise<void> {
  const [{ getLink, linkName }, { machineAnswers }] = await Promise.all([import('@/backend/services/fleet/links'), import('@/backend/services/fleet/client')]);
  const link = machineId && await getLink(machineId);
  while (link && !call.signal.aborted) {
    await sleep(LOOK_WHETHER_IT_IS_THERE_MS, undefined, { signal: answered });
    if (!await machineAnswers(link)) call.abort(FleetError.of('PEER_UNREACHABLE', `${linkName(link)} cannot be reached right now.`));
  }
}

/** Everything but a tool at work answers at once. While it does not, the computer is looked for, so a line that broke unnoticed holds nothing up for long. */
async function askThere(input: Parameters<typeof fetch>[0], init: RequestInit): Promise<Response> {
  const call = new AbortController();
  const answered = new AbortController();
  endWhenGone(machineOfAppRelayUrl(String(input)), call, answered.signal).catch(() => undefined);
  try {
    return await fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, call.signal]) : call.signal });
  } finally {
    answered.abort();
  }
}

function atThisFlujo(input: Parameters<typeof fetch>[0]): Parameters<typeof fetch>[0] {
  const raw = typeof input === 'string' || input instanceof URL ? String(input) : null;
  if (!raw || !machineOfAppRelayUrl(raw)) return input;
  const parsed = new URL(raw, 'http://fleet.invalid');
  return urlOn(localOrigin(), `${parsed.pathname}${parsed.search}`).href;
}

/** The call fails with the reason why the other computer cannot be called, not with a number that could mean anything. */
export const fetchFromThere: typeof fetch = async (input, init) => {
  const target = atThisFlujo(input);
  const { method } = typeof init?.body === 'string' ? JSON.parse(init.body) as { method?: string } : {};
  const response = await (method && method !== 'tools/call' ? askThere(target, init!) : fetch(target, init));
  if (response.ok) return response;
  if (response.status === 423) throw lockedThere();
  const problem = problemInBody(await response.clone().json().catch(() => null));
  if (problem) throw new FleetError(problem);
  // Every FLUJO answers like this for an app it does not share: there is no such app, or it is switched off.
  if (response.status === 404) throw FleetError.of('APP_OFF_THERE', 'This app is switched off there, or it is no longer there.', { action: 'Switch it on there under Apps, or remove it here.' });
  return response;
};

/** The computer an app of another one is on. */
export const computerOf = (config: MCPServerConfig): string | null => ('serverUrl' in config ? machineOfAppRelayUrl(config.serverUrl) : null);

function reasonBehind(error: unknown): FleetError | undefined {
  if (error instanceof FleetError) return error;
  return error instanceof Error && error.cause ? reasonBehind(error.cause) : undefined;
}

/** The key of an app was retired when its computer was disconnected. It is connected again, so the app gets a new one and starts. */
async function startWithNewKey(config: MCPServerConfig): Promise<void> {
  const { renewKeyOfApp } = await import('@/backend/services/fleet/use');
  if ('serverUrl' in config) await renewKeyOfApp(config.serverUrl).catch(error => log.warn(`The app ${config.name} could not get a new key`, error));
}

/** What is known when an app of another computer did not start because of that computer. */
export async function awayFailure(config: MCPServerConfig, error: unknown): Promise<MCPServiceResponse | undefined> {
  const machineId = computerOf(config);
  const reason = reasonBehind(error);
  if (!machineId || !reason) return undefined;
  if (reason.problem.code === 'NOT_USED_HERE') void startWithNewKey(config);
  const [{ getLink, linkName }, { shownNameOf }] = await Promise.all([import('@/backend/services/fleet/links'), import('@/backend/services/fleet/shownServerName')]);
  const [link, app] = await Promise.all([getLink(machineId, { includeRevoked: true }), shownNameOf(config.name)]);
  const { code, message: said, clockAheadMs, at } = reason.problem;
  const away: AppAway = {
    machineId, app, code, said, since: link?.unreachableSince ?? at,
    ...(link ? { machine: linkName(link) } : {}),
    ...(clockAheadMs ? { clockAheadMs } : {}),
  };
  return { success: false, error: reason.message, errorCode: code, away };
}

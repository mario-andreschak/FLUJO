/**
 * Fleet models (#1954): a model or agent of another machine that "Use here" made usable on this FLUJO. It runs on
 * that machine as that machine's agent, with that machine's tools and the tools this chat offers, in a conversation
 * kept there; this FLUJO sends the chat over the Responses API and shows the answer. Shared by the model store, the
 * Fleet adapter, the machine that answers and the UI.
 */
import type { FleetErrorCode } from '@/shared/types/fleet';
import type { Model } from '@/shared/types/model';

/** Who pays for an AI on the computer it runs on: a plan, a key that costs per use, or nobody. */
export type AiPayment = 'claude' | 'chatgpt' | 'google' | 'perUse' | 'nothing';

/** Where a Fleet model runs, saved on the model by "Use here". */
export interface FleetModelOrigin {
  /** The machine the model runs on. Its relay address and relay key belong to this machine alone. */
  machineId: string;
  /** The model's or agent's name on that machine. */
  offered: string;
  /** The id that machine's `/v1/responses` answers to (`model-<name>`, `policy/<name>` or `flow-<name>`). */
  callAs: string;
  kind: 'model' | 'agent';
  /** The name FLUJO gave the model last; while the model still has it, it follows renames of the machine. */
  shownAs?: string;
  /** Who pays for it there. An older machine does not say. */
  payment?: AiPayment;
}

export const FLEET_MODEL_PROVIDER = 'fleet' as const;

export function isMachineId(value: unknown): value is string {
  return typeof value === 'string' && /^m_[a-z2-7]{26}$/.test(value);
}

/** `fleet:<machineId>:<hash of callAs>`: the id "Use here" gives a Fleet model. */
const FLEET_MODEL_ID = /^fleet:(m_[a-z2-7]{26}):[0-9a-f]{12}$/;
const RELAY_PATH = /^\/api\/fleet\/machines\/(m_[a-z2-7]{26})\/v1\/?$/;
const APP_RELAY_PATH = /^\/api\/fleet\/machines\/(m_[a-z2-7]{26})\/mcp\/[^/]+\/?$/;
const RELAY_ORIGIN = 'http://relay.invalid';

/** The machine named by a Fleet model id, or null. */
export function machineOfFleetModelId(id: unknown): string | null {
  return typeof id === 'string' ? FLEET_MODEL_ID.exec(id)?.[1] ?? null : null;
}

function machineInPath(url: unknown, path: RegExp): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    return path.exec(new URL(url, RELAY_ORIGIN).pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The machine whose relay `baseUrl` points at, or null. */
export const machineOfRelayUrl = (baseUrl: unknown): string | null => machineInPath(baseUrl, RELAY_PATH);

/** The machine whose app `serverUrl` points at, or null for an app of this machine. */
export const machineOfAppRelayUrl = (serverUrl: unknown): string | null => machineInPath(serverUrl, APP_RELAY_PATH);

/** The relay address of `machineId` on the FLUJO whose address `baseUrl` starts with. */
export function relayUrlFor(machineId: string, baseUrl?: string): string {
  let origin = 'http://127.0.0.1:4200';
  try {
    if (baseUrl) {
      const parsed = new URL(baseUrl);
      if (parsed.origin !== 'null') origin = parsed.origin;
    }
  } catch { /* keep the default origin; the Fleet adapter uses FLUJO's own address anyway */ }
  return `${origin}/api/fleet/machines/${machineId}/v1`;
}

/** The name the model list shows: the model's own name and the machine's, the same in every language. */
export function fleetModelName(offered: string, machineName: string): string {
  return `${offered} · ${machineName}`;
}

/** The name "Use here" gave before #1954 ("Claude Haiku on Fly.io"), so a model that still has it moves on. */
export function legacyFleetModelName(offered: string, machineName: string): string {
  return `${offered} on ${machineName}`;
}

/**
 * The English descriptions "Use here" wrote before ("Model "X" running on Y, reached through Fleet."). The model list
 * now says in the person's language that a Fleet model runs on another machine, so these go; one the person wrote
 * stays.
 */
const AUTOMATIC_DESCRIPTION = /^(?:Model|Agent) "[^"\n]*" (?:running on [^\n]*, reached through Fleet|of [^\n]*\. It runs there with that machine's tools)\.$/;

export function isAutomaticFleetDescription(description: unknown): boolean {
  return typeof description === 'string' && AUTOMATIC_DESCRIPTION.test(description.trim());
}

/** The offered name inside a `callAs` id. */
export function offeredNameOf(callAs: string): string {
  return callAs.replace(/^(?:model|flow)-/, '');
}

/** True for a model that runs on another machine of the fleet, including one saved before #1954. */
export function isFleetModel(model: Pick<Model, 'provider' | 'id' | 'baseUrl'> | null | undefined): boolean {
  if (!model) return false;
  if (model.provider === FLEET_MODEL_PROVIDER) return true;
  return machineOfFleetModelId(model.id) !== null && machineOfRelayUrl(model.baseUrl) !== null;
}

/** The machine a Fleet model runs on: its id decides, because its relay key was made for that machine. */
export function fleetMachineOf(model: Pick<Model, 'id' | 'baseUrl' | 'fleet'>): string | null {
  return machineOfFleetModelId(model.id) ?? model.fleet?.machineId ?? machineOfRelayUrl(model.baseUrl);
}

/**
 * A stored Fleet model in its current shape, or the same object when nothing changes. "Use here" before #1954
 * saved an ordinary OpenAI-compatible model pointing at the relay; it becomes a Fleet model and keeps its relay
 * key. The relay address always follows the machine of the id, so a model can never point at another machine's
 * relay (one saved model had the id of one machine and the relay address of another).
 */
export function asFleetModel(model: Model): Model {
  if (!isFleetModel(model)) return model;
  const machineId = fleetMachineOf(model);
  if (!machineId) return model;
  const callAs = model.fleet?.callAs || model.name;
  const origin: FleetModelOrigin = {
    machineId,
    offered: model.fleet?.offered || offeredNameOf(callAs),
    callAs,
    kind: model.fleet?.kind ?? (callAs.startsWith('flow-') ? 'agent' : 'model'),
    ...(model.fleet?.shownAs ? { shownAs: model.fleet.shownAs } : {}),
    ...(model.fleet?.payment ? { payment: model.fleet.payment } : {}),
  };
  const baseUrl = machineOfRelayUrl(model.baseUrl) === machineId ? model.baseUrl! : relayUrlFor(machineId, model.baseUrl);
  const automaticDescription = isAutomaticFleetDescription(model.description);
  const same = model.provider === FLEET_MODEL_PROVIDER && model.adapter === FLEET_MODEL_PROVIDER && model.baseUrl === baseUrl
    && model.supportsTools === true && model.fleet?.machineId === origin.machineId && model.fleet.offered === origin.offered
    && model.fleet.callAs === origin.callAs && model.fleet.kind === origin.kind && !automaticDescription;
  if (same) return model;
  const { description: _automatic, ...rest } = model;
  return {
    ...(automaticDescription ? rest : model),
    provider: FLEET_MODEL_PROVIDER, adapter: FLEET_MODEL_PROVIDER, baseUrl, supportsTools: true, fleet: origin,
  };
}

/** Whether a Fleet model still has a name FLUJO gave it (not one the person chose), given the machine's names here. */
export function hasAutomaticFleetName(model: Pick<Model, 'displayName' | 'fleet'>, machineNames: readonly string[]): boolean {
  const origin = model.fleet;
  if (!origin) return false;
  const current = model.displayName?.trim() ?? '';
  if (!current || current === origin.shownAs) return true;
  return machineNames.some(machine => current === fleetModelName(origin.offered, machine) || current === legacyFleetModelName(origin.offered, machine));
}

/**
 * The name a Fleet model should show now that its machine is called `machineName` here, or null to keep the one it
 * has: a name the person chose stays. `cardName` is the machine's own name, which "Use here" used before #1954.
 */
export function followedFleetModelName(model: Pick<Model, 'displayName' | 'fleet'>, machineName: string, cardName?: string): string | null {
  if (!model.fleet) return null;
  const wanted = fleetModelName(model.fleet.offered, machineName);
  if (model.displayName?.trim() === wanted) return null;
  return hasAutomaticFleetName(model, cardName ? [machineName, cardName] : [machineName]) ? wanted : null;
}

// ---------- What travels between the two machines ----------

/** `metadata.fleetAgent: "true"`: run this model as the answering machine's agent, with its tools. */
export const FLEET_AGENT_METADATA = 'fleetAgent';

/**
 * `metadata.fleetAskId`: the number the asking machine gives a request, in the form of a response id. The answer has it
 * as its id, and the machine that answers keeps the request under it for as long as it keeps the chat. The same number
 * again begins nothing new: it tells what became of the run and listens on. An older FLUJO passes it by.
 */
export const FLEET_ASK_METADATA = 'fleetAskId';

/** What a machine answers to the number of a request it never got, or whose chat it deleted. */
export const FLEET_ASK_NOT_KNOWN = 'fleet_ask_not_known';

/** The model status event while FLUJO waits for the machine that works on a step. */
export const FLEET_UNREACHABLE_STATUS = 'fleet_unreachable';

/** The first FLUJO version whose machines run the tools a Fleet model's caller offers. */
export const FLEET_CALLER_TOOLS_SINCE = '3.51.2';

/**
 * What FLUJO 3.50.0 up to the version before `FLEET_CALLER_TOOLS_SINCE` answered on `/v1/responses` when a request
 * offered tools to a model that runs its own tool loop. The asking machine reads it as "update that machine".
 */
export const OLDER_MACHINE_TOOL_REFUSAL = 'tools_not_supported_for_this_model';

/** Why the answering machine ran the model without its tools. */
export type FleetToolsOff = 'quick-chat-off' | 'no-tools-connection';

/** `flujo_fleet_agent` on the first chunk (or the JSON answer): the machine ran the call as its agent. */
export interface FleetAgentMark {
  /** The conversation on the answering machine. */
  conversationId?: string;
  /** Set when the model answered without the machine's tools, and why. */
  toolsOff?: FleetToolsOff;
  /** The run goes on when the line breaks, and the number of the request finds it again. */
  kept?: true;
}

/** `flujo_step`: one tool step the answering machine's agent took, in order. */
export type FleetAgentStep =
  | { type: 'tool_call'; calls: Array<{ id: string; /** The same in every answer that shows this call. */ stepId?: string; name: string; arguments: string; server?: string; tool?: string }> }
  | { type: 'tool_result'; toolCallId: string; name?: string; content: string; failed?: true; /** Characters left out of `content`. */ dropped?: number };

/**
 * `flujo_status` on the last chunk: how the run on the answering machine ended, or that it waits there for the tool
 * results of the machine that asked (`awaiting_caller_tools`).
 */
export type FleetAgentStatus = 'completed' | 'awaiting_tool_approval' | 'awaiting_caller_tools' | 'paused' | 'error' | 'stopped';

/**
 * What the chat shows under an answer from another machine: why it ran without its tools there, or how its run there
 * ended when it did not simply finish (waiting for a tool approval, stopped or paused there, or cut off on the way).
 */
export type FleetRunNotice = 'older-machine' | FleetToolsOff | 'awaiting-approval' | 'stopped' | 'paused' | 'cut-off';

/** Display-only: this answer came from another machine of the fleet. Never sent to a model. */
export interface FleetRunInfo {
  machineId: string;
  /** The machine's name here when the answer came. */
  machineName: string;
  /** The conversation on that machine, to open it there. */
  conversationId?: string;
  notice?: FleetRunNotice;
}

/** A tool result longer than this reaches the chat here shortened; the whole result stays on the other machine. */
export const FLEET_STEP_RESULT_CHARS = 20_000;

/** What a machine sends when its run failed without a reason. Machines before #1967 send it without a code of its own. */
export const FLEET_RUN_FAILED = {
  code: 'fleet_run_failed',
  message: 'The run on this machine stopped with an error before it answered.',
} as const;

/** The English end of a shortened result, for the AI that reads it. */
export function shortenedResultNote(dropped: number): string {
  return `\n… ${dropped} more characters stay in the conversation on the machine that ran the tool.`;
}

/**
 * Beside a tool result FLUJO wrote or shortened (#1967): the chat says it in the person's language. The result itself
 * keeps its English text for the AI.
 */
export type FleetResultText =
  | { code: 'result-stayed'; machineName: string }
  | { code: 'result-shortened'; machineName: string; dropped: number };

/**
 * Why a Fleet model could not answer (#1967): the chat says it in the person's language. The error keeps its English
 * message for outside apps. `said` is what the other machine gave as its reason, or, for `fleet-problem`, FLUJO's own
 * English words.
 */
export type FleetErrorText = { machineId?: string } & (
  | { code: 'not-for-linked-work' | 'not-for-outside-apps' | 'no-machine' | 'not-linked' }
  | { code: 'too-old' | 'approval-gone' | 'not-offered' | 'tools-not-ready' | 'locked'; machineName: string }
  | { code: 'cut-off' | 'run-gone' | 'stopped-there' | 'waits-there'; machineName: string }
  | { code: 'needs-update'; machineName: string; version: string }
  | { code: 'run-failed' | 'refused'; machineName: string; said?: string }
  | { code: 'fleet-problem'; problem: FleetErrorCode; machineName?: string; clockAheadMs?: number; said: string }
);

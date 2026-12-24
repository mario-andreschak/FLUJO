import type {
  FleetControlReason,
  FleetControlState,
  FleetCostHint,
  FleetCostNoteCode,
  FleetEvent,
  FleetMachineControl,
  FleetMachineKind,
  FleetMachineSize,
  FleetMachineState,
  FleetMachineView,
  FleetProvider,
  FleetRoute,
  FleetRouteView,
  FleetScope,
  FleetSwarmKind,
  FleetSwarmMemberState,
} from '@/shared/types/fleet';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { TranslationValues } from '@/frontend/i18n/core';
import { STEP_LABELS } from './cloudSteps';
import { BUILDING_PREFIX, isBuilding } from './creations';
import type { MachineGroup } from './layout';
import { problemWords } from './problemWords';

type T = (key: TranslationKey, values?: TranslationValues) => string;

/** Provider names are brand names: the same in every language. */
export const PROVIDER_NAMES: Record<FleetProvider, string> = {
  docker: 'Docker',
  modal: 'Modal',
  runpod: 'RunPod',
  fly: 'Fly.io',
};

/** Where a machine runs, in words: "Computer", "Server" or the provider's name. */
export function kindName(kind: FleetMachineKind, t: T): string {
  if (kind === 'desktop') return t('fleet.kind.desktop');
  if (kind === 'server') return t('fleet.kind.server');
  return PROVIDER_NAMES[kind];
}

export function groupName(group: MachineGroup, t: T): string {
  return group === 'desktop' ? t('fleet.group.desktop') : PROVIDER_NAMES[group];
}

export const STATE_KEYS: Record<FleetMachineState, TranslationKey> = {
  online: 'fleet.state.online',
  offline: 'fleet.state.offline',
  sleeping: 'fleet.state.sleeping',
  waking: 'fleet.state.waking',
  starting: 'fleet.state.starting',
  creating: 'fleet.state.creating',
  stopping: 'fleet.state.stopping',
  deleting: 'fleet.state.deleting',
  failed: 'fleet.state.failed',
  unknown: 'fleet.state.unknown',
};

export const ROUTE_KEYS: Record<FleetRoute, TranslationKey> = {
  local: 'fleet.route.local',
  direct: 'fleet.route.direct',
  reverse: 'fleet.route.reverse',
  relay: 'fleet.route.relay',
  none: 'fleet.route.none',
};

export const ROUTE_HELP_KEYS: Record<FleetRoute, TranslationKey> = {
  local: 'fleet.route.localHelp',
  direct: 'fleet.route.directHelp',
  reverse: 'fleet.route.reverseHelp',
  relay: 'fleet.route.relayHelp',
  none: 'fleet.route.noneHelp',
};

export const SCOPE_KEYS: Record<FleetScope, TranslationKey> = {
  read: 'fleet.scope.read',
  chat: 'fleet.scope.chat',
  models: 'fleet.scope.models',
  tools: 'fleet.scope.tools',
  manage: 'fleet.scope.manage',
  operate: 'fleet.scope.operate',
  logins: 'fleet.scope.logins',
  impersonate: 'fleet.scope.impersonate',
};

/** What each scope lets the other machine do here, in a sentence. */
export const SCOPE_HELP_KEYS: Record<FleetScope, TranslationKey> = {
  read: 'fleet.scope.help.read',
  chat: 'fleet.scope.help.chat',
  models: 'fleet.scope.help.models',
  tools: 'fleet.scope.help.tools',
  manage: 'fleet.scope.help.manage',
  operate: 'fleet.scope.help.operate',
  logins: 'fleet.scope.help.logins',
  impersonate: 'fleet.scope.help.impersonate',
};

export const ADDRESS_STATE_KEYS: Record<FleetRouteView['state'], TranslationKey> = {
  verified: 'fleet.address.verified',
  mismatch: 'fleet.address.mismatch',
  failed: 'fleet.address.failed',
  unchecked: 'fleet.address.unchecked',
};

export const ADDRESS_KIND_KEYS: Record<FleetRouteView['kind'], TranslationKey> = {
  public: 'fleet.reach.kind.public',
  tailnet: 'fleet.reach.kind.tailnet',
  network: 'fleet.reach.kind.network',
  loopback: 'fleet.reach.kind.loopback',
};

export const NOT_ENCRYPTED_KEYS: Record<NonNullable<FleetMachineView['homeNetworkNotEncrypted']>, TranslationKey> = {
  'older-version': 'fleet.address.olderVersion',
  'its-address': 'fleet.address.noEncryptedAddress',
  'our-address': 'fleet.address.reachesUsPlain',
};

/** The address a signed call last went through on, if any did. */
export function lastUsedAddress(routes: readonly FleetRouteView[]): string | null {
  let best: FleetRouteView | null = null;
  for (const route of routes) {
    if (route.answeredAt && (!best?.answeredAt || route.answeredAt > best.answeredAt)) best = route;
  }
  return best?.address ?? null;
}

function versionParts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? match.slice(1).map(Number) : null;
}

/** True when `version` is an older release than `than` (both like 3.50.3); unreadable versions are never older. */
export function isOlderVersion(version: string | undefined, than: string | undefined): boolean {
  const mine = version ? versionParts(version) : null;
  const theirs = than ? versionParts(than) : null;
  if (!mine || !theirs) return false;
  for (let index = 0; index < 3; index += 1) {
    if (mine[index] !== theirs[index]) return mine[index] < theirs[index];
  }
  return false;
}

export const MEMBER_STATE_KEYS: Record<FleetSwarmMemberState, TranslationKey> = {
  working: 'fleet.member.working',
  waiting: 'fleet.member.waiting',
  idle: 'fleet.member.idle',
  paused: 'fleet.member.paused',
  failed: 'fleet.member.failed',
  stopped: 'fleet.member.stopped',
  done: 'fleet.member.done',
  unknown: 'fleet.member.unknown',
};

export const SWARM_KIND_KEYS: Record<FleetSwarmKind, TranslationKey> = {
  ultrateam: 'fleet.swarm.kind.ultrateam',
  'factory-fleet': 'fleet.swarm.kind.factory',
};

export type SwarmStateTone = 'success' | 'warning' | 'error' | 'default';

/**
 * A swarm's status word (a team's `working`…`failed`, a FACTORY fleet's `working`…`unavailable`) as a translated
 * label and a colour. Unknown words are shown as they are.
 */
export function swarmState(status: string, t: T): { label: string; tone: SwarmStateTone; paused: boolean; over: boolean } {
  const word = status.toLowerCase();
  const known: Array<[RegExp, TranslationKey, SwarmStateTone]> = [
    [/^(working|running|active)$/, 'fleet.swarm.state.working', 'success'],
    [/^starting$/, 'fleet.swarm.state.starting', 'success'],
    [/^(resting|idle)$/, 'fleet.swarm.state.resting', 'default'],
    [/^paused$/, 'fleet.swarm.state.paused', 'warning'],
    [/^(finished|done|retired|ended)$/, 'fleet.swarm.state.finished', 'default'],
    [/^(stopped|cancel+ed)$/, 'fleet.swarm.state.stopped', 'default'],
    [/^(failed|error)$/, 'fleet.swarm.state.failed', 'error'],
    [/^(not-reporting|unavailable)$/, 'fleet.swarm.state.silent', 'warning'],
  ];
  const match = known.find(([pattern]) => pattern.test(word));
  const paused = word === 'paused';
  const over = /^(finished|done|retired|ended|stopped|cancel+ed|failed|error)$/.test(word);
  return { label: match ? t(match[1]) : status, tone: match ? match[2] : 'default', paused, over };
}

export const CONTROL_KEYS: Record<FleetMachineControl, TranslationKey> = {
  open: 'fleet.control.open',
  wake: 'fleet.control.wake',
  sleep: 'fleet.control.sleep',
  restart: 'fleet.control.restart',
  update: 'fleet.control.update',
  resize: 'fleet.control.resize',
  'set-power': 'fleet.control.power',
  copy: 'fleet.control.copy',
  rename: 'fleet.control.rename',
  unlink: 'fleet.control.unlink',
  delete: 'fleet.control.delete',
};

export const CONTROL_REASON_KEYS: Record<FleetControlReason, TranslationKey> = {
  'not-managed': 'fleet.control.why.notManaged',
  'no-impersonate': 'fleet.control.why.noImpersonate',
  unreachable: 'fleet.control.why.unreachable',
  awake: 'fleet.control.why.awake',
  'not-running': 'fleet.control.why.notRunning',
  'no-copy-scope': 'fleet.control.why.noCopyScope',
  'this-flujo': 'fleet.control.why.thisFlujo',
  'fixed-disk': 'fleet.control.why.fixedDisk',
};

/** Why a control is off: in the person's language when the server named the reason, else in the server's words. */
export function controlWhy(control: FleetControlState | undefined, t: T): string | undefined {
  if (!control || control.available) return undefined;
  const key = control.reason ? CONTROL_REASON_KEYS[control.reason] : undefined;
  return key ? t(key) : control.why;
}

/** A team member's role in the person's language; roles this page does not know are shown as they are. */
export function roleName(role: string, t: T): string {
  const known: Record<string, TranslationKey> = { lead: 'ultrateam.role.lead', builder: 'ultrateam.role.builder', reviewer: 'ultrateam.role.reviewer' };
  return Object.hasOwn(known, role) ? t(known[role]) : role;
}

const COST_NOTE_KEYS: Record<FleetCostNoteCode, TranslationKey> = {
  'runs-here': 'fleet.cost.note.runsHere',
  'plus-gpu': 'fleet.cost.note.plusGpu',
  'busy-up-to': 'fleet.cost.note.busyUpTo',
  'month-mostly-idle': 'fleet.cost.note.monthMostlyIdle',
  'month-always-on': 'fleet.cost.note.monthAlwaysOn',
  'plus-volume': 'fleet.cost.note.plusVolume',
  'asleep-free': 'fleet.cost.note.asleepFree',
  'sleeps-itself': 'fleet.cost.note.sleepsItself',
  'asleep-volume': 'fleet.cost.note.asleepVolume',
  'asleep-disk-double': 'fleet.cost.note.asleepDiskDouble',
  'gpu-price-later': 'fleet.cost.note.gpuPriceLater',
  'exact-rate-later': 'fleet.cost.note.exactRateLater',
};

/** "5 minutes ago", "just now", in the person's language. */
export function relativeTime(iso: string | undefined, languageTag: string, t: T, now = Date.now()): string {
  if (!iso) return t('fleet.time.never');
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return t('fleet.time.never');
  const seconds = Math.round((at - now) / 1000);
  if (Math.abs(seconds) < 45) return t('fleet.time.justNow');
  const format = new Intl.RelativeTimeFormat(languageTag, { numeric: 'auto' });
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return format.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, 'hour');
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return format.format(days, 'day');
  return format.format(Math.round(days / 30), 'month');
}

export function formatSize(size: FleetMachineSize, t: T): string {
  const parts = [
    t('fleet.size.cpus', { count: size.cpus }),
    t('fleet.size.memory', { gb: size.memoryGb }),
    t('fleet.size.disk', { gb: size.diskGb }),
  ];
  if (size.gpu) parts.push(t('fleet.size.gpu', { gpu: size.gpu }));
  return parts.join(' · ');
}

/** Cost hints as plain sentences, from the provider adapter's own numbers. */
export function formatCost(cost: FleetCostHint | undefined, t: T, formatMoney: (value: number) => string): string[] {
  if (!cost) return [];
  const lines: string[] = [];
  if (typeof cost.perHourUsd === 'number') lines.push(t('fleet.cost.perHour', { amount: formatMoney(cost.perHourUsd) }));
  if (typeof cost.sleepingPerMonthUsd === 'number') lines.push(t('fleet.cost.sleepingPerMonth', { amount: formatMoney(cost.sleepingPerMonthUsd) }));
  const notes = cost.notes ?? [];
  if (notes.length > 0 && notes.every((note) => Object.hasOwn(COST_NOTE_KEYS, note.code))) {
    lines.push(notes.map((note) => t(COST_NOTE_KEYS[note.code], {
      amount: note.usd === undefined ? '' : formatMoney(note.usd), gb: note.gb ?? '', gpu: note.gpu ?? '',
    })).join(' '));
  } else if (cost.note) {
    lines.push(cost.note);
  }
  return lines;
}

export function powerText(machine: Pick<FleetMachineView, 'managed'>, t: T): string | null {
  const managed = machine.managed;
  if (!managed) return null;
  return managed.power === 'always-on' ? t('fleet.power.alwaysOn') : t('fleet.power.sleepsAfter', { minutes: managed.idleMinutes });
}

export const answersSlowly = (machine: Pick<FleetMachineView, 'state' | 'slowDescriptionAt'>): boolean =>
  machine.state === 'online' && Boolean(machine.slowDescriptionAt);

export function machineStateName(machine: Pick<FleetMachineView, 'state' | 'slowDescriptionAt'>, t: T): string {
  return t(answersSlowly(machine) ? 'fleet.state.slow' : STATE_KEYS[machine.state]);
}

/** A one-line summary of the machine's state for lists and the map. */
export function machineSubtitle(machine: FleetMachineView, t: T, locale = 'en'): string {
  if (machine.isThis) return t('fleet.map.thisFlujo');
  if (machine.state === 'failed' && machine.problem) return problemWords(machine.problem, t, locale).title;
  if (isBuilding(machine)) return t('fleet.map.buildingStep', { step: t(STEP_LABELS[machine.creation.step]) });
  return machineStateName(machine, t);
}

/**
 * Which machine an event is about: where a call went, else where it came from, else the machine being built. Only an
 * id the page knows a name for counts.
 */
export function eventMachineId(event: FleetEvent, names: Map<string, string>): string | null {
  const candidates = [event.toMachineId, event.machineId, event.creationId ? `${BUILDING_PREFIX}${event.creationId}` : undefined];
  return candidates.find((id): id is string => Boolean(id && names.has(id))) ?? null;
}

/** The name of the machine an event is about, for the activity list. */
export function eventMachineName(event: FleetEvent, names: Map<string, string>): string | null {
  const id = eventMachineId(event, names);
  return id ? names.get(id) ?? null : null;
}

/** A line split around the first mention of a machine's name, so the name can be a link; no name, no split. */
export function splitOnName(line: string, name: string | null): { before: string; name: string | null; after: string } {
  const at = name ? line.indexOf(name) : -1;
  if (!name || at < 0) return { before: '', name: null, after: line };
  return { before: line.slice(0, at), name, after: line.slice(at + name.length) };
}

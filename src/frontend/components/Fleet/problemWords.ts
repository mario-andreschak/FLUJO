import { KEPT_AS, type FleetErrorCode, type FleetEvent, type FleetProblem } from '@/shared/types/fleet';
import type { AppAway } from '@/shared/types/mcp/missingApp';
import { formatList, formatNumber, type Translator } from '@/frontend/i18n/core';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { toldReason } from '@/frontend/utils/request';
import { isMadeHere } from './api';
import { changedItem, settingName } from './settingNames';

/** Every problem code in plain words for the person, with the next step to take. */
export const PROBLEM_KEYS: Record<FleetErrorCode, { message: TranslationKey; action: TranslationKey }> = {
  PEER_UNREACHABLE: { message: 'fleet.problemCode.PEER_UNREACHABLE', action: 'fleet.problemCode.PEER_UNREACHABLE.action' },
  PEER_TIMEOUT: { message: 'fleet.problemCode.PEER_TIMEOUT', action: 'fleet.problemCode.PEER_TIMEOUT.action' },
  PEER_REFUSED: { message: 'fleet.problemCode.PEER_REFUSED', action: 'fleet.problemCode.PEER_REFUSED.action' },
  SIGNATURE_REJECTED: { message: 'fleet.problemCode.SIGNATURE_REJECTED', action: 'fleet.problemCode.SIGNATURE_REJECTED.action' },
  NOT_LINKED: { message: 'fleet.problemCode.NOT_LINKED', action: 'fleet.problemCode.NOT_LINKED.action' },
  NOT_USED_HERE: { message: 'fleet.problemCode.NOT_USED_HERE', action: 'fleet.problemCode.NOT_USED_HERE.action' },
  LINK_REVOKED: { message: 'fleet.problemCode.LINK_REVOKED', action: 'fleet.problemCode.LINK_REVOKED.action' },
  SCOPE_DENIED: { message: 'fleet.problemCode.SCOPE_DENIED', action: 'fleet.problemCode.SCOPE_DENIED.action' },
  INVITE_INVALID: { message: 'fleet.problemCode.INVITE_INVALID', action: 'fleet.problemCode.INVITE_INVALID.action' },
  INVITE_EXPIRED: { message: 'fleet.problemCode.INVITE_EXPIRED', action: 'fleet.problemCode.INVITE_EXPIRED.action' },
  INVITE_USED: { message: 'fleet.problemCode.INVITE_USED', action: 'fleet.problemCode.INVITE_USED.action' },
  CLOCK_SKEW: { message: 'fleet.problemCode.CLOCK_SKEW', action: 'fleet.problemCode.CLOCK_SKEW.action' },
  DISK_FULL: { message: 'fleet.problemCode.DISK_FULL', action: 'fleet.problemCode.DISK_FULL.action' },
  LOCKED: { message: 'fleet.problemCode.LOCKED', action: 'fleet.problemCode.LOCKED.action' },
  REPLAYED: { message: 'fleet.problemCode.REPLAYED', action: 'fleet.problemCode.REPLAYED.action' },
  VERSION_MISMATCH: { message: 'fleet.problemCode.VERSION_MISMATCH', action: 'fleet.problemCode.VERSION_MISMATCH.action' },
  SELF_LINK: { message: 'fleet.problemCode.SELF_LINK', action: 'fleet.problemCode.SELF_LINK.action' },
  ACCOUNT_NOT_LINKED: { message: 'fleet.problemCode.ACCOUNT_NOT_LINKED', action: 'fleet.problemCode.ACCOUNT_NOT_LINKED.action' },
  PROVIDER_AUTH_REJECTED: { message: 'fleet.problemCode.PROVIDER_AUTH_REJECTED', action: 'fleet.problemCode.PROVIDER_AUTH_REJECTED.action' },
  PROVIDER_PERMISSION: { message: 'fleet.problemCode.PROVIDER_PERMISSION', action: 'fleet.problemCode.PROVIDER_PERMISSION.action' },
  PROVIDER_QUOTA: { message: 'fleet.problemCode.PROVIDER_QUOTA', action: 'fleet.problemCode.PROVIDER_QUOTA.action' },
  PROVIDER_NO_CAPACITY: { message: 'fleet.problemCode.PROVIDER_NO_CAPACITY', action: 'fleet.problemCode.PROVIDER_NO_CAPACITY.action' },
  PROVIDER_BALANCE_LOW: { message: 'fleet.problemCode.PROVIDER_BALANCE_LOW', action: 'fleet.problemCode.PROVIDER_BALANCE_LOW.action' },
  PROVIDER_UNAVAILABLE: { message: 'fleet.problemCode.PROVIDER_UNAVAILABLE', action: 'fleet.problemCode.PROVIDER_UNAVAILABLE.action' },
  PROVIDER_REFUSED: { message: 'fleet.problemCode.PROVIDER_REFUSED', action: 'fleet.problemCode.PROVIDER_REFUSED.action' },
  DOCKER_NOT_RUNNING: { message: 'fleet.problemCode.DOCKER_NOT_RUNNING', action: 'fleet.problemCode.DOCKER_NOT_RUNNING.action' },
  MACHINE_NOT_FOUND: { message: 'fleet.problemCode.MACHINE_NOT_FOUND', action: 'fleet.problemCode.MACHINE_NOT_FOUND.action' },
  MACHINE_BOOT_FAILED: { message: 'fleet.problemCode.MACHINE_BOOT_FAILED', action: 'fleet.problemCode.MACHINE_BOOT_FAILED.action' },
  MACHINE_BUSY: { message: 'fleet.problemCode.MACHINE_BUSY', action: 'fleet.problemCode.MACHINE_BUSY.action' },
  COPY_PARTIAL: { message: 'fleet.problemCode.COPY_PARTIAL', action: 'fleet.problemCode.COPY_PARTIAL.action' },
  LOGIN_NOT_COPYABLE: { message: 'fleet.problemCode.LOGIN_NOT_COPYABLE', action: 'fleet.problemCode.LOGIN_NOT_COPYABLE.action' },
  INVALID_REQUEST: { message: 'fleet.problemCode.INVALID_REQUEST', action: 'fleet.problemCode.INVALID_REQUEST.action' },
  INTERNAL: { message: 'fleet.problemCode.INTERNAL', action: 'fleet.problemCode.INTERNAL.action' },
  SWARM_NOT_FOUND: { message: 'fleet.problemCode.SWARM_NOT_FOUND', action: 'fleet.problemCode.SWARM_NOT_FOUND.action' },
  ROUTE_MISMATCH: { message: 'fleet.problemCode.ROUTE_MISMATCH', action: 'fleet.problemCode.ROUTE_MISMATCH.action' },
  PROGRAM_MISSING: { message: 'fleet.problemCode.PROGRAM_MISSING', action: 'fleet.problemCode.PROGRAM_MISSING.action' },
  APP_PROGRAM_MISSING: { message: 'fleet.problemCode.APP_PROGRAM_MISSING', action: 'fleet.problemCode.APP_PROGRAM_MISSING.action' },
  APP_OFF_THERE: { message: 'fleet.problemCode.APP_OFF_THERE', action: 'fleet.problemCode.APP_OFF_THERE.action' },
  KEY_STAYS: { message: 'fleet.problemCode.KEY_STAYS', action: 'fleet.problemCode.KEY_STAYS.action' },
  IMAGE_NOT_PUBLISHED: { message: 'fleet.problemCode.IMAGE_NOT_PUBLISHED', action: 'fleet.problemCode.IMAGE_NOT_PUBLISHED.action' },
  KEY_STORE_LOCKED: { message: 'fleet.problemCode.KEY_STORE_LOCKED', action: 'fleet.problemCode.KEY_STORE_LOCKED.action' },
  KEY_SECRET_MISSING: { message: 'fleet.problemCode.KEY_SECRET_MISSING', action: 'fleet.problemCode.KEY_SECRET_MISSING.action' },
};

const UNITS = [['day', 24 * 60 * 60_000], ['hour', 60 * 60_000], ['minute', 60_000]] as const;

/** Which clock is wrong by how much: "Laptop is 1 hour ahead of this computer." An older FLUJO does not say it. */
export function clockWords(aheadMs: number | undefined, machine: string | undefined, t: Translator, locale: SupportedLocale): string | undefined {
  if (!aheadMs) return undefined;
  const gap = Math.abs(aheadMs);
  const [unit, length] = UNITS.find(([, ms]) => gap >= ms) ?? UNITS[2];
  return t(aheadMs > 0 ? 'fleet.clock.ahead' : 'fleet.clock.behind', {
    machine: machine || t('fleet.clock.other'), time: formatNumber(locale, Math.round(gap / length), { style: 'unit', unit, unitDisplay: 'long' }),
  });
}

export const isDisconnected = (code: FleetErrorCode): boolean => code === 'NOT_LINKED' || code === 'LINK_REVOKED';

export const isAway = (code: FleetErrorCode | undefined): boolean => code === 'PEER_UNREACHABLE' || code === 'PEER_TIMEOUT';

/** The machine does not answer, or is not connected any more. */
export const isMachineMissing = (code: FleetErrorCode | undefined): boolean => isAway(code) || (code !== undefined && isDisconnected(code));

/** What is wrong with a machine, in one sentence with its name. */
export function machineProblem(code: FleetErrorCode, machine: string, t: Translator): string {
  if (isDisconnected(code)) return t('fleet.notConnected', { machine });
  return isAway(code) ? t('fleet.away', { machine }) : `${machine}: ${t((PROBLEM_KEYS[code] ?? PROBLEM_KEYS.INTERNAL).message)}`;
}

/** Why an app on another machine cannot be used right now. */
export function awayWords({ code, machine, clockAheadMs }: Pick<AppAway, 'code' | 'machine' | 'clockAheadMs'>, t: Translator, locale: SupportedLocale): string {
  return [machineProblem(code, machine ?? t('fleet.clock.other'), t), clockWords(clockAheadMs, machine, t, locale)].filter(Boolean).join(' ');
}

export interface ProblemWords {
  title: string;
  action?: string;
  /** The server's, provider's or other machine's own words, shown behind "Show details". */
  details: string[];
}

/**
 * A problem in the person's language. The server writes its problems in English: in English its own (more
 * specific) words are shown; in every other language the code's plain message and next step are shown, and the
 * server's words move behind "Show details". Problems this page wrote itself are already translated.
 */
export function problemWords(problem: FleetProblem, t: Translator, locale: SupportedLocale, machine?: string): ProblemWords {
  const keys = PROBLEM_KEYS[problem.code] ?? PROBLEM_KEYS.INTERNAL;
  if (isMadeHere(problem)) return { title: problem.message, action: problem.action, details: problem.detail ? [problem.detail] : [] };
  const refusal = problem.refusal && toldReason(problem.refusal);
  if (refusal) return { title: refusal, details: [problem.message, problem.detail].filter((part): part is string => Boolean(part)) };
  const withClock = (action: string) => [clockWords(problem.clockAheadMs, machine, t, locale), action].filter(Boolean).join(' ');
  if (locale === 'en') {
    return { title: problem.message || t(keys.message), action: withClock(problem.action ?? t(keys.action)), details: problem.detail ? [problem.detail] : [] };
  }
  const own = [problem.message, problem.action, problem.detail].filter((part): part is string => Boolean(part?.trim()));
  return { title: t(keys.message), action: withClock(t(keys.action)), details: own };
}

/** Who took a new name, and from whom: this FLUJO (named by a linked machine, or on its own page) or a linked machine. */
function namedLine(event: FleetEvent, who: string, t: Translator): string {
  const newName = event.named?.name ?? '';
  if (event.named?.of === 'machine') return t('fleet.activity.tookName', { name: who, newName });
  return event.machineId ? t('fleet.activity.namedBy', { name: who, newName }) : t('fleet.activity.namedHere', { newName });
}

function inStepLine({ outcome, count, only }: NonNullable<FleetEvent['inStep']>, name: string, t: Translator): string {
  const items = only ? changedItem({ kind: KEPT_AS[only.kind], name: only.name }, t) : t('fleet.activity.inStep.things', { count });
  return t(`fleet.activity.inStep.${outcome}`, { name, items });
}

function keysLine(keys: NonNullable<FleetEvent['keys']>, workspace: string | undefined, t: Translator): string {
  const text = t(`fleet.activity.keys.${keys}`);
  return workspace ? t('fleet.activity.inWorkspace', { workspace, text }) : text;
}

function copyItemName({ item, name }: NonNullable<FleetEvent['copy']>['items'][number], t: Translator): string {
  if (name) return name;
  if (item.kind === 'setting') return settingName(item.id, t);
  if (item.kind === 'login' && item.id === 'codex') return t('fleet.activity.copy.codexLogin');
  return item.id;
}

function copyLine(event: FleetEvent, machine: string, t: Translator, locale: SupportedLocale): string {
  const copy = event.copy!;
  const sentence = (ok: boolean): string | undefined => {
    const entries = copy.items.filter(item => item.ok === ok);
    if (entries.length === 0) return undefined;
    const key = `fleet.activity.copy.${copy.direction}${ok ? '' : 'Failed'}.${entries.length === 1 ? 'one' : 'other'}` as TranslationKey;
    return t(key, { items: formatList(locale, entries.map(item => copyItemName(item, t))), name: machine });
  };
  return [sentence(true), sentence(false)].filter(Boolean).join(locale === 'zh-CN' ? '' : ' ');
}

/** What happened and what to do about it, in one line. */
export function saidBy(problem: FleetProblem, t: Translator, locale: SupportedLocale): string {
  const { title, action } = problemWords(problem, t, locale);
  return action ? `${title} ${action}` : title;
}

/** An activity line in the person's language; the server's own English line stays available as `own`. */
export function eventLine(event: FleetEvent, name: string | null, t: Translator, locale: SupportedLocale, stepLabel: (step: NonNullable<FleetEvent['step']>) => string): string {
  const who = name ?? t('fleet.activity.someMachine');
  if (event.kind === 'copy' && event.copy) return copyLine(event, who, t, locale);
  if (locale === 'en') return event.text;
  switch (event.kind) {
    case 'machine.linked': return t('fleet.activity.linked', { name: who });
    case 'machine.unlinked': return t('fleet.activity.unlinked', { name: who });
    case 'machine.introduced': return t('fleet.activity.introduced', { name: who });
    case 'machine.named': return namedLine(event, who, t);
    case 'machine.created': return t('fleet.activity.created', { name: who });
    case 'machine.deleted': return t('fleet.activity.deleted', { name: who });
    case 'machine.state': return t('fleet.activity.state', { name: who });
    case 'machine.reachable': return t(event.recoveredFrom === 'slow' ? 'fleet.activity.answersAgain' : 'fleet.activity.reachable', { name: who });
    case 'machine.step': return event.problem ? problemWords(event.problem, t, locale).title : event.step ? stepLabel(event.step) : t('fleet.activity.building');
    case 'copy': return t('fleet.activity.copy', { name: who });
    case 'swarm': return t('fleet.activity.swarm', { name: who });
    case 'change': return event.changed
      ? t(event.toMachineId ? 'fleet.activity.deletedThere' : `fleet.activity.change.${event.changed.what}`, { name: who, item: changedItem(event.changed, t) })
      : event.text;
    case 'answer': return event.answer
      ? t(event.answer.by ? 'fleet.activity.answeredOn' : 'fleet.activity.nobodyWaits', { chat: event.answer.chat, machine: event.answer.by ?? '' })
      : event.text;
    case 'in-step': return event.inStep ? inStepLine(event.inStep, who, t) : event.text;
    case 'keys': return event.keys ? keysLine(event.keys, event.workspace, t) : event.text;
    case 'rpc': return t('fleet.activity.rpc', { name: who });
    case 'problem': return event.problem ? problemWords(event.problem, t, locale).title : t('fleet.problemCode.INTERNAL');
    default: return event.text;
  }
}

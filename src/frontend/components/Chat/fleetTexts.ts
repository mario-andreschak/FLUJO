import type { MachineAway } from '@/frontend/components/Fleet/ShowMachine';
import { clockWords, machineProblem, PROBLEM_KEYS } from '@/frontend/components/Fleet/problemWords';
import type { Translator } from '@/frontend/i18n/core';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { shortenedResultNote, type FleetErrorText, type FleetResultText } from '@/shared/fleetModels';

const ERROR_KEYS: Record<Exclude<FleetErrorText['code'], 'fleet-problem'>, TranslationKey> = {
  'not-for-linked-work': 'chat.fleet.error.notForLinkedWork',
  'not-for-outside-apps': 'chat.fleet.error.notForOutsideApps',
  'no-machine': 'chat.fleet.error.noMachine',
  'not-linked': 'chat.fleet.error.notLinked',
  'too-old': 'chat.fleet.error.tooOld',
  'approval-gone': 'chat.fleet.error.approvalGone',
  'not-offered': 'chat.fleet.error.notOffered',
  'tools-not-ready': 'chat.fleet.error.toolsNotReady',
  locked: 'chat.fleet.error.locked',
  'needs-update': 'chat.fleet.error.needsUpdate',
  'run-failed': 'chat.fleet.error.runFailed',
  'cut-off': 'chat.fleet.error.cutOff',
  'run-gone': 'chat.fleet.error.runGone',
  'stopped-there': 'chat.fleet.error.stoppedThere',
  'waits-there': 'chat.fleet.error.waitsThere',
  refused: 'chat.fleet.error.refused',
};

const RESULT_KEYS: Record<FleetResultText['code'], TranslationKey> = {
  'result-stayed': 'chat.fleet.resultStayed',
  'result-shortened': 'chat.fleet.resultShortened',
};

export interface FleetErrorWords {
  message: string;
  /** What to do next, or what the other machine gave as its reason, in its own words. */
  said?: string;
  /** FLUJO's own English words, for "Details". */
  details?: string;
}

/** The machine a failure is about, when a page can lead to it. */
export function machineOfError(text: FleetErrorText | undefined): MachineAway | undefined {
  if (!text?.machineId) return undefined;
  return { machineId: text.machineId, machine: 'machineName' in text ? text.machineName : undefined, code: text.code === 'fleet-problem' ? text.problem : undefined };
}

/** A Fleet model's failure in the person's language, or undefined for one this version has no words for. */
export function fleetErrorWords(text: FleetErrorText | undefined, t: Translator, locale: SupportedLocale): FleetErrorWords | undefined {
  if (!text) return undefined;
  if (text.code === 'fleet-problem') {
    const keys = PROBLEM_KEYS[text.problem];
    return keys && { message: text.machineName ? machineProblem(text.problem, text.machineName, t) : t(keys.message), said: [clockWords(text.clockAheadMs, text.machineName, t, locale), t(keys.action)].filter(Boolean).join(' '), details: text.said };
  }
  const key = ERROR_KEYS[text.code];
  if (!key) return undefined;
  const machine = 'machineName' in text ? text.machineName : '';
  const said = 'said' in text ? text.said : undefined;
  return {
    message: t(key, { machine, ...('version' in text ? { version: text.version } : {}) }),
    ...(said ? { said: t('chat.fleet.error.said', { machine, said }) } : {}),
  };
}

/** A tool result as the chat shows it: without the English line for the AI, which `note` says in the person's language. */
export function fleetResultWords(
  content: string,
  text: FleetResultText | undefined,
  t: Translator,
  formatNumber: (value: number) => string,
): { content: string; note?: string } {
  const key = text && RESULT_KEYS[text.code];
  if (!text || !key) return { content };
  if (text.code === 'result-stayed') return { content: '', note: t(key, { machine: text.machineName }) };
  const english = shortenedResultNote(text.dropped);
  return {
    content: content.endsWith(english) ? content.slice(0, -english.length) : content,
    note: t(key, { machine: text.machineName, characters: formatNumber(text.dropped) }),
  };
}

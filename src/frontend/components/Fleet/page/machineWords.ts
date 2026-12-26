import type { StatusState } from '@/frontend/components/ui';
import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { serverNow } from '@/frontend/services/serverClock';
import type { FleetAddressKind, FleetMachineView, FleetToldAction } from '@/shared/types/fleet';
import { STEP_LABELS } from '../cloudSteps';
import { isBuilding } from '../creations';
import { CONTROL_KEYS, PROVIDER_NAMES, STATE_KEYS, dollars, isOlderVersion, lastUsedAddress } from '../fleetText';
import { problemWords } from '../problemWords';

export type Words = Omit<ReturnType<typeof useI18n>, 'setLocale'>;

export interface Shown {
  /** Missing for what is neither good nor bad. */
  state?: StatusState;
  text: string;
  detail?: string;
}

const SYSTEM_NAMES: Record<string, string> = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' };

/** "win32-x64" is Windows. */
export function systemName(platform: string | undefined): string | undefined {
  if (!platform) return undefined;
  const [system] = platform.split('-');
  return Object.hasOwn(SYSTEM_NAMES, system) ? SYSTEM_NAMES[system] : platform;
}

const isToday = (at: Date) => at.toDateString() === new Date(serverNow()).toDateString();

/** "18:02", with the day when it was not today. */
export function clock(iso: string, { formatDate }: Pick<Words, 'formatDate'>): string {
  const at = new Date(iso);
  return formatDate(at, isToday(at) ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
}

/** "18:02" of today, else only the day. */
export function clockOrDay(iso: string, { formatDate }: Pick<Words, 'formatDate'>): string {
  const at = new Date(iso);
  return formatDate(at, isToday(at) ? { timeStyle: 'short' } : { dateStyle: 'medium' });
}

export const machineName = (machine: FleetMachineView, { t }: Pick<Words, 't'>): string =>
  machine.isThis ? t('machines.thisComputer') : machine.name;

const PLACES: Partial<Record<FleetAddressKind, TranslationKey>> = {
  network: 'machines.what.homeNetwork',
  tailnet: 'machines.what.tailscale',
  public: 'machines.what.internet',
};

function placeOf({ route, routes = [] }: FleetMachineView, { t }: Words): string | undefined {
  if (route === 'relay') return t('machines.what.relay');
  if (route !== 'direct') return undefined;
  const used = lastUsedAddress(routes);
  const place = PLACES[routes.find(({ address }) => address === used)?.kind ?? 'loopback'];
  return place && t(place);
}

export const hasNewer = ({ flujoVersion, newerVersion }: FleetMachineView, thisVersion: string | undefined): boolean =>
  Boolean(newerVersion) || isOlderVersion(flujoVersion, thisVersion);

/** What a machine is, in one line: "Linux · in the home network". */
export function machineWhat(machine: FleetMachineView, words: Words, thisVersion?: string): string {
  const { t } = words;
  const { kind, managed } = machine;
  const version = machine.flujoVersion && t('machines.what.version', { version: machine.flujoVersion });
  if (machine.isThis) return [machine.name, systemName(machine.platform), version].filter(Boolean).join(' · ');
  const parts = kind === 'desktop' || kind === 'server'
    ? [systemName(machine.platform), kind === 'server' && t('fleet.kind.server'), placeOf(machine, words)]
    : [
        kind === 'docker' ? t('machines.what.docker') : t('machines.what.rented', { provider: PROVIDER_NAMES[kind] }),
        managed && t(managed.power === 'always-on' ? 'machines.what.alwaysOn' : 'machines.what.sleeps'),
      ];
  return [
    ...parts,
    hasNewer(machine, thisVersion) && t('machines.what.newerVersion', { version: machine.flujoVersion ?? '' }),
  ].filter(Boolean).join(' · ');
}

function asleep({ cost }: FleetMachineView, words: Words): string {
  const { t } = words;
  const perMonth = cost?.sleepingPerMonthUsd;
  if (perMonth) return t('machines.state.asleepCosts', { amount: dollars(perMonth, words) });
  const isFree = perMonth === 0 || cost?.notes?.some(({ code }) => code === 'asleep-free' || code === 'runs-here');
  return t(isFree ? 'machines.state.asleepFree' : 'machines.state.asleep');
}

/** "Update: did not work", and why. */
export function didNotWork({ action, problem }: Required<FleetToldAction>, { t, locale }: Words): Shown {
  return { state: 'failed', text: t('machines.didNotWork', { what: t(CONTROL_KEYS[action]) }), detail: problemWords(problem, t, locale).title };
}

/** What a machine does now, or why it does not answer. `working`: how many chats work there, where that is known better. */
export function machineState(machine: FleetMachineView, words: Words, working = machine.resources?.runningChats ?? 0): Shown {
  const { t, tp, locale } = words;
  if (isBuilding(machine)) {
    return machine.state === 'failed'
      ? { state: 'failed', text: t('machines.state.notMade') }
      : { state: 'working', text: t(STEP_LABELS[machine.creation.step]) };
  }
  const { state, resources, problem, lastSeenAt } = machine;
  const from = machine.slowDescriptionAt ?? machine.asOf;
  const detail = from && t('machines.state.asOf', { time: clock(from, words) });
  if (state === 'online') {
    if (problem?.code === 'DISK_FULL') return { state: 'failed', text: problemWords(problem, t, locale).title, detail };
    if (working > 0) return { state: 'working', text: tp('machines.state.chats', working), detail };
    if (machine.slowDescriptionAt) return { text: t('machines.state.slow'), detail };
    if (problem && !machine.isThis) return { state: 'failed', text: problemWords(problem, t, locale).title };
    return resources && !machine.stillReading ? { text: t('machines.state.ready'), detail } : { text: t('machines.state.asking') };
  }
  if (state === 'sleeping') return { text: asleep(machine, words) };
  if (state === 'offline' || state === 'unknown') {
    if (state === 'unknown' && problem) return { state: 'failed', text: problemWords(problem, t, locale).title };
    if (state === 'unknown') return { text: t('machines.state.asking') };
    return { text: lastSeenAt ? t('machines.state.awaySince', { time: clockOrDay(lastSeenAt, words) }) : t('machines.state.away') };
  }
  if (state === 'failed') return { state: 'failed', text: problem ? problemWords(problem, t, locale).title : t(STATE_KEYS.failed) };
  return { state: 'working', text: t(STATE_KEYS[state]) };
}

import { useMemo } from 'react';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { useReading } from '@/frontend/hooks/useReading';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { groupAllowances } from '@/frontend/components/shared/AllowanceBar';
import { useNearTime } from '@/frontend/components/shared/allowanceWords';
import { usePlanReadings } from '@/frontend/components/shared/planReadings';
import { useGoneOf } from '@/frontend/hooks/useGone';
import type { GoneThing } from '@/shared/types/gone';
import { serverNow } from '@/frontend/services/serverClock';
import { fleetMachineOf } from '@/shared/fleetModels';
import { tightestLimit, type ModelAllowance } from '@/shared/types/model/allowance';
import type { Model } from '@/shared/types/model';
import type { DetectedSubscription, SubscriptionProvider } from '@/shared/types/model/subscriptions';
import { connectionOf, missingOf, needsNoKey } from '@/shared/types/model/connection';
import { sharedKeyName } from './KeyField';

export type TestOutcome = 'works' | 'noTools' | 'fails';

/** What FLUJO knows about one AI right now. Nothing is said about one FLUJO knows nothing about. */
export type ModelState =
  | { kind: 'left'; percent: number; until: string | null }
  | { kind: 'usedUp'; until: string | null }
  | { kind: 'signedOut'; provider: SubscriptionProvider }
  | { kind: 'noKey' }
  | { kind: 'keyRefused' }
  /** The machine it runs on is not connected any more. */
  | { kind: 'noMachine'; machine: GoneThing }
  | { kind: 'away'; text: string }
  | { kind: 'noAddress' }
  /** Something typed for its connection waits for the button that saves it. */
  | { kind: 'unsaved' }
  | { kind: 'works' }
  | { kind: 'noTools' }
  | { kind: 'fails' };

type BrokenState = Extract<ModelState, { kind: 'signedOut' | 'noKey' | 'keyRefused' | 'noAddress' | 'fails' }>;
const BROKEN: ReadonlySet<ModelState['kind']> = new Set<BrokenState['kind']>(['signedOut', 'noKey', 'keyRefused', 'noAddress', 'fails']);

/** The person has something to do before this AI answers. */
export const isBroken = (state: ModelState | undefined): state is BrokenState => state !== undefined && BROKEN.has(state.kind);

/** It cannot answer in a chat now. */
const CANNOT_ANSWER: ReadonlySet<ModelState['kind']> = new Set(['signedOut', 'noKey', 'keyRefused', 'noAddress', 'usedUp', 'noMachine', 'away']);

const PLAN_PROVIDERS = { claude: 'claude-subscription', chatgpt: 'codex', google: 'antigravity-cli' } as const;

export function stateOf(model: Model, { allowance, now, signIns, tested, goneMachines = [], away, sharedValues }: {
  allowance: ModelAllowance | undefined;
  now: number;
  signIns: readonly DetectedSubscription[];
  /** What the last test in this window said. */
  tested: TestOutcome | undefined;
  goneMachines?: readonly GoneThing[];
  /** What is said about it while its machine cannot be reached. */
  away?: string;
  sharedValues?: Readonly<Record<string, unknown>>;
}): ModelState | undefined {
  const machine = goneMachines.find(({ id }) => id === model.fleet?.machineId);
  if (machine) return { kind: 'noMachine', machine };
  if (away) return { kind: 'away', text: away };
  const shared = sharedValues && sharedKeyName(model.ApiKey);
  const sharedGone = Boolean(shared && !Object.hasOwn(sharedValues, shared));
  const effective = sharedGone ? { ...model, ApiKey: '' } : model;
  const missing = missingOf(effective);
  if (missing === 'address') return { kind: 'noAddress' };
  if (!sharedGone && model.keyRefused) return { kind: 'keyRefused' };
  if (tested === 'fails' || tested === 'noTools') return { kind: tested };
  if (missing === 'key' || (sharedGone && !needsNoKey(effective))) return { kind: 'noKey' };
  const connection = connectionOf(model);
  if (connection.kind === 'plan') {
    const [row] = allowance ? groupAllowances([allowance], now) : [];
    const limit = row && tightestLimit(row);
    if (limit) {
      const { remainingPercent: percent, resetAt: until } = limit;
      return percent > 0 ? { kind: 'left', percent, until } : { kind: 'usedUp', until };
    }
    const provider = PLAN_PROVIDERS[connection.plan];
    const usesSignInHere = !model.ApiKey?.trim();
    const signIn = signIns.find(item => item.provider === provider);
    if (usesSignInHere && signIn && !signIn.ready && (signIn.next === 'sign-in' || signIn.next === 'paste-token')) {
      return { kind: 'signedOut', provider };
    }
  }
  return tested && { kind: tested };
}

/** What is left of the plans, read again while the page is open. */
export function useModelStates(models: readonly Model[], signIns: readonly DetectedSubscription[], tested: Readonly<Record<string, TestOutcome>>) {
  const { rows, now } = usePlanReadings();
  const { globalEnvVars, isLoading } = useStorage();
  const sharedValues = isLoading ? undefined : globalEnvVars;
  const { gone: goneMachines } = useGoneOf('machine', models.flatMap(({ fleet }) => fleet?.machineId ?? []));
  const awayText = useAwayText(models.map(fleetMachineOf));
  return useMemo(() => {
    const plans = new Map(rows.map(row => [row.modelId, row]));
    return (model: Model) => stateOf(model, {
      allowance: plans.get(model.id), now, signIns, tested: tested[model.id], goneMachines, away: awayText(fleetMachineOf(model)), sharedValues,
    });
  }, [rows, now, signIns, tested, goneMachines, awayText, sharedValues]);
}

const NOT_TESTED: Readonly<Record<string, TestOutcome>> = {};
const NOTHING_FOUND: readonly DetectedSubscription[] = [];

/** Why an AI cannot answer now, in words. Nothing about one that can. */
export function useWhyNoAnswer(models: readonly Model[]): (model: Model) => string | undefined {
  const found = useReading('found', useSetupServices().subscriptions);
  const stateOfNow = useModelStates(models, found.value ?? NOTHING_FOUND, NOT_TESTED);
  const textOf = useStateText();
  return model => {
    const state = stateOfNow(model);
    return state && CANNOT_ANSWER.has(state.kind) ? textOf(state) : undefined;
  };
}

/** "until Friday", "until 14:00": as near as a person thinks of it. */
export function useStateText(): (state: ModelState, now?: number) => string {
  const { t, formatNumber } = useI18n();
  const nearTime = useNearTime();
  return (state, now = serverNow()) => {
    if (state.kind === 'away') return state.text;
    if (state.kind !== 'left' && state.kind !== 'usedUp') return t(`aiModels.state.${state.kind}`);
    const percent = state.kind === 'left' ? formatNumber(state.percent / 100, { style: 'percent', maximumFractionDigits: 0 }) : '';
    if (!state.until) return t(`aiModels.state.${state.kind}`, { percent });
    const { unit, text } = nearTime(state.until, now);
    return t(`aiModels.state.${state.kind}Until${unit}`, { percent, time: text, day: text });
  };
}

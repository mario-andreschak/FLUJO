import { useEffect, useMemo } from 'react';
import { useAllowance } from '@/frontend/contexts/AllowanceContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { groupAllowances } from '@/frontend/components/shared/AllowanceBar';
import { isSubscriptionAllowance, modelAllowancePercent, type ModelAllowance } from '@/shared/types/model/allowance';
import type { Model } from '@/shared/types/model';
import type { DetectedSubscription, SubscriptionProvider } from '@/shared/types/model/subscriptions';
import { connectionOf } from './modelFacts';

/** What FLUJO knows about one AI right now. Nothing is said about one FLUJO knows nothing about. */
export type ModelState =
  | { kind: 'left'; percent: number; until: string | null }
  | { kind: 'usedUp'; until: string | null }
  | { kind: 'signedOut'; provider: SubscriptionProvider }
  | { kind: 'noKey' }
  | { kind: 'works' }
  | { kind: 'fails' };

const PLAN_PROVIDERS = { claude: 'claude-subscription', chatgpt: 'codex', google: 'antigravity-cli' } as const;

export function stateOf(model: Model, { allowance, now, signIns, tested }: {
  allowance: ModelAllowance | undefined;
  now: number;
  signIns: readonly DetectedSubscription[];
  /** What the last test in this window said. */
  tested: boolean | undefined;
}): ModelState | undefined {
  if (tested === false) return { kind: 'fails' };
  const connection = connectionOf(model);
  if (connection.kind === 'key' && connection.isMissing) return { kind: 'noKey' };
  if (connection.kind === 'plan') {
    const [row] = allowance ? groupAllowances([allowance], now) : [];
    const percent = row ? modelAllowancePercent(row) : null;
    if (percent !== null) {
      const until = row.windows.find(window => window.remainingPercent === percent)?.resetAt ?? null;
      return percent > 0 ? { kind: 'left', percent, until } : { kind: 'usedUp', until };
    }
    const provider = PLAN_PROVIDERS[connection.plan];
    const usesSignInHere = !model.ApiKey?.trim();
    const signIn = signIns.find(item => item.provider === provider);
    if (usesSignInHere && signIn && !signIn.ready && (signIn.next === 'sign-in' || signIn.next === 'paste-token')) {
      return { kind: 'signedOut', provider };
    }
  }
  return tested ? { kind: 'works' } : undefined;
}

/** What is left of the plans, read again while the page is open. */
export function useModelStates(signIns: readonly DetectedSubscription[], tested: Readonly<Record<string, boolean>>) {
  const { snapshot, now, observe, ensureFresh } = useAllowance();
  const rows = useMemo(() => new Map((snapshot?.models ?? []).map(row => [row.modelId, row])), [snapshot]);
  useEffect(() => observe(), [observe]);
  useEffect(() => {
    const plans = [...rows.values()].filter(row => !row.policyModelIds && isSubscriptionAllowance(row)).map(({ modelId }) => modelId);
    if (plans.length) void ensureFresh(plans);
  }, [rows, now, ensureFresh]);
  return useMemo(
    () => (model: Model) => stateOf(model, { allowance: rows.get(model.id), now, signIns, tested: tested[model.id] }),
    [rows, now, signIns, tested],
  );
}

const DAY_MS = 86_400_000;

/** "until Friday", "until 14:00": as near as a person thinks of it. */
export function useStateText(): (state: ModelState, now?: number) => string {
  const { t, formatDate, formatNumber } = useI18n();
  return (state, now = Date.now()) => {
    if (state.kind !== 'left' && state.kind !== 'usedUp') return t(`aiModels.state.${state.kind}`);
    const percent = state.kind === 'left' ? formatNumber(state.percent / 100, { style: 'percent', maximumFractionDigits: 0 }) : '';
    if (!state.until) return t(`aiModels.state.${state.kind}`, { percent });
    const away = Date.parse(state.until) - now;
    if (away < DAY_MS) {
      return t(`aiModels.state.${state.kind}UntilTime`, { percent, time: formatDate(state.until, { timeStyle: 'short' }) });
    }
    const day = formatDate(state.until, away < 6 * DAY_MS ? { weekday: 'long' } : { day: 'numeric', month: 'long' });
    return t(`aiModels.state.${state.kind}UntilDay`, { percent, day });
  };
}

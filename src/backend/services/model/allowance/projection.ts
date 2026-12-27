import type { Model } from '@/shared/types/model/model';
import type { AllowanceSnapshot, ModelAllowance, AllowanceFailureReason } from '@/shared/types/model/allowance';
import { currentAllowanceWindows, isAllowanceOutdated } from '@/shared/types/model/allowance';
import { passedOnTo } from '@/shared/types/model/passedOn';
import { resolveModelAdapter } from '@/shared/types/model/provider';

/** Subscription CLIs signed in with the user's own account rather than an API key. */
export function allowancePlanProvider(model: Model): 'claude' | 'codex' | 'antigravity' | undefined {
  if (model.fallbackPolicy) return undefined;
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  if (adapter === 'claude-cli') return 'claude';
  if (adapter === 'codex-cli' && !model.ApiKey) return 'codex';
  if (adapter === 'antigravity-cli' && !model.ApiKey) return 'antigravity';
  return undefined;
}

/** An Ollama address that cannot be read never counts as this computer. */
function runsHere(model: Model): boolean {
  const { provider, baseUrl } = model;
  if (provider !== 'ollama' || passedOnTo(model)) return false;
  const address = baseUrl || 'http://localhost:11434';
  return URL.canParse(address) && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(address).hostname.toLowerCase());
}

export function modelBilling(model: Model): NonNullable<ModelAllowance['billing']> {
  if (allowancePlanProvider(model)) return 'subscription';
  return runsHere(model) ? 'local' : 'api';
}

export function projectModelAllowance(model: Model, accountGroup: string | undefined,
  snapshot: AllowanceSnapshot | undefined, now = Date.now()): ModelAllowance {
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  const plan = allowancePlanProvider(model);
  const provider = plan ?? (adapter === 'claude-cli' ? 'claude' : adapter === 'codex-cli' ? 'codex' : model.provider ?? 'unknown');
  // Antigravity uses a Google account plan, but has no usage reading FLUJO can use.
  const supported = plan === 'claude' || plan === 'codex';
  const base: ModelAllowance = {
    modelId: model.id, modelName: model.displayName || model.name, provider,
    billing: modelBilling(model),
    ...(model.fallbackPolicy ? { policyModelIds: [...model.fallbackPolicy.modelIds] } : {}),
    accountGroup, status: supported ? 'unknown' : 'unavailable',
    observedAt: snapshot?.observedAt ?? null, source: snapshot?.source ?? null,
    windows: [], reason: supported ? 'not-observed' : 'unsupported',
  };
  if (!supported || !snapshot) return base;
  base.windows = currentAllowanceWindows(snapshot.windows, now).filter(window => {
    if (!window.modelFamily) return true;
    const family = window.modelFamily.toLowerCase();
    const namedFamily = ['sonnet', 'opus', 'haiku'].find(name => family.includes(name));
    return model.name.toLowerCase().includes(namedFamily ?? family);
  });
  const available = base.windows.some(window => window.remainingPercent !== null);
  const outdated = isAllowanceOutdated(snapshot.observedAt, now);
  const expired = outdated
    || base.windows.some(window => window.resetAt !== null && Date.parse(window.resetAt) <= now);
  // A reading with no window for this model (say, only an Opus limit) says
  // nothing about this model yet; it does not make the account unreadable.
  const current = available && !outdated;
  base.status = current ? 'available' : !base.windows.length ? 'unknown' : expired ? 'stale' : 'unknown';
  base.reason = current ? undefined : !base.windows.length ? 'not-observed' : expired ? 'expired' : 'collection-failed';
  return base;
}

/**
 * Lays the account's last failed check over its projected row. A reading that
 * was made before stays on screen with its age. A refused usage page is no failure while
 * another current reading exists: it is a known limit of that login.
 */
export function applyAllowanceFailure(row: ModelAllowance,
  failure: { reason: AllowanceFailureReason; retryAt?: string } | undefined): ModelAllowance {
  if (!failure) return row;
  row.retryAt = failure.retryAt;
  if (row.status === 'unknown' || row.status === 'stale') {
    row.refreshFailed = true;
    row.reason = failure.reason;
  } else if (failure.reason !== 'usage-permission') row.refreshFailed = true;
  return row;
}

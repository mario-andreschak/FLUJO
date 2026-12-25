import { modelService } from '@/backend/services/model';
import { resolveAndDecryptApiKey } from '@/backend/services/model/encryption';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import type { Model } from '@/shared/types/model/model';
import { allowanceLevel, modelAllowancePercent, type ModelAllowance, type WorkspaceAllowance } from '@/shared/types/model/allowance';
import { allowanceAccountKey, readAllowanceSnapshot, recordAllowanceSnapshot, recordAllowanceFailure, allowanceRefreshFailure, isReadingDue } from './store';
import { projectModelAllowance, applyAllowanceFailure, allowancePlanProvider } from './projection';
import { allowanceEntityModels } from './entities';
import { collectCodexAllowance, readCodexAllowanceAccountKey } from './codex';
import { collectClaudeAccountAllowance, ClaudeAllowanceError } from './claudeAccount';
import { hostedCustomerModelRefusal } from '@/backend/services/security/hostedCustomer';
import { placeOfModel } from '@/backend/services/sharedValues/places';

const refreshes = new Map<string, Promise<void>>();

async function savedModels(): Promise<Model[]> {
  const result = await modelService.listModels();
  if (!result.success || !result.models) throw new Error('allowance_models_unavailable');
  return result.models;
}

async function allowanceOf(models: readonly Model[]): Promise<ModelAllowance[]> {
  const hasCodexSubscription = models.some(model => !model.fallbackPolicy
    && resolveModelAdapter(model.provider, model.adapter) === 'codex-cli' && !model.ApiKey);
  const codexKey = hasCodexSubscription ? await readCodexAllowanceAccountKey().catch(() => undefined) : undefined;
  const credentials = new Map<string, Promise<string | null>>();
  const rows = [];
  for (const model of models) {
    const plan = allowancePlanProvider(model);
    let accountKey: string | undefined;
    if (plan === 'claude') {
      let resolved = credentials.get(model.ApiKey);
      if (!resolved) {
        resolved = resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model)).catch(() => null);
        credentials.set(model.ApiKey, resolved);
      }
      const credential = await resolved;
      if (credential) accountKey = allowanceAccountKey('claude', credential);
    } else if (plan === 'codex') {
      accountKey = codexKey;
    } else if (plan === 'antigravity') {
      // Every Antigravity model without a key uses the one host login.
      accountKey = allowanceAccountKey('antigravity', 'host-login');
    }
    const row = projectModelAllowance(model, accountKey, accountKey ? readAllowanceSnapshot(accountKey) : undefined);
    rows.push(applyAllowanceFailure(row, accountKey ? allowanceRefreshFailure(accountKey) : undefined));
  }
  return rows;
}

/** GET only projects observations; it never starts a CLI or contacts a provider. */
export async function workspaceAllowance(): Promise<WorkspaceAllowance> {
  return { models: await allowanceOf(await savedModels()), entities: await allowanceEntityModels(), observedAt: new Date().toISOString() };
}

/** Whether the last reading of this AI's plan says that little is left. */
export async function isPlanNearlyUsedUp(model: Model): Promise<boolean> {
  const left = modelAllowancePercent((await allowanceOf([model]))[0]);
  return left !== null && allowanceLevel(left) === 'critical';
}

/**
 * Account telemetry only, never a model test or completion. A check goes on when the page that asked for it is
 * closed, because the other pages wait for the same one. `onlyOutdated` is what a page asks for by itself: an
 * account another page has just asked about is left alone.
 */
export async function refreshWorkspaceAllowance(signal?: AbortSignal, modelIds?: string[], { onlyOutdated = false } = {}): Promise<WorkspaceAllowance> {
  const catalogue = await savedModels();
  const requested = new Set<string>();
  const expand = (ids: string[]) => {
    for (const id of ids) {
      if (requested.has(id)) continue;
      requested.add(id);
      const policy = catalogue.find(model => model.id === id)?.fallbackPolicy;
      if (policy) expand(policy.modelIds);
    }
  };
  if (modelIds) expand(modelIds);
  // A hosted FLUJO never starts Claude Code or Codex, not even to read an account's usage.
  const models = (modelIds ? catalogue.filter(model => requested.has(model.id)) : catalogue)
    .filter(model => !hostedCustomerModelRefusal(model));
  const tasks = new Map<string, () => Promise<void>>();
  const claude = models.filter(model => !model.fallbackPolicy && resolveModelAdapter(model.provider, model.adapter) === 'claude-cli');
  for (const model of new Map(claude.map(item => [item.ApiKey, item])).values()) {
    const credential = await resolveAndDecryptApiKey(model.ApiKey, placeOfModel(model)).catch(() => null);
    if (!credential) continue;
    const key = allowanceAccountKey('claude', credential);
    tasks.set(key, async () => { recordAllowanceSnapshot(key, await collectClaudeAccountAllowance(credential)); });
  }
  if (models.some(model => !model.fallbackPolicy && resolveModelAdapter(model.provider, model.adapter) === 'codex-cli' && !model.ApiKey)) {
    const key = await readCodexAllowanceAccountKey().catch(() => undefined);
    if (key) tasks.set(key, async () => {
      const result = await collectCodexAllowance();
      recordAllowanceSnapshot(result.accountKey, result.snapshot);
    });
  }
  // Account failures are independent. One failed provider must not erase the
  // other provider's reading; concurrent cards share the same account collection.
  const queue = [...tasks.entries()];
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    for (let task = queue.shift(); task; task = queue.shift()) {
      if (signal?.aborted) break;
      const [key, collect] = task;
      if (onlyOutdated && !isReadingDue(key)) continue;
      // Only a provider's own rate-limit deadline blocks a check; a usage-permission
      // recheck time paces automatic checks in the UI, never an explicit one.
      const failure = allowanceRefreshFailure(key);
      if (failure?.reason === 'rate-limited' && failure.retryAt && Date.parse(failure.retryAt) > Date.now()) continue;
      let pending = refreshes.get(key);
      if (!pending) {
        pending = collect().catch(error => {
          recordAllowanceFailure(key, error instanceof ClaudeAllowanceError ? error.reason : 'collection-failed', error instanceof ClaudeAllowanceError ? error.retryAt : undefined);
        })
          .finally(() => refreshes.delete(key));
        refreshes.set(key, pending);
      }
      await pending;
    }
  }));
  return workspaceAllowance();
}

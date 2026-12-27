import type { AppInBackup, ModelInBackup } from '@/backend/services/workspace/backupExport';
import { lacksItsFiles } from '@/backend/services/mcp/appInstallations';
import { currentAppNames } from '@/backend/services/mcp/appNames';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { loadStoredModels, withStoredModelIds } from '@/backend/services/model/storedModels';
import { detectSubscriptions } from '@/backend/services/model/subscriptionDetection';
import type { StillNeeded } from '@/shared/types/backup';
import type { MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { connectionOf, missingOf } from '@/shared/types/model/connection';
import { sameKeyDestination } from '@/shared/types/model/keyDestination';
import { StorageKey } from '@/shared/types/storage';
import { missingRequiredValues, missingStart } from '@/utils/mcp/values';
import { loadItem } from '@/utils/storage/backend';
import { isRecord } from './layout';

/** A backup knows no sign-in, so these AIs work only where Claude Code or Codex is signed in already. */
async function plansWithoutSignIn(): Promise<ReadonlySet<string>> {
  const plans = { 'claude-subscription': 'claude', codex: 'chatgpt', 'antigravity-cli': 'google' } as const;
  return new Set((await detectSubscriptions()).filter(({ ready, next }) => !ready && next !== 'check-sign-in').map(({ provider }) => plans[provider]));
}

async function ofModels(archived: ModelInBackup[]): Promise<StillNeeded[]> {
  const described = withStoredModelIds(archived as Model[]).models;
  const archivedById = new Map(described.map(model => [model.id, model as Model & ModelInBackup]));
  const ids = new Set(archivedById.keys());
  const back = (await loadStoredModels()).models.filter(({ id }) => ids.has(id));
  const planOf = (model: Model) => { const connection = connectionOf(model); return connection.kind === 'plan' && !model.ApiKey ? connection.plan : undefined; };
  const signedOut = back.some(planOf) ? await plansWithoutSignIn() : new Set();
  return back.flatMap(model => {
    const archivedModel = archivedById.get(model.id);
    const what = !model.ApiKey?.trim() && archivedModel?.keyWasSet && sameKeyDestination(model, archivedModel)
      ? 'key' : missingOf(model) ?? (signedOut.has(planOf(model) ?? '') ? 'sign-in' : undefined);
    return what ? [{ selection: 'models', name: model.displayName || model.name, what }] : [];
  });
}

async function ofApps(archived: Record<string, AppInBackup>, madeAt: number): Promise<StillNeeded[]> {
  const saved = await loadItem<Record<string, MCPServerConfig>>(StorageKey.MCP_SERVERS, {});
  const [now, shown] = await Promise.all([currentAppNames(Object.keys(archived), madeAt), shownAppNames()]);
  return (await Promise.all(Object.entries(archived).filter(([, app]) => isRecord(app)).map(async ([nameThen, { signedIn }]): Promise<StillNeeded[]> => {
    const name = now.get(nameThen) ?? nameThen;
    if (!Object.hasOwn(saved, name) || saved[name].disabled) return [];
    const app = { ...saved[name], transport: saved[name].transport ?? 'stdio' } as MCPServerConfig;
    const what = await lacksItsFiles(app) ? 'files' : missingStart(app) ?? (missingRequiredValues(app).length > 0 ? 'key'
      : signedIn && !(app as MCPStreamableConfig).oauthTokens ? 'sign-in' : undefined);
    return what ? [{ selection: 'mcpServers', name: shown.get(name) ?? name, what }] : [];
  }))).flat();
}

async function ofValues(archived: object): Promise<StillNeeded[]> {
  const saved = await loadItem<Record<string, unknown>>(StorageKey.GLOBAL_ENV_VARS, {});
  return Object.keys(archived).filter(name => Object.hasOwn(saved, name) && (isRecord(saved[name]) ? saved[name].value : saved[name]) === '')
    .map(name => ({ selection: 'globalEnvVars', name, what: 'key' }));
}

/** What a person has to do until everything that came back works again, because a backup holds no keys. */
export async function stillNeeded(archived: Readonly<Partial<Record<StorageKey, unknown>>>, madeAt: number): Promise<StillNeeded[]> {
  const { [StorageKey.MODELS]: models, [StorageKey.MCP_SERVERS]: apps, [StorageKey.GLOBAL_ENV_VARS]: values } = archived;
  return (await Promise.all([
    Array.isArray(models) ? ofModels(models.filter(isRecord) as ModelInBackup[]) : [],
    isRecord(apps) ? ofApps(apps as Record<string, AppInBackup>, madeAt) : [],
    isRecord(values) ? ofValues(values) : [],
  ])).flat();
}

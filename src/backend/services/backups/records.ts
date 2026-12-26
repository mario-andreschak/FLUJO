import pick from 'lodash/pick';
import { flowService } from '@/backend/services/flow';
import { deleteFlowAndMoveUses } from '@/backend/services/flow/flowDeletion';
import { agentAsNow, currentAppNames } from '@/backend/services/mcp/appNames';
import { deleteMcpServerAndMoveUses } from '@/backend/services/mcp/serverDeletion';
import { putServerConfigs } from '@/backend/services/mcp/serverConfigRestore';
import { modelService } from '@/backend/services/model';
import { putModels } from '@/backend/services/model/restoredModels';
import { withStoredModelIds } from '@/backend/services/model/storedModels';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { clearItem, inItemTurn, loadItemForBackup, saveItem } from '@/utils/storage/backend';
import { STORAGE_KEYS, isRecord } from './layout';

type Records = Record<string, unknown>;

/** What a backup brings back besides chats, one by one, so that it can be compared and taken back. */
interface Kind {
  /** What a backup holds of it, by the same names as `read`. */
  inBackup(stored: unknown, key: StorageKey): string[];
  read(): Promise<Records>;
  put(records: Records): Promise<unknown>;
  /** Records from that time with the names their apps have now. */
  asNow?(records: Records, at: number): Promise<Records>;
  /** Takes away what was not here before. It goes the same way as when a person deletes it. */
  remove(name: string): Promise<unknown>;
}

const byId = (items: readonly { id: string }[]): Records => Object.fromEntries(items.map(item => [item.id, item]));
const idsIn = (stored: unknown) => (Array.isArray(stored) ? stored : []).flatMap(item => isRecord(item) && typeof item.id === 'string' ? [item.id] : []);
const namesIn = (stored: unknown) => isRecord(stored) ? Object.keys(stored) : [];

function isGone(outcome: { status: string; error?: string }): void {
  if (outcome.status !== 'deleted' && outcome.status !== 'not-found') throw new Error(outcome.error ?? outcome.status);
}

const isModel = (item: unknown): item is Model => isRecord(item) && typeof item.name === 'string';

const wholeItems = (keys: readonly StorageKey[]): Kind => ({
  inBackup: (_stored, key) => [key],
  read: async () => Object.fromEntries((await Promise.all(keys.map(async key => [key, await loadItemForBackup<unknown>(key, null)] as const))).filter(([, value]) => value !== null)),
  put: records => Promise.all(Object.entries(records).map(([key, value]) => saveItem(key as StorageKey, value))),
  remove: key => clearItem(key as StorageKey),
});

export const RECORDS: Readonly<Record<string, Kind>> = {
  models: {
    inBackup: stored => withStoredModelIds((Array.isArray(stored) ? stored : []).filter(isModel)).models.map(({ id }) => id),
    read: async () => byId(withStoredModelIds(await loadItemForBackup<Model[]>(StorageKey.MODELS, [])).models),
    put: records => putModels(Object.values(records) as Model[]),
    remove: id => modelService.deleteModel(id),
  },
  mcpServers: {
    inBackup: namesIn,
    read: () => loadItemForBackup<Records>(StorageKey.MCP_SERVERS, {}),
    put: records => putServerConfigs(records as Record<string, MCPServerConfig>),
    async asNow(records, at) {
      const [names, saved] = await Promise.all([currentAppNames(Object.keys(records), at), this.read()]);
      return Object.fromEntries(Object.entries(records).map(([nameThen, app]) => {
        const name = names.get(nameThen) ?? nameThen;
        return [name, { ...app as MCPServerConfig, ...pick(saved[name], ['name', 'givenName', 'formerNames', 'nameSince']) }];
      }));
    },
    remove: name => deleteMcpServerAndMoveUses(name, null, null).then(isGone),
  },
  flows: {
    inBackup: idsIn,
    read: async () => byId(await flowService.loadFlowsForBackup()),
    put: records => flowService.restoreFlows(Object.values(records) as Flow[]),
    asNow: async (records, at) => byId(await Promise.all((Object.values(records) as Flow[]).map(flow => agentAsNow(flow, at)))),
    remove: id => deleteFlowAndMoveUses(id, null, null).then(isGone),
  },
  automations: {
    inBackup: idsIn,
    read: async () => byId(await getSchedulerService().saved()),
    put: records => getSchedulerService().putSaved(Object.values(records) as PlannedExecution[]),
    remove: id => getSchedulerService().delete(id),
  },
  settings: wholeItems(STORAGE_KEYS.settings),
  chatHistory: wholeItems(STORAGE_KEYS.chatHistory),
  globalEnvVars: {
    inBackup: namesIn,
    read: () => loadItemForBackup<Records>(StorageKey.GLOBAL_ENV_VARS, {}),
    put: records => inItemTurn(StorageKey.GLOBAL_ENV_VARS, async save => save({ ...await loadItemForBackup<Records>(StorageKey.GLOBAL_ENV_VARS, {}), ...records })),
    remove: name => inItemTurn(StorageKey.GLOBAL_ENV_VARS, async save => {
      const { [name]: _gone, ...values } = await loadItemForBackup<Records>(StorageKey.GLOBAL_ENV_VARS, {});
      void _gone;
      await save(values);
    }),
  },
};

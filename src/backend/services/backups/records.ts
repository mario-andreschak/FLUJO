import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';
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
import { clearItem, inItemTurn, loadItemForBackup } from '@/utils/storage/backend';
import { STORAGE_KEYS, isRecord } from './layout';

type Records = Record<string, unknown>;

/** What a backup brings back besides chats, one by one, so that it can be compared and taken back. */
interface Kind {
  /** What a backup holds of it, by the same names as `read`. */
  inBackup(stored: unknown, key: StorageKey): string[];
  namesOf?(name: string, record: unknown): string[];
  read(): Promise<Records>;
  put(records: Records): Promise<unknown>;
  /** Records from that time with the names their apps have now, and with what FLUJO alone keeps up to date in them. */
  asNow?(records: Records, at: number): Promise<Records>;
  /** Without it, everything counts. */
  isSame?(one: unknown, other: unknown): boolean;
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

/** An agent and an automation carry the time of their last save, also of one that changed nothing. */
const isSameButForTheTime = (one: unknown, other: unknown) => isEqual(omit(one as object, 'updatedAt'), omit(other as object, 'updatedAt'));

/** What FLUJO writes into an app by itself: its names, where it came from, and a sign-in, which gets new secrets all the time. */
const KEPT_IN_AN_APP = [
  'name', 'givenName', 'formerNames', 'nameSince',
  'source', 'oauthTokens', 'oauthClientInformation', 'oauthCodeVerifier', 'oauthState', 'oauthStateWorkspace', 'oauthStateCreatedAt', 'oauthStateDiscovery', 'authorizationUrl',
];

function settingIn(name: string): [StorageKey, string | undefined] {
  const at = name.indexOf('/');
  return at < 0 ? [name as StorageKey, undefined] : [name.slice(0, at) as StorageKey, name.slice(at + 1)];
}
const settingsOf = (key: StorageKey, stored: unknown): Records =>
  isRecord(stored) ? Object.fromEntries(Object.entries(stored).map(([field, value]) => [`${key}/${field}`, value])) : stored === null ? {} : { [key]: stored };

/** Every setting by itself, so that one a person changed since does not keep the others as well. */
const settingsIn = (keys: readonly StorageKey[]): Kind => ({
  inBackup: (stored, key) => Object.keys(settingsOf(key, stored)),
  read: async () => Object.assign({}, ...await Promise.all(keys.map(async key => settingsOf(key, await loadItemForBackup<unknown>(key, null))))) as Records,
  async put(records) {
    for (const [name, value] of Object.entries(records)) {
      const [key, field] = settingIn(name);
      await inItemTurn(key, async save => save(field === undefined ? value : { ...await loadItemForBackup<Records>(key, {}), [field]: value }));
    }
  },
  async remove(name) {
    const [key, field] = settingIn(name);
    const isLast = field === undefined || await inItemTurn(key, async save => {
      const others = omit(await loadItemForBackup<Records>(key, {}), [field]);
      await save(others);
      return Object.keys(others).length === 0;
    });
    if (isLast) await clearItem(key);
  },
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
    namesOf: (name, record) => [
      name,
      ...(isRecord(record) && Array.isArray(record.formerNames)
        ? record.formerNames.flatMap(former => isRecord(former) && typeof former.name === 'string' ? [former.name] : [])
        : []),
    ],
    read: () => loadItemForBackup<Records>(StorageKey.MCP_SERVERS, {}),
    put: records => putServerConfigs(records as Record<string, MCPServerConfig>),
    async asNow(records, at) {
      const [names, saved] = await Promise.all([currentAppNames(Object.keys(records), at), this.read()]);
      return Object.fromEntries(Object.entries(records).map(([nameThen, app]) => {
        const name = names.get(nameThen) ?? nameThen;
        return [name, { ...omit(app as MCPServerConfig, KEPT_IN_AN_APP), ...pick(saved[name], KEPT_IN_AN_APP) }];
      }));
    },
    remove: name => deleteMcpServerAndMoveUses(name, null, null).then(isGone),
  },
  flows: {
    inBackup: idsIn,
    read: async () => byId(await flowService.loadFlowsForBackup()),
    put: records => flowService.restoreFlows(Object.values(records) as Flow[]),
    asNow: async (records, at) => byId(await Promise.all((Object.values(records) as Flow[]).map(flow => agentAsNow(flow, at)))),
    isSame: isSameButForTheTime,
    remove: id => deleteFlowAndMoveUses(id, null, null).then(isGone),
  },
  automations: {
    inBackup: idsIn,
    read: async () => byId(await getSchedulerService().saved()),
    put: records => getSchedulerService().putSaved(Object.values(records) as PlannedExecution[]),
    isSame: isSameButForTheTime,
    remove: id => getSchedulerService().delete(id),
  },
  settings: settingsIn(STORAGE_KEYS.settings),
  chatHistory: settingsIn(STORAGE_KEYS.chatHistory),
  globalEnvVars: {
    inBackup: namesIn,
    read: () => loadItemForBackup<Records>(StorageKey.GLOBAL_ENV_VARS, {}),
    put: records => inItemTurn(StorageKey.GLOBAL_ENV_VARS, async save => save({ ...await loadItemForBackup<Records>(StorageKey.GLOBAL_ENV_VARS, {}), ...records })),
    remove: name => inItemTurn(StorageKey.GLOBAL_ENV_VARS, async save => {
      await save(omit(await loadItemForBackup<Records>(StorageKey.GLOBAL_ENV_VARS, {}), [name]));
    }),
  },
};

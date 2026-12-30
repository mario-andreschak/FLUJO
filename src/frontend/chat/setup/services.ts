'use client';

import isEmpty from 'lodash/isEmpty';
import { createContext, useContext } from 'react';
import { FLEET_API } from '@/frontend/components/Fleet/api';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import type { ProjectAction, ProjectInfo } from './projects';
import { encryptionStatusOfThisPage } from '@/frontend/utils/encryptionStatus';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { request } from '@/frontend/utils/request';
import { shownServerName } from '@/frontend/utils/shownServerName';
import { serverIsUsable } from '@/shared/config/mcpIdleClose';
import { machineOfAppRelayUrl } from '@/shared/fleetModels';
import type { FleetDirectoryEntry, FleetOffers, LinkedMachine } from '@/shared/types/fleet';
import type { ChatSetup, NewChat } from '@/shared/types/chatPage';
import { MEMORY_UPKEEP_ROLE } from '@/shared/types/enduringAgent';
import type { Model } from '@/shared/types/model';
import { withListedCapabilities } from '@/shared/types/model/listedCapabilities';
import { getConversationModelCapabilities } from '@/shared/types/model/overrides';
import { resolveModelAdapter, type ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { ownStepName } from '@/utils/shared/stepNames';
import type { Answerer } from './answerers';
import { allModels, createConnecting, type Connecting } from './connecting';
import { jsonOf, post } from './http';

export interface AgentChoice {
  id: string;
  name: string;
  description?: string;
  /** Where it stands on the page of the agents. */
  folder?: string;
  /** The address of a picture of it. */
  picture?: string;
}

export interface AppChoice {
  server: string;
  name: string;
  /** The app is connected, but it cannot be used before the person did something on the Apps page. */
  needsAttention: boolean;
  /** The other machine it runs on. */
  machineId?: string;
}

export interface ToolChoice {
  name: string;
  description?: string;
}

/** Where an agent can start: one of its steps, or what an agent with memory can do. */
export interface StartChoice {
  id: string;
  /** Empty when nobody named the step. */
  name: string;
  kind?: string;
}

export interface FolderContent {
  path: string;
  parent: string | null;
  home: string;
  drives: string[];
  folders: Array<{ name: string; path: string }>;
  /** The names of the files in it. */
  files: string[];
}

/** An AI or agent another machine shares that nobody uses here yet. */
export interface SharedChoice extends Pick<FleetOffers['models'][number], 'name' | 'callAs' | 'payment'> {
  kind: 'model' | 'agent';
  machineId: string;
  machineName: string;
}

/** What the setup of a chat asks this installation for. */
export interface SetupServices extends Connecting {
  /** What a new chat of this person begins with. FLUJO looks after what they chose there already. */
  newChat(chosen?: Partial<Pick<ChatSetup, 'answerer' | 'folder'>>): Promise<NewChat>;
  /** New chats begin with the AI for new chats again, not with who answered the last one. */
  forgetLastAnswerer(): Promise<void>;
  agents(): Promise<AgentChoice[]>;
  agentsWithMemory(): Promise<AgentChoice[]>;
  startsOf(answerer: Answerer): Promise<StartChoice[]>;
  /** What one can set for this AI, as far as its saved entry says it. */
  optionsOf(aiId: string): Promise<ModelConfigurationCapabilities>;
  /** The same with what the program of its sign-in lists, which can take a while. */
  listedOptionsOf(aiId: string): Promise<ModelConfigurationCapabilities>;
  /** What the linked machines that are on share and nobody uses here yet. */
  sharedByMachines(): Promise<SharedChoice[]>;
  apps(): Promise<AppChoice[]>;
  toolsOf(server: string): Promise<ToolChoice[]>;
  projects(): Promise<ProjectInfo[]>;
  /** Whether a chat can work in this folder. */
  folderState(path: string): Promise<Pick<ProjectInfo, 'missing' | 'agentsCanWork'>>;
  /** The projects as they are then, and the separate copy when one was made. */
  changeProjects(action: ProjectAction, values: Record<string, unknown>): Promise<{ projects: ProjectInfo[]; worktree?: string }>;
  folder(path: string): Promise<FolderContent>;
  /** The same `creationId` makes no second agent, for trying again after an answer that got lost. */
  saveAsAgent(creationId: string, name: string, setup: Omit<ChatSetup, 'level'>): Promise<AgentChoice>;
  keysHaveNoPassword(): Promise<boolean>;
}

const NEW_CHAT = '/v1/chat/new-chat';
const RUNNABLE_STEPS = new Set(['process', 'subflow']);

export function createSetupServices(): SetupServices {
  const listedByProvider = async (model: Model) => {
    const adapter = resolveModelAdapter(model.provider, model.adapter);
    if (model.fallbackPolicy || (adapter !== 'codex-cli' && adapter !== 'antigravity-cli')) return undefined;
    const listed = await modelService.fetchProviderModels(model.baseUrl ?? '', model.id, undefined, undefined, adapter, true);
    return listed.find(candidate => candidate.id === model.name);
  };
  const optionsOf = async (aiId: string, listed: (model: Model) => ReturnType<typeof listedByProvider>) => {
    const models = await allModels();
    const model = models.find(({ id }) => id === aiId);
    if (!model) return { maxOutputTokens: false };
    return withListedCapabilities(
      getConversationModelCapabilities(model, models),
      resolveModelAdapter(model.provider, model.adapter),
      await listed(model),
    );
  };

  return {
    ...createConnecting(),

    async newChat({ answerer, ...others } = {}) {
      const chosen = { ...(answerer ? { answerer } : {}), ...('folder' in others ? { folder: others.folder ?? null } : {}) };
      return jsonOf(await (isEmpty(chosen) ? fetch(NEW_CHAT) : fetch(NEW_CHAT, post(chosen))));
    },

    async forgetLastAnswerer() {
      const answer = await fetch(NEW_CHAT, { method: 'DELETE', headers: OWNER_ACTION_HEADERS });
      if (!answer.ok) await jsonOf(answer);
    },

    async agents() {
      return agentsToChoose(await flowService.readFlows())
        .map(({ id, name, description, folder }) => ({ id, name, description, folder }));
    },

    async agentsWithMemory() {
      return (await personasService.list())
        .map(({ id, name, mission, presentation }) => ({ id, name, description: mission, picture: presentation?.avatarUrl }));
    },

    async startsOf({ kind, id }) {
      if (kind === 'memory') {
        const { core, behaviorCards } = await personasService.getComposition(id);
        return behaviorCards
          .filter(({ slotKey }) => slotKey !== MEMORY_UPKEEP_ROLE && (slotKey !== 'primary' || !core))
          .map(({ slotKey, name }) => ({ id: slotKey, name }));
      }
      if (kind !== 'agent') return [];
      return ((await flowService.readFlows()).find(flow => flow.id === id)?.nodes ?? [])
        .filter(({ type, data }) => RUNNABLE_STEPS.has(type ?? data.type))
        .map(({ id: step, type, data }) => ({ id: step, name: ownStepName(data.label), kind: type ?? data.type }));
    },

    optionsOf: aiId => optionsOf(aiId, async () => undefined),
    listedOptionsOf: aiId => optionsOf(aiId, listedByProvider),

    async sharedByMachines() {
      const { machines: linked } = await request<{ machines: LinkedMachine[] }>('/api/fleet/linked');
      if (!linked.length) return [];
      const { machines } = await request<{ machines: FleetDirectoryEntry[] }>(FLEET_API.directory);
      return machines.flatMap(({ machineId, name: machineName, offers, scopesHeld, usedHere }) => {
        if (!offers || !scopesHeld.includes('models')) return [];
        const shared = [
          ...offers.models.map(({ name, callAs, payment }) => ({ kind: 'model' as const, name, callAs, payment })),
          ...offers.agents.map(({ name, callAs }) => ({ kind: 'agent' as const, name, callAs })),
        ];
        return shared
          .filter(({ kind, callAs }) => !usedHere.some(used => used.kind === kind && used.id === callAs))
          .map(offer => ({ ...offer, machineId, machineName }));
      });
    },

    async apps() {
      const configs = await mcpService.loadServerConfigs();
      if (!Array.isArray(configs)) throw new Error(configs.error);
      const connected = (configs as Array<{ name: string; shownName?: string; disabled?: boolean; serverUrl?: string }>)
        .filter(({ disabled }) => disabled !== true);
      const statuses = await mcpService.loadStatuses();
      return connected.map(({ name, serverUrl }) => ({
        server: name,
        machineId: machineOfAppRelayUrl(serverUrl) ?? undefined,
        name: shownServerName(connected, name),
        needsAttention: statuses?.[name] !== undefined && !serverIsUsable(statuses[name]),
      }));
    },

    async toolsOf(server) {
      const { tools, error } = await mcpService.listServerTools(server);
      if (error) throw new Error(error);
      return tools.map(({ name, description }) => ({ name, description }));
    },

    async folderState(path) {
      return jsonOf(await fetch(`/api/projects?${new URLSearchParams({ folder: path })}`, { cache: 'no-store' }));
    },
    async projects() {
      return (await jsonOf<{ projects: ProjectInfo[] }>(await fetch('/api/projects', { cache: 'no-store' }))).projects;
    },

    async changeProjects(action, values) {
      return jsonOf(await fetch('/api/projects', post({ action, ...values })));
    },

    async folder(path) {
      const { entries, ...content } = await jsonOf<Omit<FolderContent, 'folders' | 'files'> & {
        entries: Array<{ name: string; path: string; isDirectory: boolean }>;
      }>(await fetch(`/api/browse?path=${encodeURIComponent(path)}`));
      return {
        ...content,
        folders: entries.filter(({ isDirectory }) => isDirectory),
        files: entries.filter(({ isDirectory }) => !isDirectory).map(({ name }) => name),
      };
    },

    async saveAsAgent(creationId, name, setup) {
      const { flowId, name: savedAs } = await flowService.createModelAgent({
        creationId,
        modelId: setup.answerer.id,
        name,
        servers: setup.apps.map(({ server, tools }) => ({ name: server, ...(tools ? { enabledTools: tools } : {}) })),
        ...(setup.instructions ? { systemPrompt: setup.instructions } : {}),
        ...(setup.options ? { options: setup.options } : {}),
      });
      return { id: flowId, name: savedAs };
    },

    async keysHaveNoPassword() {
      const { protection, holdsKeys } = await encryptionStatusOfThisPage();
      return protection === 'legacy-default' && holdsKeys === true;
    },
  };
}

export const SetupServicesContext = createContext<SetupServices>(createSetupServices());

export const useSetupServices = (): SetupServices => useContext(SetupServicesContext);

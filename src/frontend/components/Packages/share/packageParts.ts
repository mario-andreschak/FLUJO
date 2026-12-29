import type { TranslationKey } from '@/frontend/i18n';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { PackageSelection } from '@/frontend/services/packages';
import type { MCPServerConfig, NamedMcpApp } from '@/shared/types/mcp';
import { isBoundToAgentWithMemory } from '@/shared/types/plannedExecution/plannedExecution';
import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';

/** A list with more entries than this has a search field. */
export const SEARCH_FROM = 8;

export type PartKind = keyof PackageSelection;

export const PART_KINDS: readonly PartKind[] = ['flowIds', 'modelIds', 'mcpServerNames', 'plannedExecutionIds'];

export const PART_TITLES: Record<PartKind, TranslationKey> = {
  flowIds: 'packages.wizard.flows',
  modelIds: 'packages.wizard.models',
  mcpServerNames: 'packages.wizard.servers',
  plannedExecutionIds: 'packages.wizard.planned',
};

export const PART_OTHERS: Record<PartKind, TranslationKey> = {
  flowIds: 'packages.wizard.flows.others',
  modelIds: 'packages.wizard.models.others',
  mcpServerNames: 'packages.wizard.servers.others',
  plannedExecutionIds: 'packages.wizard.planned.others',
};

export type PartType = 'flow' | 'model' | 'mcpServer' | 'plannedExecution';

export const PART_NAMES: Record<PartType, TranslationKey> = {
  flow: 'packages.wizard.entity.flow',
  model: 'packages.wizard.entity.model',
  mcpServer: 'packages.wizard.entity.mcpServer',
  plannedExecution: 'packages.wizard.entity.plannedExecution',
};

export interface Part {
  id: string;
  label: string;
  formerNames?: NamedMcpApp['formerNames'];
}

const named = (names: Map<string, string>): Part[] => [...names].map(([id, name]) => ({ id, label: name || id }));

export type AllParts = Record<PartKind, Part[]>;

const KIND_OF: Record<PartType, PartKind> = { flow: 'flowIds', model: 'modelIds', mcpServer: 'mcpServerNames', plannedExecution: 'plannedExecutionIds' };

export const nameOfPart = (parts: AllParts | undefined, type: PartType, id: string) =>
  parts?.[KIND_OF[type]].find(part => part.id === id)?.label ?? id;

/** Everything here that a package can hold. */
export async function readParts(): Promise<AllParts> {
  const [flows, models, servers, planned] = await Promise.all([
    flowService.loadFlows(),
    modelService.loadModels(),
    mcpService.loadServerConfigs(),
    plannedExecutionsService.list(),
  ]);
  return {
    flowIds: named(distinctFlowNames(agentsToChoose(flows))),
    modelIds: named(distinctModelNames(models)),
    mcpServerNames: Array.isArray(servers)
      ? servers.map(({ name, formerNames }: MCPServerConfig) => ({
          id: name,
          label: name,
          ...(formerNames?.length ? { formerNames } : {}),
        }))
      : [],
    plannedExecutionIds: planned.executions.filter(({ execution }) => !isBoundToAgentWithMemory(execution)).map(({ execution }) => ({ id: execution.id, label: execution.name || execution.id })),
  };
}

const REASONS: [RegExp, TranslationKey][] = [
  [/^used by planned execution "(.+)"$/, 'packages.wizard.reason.planned'],
  [/^subflow of "(.+)"$/, 'packages.wizard.reason.subflow'],
  [/^used by flow "(.+)"$/, 'packages.wizard.reason.flow'],
  [/^stands in for "(.+)"$/, 'packages.wizard.reason.standIn'],
];

/** The words for why something comes along, and who needs it. */
export function reasonOf(reason: string): { key: TranslationKey; name: string } | undefined {
  for (const [pattern, key] of REASONS) {
    const name = pattern.exec(reason)?.[1];
    if (name) return { key, name };
  }
  return undefined;
}

const PREFIX = 'SECRET_';

/** The name of a secret without the start that all names from FLUJO have. */
export const shownSecretName = (name: string) => name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name;

/** A secret keeps that start when a person changes its shown name. */
export const renamedSecret = (before: string, shown: string) => before.startsWith(PREFIX) ? `${PREFIX}${shownSecretName(shown)}` : shown;

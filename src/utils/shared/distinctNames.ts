import { nameWithDetail } from '@/shared/apiNames';
import { getProviderProfile } from '@/shared/types/model/provider';
import type { Model } from '@/shared/types/model';
import type { AgentToChoose } from '@/shared/utils/agentsToChoose';

/**
 * Names for a list to choose from. Things may have the same name; those that do
 * also show the first detail that tells all of them apart.
 */
export function distinctNames<T extends { id: string; apiName?: string }>(
  items: readonly T[],
  nameOf: (item: T) => string,
  details: ReadonlyArray<(item: T) => string | undefined> = [],
): Map<string, string> {
  const alike = new Map<string, T[]>();
  for (const item of items) {
    const key = nameOf(item).toLowerCase();
    alike.set(key, [...alike.get(key) ?? [], item]);
  }
  return new Map(items.map(item => {
    const name = nameOf(item);
    const group = alike.get(name.toLowerCase())!;
    if (group.length === 1) return [item.id, name];
    const tellsApart = details.find(of => new Set(group.map(other => of(other)?.toLowerCase())).size === group.length);
    const position = group.indexOf(item) + 1;
    const detail = tellsApart ? tellsApart(item) : item.apiName ?? (position > 1 ? String(position) : undefined);
    return [item.id, detail && detail !== name ? nameWithDetail(name, detail) : name];
  }));
}

type ListedModel = Pick<Model, 'id' | 'name'> & Partial<Pick<Model, 'displayName' | 'provider' | 'adapter' | 'folder' | 'apiName'>>;

export const distinctModelNames = (models: readonly ListedModel[]): Map<string, string> =>
  distinctNames(models, model => model.displayName || model.name, [
    model => getProviderProfile(model.provider, model.adapter).label,
    model => model.name,
    model => model.folder,
  ]);

/** For agents of their own, as `agentsToChoose` gives them. */
export const distinctFlowNames = (flows: ReadonlyArray<AgentToChoose<{ id: string; name: string; folder?: string; apiName?: string }>>): Map<string, string> =>
  distinctNames(flows, flow => flow.name, [flow => flow.folder]);

/** A workspace is addressed by the name of its folder; people see and change its title. */
export const distinctWorkspaceNames = (workspaces: ReadonlyArray<{ name: string; title?: string }>): Map<string, string> =>
  distinctNames(
    workspaces.map(({ name, title }) => ({ id: name, title: title ?? name })),
    workspace => workspace.title,
    [workspace => workspace.id],
  );

export const distinctTeamNames = (teams: ReadonlyArray<{ id: string; name: string; people: string }>): Map<string, string> =>
  distinctNames(teams, team => team.name, [team => team.people]);

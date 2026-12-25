import type { FleetCopyItem } from '@/shared/types/fleet';
import { sameItem, type LocalItem, type LocalItems } from './localItems';

/** What travels when "Include keys and passwords" is on: names only, grouped the way the person thinks of them. */
export interface SecretsTravel {
  models: string[];
  tools: string[];
  logins: string[];
}

/** The picked items that carry keys, passwords or sign-ins (agents never do). */
export function secretsToSend(chosen: FleetCopyItem[], items: LocalItems | null): SecretsTravel {
  const names = (list: LocalItem[] | undefined) => (list ?? [])
    .filter((entry) => chosen.some((item) => sameItem(item, entry.item)))
    .map((entry) => entry.label);
  const logins = chosen.filter((item) => item.kind === 'login');
  return {
    models: names(items?.models),
    tools: names(items?.tools),
    logins: logins.map((item) => items?.logins.find((entry) => sameItem(entry.item, item))?.label ?? item.id),
  };
}

export const travelsAnything = (travel: SecretsTravel) => travel.models.length + travel.tools.length + travel.logins.length > 0;

/** The items to send when the person chose to copy without keys and passwords: sign-ins only travel with them. */
export const withoutSecrets = (chosen: FleetCopyItem[]) => chosen.filter((item) => item.kind !== 'login');

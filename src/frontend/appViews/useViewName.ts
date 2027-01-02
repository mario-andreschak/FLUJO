'use client';

import { appNameFromUri } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import type { AppView } from './views';

type Named = Pick<AppView, 'name' | 'serverName' | 'title' | 'uri'> & { number?: number };

/** What the person knows the app of a view by. */
export function useAppName(): (view: Pick<Named, 'serverName'>) => string {
  const { t } = useI18n();
  return ({ serverName }) => appNameInWords(serverName, t);
}

/** What the person knows a view by. Among others of the same name it also says which one it is. */
export function useViewName(): (view: Named, others?: readonly Named[]) => string {
  const appNameOf = useAppName();
  const nameOf = (view: Named) => view.name ?? appNameOf(view);
  return (view, others = []) => {
    const name = nameOf(view);
    const alike = others.filter(other => other !== view && nameOf(other) === name);
    if (alike.length === 0) return name;
    if (alike.some(({ serverName, uri }) => serverName === view.serverName && uri === view.uri)) return `${name} ${view.number}`;
    return `${name}: ${view.title && view.title !== name ? view.title : appNameFromUri(view.uri)}`;
  };
}

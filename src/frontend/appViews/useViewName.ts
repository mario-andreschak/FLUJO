'use client';

import { appNameFromUri } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import type { AppView } from './views';

type Named = Pick<AppView, 'name' | 'serverName' | 'title' | 'uri'> & { number?: number };

/** What the person knows the app of a view by. */
export function useAppName(): (view: Pick<Named, 'name' | 'serverName'>) => string {
  const { t } = useI18n();
  return ({ name, serverName }) => name ?? appNameInWords(serverName, t);
}

/** The same for the view. Among others of its app it also says which one it is. */
export function useViewName(): (view: Named, others?: readonly Named[]) => string {
  const nameOf = useAppName();
  return (view, others = []) => {
    const name = nameOf(view);
    const alike = others.filter(other => other !== view && nameOf(other) === name);
    if (alike.length === 0) return name;
    if (alike.some(({ serverName, uri }) => serverName === view.serverName && uri === view.uri)) return `${name} ${view.number}`;
    return `${name}: ${view.title && view.title !== name ? view.title : appNameFromUri(view.uri)}`;
  };
}

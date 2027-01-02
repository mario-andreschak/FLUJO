'use client';

import { nameOfApp } from '@/frontend/components/mcp/page/appFacts';
import { appNameFromUri } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { appNameInWords, viewInWords } from '@/frontend/utils/shippedApps';
import { useKnownApps } from './KnownApps';
import type { AppView } from './views';

type Named = Pick<AppView, 'name' | 'serverName' | 'title' | 'uri'> & { number?: number };

/** What the person knows the app of a view by. */
export function useAppName(): (view: Pick<Named, 'serverName'>) => string {
  const { t } = useI18n();
  const appOf = useKnownApps();
  return ({ serverName }) => {
    const app = appOf(serverName);
    return app ? nameOfApp(app) : appNameInWords(serverName, t);
  };
}

/** What the person knows a view by. Among others of the same name it also says which one it is. */
export function useViewName(): (view: Named, others?: readonly Named[]) => string {
  const { t } = useI18n();
  const appNameOf = useAppName();
  const nameOf = (view: Named) => {
    const { name } = viewInWords(view, t);
    return name ? appNameInWords(name, t) : appNameOf(view);
  };
  return (view, others = []) => {
    const name = nameOf(view);
    const alike = others.filter(other => other !== view && nameOf(other) === name);
    if (alike.length === 0) return name;
    if (alike.some(({ serverName, uri }) => serverName === view.serverName && uri === view.uri)) return `${name} ${view.number}`;
    return `${name}: ${view.title && view.title !== name ? view.title : appNameFromUri(view.uri)}`;
  };
}

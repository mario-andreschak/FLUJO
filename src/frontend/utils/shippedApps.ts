import { DEFAULT_LOCALE, resolveLocale } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/loadedWords';
import type { MCPServerConfig } from '@/shared/types/mcp';

const PACKAGE = /^@(?:mario\.andreschak|flujo-ai)\/mcp-(flujo|filesystem|bash|browser)$/;
export interface NamedApp {
  name: string;
  shownName?: string;
  source?: MCPServerConfig['source'];
}
type ShippedApp = 'flujo' | 'filesystem' | 'bash' | 'browser';

/** Which of the apps that come with FLUJO this is. */
export function shippedAppOf({ source }: Pick<NamedApp, 'source'>): ShippedApp | undefined {
  const [, app] = (source?.type === 'marketplace' && PACKAGE.exec(source.id)) || [];
  return app as ShippedApp | undefined;
}

/** An app that came with FLUJO has a name in the language of the page until a person gives it another one. */
export function namedInWords<App extends NamedApp>(app: App): App {
  const shipped = shippedAppOf(app);
  if (!shipped || app.name !== shipped || app.shownName) return app;
  const locale = resolveLocale(document.documentElement.dataset.locale) ?? DEFAULT_LOCALE;
  return { ...app, shownName: translate(locale, `apps.shipped.${shipped}`) };
}

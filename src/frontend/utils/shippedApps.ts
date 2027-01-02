import { DEFAULT_LOCALE, resolveLocale, type TranslationKey } from '@/frontend/i18n';
import type { Translator } from '@/frontend/i18n/core';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- Only an open page asks for the list of apps, and every reader of that list gets these names from here.
import { translate } from '@/frontend/i18n/loadedWords';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { StepSentence } from '@/shared/utils/stepLineOf';

const PACKAGE = /^@(?:mario\.andreschak|flujo-ai)\/mcp-(flujo|filesystem|bash|browser)$/;
export interface NamedApp {
  name: string;
  shownName?: string;
  source?: MCPServerConfig['source'];
}
type ShippedApp = 'flujo' | 'filesystem' | 'bash' | 'browser';
const SHIPPED_APPS: ReadonlySet<string> = new Set<ShippedApp>(['flujo', 'filesystem', 'bash', 'browser']);

/** The name of an app as the page Apps says it. One on another machine has that machine behind its own name. */
export function appNameInWords(name: string, t: Translator): string {
  const [app, ...machine] = name.split(' · ');
  return SHIPPED_APPS.has(app) ? [t(`apps.shipped.${app as ShippedApp}`), ...machine].join(' · ') : name;
}

/** The picture of an app that comes with FLUJO, also of one on another machine. */
export function pictureOfShippedApp(name: string): string | undefined {
  const [app] = name.split(' · ');
  return SHIPPED_APPS.has(app) ? `/mcp-icons/${app}.svg` : undefined;
}

/** The views of the apps that come with FLUJO, by their address. */
const SHIPPED_VIEWS: Readonly<Record<string, Exclude<ShippedApp, 'flujo'>>> = {
  'ui://filesystem/browser': 'filesystem', 'ui://browser/view': 'browser', 'ui://bash/terminal': 'bash',
};
interface ViewOfApp { serverName: string; uri: string }

/** Which app that comes with FLUJO brings this view, also from another machine. */
export function shippedViewOf({ serverName, uri }: ViewOfApp): Exclude<ShippedApp, 'flujo'> | undefined {
  const app = SHIPPED_VIEWS[uri];
  return app === serverName.split(' · ')[0] ? app : undefined;
}

/** A view that comes with FLUJO says in the language of the person what it is and what it is for. */
export function viewInWords<View extends ViewOfApp>(view: View, t: Translator): View {
  const app = shippedViewOf(view);
  return app ? { ...view, name: t(`apps.shipped.${app}.view`), description: t(`apps.shipped.${app}.view.about`) } : view;
}

/** A step in the language of the person, or in the words of the program that works. `isNow`: it goes on. */
export function sayStep(step: StepSentence | string, t: Translator, isNow: boolean): string {
  if (typeof step === 'string') return step;
  return t(isNow ? step.key.replace('chat.step.', 'chat.step.now.') as TranslationKey : step.key, valuesInWords(step, t));
}

/** What goes into the sentence of a step, with the app by its name. */
export function valuesInWords({ values }: StepSentence, t: Translator): StepSentence['values'] {
  return values?.app ? { ...values, app: appNameInWords(values.app, t) } : values;
}

/** Which of the apps that come with FLUJO this is. */
export function shippedAppOf({ source }: Pick<NamedApp, 'source'>): ShippedApp | undefined {
  const [, app] = (source?.type === 'marketplace' && PACKAGE.exec(source.id)) || [];
  return app as ShippedApp | undefined;
}

/** An app that came with FLUJO has a name in the language of the page until a person gives it another one. */
export function namedInWords<App extends NamedApp>(app: App): App {
  const t: Translator = (key, values) =>
    translate(resolveLocale(document.documentElement.dataset.locale) ?? DEFAULT_LOCALE, key, values);
  if (app.shownName) return { ...app, shownName: appNameInWords(app.shownName, t) };
  const shipped = shippedAppOf(app);
  if (!shipped || app.name !== shipped) return app;
  return { ...app, shownName: appNameInWords(shipped, t) };
}

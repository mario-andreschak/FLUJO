import { folderOf, isInTrouble, nameOfApp, runsHere, type AppConfig, type AppState } from './appFacts';

/** One choice for what the list shows and how it is grouped. */
export const APP_VIEWS = ['folders', 'name', 'state', 'place'] as const;
export type AppView = typeof APP_VIEWS[number];

export interface AppSection {
  /** Missing for the ones above all headings. */
  title?: string;
  apps: AppConfig[];
}

export const APP_STATE_GROUPS = ['trouble', 'on', 'off'] as const;
export type AppStateGroup = typeof APP_STATE_GROUPS[number];

const groupOf = (state: AppState | undefined): AppStateGroup =>
  isInTrouble(state) ? 'trouble' : state?.kind === 'off' ? 'off' : 'on';

const compare = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
const byName = (a: AppConfig, b: AppConfig) => compare(nameOfApp(a), nameOfApp(b));
const starredFirst = (a: AppConfig, b: AppConfig) => Number(b.favorite === true) - Number(a.favorite === true) || byName(a, b);

export function sectionsOf(apps: readonly AppConfig[], view: AppView, { stateOf, stateTitle, placeTitle }: {
  stateOf: (app: AppConfig) => AppState | undefined;
  stateTitle: (group: AppStateGroup) => string;
  placeTitle: (isHere: boolean) => string;
}): AppSection[] {
  const sections = (() => {
    switch (view) {
      case 'name': return [{ apps: [...apps].sort(byName) }];
      case 'state': return APP_STATE_GROUPS.map(group => ({
        title: stateTitle(group),
        apps: apps.filter(app => groupOf(stateOf(app)) === group).sort(byName),
      }));
      case 'place': return [true, false].map(isHere => ({
        title: placeTitle(isHere),
        apps: apps.filter(app => runsHere(app) === isHere).sort(byName),
      }));
      case 'folders': {
        const sorted = [...apps].sort(starredFirst);
        const folders = [...new Set(sorted.map(folderOf).filter(Boolean))].sort(compare);
        return [
          { apps: sorted.filter(app => !folderOf(app)) },
          ...folders.map(folder => ({ title: folder, apps: sorted.filter(app => folderOf(app) === folder) })),
        ];
      }
    }
  })();
  return sections.filter(section => section.apps.length > 0);
}

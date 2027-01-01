import type { Lens } from '@/frontend/components/shared/list/lens';
import type { Translator } from '@/frontend/i18n/core';
import { folderOf, isInTrouble, machineOfApp, nameOfApp, runsHere, type AppConfig, type AppState } from './appFacts';

const STATES = ['trouble', 'on', 'off'] as const;
const PLACES = ['here', 'machine', 'elsewhere'] as const;

const stateGroupOf = (state: AppState | undefined): typeof STATES[number] =>
  isInTrouble(state) ? 'trouble' : state?.kind === 'off' ? 'off' : 'on';

const placeGroupOf = (app: AppConfig): typeof PLACES[number] => runsHere(app) ? 'here' : machineOfApp(app) ? 'machine' : 'elsewhere';

/** How the list of apps can be searched, filtered, sorted and put together. */
export function appLens(t: Translator, { textsOf, stateOf, agentsOf }: {
  textsOf: (app: AppConfig) => readonly (string | undefined)[];
  stateOf: (app: AppConfig) => AppState | undefined;
  /** How many agents and automations use it. Missing until that is known. */
  agentsOf: (app: AppConfig) => number | undefined;
}): Lens<AppConfig> {
  const stateIn = (app: AppConfig) => ({ key: stateGroupOf(stateOf(app)), label: t(`apps.group.${stateGroupOf(stateOf(app))}`) });
  const placeIn = (app: AppConfig) => ({ key: placeGroupOf(app), label: t(`apps.view.${placeGroupOf(app)}`) });
  const useIn = (app: AppConfig) => {
    const count = agentsOf(app);
    return count === undefined ? [] : [{ key: count ? 'used' : 'unused', label: t(count ? 'apps.filter.used' : 'apps.filter.unused') }];
  };
  return {
    idOf: ({ name }) => name,
    nameOf: nameOfApp,
    textsOf: app => [app.name, ...textsOf(app)],
    folderOf,
    isStarred: ({ favorite }) => favorite === true,
    facets: [
      { key: 'state', label: t('ui.list.filter.state'), valuesOf: app => [stateIn(app)], order: STATES, quick: ['trouble', 'off'] },
      { key: 'place', label: t('apps.filter.place'), valuesOf: app => [placeIn(app)], order: PLACES },
      { key: 'use', label: t('apps.filter.use'), valuesOf: useIn, order: ['used', 'unused'] },
    ],
    sorts: [{ key: 'used', label: t('apps.sort.used'), compare: (a, b) => (agentsOf(b) ?? 0) - (agentsOf(a) ?? 0) }],
    groups: [
      { key: 'state', label: t('ui.list.filter.state'), of: stateIn, order: STATES },
      { key: 'place', label: t('apps.filter.place'), of: placeIn, order: PLACES },
    ],
  };
}

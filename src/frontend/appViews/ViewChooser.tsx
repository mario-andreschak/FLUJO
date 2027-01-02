'use client';

import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { IconButton, Tooltip } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { nameOfApp } from '@/frontend/components/mcp/page/appFacts';
import { useMcpAppsDiscovery, type AppWithViews } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { matcherOf } from '@/frontend/components/Settings/searching';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { CutText, EmptyState, QuietButton, Reason, RowName, SearchField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';
import { useSteadyOrder } from '@/frontend/hooks/useSteadyOrder';
import { viewInWords } from '@/frontend/utils/shippedApps';
import { nameOfTool, offeredBy } from './asking';
import styles from './chooser.module.css';
import { openEmpty, openOffered } from './opening';
import { appOf, liked } from './sides';
import { ToolButtons } from './ToolButtons';
import type { Goal, OfferedView } from './views';

/** So many stand on top: one row of a wide window. */
const LAST = 4;

type Offer = OfferedView & Pick<AppWithViews, 'config'> & { description?: string };

interface Offers {
  key: string;
  title: string;
  isStarred?: boolean;
  offers: readonly Offer[];
  /** Why this app could not say what it brings. */
  error?: string;
}

/** A view that can be opened: one press, and it stands there with what it usually shows. Or with the answer of another tool that feeds it. */
function OfferTile({ offer, saysApp, goal }: {
  offer: Offer;
  /** The heading above does not say of which app it is. */
  saysApp: boolean;
  goal: Goal;
}) {
  const { name, description, config, tools } = offer;
  const app = nameOfApp(config);
  const mayWrite = useMay('edit');
  return (
    <li className={styles.offer}>
      <button type="button" className={styles.open} onClick={() => mayWrite ? openOffered(offer, goal) : openEmpty(offer, goal)}>
        <span className={styles.picture}><ServerLogo name={app} config={config} size={44} /></span>
        <span className={styles.words}>
          <CutText className={styles.name} lines={2}>{name}</CutText>
          {saysApp && app !== name && <CutText className={styles.about}>{app}</CutText>}
          {description !== undefined && <CutText className={styles.about} lines={4}>{description}</CutText>}
        </span>
      </button>
      {mayWrite && tools.length > 1 && (
        <div className={styles.ways}><ToolButtons view={name} tools={tools} onChoose={tool => openOffered(offer, goal, tool)} /></div>
      )}
    </li>
  );
}

/** All views of all connected apps: what was opened last, then the starred apps, then the others. */
export function ViewChooser({ goal, invite }: {
  goal: Goal;
  /** Stands above them when there are some. */
  invite?: ReactNode;
}) {
  const { t, tp } = useI18n();
  const { servers, loading, refreshing, error, refresh } = useMcpAppsDiscovery();
  const isDrawn = useDrawnTogether(servers.length > 0 || !loading, !loading);
  const opened = useStore(liked, state => state.opened);
  /** What is opened from here does not move what stands here. */
  const [openedBefore] = useState(opened);
  const [search, setSearch] = useState('');
  const query = search.trim();

  const offers = useMemo(
    () => new Map(servers.flatMap(({ views, config }) => views.map((view): [string, Offer] => (
      [appOf(view), { ...viewInWords(view, t), tools: offeredBy(view, view.tools), config }]
    )))),
    [servers, t],
  );
  const order = useSteadyOrder(servers
    .toSorted((left, right) => Number(right.config.favorite ?? false) - Number(left.config.favorite ?? false)
      || nameOfApp(left.config).localeCompare(nameOfApp(right.config)))
    .map(({ config }) => config.name), isDrawn);
  const last = query ? [] : openedBefore.flatMap(key => offers.get(key) ?? []).slice(0, LAST);
  const matches = query ? matcherOf(query) : () => true;
  const groups: Offers[] = [
    { key: '', title: t('views.choose.last'), offers: last },
    ...order.flatMap((name): Offers[] => {
      const server = servers.find(({ config }) => config.name === name);
      if (!server) return [];
      const title = nameOfApp(server.config);
      const ofApp = server.views.map(view => offers.get(appOf(view))!).filter(offer => !last.includes(offer)
        && matches([offer.name, title, offer.description, ...offer.tools.map(nameOfTool)].filter(Boolean).join(' ')));
      return [{ key: name, title, isStarred: server.config.favorite, offers: ofApp, error: query ? undefined : server.error }];
    }),
  ].filter(group => group.offers.length > 0 || group.error !== undefined);

  if (!isDrawn || (servers.length === 0 && loading)) return <p role="status">{t('views.choose.looking')}</p>;
  if (servers.length === 0 && !error) {
    return <EmptyState title={t('views.choose.none')} description={t('views.choose.noneHelp')} action={<QuietButton href="/mcp?add=menu">{t('views.choose.findApps')}</QuietButton>} />;
  }
  const shown = groups.reduce((count, group) => count + group.offers.length, 0);
  const answered = servers.filter(({ views }) => views.length > 0).length;
  return (
    <div className={styles.chooser}>
      {invite}
      <div className={styles.tools}>
        <div className={styles.search}><SearchField search={search} found={shown} onSearch={setSearch} sx={{ width: '100%' }} /></div>
        <span className={styles.count} role="status">
          {loading ? t('views.choose.looking') : `${tp('views.choose.views', offers.size)} · ${tp('views.choose.apps', answered)}`}
        </span>
        <Tooltip title={t('views.choose.again')}>
          <IconButton aria-label={t('views.choose.again')} loading={refreshing} onClick={() => void refresh()}><ActionIcon.Refresh /></IconButton>
        </Tooltip>
      </div>
      {error && <div role="alert"><Reason says={t('mcp.apps.configFailed')}>{error}</Reason></div>}
      <div className={styles.groups}>
        {groups.map(({ key, title, isStarred, offers: inGroup, error: notAnswered }) => (
          <section
            key={key}
            className={styles.group}
            aria-label={title}
            style={key === '' || notAnswered !== undefined ? undefined : { '--count': inGroup.length } as CSSProperties}
          >
            <h3><RowName isStarred={isStarred}>{title}</RowName></h3>
            {notAnswered !== undefined && <div role="alert"><Reason says={t('views.choose.notAnswered')}>{notAnswered}</Reason></div>}
            {inGroup.length > 0 && (
              <ul className={styles.offers}>
                {inGroup.map(offer => <OfferTile key={appOf(offer)} offer={offer} saysApp={key === ''} goal={goal} />)}
              </ul>
            )}
          </section>
        ))}
      </div>
      {query && shown === 0 && <p>{t('views.choose.nothing')}</p>}
    </div>
  );
}

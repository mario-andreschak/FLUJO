'use client';

import { useState, type PointerEvent } from 'react';
import { mcpAppsEnabled } from '@/shared/utils/mcpClientFeatures';
import { isInTrouble, stateOf, type AppState } from '@/frontend/components/mcp/page/appFacts';
import AppStateText from '@/frontend/components/mcp/page/AppStateText';
import { useApps } from '@/frontend/components/mcp/page/useApps';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './dashboard.module.css';
import { DashboardTile } from './DashboardTile';
import { PointerDragShield, usePointerDrag } from './pulling';
import { putInOrder } from './sides';
import { dropAt, fitted, GAP, sizeAt, type TileDrop } from './tiles';
import { useRoomFor } from './useRoomFor';
import { useAppName, useViewName } from './useViewName';
import { changeView, type AppView, type TileSize } from './views';

/** What keeps the app of a tile from showing anything. */
type Away = { says: string; hasApp: boolean } | { state: AppState };

/** Nothing while the app can show its view, and before FLUJO knows. */
function useWhatKeepsAway(): (serverName: string) => Away | undefined {
  const { t } = useI18n();
  const appNameOf = useAppName();
  const { apps, isLoaded, statuses, starting } = useApps();
  return serverName => {
    if (!isLoaded) return undefined;
    const app = apps.find(({ name }) => name === serverName);
    const names = { app: appNameOf({ serverName }) };
    if (!app) return { says: t('views.app.gone', names), hasApp: false };
    const state = stateOf(app, statuses[serverName], starting.has(serverName));
    if (state?.kind === 'off') return { says: t('views.app.off', names), hasApp: true };
    if (!mcpAppsEnabled(app)) return { says: t('views.app.noViews', names), hasApp: true };
    if (state?.kind === 'signIn') return { says: t('views.app.signIn', names), hasApp: true };
    return state && isInTrouble(state) ? { state } : undefined;
  };
}

/** Stands in the tile instead of the view, with the way to put it right. */
function WhyNot({ serverName, away }: { serverName: string; away: Away }) {
  const { t } = useI18n();
  const hasApp = 'state' in away || away.hasApp;
  return (
    <>
      <span role="status">{'state' in away ? <AppStateText state={away.state} /> : away.says}</span>
      <QuietButton href={hasApp ? `/mcp?server=${encodeURIComponent(serverName)}` : '/mcp'}>{t(hasApp ? 'views.app.putRight' : 'views.choose.findApps')}</QuietButton>
    </>
  );
}

/** All tiles, over the whole width. They are pulled at their heads and at their corners. */
export function DashboardTiles({ views }: { views: readonly AppView[] }) {
  const nameOf = useViewName();
  const awayOf = useWhatKeepsAway();
  const { grid, columns, width } = useRoomFor();
  const { activeCursor, startPointerDrag } = usePointerDrag();
  const [pulled, setPulled] = useState<{ id: string; drop?: TileDrop }>();
  const [sized, setSized] = useState<{ id: string; size: TileSize }>();

  const pullHead = (id: string) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('button:not([data-grip])')) return;
    const tiles = [...event.currentTarget.closest('[data-tile]')!.parentElement!.children];
    let drop: TileDrop | undefined;
    startPointerDrag(event, 'grabbing', ({ clientX: x, clientY: y }) => {
      const places = tiles.map(tile => ({ id: (tile as HTMLElement).dataset.tile!, rect: tile.getBoundingClientRect() }));
      drop = dropAt({ x, y }, places, id, columns);
      setPulled({ id, drop });
    }, {
      after: 3,
      onDrop: () => {
        if (!drop) return;
        const at = views.findIndex(view => view.id === drop!.id) + (drop.isBehind ? 1 : 0);
        putInOrder(id, views.slice(at).find(view => view.id !== id)?.id);
      },
      onEnd: () => setPulled(undefined),
    });
  };
  const pullCorner = (id: string) => (event: PointerEvent<HTMLElement>, tile: HTMLElement) => {
    if (event.button !== 0) return;
    let size: TileSize | undefined;
    startPointerDrag(event, 'nwse-resize', ({ clientX: x, clientY: y }) => {
      size = sizeAt({ x, y }, tile.getBoundingClientRect(), columns, width);
      setSized({ id, size });
    }, {
      onDrop: () => { if (size) changeView(id, { tile: size }); },
      onEnd: () => setSized(undefined),
    });
  };
  return (
    <>
      <div ref={grid} className={styles.tiles} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {views.toSorted((left, right) => left.id < right.id ? -1 : 1).map(view => {
          const away = awayOf(view.serverName);
          return <DashboardTile
            key={view.id}
            view={view}
            name={nameOf(view, views)}
            place={views.indexOf(view)}
            columns={columns}
            size={fitted(sized?.id === view.id ? sized.size : view.tile!, columns)}
            columnWidth={(width + GAP) / columns}
            drop={pulled?.drop?.id === view.id ? pulled.drop.isBehind ? 'behind' : 'before' : undefined}
            isPulled={pulled?.id === view.id}
            instead={away && <WhyNot serverName={view.serverName} away={away} />}
            onPullHead={pullHead(view.id)}
            onPullCorner={pullCorner(view.id)}
          />;
        })}
      </div>
      <PointerDragShield cursor={activeCursor} />
    </>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { ForOneself } from '@/frontend/access/LookOnly';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import Spinner from '@/frontend/components/shared/Spinner';
import { MainButton, PageLayout } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { whenNear } from '@/frontend/hooks/whenNear';
import { tryAtOnce } from '@/frontend/services/changes';
import { onDashboard, openDashboard } from './dashboard';
import styles from './dashboard.module.css';
import { DashboardTiles } from './DashboardTiles';
import { chooseView } from './opening';
import { useAppViews } from './useAppViews';
import { ViewChooser } from './ViewChooser';
import type { Goal } from './views';

const HERE: Goal = { spot: 'dashboard' };

/** What every app can show. The apps are asked when somebody comes near it. */
function AllViews({ isFirst }: { isFirst: boolean }) {
  const { t } = useI18n();
  const part = useRef<HTMLDivElement>(null);
  const [isWanted, setIsWanted] = useState(false);
  useEffect(() => isWanted ? undefined : whenNear(part.current!, isNear => { if (isNear) setIsWanted(true); }), [isWanted]);
  return (
    <div ref={part} className={styles.all}>
      {!isFirst && <h2>{t('views.dashboard.all')}</h2>}
      {(isFirst || isWanted) && (
        <ViewChooser goal={HERE} invite={isFirst && <><h2>{t('views.dashboard.invite')}</h2><p>{t('views.dashboard.inviteHelp')}</p></>} />
      )}
    </div>
  );
}

/** The views of apps a person keeps for themselves, and below them everything that could stand there. */
export default function DashboardPage() {
  const { t } = useI18n();
  const views = useAppViews(all => onDashboard(all.views));
  const { isRead, notRead, notSaved } = useAppViews(({ dashboard }) => dashboard);
  const isEmpty = views.length === 0;
  useEffect(openDashboard, []);
  return (
    <ForOneself>
      <PageLayout title={t('views.dashboard')} action={!isEmpty && <MainButton onClick={() => chooseView(HERE)}>{t('views.choose.title')}</MainButton>}>
        {notRead !== undefined && !isRead && isEmpty && <NotRead failure={notRead} onTryAgain={tryAtOnce} />}
        {notRead !== undefined && !(isEmpty && !isRead) && <MayBeOld failure={notRead} onTryAgain={tryAtOnce}>{t('views.dashboard.notRead')}</MayBeOld>}
        {notSaved !== undefined && <MayBeOld failure={notSaved} onTryAgain={tryAtOnce}>{t('views.dashboard.notSaved')}</MayBeOld>}
        {!isEmpty && <DashboardTiles views={views} />}
        {isRead ? <AllViews isFirst={isEmpty} /> : notRead === undefined && isEmpty && <Spinner />}
      </PageLayout>
    </ForOneself>
  );
}

'use client';

import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import WebAssetOutlined from '@mui/icons-material/WebAssetOutlined';
import { IconButton } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ViewTabs } from './SideBar';
import { ViewMenu } from './ViewMenu';
import { tabsOf } from './sides';
import { appViews, SIDES, type AppView, type AppViews } from './views';
import styles from './views.module.css';

const showOnPhone = (onPhone: string | undefined) => appViews.setState({ onPhone });

export const foldOnPhone = () => showOnPhone(undefined);

const lastLookedAt = (views: readonly AppView[]) => views.reduce((last, view) => view.lookedAt > last.lookedAt ? view : last);

/** What a phone shows one at a time: the views around the chat on this page, and the ones in windows. */
export const viewsOnPhone = ({ views, chatOnPage }: Pick<AppViews, 'views' | 'chatOnPage'>): AppView[] => [
  ...(chatOnPage === undefined ? [] : SIDES.flatMap(side => tabsOf(views, chatOnPage, side))),
  ...views.filter(({ spot }) => spot === 'window'),
];

/** Leads to the open views where there is no room to show them beside something. */
export function PhoneRow({ views }: { views: readonly AppView[] }) {
  const { tp } = useI18n();
  if (views.length === 0) return null;
  const news = views.find(({ hasNews }) => hasNews);
  return (
    <button type="button" className={styles.phoneRow} onClick={() => showOnPhone((news ?? lastLookedAt(views)).id)}>
      <WebAssetOutlined fontSize="small" />
      <span>{tp('views.opened', views.length)}</span>
      {news && <span className={styles.sign} />}
      <ChevronRightRounded fontSize="small" />
    </button>
  );
}

/** The head of the view that has the whole screen of a phone: the way back, and the tabs of the others. */
export function PhoneBar({ tabs, shown }: { tabs: readonly AppView[]; shown: AppView }) {
  const { t } = useI18n();
  return (
    <header className={styles.phoneBar}>
      <IconButton aria-label={t('views.back')} onClick={foldOnPhone}><ArrowBackRounded /></IconButton>
      <ViewTabs label={t('views.side.all')} tabs={tabs} active={shown} onShow={showOnPhone} />
      <ViewMenu view={shown} />
    </header>
  );
}

"use client";

import React from 'react';
import { NewVersionLine, whatHappensToWork } from '@/frontend/components/NewVersion/NewVersionLine';
import { useVersionNews, type KnownNews } from '@/frontend/components/NewVersion/useVersionNews';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request } from '@/frontend/utils/request';
import type { VersionNews } from '@/shared/types/newVersions';
import { SwitchRow } from './SavedRow';

const USUALLY: VersionNews = {
  build: '',
  currentVersion: '',
  kind: 'npm',
  looks: true,
  saysNew: true,
  isFirst: false,
  isLater: false,
  canRenew: false,
  canStartAgain: false,
  working: 0,
  stopping: 0,
  asksPassword: false,
};

/** Settings, General: which FLUJO this is, whether there is a newer one, and the one before it. */
export default function UpdateSettings() {
  const { reading, ...doings } = useVersionNews();
  return <WhenRead from={reading} usually={USUALLY}>{(news) => <Versions {...doings} news={news} show={reading.show} />}</WhenRead>;
}

function Versions({ show, ...known }: KnownNews & { show: (news: KnownNews['news']) => void }) {
  const words = useI18n();
  const { t } = words;
  const { news, act, doing, notDone } = known;
  const { currentVersion, looks, newest, problem, renewal, before } = news;
  const isNewest = !newest && news.lookedAt;
  const state = notDone === 'look' ? 'settings.version.notLooked'
    : news.kind === 'desktop' ? 'settings.version.desktop'
      : !looks ? 'settings.version.doesNotLook'
        : isNewest ? 'settings.version.newest' : undefined;
  return (
    <>
      {looks && (
        <SwitchRow
          name="say-new-version"
          label={t('settings.version.say')}
          description={t('settings.version.sayHelp')}
          stored={news.saysNew}
          save={async (on) => show(await request('/api/update', 'POST', { action: 'say', on }))}
        />
      )}
      <SettingRow label={<span data-value>{t('settings.version.running', { version: currentVersion })}</span>} description={state && t(state)}>
        {({ labelId, descriptionId }) => looks && (
          <QuietButton
            aria-describedby={[labelId, descriptionId].filter(Boolean).join(' ')}
            disabled={Boolean(doing || renewal)}
            loading={doing === 'look'}
            onClick={() => void act('look')}
          >
            {t('settings.version.lookNow')}
          </QuietButton>
        )}
      </SettingRow>
      {(newest || problem || renewal) && <NewVersionLine {...known} notDone={notDone === 'look' ? undefined : notDone} />}
      {before && !renewal && (
        <SettingRow
          label={t('settings.version.before')}
          description={[t('settings.version.beforeHelp'), whatHappensToWork(news, words)].filter(Boolean).join(' ')}
        >
          {({ labelId, descriptionId }) => (
            <QuietButton aria-describedby={`${labelId} ${descriptionId}`} disabled={doing !== undefined} loading={doing === 'back'} onClick={() => void act('back')}>
              {t('settings.version.startBefore', { version: before })}
            </QuietButton>
          )}
        </SettingRow>
      )}
    </>
  );
}

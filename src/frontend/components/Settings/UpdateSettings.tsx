"use client";

import React from 'react';
import { NewVersionLine } from '@/frontend/components/NewVersion/NewVersionLine';
import { useVersionNews } from '@/frontend/components/NewVersion/useVersionNews';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request } from '@/frontend/utils/request';
import { SwitchRow } from './SavedRow';

/** Settings, General: which FLUJO this is, whether there is a newer one, and the one before it. */
export default function UpdateSettings() {
  const { t } = useI18n();
  const reading = useVersionNews();
  const { news, act, doing, notDone, show } = reading;
  if (!news) return null;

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
      <SettingRow label={t('settings.version.running', { version: currentVersion })} description={state && t(state)}>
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
      {(newest || problem || renewal) && <NewVersionLine {...reading} news={news} />}
      {before && !renewal && (
        <SettingRow label={t('settings.version.before')} description={t('settings.version.beforeHelp')}>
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

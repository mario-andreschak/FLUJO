"use client";

import React from 'react';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTheme, type LandscapeMode, type ThemeMode } from '@/frontend/contexts/ThemeContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { useShownWork, type ShownWork } from '@/frontend/hooks/useShownWork';
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/frontend/i18n';
import { ChoiceRow } from './SavedRow';

const LONG_MS = 1_000;

export default function AppearanceSettings() {
  const { mode, landscapeMode, setMode, setLandscapeMode } = useTheme();
  const { locale, chosenLocale, setLocale, t } = useI18n();
  const isComing = locale !== chosenLocale;
  const isLongComing = useDebouncedValue(isComing, LONG_MS) && isComing;
  const [shownWork, saveShownWork] = useShownWork();
  return (
    <>
      <ChoiceRow<ThemeMode>
        name="colours"
        label={t('settings.theme.aria')}
        stored={mode}
        save={async (value) => setMode(value)}
        options={[
          { value: 'system', label: t('settings.theme.system') },
          { value: 'light', label: t('settings.theme.light') },
          { value: 'dark', label: t('settings.theme.dark') },
        ]}
      />
      <ChoiceRow<LandscapeMode>
        name="landscape"
        label={t('settings.theme.landscape')}
        description={t('settings.theme.landscapeHelp')}
        stored={landscapeMode}
        save={async (value) => setLandscapeMode(value)}
        options={[
          { value: 'off', label: t('settings.theme.landscapeOff') },
          { value: 'start', label: t('settings.theme.landscapeStart') },
          { value: 'everywhere', label: t('settings.theme.landscapeEverywhere') },
        ]}
      />
      <ChoiceRow<ShownWork>
        name="shownWork"
        label={t('settings.shownWork')}
        description={t('settings.shownWork.help')}
        stored={shownWork}
        save={async (value) => saveShownWork(value)}
        options={[
          { value: 'answer', label: t('settings.shownWork.answer') },
          { value: 'normal', label: t('settings.shownWork.normal') },
          { value: 'everything', label: t('settings.shownWork.everything') },
        ]}
      />
      <ChoiceRow<SupportedLocale>
        name="language"
        label={t('language.title')}
        description={isLongComing ? t('language.coming') : undefined}
        stored={chosenLocale}
        save={async (value) => setLocale(value)}
        options={SUPPORTED_LOCALES.map(({ code, nativeName }) => ({ value: code, label: nativeName }))}
      />
      <SettingRow label={t('settings.world')} description={t('settings.worldHelp')}>
        {({ id, descriptionId }) => <QuietButton id={id} href="/world" aria-describedby={descriptionId}>{t('settings.worldOpen')}</QuietButton>}
      </SettingRow>
    </>
  );
}

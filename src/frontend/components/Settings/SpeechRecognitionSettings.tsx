"use client";

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { SUPPORTED_LOCALES } from '@/frontend/i18n';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types';
import type { SpeechSettings } from '@/shared/types/storage';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { ChoiceRow, SwitchRow } from './SavedRow';

const BY_ITSELF = '';

const canWriteDownSpeech = ({ provider, adapter }: Model) => (
  provider !== 'azure' && (adapter === undefined || adapter === 'openai' || adapter === 'openai-responses')
);

export default function SpeechRecognitionSettings() {
  const { settings, settingsHydrated, updateSettings } = useStorage();
  const { localeInfo, t } = useI18n();
  const [models, setModels] = useState<Model[]>();
  const speech = settings.speech;
  const save = (change: Partial<SpeechSettings>) => (
    updateSettings((now) => ({ ...now, speech: { ...now.speech, ...change } }))
  );

  useEffect(() => {
    let isGone = false;
    void modelService.tryLoadModels().then((loaded) => {
      if (!isGone && loaded) setModels(loaded.filter(canWriteDownSpeech));
    });
    return () => { isGone = true; };
  }, []);

  const chosen = models?.find(({ id }) => id === speech.transcriptionModelId);
  const first = models?.[0]?.id;
  useEffect(() => {
    if (!settingsHydrated || chosen || !first) return;
    updateSettings((now) => ({ ...now, speech: { ...now.speech, transcriptionModelId: first } })).catch(() => undefined);
  }, [chosen, first, settingsHydrated, updateSettings]);

  const languages = useMemo(() => {
    const names = new Intl.DisplayNames([localeInfo.languageTag], { type: 'language' });
    const own = speech.language && !SUPPORTED_LOCALES.some(({ code }) => code === speech.language) ? [speech.language] : [];
    return [...own, ...SUPPORTED_LOCALES.map(({ code }) => code)].map((code) => ({ value: code, label: nameOf(names, code) }));
  }, [localeInfo.languageTag, speech.language]);

  if (models?.length === 0) {
    return (
      <Typography color="textSecondary">
        {t('settings.speech.needsModel')} <Link href="/models?add=1">{t('settings.speech.addModel')}</Link>
      </Typography>
    );
  }
  return (
    <>
      <SwitchRow
        name="speech"
        label={t('settings.speech.enable')}
        description={t('settings.speech.enableDescription')}
        stored={speech.enabled !== false}
        save={(enabled) => save({ enabled })}
      />
      {models && models.length > 1 && speech.enabled !== false && (
        <ChoiceRow
          name="speech-model"
          label={t('settings.speech.transcriptionModel')}
          stored={chosen?.id ?? ''}
          save={(transcriptionModelId) => save({ transcriptionModelId })}
          options={[...distinctModelNames(models)].map(([value, label]) => ({ value, label }))}
        />
      )}
      {speech.enabled !== false && (
        <ChoiceRow
          name="speech-language"
          label={t('settings.speech.language')}
          stored={speech.language ?? BY_ITSELF}
          save={(language) => save({ language: language || undefined })}
          options={[{ value: BY_ITSELF, label: t('settings.speech.autoLanguage') }, ...languages]}
        />
      )}
    </>
  );
}

function nameOf(names: Intl.DisplayNames, code: string): string {
  try {
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

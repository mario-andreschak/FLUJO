"use client";

import React from 'react';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { KeepAwake, KeepAwakeView } from '@/shared/keepAwake';
import { ChoiceRow } from './SavedRow';

const ADDRESS = '/api/keep-awake';
const USUALLY: KeepAwakeView = { keepAwake: 'plugged-in', mayFallAsleep: true };

export default function KeepAwakeSettings() {
  const { t } = useI18n();
  const reading = useReading<KeepAwakeView>(ADDRESS);
  return (
    <WhenRead from={reading} usually={USUALLY}>
      {({ keepAwake, mayFallAsleep }) => (
        <ChoiceRow<KeepAwake>
          name="keep-awake"
          label={t('settings.keepAwake.label')}
          description={t(mayFallAsleep ? 'settings.keepAwake.help' : 'settings.keepAwake.notNeeded')}
          disabled={!mayFallAsleep}
          stored={keepAwake}
          save={async (choice) => reading.show(await request<KeepAwakeView>(ADDRESS, 'PUT', { keepAwake: choice }))}
          options={[
            { value: 'plugged-in', label: t('settings.keepAwake.pluggedIn') },
            { value: 'always', label: t('settings.keepAwake.always') },
            { value: 'never', label: t('settings.keepAwake.never') },
          ]}
        />
      )}
    </WhenRead>
  );
}

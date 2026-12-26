'use client';

import { Box } from '@mui/material';
import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ShownValue, ValuesChangedMeanwhile } from '@/shared/types/storage/globalValues';

export type ValuesChoice = 'mine' | 'theirs' | 'go-on-writing';

/** Asks which value counts when others changed the same ones meanwhile. Closing it goes back to what was typed. */
export default function ValuesChangedQuestion({ current, onChoice }: {
  current: ValuesChangedMeanwhile['current'];
  onChoice: (choice: ValuesChoice) => void;
}) {
  const { t } = useI18n();
  const nowIs = (name: string, value: ShownValue | null) => {
    if (!value) return t('settings.globalEnv.meanwhile.gone', { name });
    return value.metadata.isSecret
      ? t('settings.globalEnv.meanwhile.secret', { name })
      : t('settings.globalEnv.meanwhile.now', { name, value: value.value });
  };

  return (
    <Question
      open
      title={t('settings.globalEnv.meanwhile.title')}
      description={<>
        {t('settings.globalEnv.meanwhile.help')}
        {Object.entries(current).map(([name, value]) => (
          <Box key={name} component="span" sx={{ display: 'block', mt: 1, overflowWrap: 'anywhere' }}>{nowIs(name, value)}</Box>
        ))}
      </>}
      safeLabel={t('settings.globalEnv.meanwhile.write')}
      other={{ label: t('settings.globalEnv.meanwhile.theirs'), onClick: () => onChoice('theirs') }}
      actionLabel={t('settings.globalEnv.meanwhile.mine')}
      onAction={() => onChoice('mine')}
      onClose={() => onChoice('go-on-writing')}
    />
  );
}

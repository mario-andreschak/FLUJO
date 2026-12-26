'use client';

import { useState } from 'react';
import { Alert, Stack, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { useSaveStartValue, useStartValues, type StartValues } from '@/frontend/components/Settings/useStartValues';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useNotSavedWords } from '@/frontend/hooks/useRefusalWords';
import type { LeftOutValue, RuntimeEnvironmentName } from '@/shared/runtimeEnvironment';

const usedInstead = (name: string, { start, active }: StartValues) => ({
  FLUJO_PORT: start.port, FLUJO_DATA_DIR: start.folder === start.usualFolder ? '' : start.folder,
}[name] ?? active[name] ?? '');

const SECTIONS: Partial<Record<string, string>> = { FLUJO_DATA_DIR: 'dataFolder', FLUJO_PORT: 'address' };

function useLeftOutWords() {
  const { t } = useI18n();
  return ({ name, value, why, detail = '' }: LeftOutValue, { start: { port, folder } }: StartValues) => {
    if (why === 'invalid' || why === 'taken' || why === 'notAllowed') return t(`start.left.port.${why}`, { value, used: port });
    if (why === 'notStarted') return t('start.left.other', { name });
    return t(`start.left.folder.${why}`, { value, used: folder, detail });
  };
}

function LeftOut({ left, values }: { left: LeftOutValue; values: StartValues }) {
  const { t } = useI18n();
  const wordsOf = useLeftOutWords();
  const save = useSaveStartValue();
  const whyNotSaved = useNotSavedWords();
  const [failure, setFailure] = useState<unknown>();
  return (
    <Alert role="note" severity="warning" sx={{ borderRadius: 0, overflowWrap: 'anywhere', '& .MuiAlert-message': { overflow: 'visible' } }}>
      {wordsOf(left, values)}
      {failure !== undefined && <Typography role="alert" color="error">{whyNotSaved(failure)}</Typography>}
      <Stack direction="row" sx={{ flexWrap: 'wrap', ml: -1.5 }}>
        <QuietButton size="small" onClick={() => void save(left.name as RuntimeEnvironmentName, usedInstead(left.name, values)).catch(setFailure)}>
          {t('start.left.keep')}
        </QuietButton>
        <QuietButton size="small" href={`/settings?section=${SECTIONS[left.name] ?? 'runtimeEnv'}`}>{t('start.left.look')}</QuietButton>
      </Stack>
    </Alert>
  );
}

/** FLUJO started without something that was chosen for it. Says so on every page until the person has decided. */
export default function LeftOutNotice() {
  const { value: values } = useStartValues(useMay('installation'));
  return values?.start.leftOut.map((left) => <LeftOut key={left.name} left={left} values={values} />);
}

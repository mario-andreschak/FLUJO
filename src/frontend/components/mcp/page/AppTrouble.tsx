'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppConfig, AppState } from './appFacts';
import AppHelper from './AppHelper';
import type { AppChanges, SaveProblem } from './appsStore';
import Part from './Part';
import PlainText from './PlainText';
import { useWhyBroken } from './useWhyBroken';

/** Why an app does not start, and the ways to get it going. */
export default function AppTrouble({ app, state, onRestart, onSave }: {
  app: AppConfig;
  state: Extract<AppState, { kind: 'broken' }>;
  onRestart: () => void;
  onSave: (changes: AppChanges) => Promise<SaveProblem | undefined>;
}) {
  const { t } = useI18n();
  const [isHelping, setIsHelping] = useState(false);
  const { text, isKnown } = useWhyBroken()(app, state);
  const output = state.output ?? (isKnown ? state.reason : undefined);
  return (
    <Stack component="section" aria-label={t('apps.state.broken')} spacing={1.5}>
      <Typography sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
        {text}
      </Typography>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
        <QuietButton onClick={onRestart}>{t('common.tryAgain')}</QuietButton>
        <QuietButton aria-expanded={isHelping} onClick={() => setIsHelping(!isHelping)}>{t('apps.help')}</QuietButton>
      </Stack>
      {isHelping && <AppHelper app={app} reason={state.reason} output={state.output} onSave={onSave} />}
      {output && <Part title={t('apps.output')}><PlainText label={t('apps.output')}>{output}</PlainText></Part>}
    </Stack>
  );
}

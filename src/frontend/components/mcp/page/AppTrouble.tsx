'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import ShowMachine from '@/frontend/components/Fleet/ShowMachine';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { waitsForApproval } from '@/shared/types/mcp/appStatus';
import { isForOthersToStart, type AppConfig, type BrokenState } from './appFacts';
import AppApproval from './AppApproval';
import AppHelper from './AppHelper';
import type { AppChanges, AppProblem } from './appsStore';
import Part from './Part';
import PlainText from './PlainText';
import { useWhyBroken } from './useWhyBroken';

/** Why an app does not start, and the ways to get it going. */
export default function AppTrouble({ app, state, isStarting, onRestart, onSave }: {
  app: AppConfig;
  state: BrokenState;
  isStarting?: boolean;
  onRestart: () => void;
  onSave: (changes: AppChanges) => Promise<AppProblem | undefined>;
}) {
  const { t } = useI18n();
  const [isHelping, setIsHelping] = useState(false);
  const { text, wrote } = useWhyBroken()(app, state);
  return (
    <Stack component="section" aria-label={t(state.away ? 'apps.state.away' : 'apps.state.broken')} spacing={1.5}>
      <Typography sx={{ overflowWrap: 'anywhere' }}>{text}</Typography>
      {!isForOthersToStart(state) && (
        <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
          {waitsForApproval(state.errorCode) && <AppApproval app={app} onAllowed={onRestart} />}
          <QuietButton changes loading={isStarting} onClick={onRestart}>{t('common.tryAgain')}</QuietButton>
          {state.away
            ? <ShowMachine away={state.away} />
            : <QuietButton changes aria-expanded={isHelping} onClick={() => setIsHelping(!isHelping)}>{t('apps.help')}</QuietButton>}
        </Stack>
      )}
      {isHelping && <AppHelper app={app} reason={state.reason} output={state.output} onSave={onSave} />}
      {wrote && <Part title={t('apps.output')}><PlainText label={t('apps.output')}>{wrote}</PlainText></Part>}
    </Stack>
  );
}

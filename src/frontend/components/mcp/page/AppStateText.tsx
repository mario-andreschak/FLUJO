'use client';

import { Box, Typography } from '@mui/material';
import { StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppState } from './appFacts';

const TROUBLE = { signIn: 'needs-you', needsValues: 'needs-you', waitsForYes: 'paused', notInstalled: 'needs-you', startUnknown: 'needs-you', noAddress: 'needs-you', broken: 'failed' } as const;

/** Whether the app works, and what is missing when it does not. */
export default function AppStateText({ state }: { state: AppState }) {
  const { t, formatList } = useI18n();
  if (state.kind === 'installing') {
    return state.step
      ? <StatusLabel state="working" label={t(`apps.update.step.${state.step}`)} />
      : <StatusLabel state="paused" label={t(state.isInUse ? 'apps.state.inUse' : 'apps.state.waits')} />;
  }
  const isAway = state.awayText !== undefined && (state.kind === 'works' || state.kind === 'sleeps' || state.kind === 'broken');
  const label = isAway ? state.awayText! : state.kind === 'needsValues'
    ? t('apps.state.needsValues', { names: formatList(state.names) })
    : t(state.kind === 'signIn' && state.isAgain ? 'apps.state.signInAgain'
      : state.kind === 'broken' && state.away ? 'apps.state.away'
      : state.kind === 'notInstalled' && state.isGone ? 'apps.install.gone'
      : state.kind === 'notInstalled' && state.isUpdate ? 'apps.state.newNotInstalled' : `apps.state.${state.kind}`);
  if (state.kind === 'starting') return <StatusLabel state="working" label={label} />;
  if (!isAway && state.kind === 'works') {
    return <Typography component="span" variant="body2" color="textSecondary"><Box component="span" aria-hidden="true" sx={{ mr: 0.75, color: 'success.main' }}>●</Box><span>{label}</span></Typography>;
  }
  return !isAway && state.kind in TROUBLE
    ? <StatusLabel state={TROUBLE[state.kind as keyof typeof TROUBLE]} label={label} />
    : <Typography component="span" variant="body2" color="textSecondary">{label}</Typography>;
}

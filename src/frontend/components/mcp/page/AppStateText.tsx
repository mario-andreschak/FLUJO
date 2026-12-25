'use client';

import { Typography } from '@mui/material';
import { StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppState } from './appFacts';

const TROUBLE = { signIn: 'needs-you', needsValues: 'needs-you', broken: 'failed' } as const;

/** Whether the app works, and what is missing when it does not. */
export default function AppStateText({ state }: { state: AppState }) {
  const { t, formatList } = useI18n();
  const label = state.kind === 'needsValues'
    ? t('apps.state.needsValues', { names: formatList(state.names) })
    : t(state.kind === 'signIn' && state.isAgain ? 'apps.state.signInAgain' : `apps.state.${state.kind}`);
  if (state.kind === 'starting') return <StatusLabel state="working" label={label} />;
  return state.kind in TROUBLE
    ? <StatusLabel state={TROUBLE[state.kind as keyof typeof TROUBLE]} label={label} />
    : <Typography component="span" variant="body2" color="textSecondary">{label}</Typography>;
}

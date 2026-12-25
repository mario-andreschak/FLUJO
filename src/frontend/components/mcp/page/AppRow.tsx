'use client';

import { Box, Checkbox, Stack, Typography } from '@mui/material';
import StarRounded from '@mui/icons-material/StarRounded';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { CutText, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfApp, type AppConfig, type AppState } from './appFacts';
import AppStateText from './AppStateText';
import { useWhyBroken } from './useWhyBroken';

/** One app: its name, how many tools it has, who uses it, and whether it works. */
export default function AppRow({ app, line, state, isOpenToAll, href, isOpen, isChosen, onSelect, onInstall }: {
  app: AppConfig;
  line: string;
  state?: AppState;
  /** An admin opened it for everybody here, though it reaches the whole computer. */
  isOpenToAll?: boolean;
  /** Where the row leads in a new tab. */
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
  onInstall: () => void;
}) {
  const { t } = useI18n();
  const name = nameOfApp(app);
  const whyBroken = useWhyBroken();
  const reason = state?.kind === 'broken' ? whyBroken(app, state).text : state?.kind === 'waitsForYes' ? t('values.place.waits', state) : undefined;
  return (
    <Box component="li" data-app-name={app.name}>
      <ItemRow
        roomy
        href={isChosen === undefined ? href : undefined}
        checked={isChosen}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={isChosen === undefined
          ? <ServerLogo name={name} config={app} size={36} />
          : <Checkbox aria-hidden="true" checked={isChosen} tabIndex={-1} slotProps={{ input: { tabIndex: -1 } }} sx={{ p: 0.75 }} />}
        primary={(
          <Stack component="span" direction="row" spacing={0.75} sx={{ alignItems: 'center', fontWeight: 600 }}>
            <Typography component="span" sx={{ fontWeight: 'inherit', overflowWrap: 'anywhere', minWidth: 0 }}>{name}</Typography>
            {app.favorite && <StarRounded role="img" aria-label={t('ui.list.starred')} fontSize="inherit" sx={{ color: 'text.secondary' }} />}
          </Stack>
        )}
        secondary={(
          <>
            {line}
            {isOpenToAll && <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{t('apps.people.isOpen')}</Typography>}
            {reason && <CutText component="span" variant="body2" color="textSecondary" lines={2}>{reason}</CutText>}
          </>
        )}
        state={state && <AppStateText state={state} />}
      />
      {isChosen === undefined && <Box sx={{ pl: 7.5, pb: 1, '&:empty': { display: 'none' } }}><MachineChangeMark kind="app" itemId={app.name} />{state?.kind === 'notInstalled' && <QuietButton onClick={onInstall}>{t(state.hasFailed ? 'ui.tryAgain' : 'apps.installNow')}</QuietButton>}</Box>}
    </Box>
  );
}

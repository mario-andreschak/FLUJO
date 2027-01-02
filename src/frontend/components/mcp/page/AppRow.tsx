'use client';

import { Box, Switch, Typography } from '@mui/material';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { CutText, ItemRow, RowName, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { shippedAppOf } from '@/frontend/utils/shippedApps';
import { nameOfApp, type AppConfig, type AppState } from './appFacts';
import AppStateText from './AppStateText';
import { useWhyBroken } from './useWhyBroken';

/** One app: its name, what it does or who uses it, and whether it works. */
export default function AppRow({ app, line, state, isOpenToAll, href, isOpen, isChosen, onSelect, onInstall, onSwitch }: {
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
  onSwitch: (isOn: boolean) => void;
}) {
  const { t } = useI18n();
  const name = nameOfApp(app);
  const shipped = shippedAppOf(app);
  const whyBroken = useWhyBroken();
  const reason = state?.kind === 'broken' ? whyBroken(app, state).text : state?.kind === 'waitsForYes' ? t('problem.SHARED_VALUE_WAITS', state) : undefined;
  return (
    <Box data-app-name={app.name}>
      <ItemRow
        roomy
        href={isChosen === undefined ? href : undefined}
        checked={isChosen}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={<ServerLogo name={name} config={app} size={36} />}
        primary={<RowName isStarred={app.favorite}>{name}</RowName>}
        secondaryLines={1}
        secondary={(
          <>
            {shipped ? t(`apps.shipped.${shipped}.about`) : line}
            {isOpenToAll && <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{t('apps.people.isOpen')}</Typography>}
            {reason && <CutText component="span" variant="body2" color="textSecondary" lines={2}>{reason}</CutText>}
          </>
        )}
        state={state && <AppStateText state={state} />}
        trailing={isChosen === undefined && (
          <Switch size="small" checked={!app.disabled} onChange={event => onSwitch(event.target.checked)} slotProps={{ input: { 'aria-label': `${t('apps.isOn')}: ${name}` } }} />
        )}
      />
      {isChosen === undefined && <Box sx={{ pl: 7.5, pb: 1, '&:empty': { display: 'none' } }}><MachineChangeMark kind="app" itemId={app.name} />{state?.kind === 'notInstalled' && !state.needsFile && <QuietButton changes onClick={onInstall}>{t(state.hasFailed ? 'ui.tryAgain' : 'apps.installNow')}</QuietButton>}</Box>}
    </Box>
  );
}

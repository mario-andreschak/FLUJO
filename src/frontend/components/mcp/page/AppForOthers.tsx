'use client';

import { Box, Stack, Switch, Typography } from '@mui/material';
import { useNeedsToken } from '@/frontend/access/rights';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { CopyButton, QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { getSelectedWorkspace, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { buildSingleServerJson } from '@/utils/mcp/mcpFormats';
import type { AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';
import PlainText from './PlainText';

/** Programs outside FLUJO may use the app at an address of FLUJO. */
export default function AppForOthers({ app, onChange }: { app: AppConfig; onChange: (changes: AppChanges) => void }) {
  const { t } = useI18n();
  useHasControl('exposeAsMcpServer');
  const needsToken = useNeedsToken();
  const { origin } = window.location;
  const address = withWorkspaceUrl(`${origin}/mcp-proxy/${encodeURIComponent(app.name)}`);
  return (
    <>
      <SettingRow label={t('apps.others.allow')} description={t('apps.others.about')}>
        {({ id, descriptionId }) => (
          <Switch
            checked={app.exposeAsMcpServer === true}
            onChange={event => onChange({ exposeAsMcpServer: event.target.checked })}
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
      {app.exposeAsMcpServer && (
        <>
          <PlainText label={t('apps.address')}>{address}</PlainText>
          <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
            <CopyButton text={address} label={t('apps.others.copyAddress')} />
            <CopyButton
              text={buildSingleServerJson(app.name, app, origin, 'claude', { workspace: getSelectedWorkspace(), needsToken })}
              label={t('apps.others.copyJson')}
            />
          </Stack>
          {needsToken && (
            <Box>
              <Typography variant="body2" color="text.secondary">{t('apps.others.token')}</Typography>
              <QuietButton size="small" href={withWorkspaceUrl('/settings?section=users&open=tokens')} sx={{ ml: -1 }}>{t('settings.users.tokens.title')}</QuietButton>
            </Box>
          )}
        </>
      )}
    </>
  );
}

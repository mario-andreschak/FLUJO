'use client';

import { useState } from 'react';
import { Stack, Switch } from '@mui/material';
import { copyText } from '@/frontend/utils/copyText';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { getSelectedWorkspace, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { buildSingleServerJson } from '@/utils/mcp/mcpFormats';
import type { AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';
import PlainText from './PlainText';

/** Programs outside FLUJO may use the app at an address of FLUJO. */
export default function AppForOthers({ app, onChange }: { app: AppConfig; onChange: (changes: AppChanges) => void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<'address' | 'json'>();
  useHasControl('exposeAsMcpServer');
  const { origin } = window.location;
  const address = withWorkspaceUrl(`${origin}/mcp-proxy/${encodeURIComponent(app.name)}`);
  const copy = (what: 'address' | 'json', text: string) => void copyText(text).then(isCopied => setCopied(isCopied ? what : undefined));
  const label = (what: 'address' | 'json', text: string) => copied === what ? t('apps.copied') : text;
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
          <Stack direction="row" useFlexGap spacing={1} aria-live="polite" sx={{ flexWrap: 'wrap' }}>
            <QuietButton onClick={() => copy('address', address)}>{label('address', t('apps.others.copyAddress'))}</QuietButton>
            <QuietButton onClick={() => copy('json', buildSingleServerJson(app.name, app, origin, 'claude', getSelectedWorkspace()))}>
              {label('json', t('apps.others.copyJson'))}
            </QuietButton>
          </Stack>
        </>
      )}
    </>
  );
}

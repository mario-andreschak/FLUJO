'use client';

import { Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { v4 as uuid } from 'uuid';
import Trans from '@/frontend/components/shared/Trans';
import { CopyButton, Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { WebhookTriggerConfig } from '@/shared/types/plannedExecution';

interface AddressStartProps {
  config: WebhookTriggerConfig;
  onChange: (config: WebhookTriggerConfig) => void;
  /** A new automation has its id before it is saved, so its address can be shown. */
  executionId: string;
  saved: boolean;
}

/** An address and a secret word another program needs to start the automation. */
export default function AddressStart({ config, onChange, executionId, saved }: AddressStartProps) {
  const { t } = useI18n();
  const address = withWorkspaceUrl(`${window.location.origin}/api/webhooks/${encodeURIComponent(executionId)}`);
  return (
    <Stack useFlexGap spacing={1.5}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end', '& > div': { flex: 1 } }}>
        <Field label={t('automations.start.address')} value={address} slotProps={{ input: { readOnly: true } }} />
        <CopyButton text={address} sx={{ flexShrink: 0 }} />
      </Stack>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'flex-end', '& > div': { flex: '1 1 160px' } }}>
        <Field label={t('automations.start.secret')} type="password" autoComplete="off" value={config.token} slotProps={{ input: { readOnly: true } }} />
        <CopyButton text={config.token} sx={{ flexShrink: 0 }} />
        <QuietButton onClick={() => onChange({ ...config, token: uuid() })}>{t('automations.start.newSecret')}</QuietButton>
      </Stack>
      <Typography variant="body2" color="textSecondary">
        {t(saved ? 'automations.start.secretSaved' : 'automations.start.addressPending')}{' '}
        <Trans message="automations.start.addressHow" values={{ header: <code>X-Flujo-Token</code>, query: <code>?token=…</code> }} />
      </Typography>
      <FormControlLabel
        control={<Checkbox checked={config.allowExternal === true} onChange={event => onChange({ ...config, allowExternal: event.target.checked })} />}
        label={t('automations.start.otherMachines')}
      />
      {config.allowExternal && <Typography variant="body2" color="textSecondary">{t('automations.start.otherMachinesHelp')}</Typography>}
    </Stack>
  );
}

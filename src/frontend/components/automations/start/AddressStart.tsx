'use client';

import { useState } from 'react';
import { Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { v4 as uuid } from 'uuid';
import { copyText } from '@/frontend/components/shared/CopyLinkButton';
import Trans from '@/frontend/components/shared/Trans';
import { Field, QuietButton } from '@/frontend/components/ui';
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

function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useI18n();
  const [isCopied, setIsCopied] = useState(false);
  return (
    <QuietButton onClick={() => void copyText(text).then(setIsCopied)} sx={{ flexShrink: 0 }}>
      <span aria-live="polite">{isCopied ? t('magicLink.copied') : label}</span>
    </QuietButton>
  );
}

/** An address and a secret word another program needs to start the automation. */
export default function AddressStart({ config, onChange, executionId, saved }: AddressStartProps) {
  const { t } = useI18n();
  const address = withWorkspaceUrl(`${window.location.origin}/api/webhooks/${encodeURIComponent(executionId)}`);
  return (
    <Stack useFlexGap spacing={1.5}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end', '& > :first-of-type': { flex: 1 } }}>
        <Field label={t('automations.start.address')} value={address} slotProps={{ input: { readOnly: true } }} />
        <CopyButton key={address} text={address} label={t('automations.start.copy')} />
      </Stack>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'flex-end', '& > :first-of-type': { flex: '1 1 160px' } }}>
        <Field label={t('automations.start.secret')} type="password" autoComplete="off" value={config.token} slotProps={{ input: { readOnly: true } }} />
        <CopyButton key={config.token} text={config.token} label={t('automations.start.copy')} />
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

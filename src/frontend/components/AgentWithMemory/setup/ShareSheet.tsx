"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { BehaviorProposal } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';

interface Share {
  onClose: () => void;
  onShared: () => Promise<unknown>;
}

function ShareForm({ suggestion, onClose, onShared }: Share & { suggestion: BehaviorProposal }) {
  const { t } = useI18n();
  const { id, detail, change } = useAgentPage();
  const [why, setWhy] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const share = async () => {
    setSaving(true);
    setFailed(false);
    try {
      await change(() => personasService.promoteImprovement(id, suggestion.id, { confirmation: 'PROMOTE', migrationNotes: why.trim() }));
      onClose();
      await onShared();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return (
    <Stack
      component="form"
      spacing={2.5}
      onSubmit={(event: React.FormEvent) => {
        event.preventDefault();
        if (why.trim() && !saving) void share();
      }}
    >
      <Typography color="textSecondary">{t('agentPage.suggestions.shareHelp', { template: detail.roleVersion.name })}</Typography>
      <Field
        autoFocus
        required
        multiline
        minRows={3}
        label={t('agentPage.suggestions.why')}
        help={t('agentPage.suggestions.whyHelp')}
        value={why}
        onChange={({ target }) => setWhy(target.value)}
        slotProps={{ htmlInput: { maxLength: 10_000 } }}
      />
      {failed ? <Typography role="alert" color="error">{t('agentPage.failedKept')}</Typography> : null}
      <MainButton type="submit" loading={saving} disabled={!why.trim()} sx={{ alignSelf: 'flex-start' }}>
        {t(failed ? 'ui.tryAgain' : 'agentPage.suggestions.shareNow')}
      </MainButton>
    </Stack>
  );
}

export default function ShareSheet({ suggestion, ...share }: Share & { suggestion: BehaviorProposal | null }) {
  const { t } = useI18n();
  return (
    <Sheet open={suggestion !== null} title={t('agentPage.suggestions.share')} onClose={share.onClose}>
      {suggestion ? <ShareForm key={suggestion.id} suggestion={suggestion} {...share} /> : null}
    </Sheet>
  );
}

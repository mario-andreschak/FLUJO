"use client";

import React, { useEffect, useState } from 'react';
import { CircularProgress, Stack, Typography } from '@mui/material';
import { Fold, MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personaSettingsService } from '@/frontend/services/personas/settings';
import { saveFile } from '@/frontend/utils/saveFile';
import type { PersonaExportPreview } from '@/shared/types/enduringAgent';
import { useAgentPage } from './AgentContext';

const SCOPE = { scope: 'configuration_only' } as const;

function Content({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { id } = useAgentPage();
  const [preview, setPreview] = useState<PersonaExportPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    personaSettingsService.exportPreview(id, SCOPE).then(
      (next) => { if (current) setPreview(next); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [attempt, id]);

  const save = async () => {
    setSaving(true);
    try {
      saveFile(await personaSettingsService.exportConfiguration(id, SCOPE));
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  if (failed) {
    return (
      <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Typography role="alert">{t('agentPage.copy.failed')}</Typography>
        <QuietButton onClick={() => { setFailed(false); setPreview(null); setAttempt((value) => value + 1); }}>{t('ui.tryAgain')}</QuietButton>
      </Stack>
    );
  }
  if (!preview) return <CircularProgress size={24} aria-label={t('agentPage.loading')} />;
  return (
    <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
      <Typography>{t('agentPage.copy.help')}</Typography>
      <Typography component="h3" variant="h3">{t('agentPage.copy.included')}</Typography>
      <Typography>{t('agentPage.copy.includedList', { versions: preview.included.roleVersions })}</Typography>
      <Typography component="h3" variant="h3">{t('agentPage.copy.excluded')}</Typography>
      <Stack component="ul" sx={{ m: 0, pl: 2.5 }}>
        {[...new Set(preview.excluded.map((category) => t(`agentPage.copy.category.${category}`)))].map((label) => (
          <li key={label}>{label}</li>
        ))}
      </Stack>
      <MainButton loading={saving} onClick={() => void save()}>{t('agentPage.copy.download')}</MainButton>
      <Fold title={t('ui.details')}>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t('agentPage.copy.checksum', { digest: preview.artifact.sha256 })}</Typography>
      </Fold>
    </Stack>
  );
}

/** A file with the setup of the agent, without its memory and without anything private. */
export default function SaveCopySheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={t('agentPage.saveCopy')} onClose={onClose}>
      <Content onClose={onClose} />
    </Sheet>
  );
}

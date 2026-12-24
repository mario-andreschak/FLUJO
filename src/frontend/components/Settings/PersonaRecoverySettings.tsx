'use client';

import React, { useRef, useState } from 'react';
import { Alert, Box, Paper, Stack, TextField, Typography } from '@mui/material';
import { MainButton, Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { UploadDiskFullError } from '@/frontend/utils/uploadInParts';
import { isValidWorkspaceName } from '@/frontend/utils/workspaceSelection';
import { AGENTS_SELECTION, type BackupJob } from '@/shared/types/backup';
import type { PersonaRecoveryRestorePreview } from '@/shared/types/personaRecovery';
import BackupJobs from './BackupJobs';
import { BackupNotStarted, restoreFile, useBackups } from './useBackups';

const AGENTS = [AGENTS_SELECTION];
const NOT_STARTED = new Map<number, TranslationKey>([
  [403, 'settings.personaRecovery.localOnly'], [423, 'settings.personaRecovery.locked'],
]);

function whyNotStarted(error: unknown): TranslationKey {
  if (error instanceof UploadDiskFullError) return 'settings.backup.sendingDiskFull';
  return (error instanceof BackupNotStarted && NOT_STARTED.get(error.status)) || 'settings.personaRecovery.notStarted';
}

function Preview({ preview }: { preview: PersonaRecoveryRestorePreview }) {
  const { t, formatDate, formatList } = useI18n();
  const { sourceCounts: counts } = preview;
  return (
    <Stack component="span" spacing={2} sx={{ overflowWrap: 'anywhere' }}>
      <span>{t('settings.personaRecovery.source', { workspace: preview.sourceWorkspace, date: formatDate(preview.capturedAt, { dateStyle: 'medium', timeStyle: 'medium' }) })}</span>
      <span>{t('settings.personaRecovery.contents', {
        personas: counts.personas ?? 0, memories: counts['persona-memories'] ?? 0,
        tasks: counts['persona-work-items'] ?? 0, conversations: counts.conversations ?? 0, flows: counts.flows ?? 0,
      })}</span>
      <span>{t('settings.personaRecovery.destination')} <strong>{preview.destinationWorkspace}</strong></span>
      {preview.destinationExists && <span>{t('settings.personaRecovery.addsMissing')}</span>}
      {preview.keptPersonas.length > 0 && <span>{t('settings.personaRecovery.kept', { names: formatList(preview.keptPersonas) })}</span>}
      <span>{t('settings.personaRecovery.frozen')}</span>
      {!!counts.conversationLogSequenceAnomalies && <span>{t('settings.personaRecovery.historyNotice')}</span>}
      <span>{t('settings.personaRecovery.connections', { models: preview.requiredModelIds.length, apps: preview.requiredAppNames.length })}</span>
    </Stack>
  );
}

export default function PersonaRecoverySettings() {
  const { t } = useI18n();
  const { workspace, backups, file, isSending, create, restoreKept, ask } = useBackups(true);
  const [source, setSource] = useState<File | BackupJob | null>(null);
  const [typed, setTyped] = useState<{ workspace: string; name: string } | null>(null);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const [toReview, setToReview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const destinationRef = useRef<HTMLInputElement>(null);
  const reviewed = backups.find(({ id, state }) => id === toReview && state === 'review');
  const destination = typed?.workspace === workspace ? typed.name : workspace;

  const attempt = async (task: () => Promise<void>) => {
    setProblem(null);
    try {
      await task();
    } catch (error) {
      setProblem(whyNotStarted(error));
    }
  };
  const lookInside = () => attempt(async () => {
    if (!source) return;
    if (source instanceof File) void restoreFile(source, AGENTS, destination);
    else await restoreKept(source, AGENTS, destination);
    setSource(null);
  });

  return (
    <Paper sx={{ p: { xs: 2, sm: 3 }, mb: 3, minWidth: 0 }}>
      <Typography variant="h6" component="h3" gutterBottom>{t('settings.personaRecovery.title')}</Typography>
      <Typography sx={{ mb: 1 }}>{t('settings.personaRecovery.description')}</Typography>
      <Alert severity="warning" sx={{ mb: 2 }}>{t('settings.personaRecovery.sensitive')}</Alert>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 2 }}>{t('settings.personaRecovery.exclusions')}</Typography>
      <MainButton onClick={() => void attempt(() => create(AGENTS))}>{t('settings.personaRecovery.prepare')}</MainButton>
      {problem && <Alert severity="error" sx={{ mt: 2 }}>{t(problem)}</Alert>}
      <BackupJobs
        backups={backups}
        file={file}
        onReview={({ id }) => setToReview(id)}
        onRestore={(backup) => { setSource(backup); destinationRef.current?.focus(); }}
        onSendAgain={() => { if (file) void restoreFile(file.file, file.selections, file.destination); }}
        onAsk={(method, backup) => void ask(method, backup)}
      />
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, mt: 2 }}>
        <QuietButton sx={{ ml: -1 }} onClick={() => inputRef.current?.click()}>{t('settings.personaRecovery.chooseFile')}</QuietButton>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(event) => { setSource(event.target.files?.[0] ?? null); event.target.value = ''; }}
        />
        {source && (
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {t('settings.backup.selectedFile', { name: source instanceof File ? source.name : source.fileName })}
          </Typography>
        )}
        <TextField
          fullWidth
          inputRef={destinationRef}
          label={t('settings.personaRecovery.destination')}
          value={destination}
          helperText={t('settings.personaRecovery.destinationHelp')}
          slotProps={{ htmlInput: { maxLength: 64 } }}
          onChange={(event) => setTyped({ workspace, name: event.target.value })}
        />
        <QuietButton sx={{ ml: -1 }} disabled={!source || !isValidWorkspaceName(destination) || isSending} onClick={() => void lookInside()}>
          {t('settings.personaRecovery.inspect')}
        </QuietButton>
      </Box>
      <Question
        open={reviewed !== undefined}
        title={t('settings.personaRecovery.inspect')}
        description={reviewed?.agents?.preview && <Preview preview={reviewed.agents.preview} />}
        actionLabel={t('settings.personaRecovery.restore')}
        safeLabel={t('common.cancel')}
        onAction={() => { setToReview(null); if (reviewed) void ask('POST', reviewed, { confirmed: true }); }}
        onClose={() => setToReview(null)}
      />
    </Paper>
  );
}

'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { getSelectedWorkspace, isValidWorkspaceName, onWorkspaceChanged, workspacePageUrl } from '@/frontend/utils/workspaceSelection';
import { PERSONA_RECOVERY_MAX_ARCHIVE_BYTES, type PersonaRecoveryBackupSummary, type PersonaRecoveryRestorePreview } from '@/shared/types/personaRecovery';
import { saveAsFile } from '@/frontend/utils/saveAsFile';

const dialogActionsSx = {
  flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: 1,
  '& .MuiButton-root': { minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere', whiteSpace: 'normal' },
} as const;

const failureKeys = {
  capture: 'settings.personaRecovery.captureFailed',
  inspect: 'settings.personaRecovery.inspectFailed',
  restore: 'settings.personaRecovery.restoreFailed',
} as const;
type RecoveryAction = keyof typeof failureKeys;
/** Only messages translated by this UI may be presented as recovery errors. */
class RecoveryUiError extends Error {}

export default function PersonaRecoverySettings() {
  const { t, formatDate, formatList } = useI18n();
  const [workspace, setWorkspace] = useState(getSelectedWorkspace);
  const [file, setFile] = useState<File | null>(null);
  const [destination, setDestination] = useState(getSelectedWorkspace);
  const [backup, setBackup] = useState<{ blob: Blob; summary: PersonaRecoveryBackupSummary } | null>(null);
  const [preview, setPreview] = useState<PersonaRecoveryRestorePreview | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const [busyWith, setBusyWith] = useState<RecoveryAction | null>(null);
  const busy = busyWith !== null;
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const prepareRef = useRef<HTMLButtonElement>(null);
  const inspectRef = useRef<HTMLButtonElement>(null);
  const restoredLinkRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const dialogWorkspaceRef = useRef<string | null>(null);
  const requestRef = useRef<{ controller: AbortController; generation: number } | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const unsubscribe = onWorkspaceChanged((selected) => {
      generation.current++;
      dialogWorkspaceRef.current = null;
      requestRef.current?.controller.abort();
      setWorkspace(selected); setFile(null); setDestination(selected); setBackup(null); setPreview(null); setRestored(null); setError(null); setBusyWith(null);
      if (inputRef.current) inputRef.current.value = '';
    });
    return () => { unsubscribe(); generation.current++; requestRef.current?.controller.abort(); };
  }, []);

  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  const run = async (action: RecoveryAction, task: (signal: AbortSignal, current: () => boolean) => Promise<void>) => {
    requestRef.current?.controller.abort();
    const request = { controller: new AbortController(), generation: ++generation.current };
    requestRef.current = request;
    const current = () => generation.current === request.generation && getSelectedWorkspace() === workspace;
    setBusyWith(action); setError(null); setRestored(null);
    try { await task(request.controller.signal, current); }
    catch (reason) {
      if (current() && !request.controller.signal.aborted) {
        setError(reason instanceof RecoveryUiError ? reason.message : t(failureKeys[action]));
      }
    }
    finally { if (current()) setBusyWith(null); }
  };
  const checkResponse = async (response: Response, action: RecoveryAction) => {
    if (!response.ok) {
      const key = response.status === 423 ? 'settings.personaRecovery.locked'
        : response.status === 403 ? 'settings.personaRecovery.localOnly'
          : response.status === 413 ? 'settings.personaRecovery.fileLimit' : failureKeys[action];
      throw new RecoveryUiError(t(key));
    }
  };
  const endpoint = `/api/persona-recovery?workspace=${encodeURIComponent(workspace)}`;
  const prepare = () => run('capture', async (signal, current) => {
    const response = await fetch(endpoint, { method: 'POST', headers: { 'x-persona-recovery-action': 'capture' }, signal });
    await checkResponse(response, 'capture');
    const summary = JSON.parse(decodeURIComponent(response.headers.get('x-flujo-persona-recovery-summary') ?? '')) as PersonaRecoveryBackupSummary;
    const blob = await response.blob();
    if (summary.sourceWorkspace !== workspace || blob.size !== summary.archiveBytes) throw new RecoveryUiError(t('settings.personaRecovery.captureFailed'));
    if (current()) { dialogWorkspaceRef.current = workspace; setBackup({ blob, summary }); }
  });
  const inspect = () => run('inspect', async (signal, current) => {
    if (!file || !file.size || file.size > PERSONA_RECOVERY_MAX_ARCHIVE_BYTES) throw new RecoveryUiError(t('settings.personaRecovery.fileLimit'));
    const response = await fetch(`${endpoint}&destination=${encodeURIComponent(destination)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/zip', 'x-persona-recovery-action': 'inspect' }, body: file, signal,
    });
    await checkResponse(response, 'inspect');
    const next = await response.json() as PersonaRecoveryRestorePreview;
    if (current()) { dialogWorkspaceRef.current = workspace; setPreview(next); }
  });
  const restore = () => run('restore', async (signal, current) => {
    if (!file || !preview) return;
    const response = await fetch(`${endpoint}&destination=${encodeURIComponent(preview.destinationWorkspace)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/zip', 'x-persona-recovery-action': 'restore' }, body: file, signal,
    });
    await checkResponse(response, 'restore');
    const result = await response.json() as { workspace: string };
    if (current()) { setRestored(result.workspace); setPreview(null); }
  });
  const working = t(busyWith === 'capture' ? 'settings.personaRecovery.capturing' : 'settings.personaRecovery.working');
  const download = () => {
    if (!backup) return;
    saveAsFile(backup.blob, `flujo-persona-recovery-${backup.summary.captureId}.zip`);
    setBackup(null);
  };
  const contents = (counts: Record<string, number>) => t('settings.personaRecovery.contents', {
    personas: counts.personas ?? 0, memories: counts['persona-memories'] ?? 0,
    tasks: counts['persona-work-items'] ?? 0, conversations: counts.conversations ?? 0, flows: counts.flows ?? 0,
  });
  const leftOutNames = ({ count, names }: PersonaRecoveryBackupSummary['leftOut']) => formatList(
    count > names.length ? [...names, t('settings.personaRecovery.moreLeftOut', { count: count - names.length })] : names,
  );
  const source = (value: { sourceWorkspace: string; capturedAt: number }) => t('settings.personaRecovery.source', {
    workspace: value.sourceWorkspace, date: formatDate(value.capturedAt, { dateStyle: 'medium', timeStyle: 'medium' }),
  });
  // Preparing a preview disables its trigger during the request, so the browser
  // may move focus to body before MUI records where to restore it. Restore to an
  // explicit, still-mounted control only in the workspace that opened the dialog.
  const restoreDialogFocus = (target: HTMLElement | null) => {
    if (dialogWorkspaceRef.current === getSelectedWorkspace() && target?.isConnected) target.focus();
  };

  return <>
    <Typography sx={{ mb: 1 }}>{t('settings.personaRecovery.description')}</Typography>
    <Alert severity="warning" sx={{ mb: 2 }}>{t('settings.personaRecovery.sensitive')}</Alert>
    <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{t('settings.personaRecovery.exclusions')}</Typography>
    <QuietButton ref={prepareRef} disabled={busy} onClick={() => void prepare()} sx={{ ml: -1.5 }}>{t('settings.personaRecovery.prepare')}</QuietButton>
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, mt: 2, '& > button': { ml: -1.5 } }}>
      <QuietButton disabled={busy} onClick={() => inputRef.current?.click()}>
        {t('settings.personaRecovery.chooseFile')}
      </QuietButton>
      <input ref={inputRef} type="file" accept=".zip,application/zip" hidden disabled={busy} onChange={(event) => {
          setFile(event.target.files?.[0] ?? null); setPreview(null); setRestored(null); setError(null);
      }} />
      {file && <Typography variant="body2" sx={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>{file.name}</Typography>}
      <TextField fullWidth label={t('settings.personaRecovery.destination')} value={destination} disabled={busy}
        helperText={t('settings.personaRecovery.destinationHelp')} slotProps={{ htmlInput: { maxLength: 64 } }}
        onChange={(event) => { setDestination(event.target.value); setPreview(null); setRestored(null); }} />
      <QuietButton ref={inspectRef} disabled={busy || !file || !isValidWorkspaceName(destination)} onClick={() => void inspect()}>{t('settings.personaRecovery.inspect')}</QuietButton>
    </Box>
    {busy && <Box role="status" sx={{ display: 'flex', gap: 1, alignItems: 'center', mt: 2 }}>
      <CircularProgress size={20} aria-label={working} />
      <Typography>{working}</Typography>
    </Box>}
    {/* Moving focus announces errors; a live alert would repeat the same message. */}
    {error && !preview && <Alert ref={errorRef} tabIndex={-1} aria-live="off" severity="error" sx={{ mt: 2 }}>{error}</Alert>}
    {restored && <Alert severity="success" sx={{ mt: 2, overflowWrap: 'anywhere' }}>
      {t('settings.personaRecovery.success', { workspace: restored })}
      <Box sx={{ mt: 1 }}><QuietButton ref={restoredLinkRef} href={workspacePageUrl(restored)}>{t('settings.personaRecovery.open')}</QuietButton></Box>
    </Alert>}
    <Dialog open={backup !== null} onClose={() => setBackup(null)} disableRestoreFocus
      slotProps={{ transition: { onExited: () => restoreDialogFocus(prepareRef.current) } }}
      fullWidth maxWidth="sm" aria-labelledby="persona-recovery-download-title">
      <DialogTitle id="persona-recovery-download-title">{t('settings.personaRecovery.prepare')}</DialogTitle>
      <DialogContent sx={{ overflowWrap: 'anywhere' }}>
        {backup && <><Typography>{source(backup.summary)}</Typography><Typography sx={{ my: 2 }}>{contents(backup.summary.counts)}</Typography></>}
        {!!backup?.summary.counts.conversationLogSequenceAnomalies && <Alert severity="info" sx={{ mb: 2 }}>{t('settings.personaRecovery.historyNotice')}</Alert>}
        {!!backup?.summary.leftOut.count && <Alert severity="info" sx={{ mb: 2 }}>
          {t('settings.personaRecovery.leftOut', { names: leftOutNames(backup.summary.leftOut) })}
        </Alert>}
        <Alert severity="warning">{t('settings.personaRecovery.sensitive')}</Alert>
      </DialogContent>
      <DialogActions disableSpacing sx={dialogActionsSx}><QuietButton onClick={() => setBackup(null)}>{t('common.cancel')}</QuietButton><MainButton onClick={download}>{t('settings.personaRecovery.download')}</MainButton></DialogActions>
    </Dialog>
    <Dialog open={preview !== null} onClose={() => { if (!busy) setPreview(null); }} disableRestoreFocus
      slotProps={{ transition: { onExited: () => restoreDialogFocus(restoredLinkRef.current ?? inspectRef.current) } }}
      fullWidth maxWidth="sm" aria-labelledby="persona-recovery-restore-title">
      <DialogTitle id="persona-recovery-restore-title">{t('settings.personaRecovery.inspect')}</DialogTitle>
      <DialogContent sx={{ overflowWrap: 'anywhere' }}>
        {preview && <>
          <Typography>{source(preview)}</Typography>
          <Typography sx={{ my: 2 }}>{contents(preview.sourceCounts)}</Typography>
          <Typography sx={{ mb: 2 }}>{t('settings.personaRecovery.destination')} <strong>{preview.destinationWorkspace}</strong></Typography>
          {preview.destinationExists && <Typography sx={{ mb: 2 }}>{t('settings.personaRecovery.addsMissing')}</Typography>}
          {preview.keptPersonas.length > 0 && <Typography sx={{ mb: 2 }}>{t('settings.personaRecovery.kept', { names: formatList(preview.keptPersonas) })}</Typography>}
          <Alert severity="info">{t('settings.personaRecovery.frozen')}</Alert>
          {!!preview.sourceCounts.conversationLogSequenceAnomalies && <Alert severity="info" sx={{ mt: 2 }}>{t('settings.personaRecovery.historyNotice')}</Alert>}
          <Typography sx={{ mt: 2 }}>{t('settings.personaRecovery.connections', { models: preview.requiredModelIds.length, apps: preview.requiredAppNames.length })}</Typography>
        </>}
        {busy && <Typography role="status" sx={{ mt: 2 }}>{t('settings.personaRecovery.working')}</Typography>}
        {error && preview && <Alert ref={errorRef} tabIndex={-1} aria-live="off" severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions disableSpacing sx={dialogActionsSx}><QuietButton disabled={busy} onClick={() => setPreview(null)}>{t('common.cancel')}</QuietButton><MainButton disabled={busy} onClick={() => void restore()}>{t('settings.personaRecovery.restore')}</MainButton></DialogActions>
    </Dialog>
  </>;
}

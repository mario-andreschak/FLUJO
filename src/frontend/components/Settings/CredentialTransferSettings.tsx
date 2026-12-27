"use client";

import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Checkbox, FormControlLabel, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { TRANSFER_PROBLEMS } from '@/shared/types/credentialTransfer';
import { PART_BYTES, uploadInParts } from '@/frontend/utils/uploadInParts';
import { getSelectedWorkspace, isValidWorkspaceName, onWorkspaceChanged } from '@/frontend/utils/workspaceSelection';
import { saveAsFile } from '@/frontend/utils/saveAsFile';

export default function CredentialTransferSettings() {
  const { t } = useI18n();
  const [recipientPassphrase, setRecipientPassphrase] = useState('');
  const [localPassphrase, setLocalPassphrase] = useState('');
  const [destination, setDestination] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const clear = () => {
      generation.current++;
      requestRef.current?.abort();
      setRecipientPassphrase(''); setLocalPassphrase(''); setDestination('');
      setConfirmed(false); setFile(null); setBusy(false); setMessage(null);
      if (inputRef.current) inputRef.current.value = '';
    };
    const unsubscribe = onWorkspaceChanged(clear);
    return () => { unsubscribe(); generation.current++; requestRef.current?.abort(); };
  }, []);

  const run = async (restore: boolean) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const currentGeneration = ++generation.current;
    const workspace = getSelectedWorkspace();
    const current = () => generation.current === currentGeneration && getSelectedWorkspace() === workspace;
    setBusy(true); setMessage(null);
    try {
      let body: BodyInit;
      const headers: Record<string, string> = {};
      if (restore) {
        if (!file?.size) throw new Error();
        const form = new FormData();
        if (file.size <= PART_BYTES) form.set('file', file);
        else form.set('uploadId', await uploadInParts(file, `&workspace=${encodeURIComponent(workspace)}`, { signal: controller.signal }));
        form.set('recipientPassphrase', recipientPassphrase);
        form.set('localPassphrase', localPassphrase); form.set('workspace', destination);
        form.set('confirmCredentialTransfer', 'true'); body = form;
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ recipientPassphrase, confirmCredentialTransfer: true });
      }
      const response = await fetch(`/api/credential-transfer${restore ? '/restore' : ''}?workspace=${encodeURIComponent(workspace)}`,
        { method: 'POST', headers, body, cache: 'no-store', signal: controller.signal });
      if (!response.ok) {
        const { code } = await response.json().catch(() => ({})) as { code?: string };
        const problem = response.status === 403 ? 'other-computer' : TRANSFER_PROBLEMS.find(known => known === code);
        if (current()) setMessage({ error: true, text: t(`settings.credentialTransfer.${problem ?? 'failed'}`) });
        return;
      }
      if (restore) {
        const result = await response.json() as { workspace?: string; leftOutApps?: string[] };
        if (!result.workspace || !isValidWorkspaceName(result.workspace)) throw new Error();
        const lines = [
          t('settings.credentialTransfer.restored', { workspace: destination }),
          ...(result.leftOutApps ?? []).map(name => t('settings.backup.leftOut.hostAccess', { name })),
        ];
        if (current()) setMessage({ error: false, text: lines.join('\n') });
      } else {
        const blob = await response.blob();
        if (!current()) return;
        saveAsFile(blob, 'flujo-credentials.flujo-transfer');
      }
    } catch {
      if (current() && !controller.signal.aborted) setMessage({ error: true, text: t('settings.credentialTransfer.failed') });
    } finally {
      if (current()) { setBusy(false); setRecipientPassphrase(''); setLocalPassphrase(''); setConfirmed(false); }
    }
  };
  const ready = confirmed && recipientPassphrase.length >= 16 && !busy;

  return <>
    <Typography sx={{ mb: 2 }}>{t('settings.credentialTransfer.warning')}</Typography>
    {message && <Alert severity={message.error ? 'error' : 'success'} sx={{ mb: 2, whiteSpace: 'pre-line' }}>{message.text}</Alert>}
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 2, maxWidth: 560, '& > button': { alignSelf: 'flex-start' } }}>
      <Field type="password" autoComplete="new-password" disabled={busy}
        label={t('settings.credentialTransfer.recipientPassphrase')} help={t('encryption.recovery.minLength')} value={recipientPassphrase}
        onChange={event => setRecipientPassphrase(event.target.value)} />
      <FormControlLabel control={<Checkbox checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />}
        label={t('settings.credentialTransfer.confirm')} />
      <MainButton disabled={!ready} onClick={() => void run(false)}>{t('settings.credentialTransfer.export')}</MainButton>
      <QuietButton disabled={busy} sx={{ '&&': { ml: -1.5 } }} onClick={() => inputRef.current?.click()}>
        {file ? file.name : t('settings.backup.selectFile')}
      </QuietButton>
      <input ref={inputRef} hidden type="file" accept=".flujo-transfer" onChange={event => { setFile(event.target.files?.[0] ?? null); setMessage(null); }} />
      <Field disabled={busy} label={t('settings.credentialTransfer.workspace')} value={destination}
        onChange={event => setDestination(event.target.value)} />
      <Field type="password" autoComplete="new-password" disabled={busy}
        label={t('settings.credentialTransfer.localPassphrase')} help={t('settings.credentialTransfer.localPassphraseHelp')} value={localPassphrase}
        onChange={event => setLocalPassphrase(event.target.value)} />
      <MainButton disabled={!ready || !file || !isValidWorkspaceName(destination)
          || localPassphrase.length < 12 || localPassphrase === recipientPassphrase}
        onClick={() => void run(true)}>{t('settings.credentialTransfer.restore')}</MainButton>
    </Box>
  </>;
}

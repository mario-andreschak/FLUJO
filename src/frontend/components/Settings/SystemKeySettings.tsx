'use client';

import { useState } from 'react';
import { Alert, Box, TextField, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useMay } from '@/frontend/access/rights';
import { copyText } from '@/frontend/utils/copyText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { getSelectedWorkspace, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { TranslationKey } from '@/frontend/i18n';
import { saveAsFile } from '@/frontend/utils/saveAsFile';

export type SystemKeyStoreKind = 'windows' | 'macos' | 'linux';

/** The `systemKey` part of `POST /api/encryption/secure` `{ action: 'status' }` (#1443). */
export interface SystemKeyStatus {
  available: SystemKeyStoreKind | null;
  keptIn: SystemKeyStoreKind | null;
  recoveryKeySaved: boolean;
  problem: string | null;
}

const STORES: readonly SystemKeyStoreKind[] = ['windows', 'macos', 'linux'];

function storeKind(value: unknown): SystemKeyStoreKind | null {
  return STORES.includes(value as SystemKeyStoreKind) ? value as SystemKeyStoreKind : null;
}

export function parseSystemKeyStatus(value: unknown): SystemKeyStatus | null {
  if (!value || typeof value !== 'object') return null;
  const status = value as Record<string, unknown>;
  return {
    available: storeKind(status.available),
    keptIn: storeKind(status.keptIn),
    recoveryKeySaved: status.recoveryKeySaved === true,
    problem: typeof status.problem === 'string' && status.problem ? status.problem : null,
  };
}

export const STORE_NAME_KEYS: Readonly<Record<SystemKeyStoreKind, TranslationKey>> = {
  windows: 'settings.systemKey.store.windows',
  macos: 'settings.systemKey.store.macos',
  linux: 'settings.systemKey.store.linux',
};

function RecoveryKeyPanel({ store, saved }: { store: string; saved: boolean }) {
  const { t } = useI18n();
  const [workspace] = useState(getSelectedWorkspace);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ severity: 'error' | 'success'; text: string } | null>(null);
  const refusalWords = useRefusalWords();

  const send = async (action: 'reveal' | 'saved'): Promise<Record<string, unknown> | null> => {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(withWorkspaceUrl('/api/encryption/system-key', workspace), {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(t('settings.systemKey.revealFailed')), { code: body.code });
      return body;
    } catch (error) {
      setNotice({ severity: 'error', text: refusalWords(error) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const reveal = async () => {
    if (recoveryKey) { setRecoveryKey(null); return; }
    const body = await send('reveal');
    if (typeof body?.recoveryKey === 'string') setRecoveryKey(body.recoveryKey);
  };

  const copy = async () => {
    if (!recoveryKey) return;
    if (await copyText(recoveryKey)) setNotice({ severity: 'success', text: t('settings.systemKey.copied') });
  };

  const download = () => {
    if (!recoveryKey) return;
    const text = `FLUJO recovery key\n\n${recoveryKey}\n\nKeep this private. It opens the saved keys of this FLUJO.\n`;
    saveAsFile(new Blob([text], { type: 'text/plain' }), 'flujo-recovery-key.txt');
  };

  const markSaved = async () => {
    const body = await send('saved');
    if (body?.saved === true) { setIsSaved(true); setRecoveryKey(null); }
  };

  return (
    <Box sx={{ py: 1.5 }}>
      <Typography component="h3" variant="h3" gutterBottom>{t('settings.systemKey.recoveryTitle')}</Typography>
      <Alert severity={isSaved ? 'info' : 'warning'} sx={{ mb: 2 }}>
        {t(isSaved ? 'settings.systemKey.recoverySaved' : 'settings.systemKey.recoveryNotSaved', { store })}
      </Alert>
      {recoveryKey && (
        <TextField
          fullWidth
          label={t('settings.systemKey.keyLabel')}
          value={recoveryKey}
          slotProps={{ input: { readOnly: true, sx: { fontFamily: 'monospace' } } }}
          sx={{ mb: 2 }}
        />
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, ml: -1.5 }}>
        <QuietButton disabled={busy} onClick={() => void reveal()}>
          {t(recoveryKey ? 'settings.systemKey.hide' : 'settings.systemKey.show')}
        </QuietButton>
        {recoveryKey && <QuietButton onClick={() => void copy()}>{t('settings.systemKey.copy')}</QuietButton>}
        {recoveryKey && <QuietButton onClick={download}>{t('settings.systemKey.download')}</QuietButton>}
        {recoveryKey && !isSaved && (
          <QuietButton disabled={busy} onClick={() => void markSaved()}>{t('settings.systemKey.markSaved')}</QuietButton>
        )}
      </Box>
      {notice && <Alert severity={notice.severity} sx={{ mt: 2 }} role={notice.severity === 'error' ? 'alert' : 'status'}>{notice.text}</Alert>}
    </Box>
  );
}

/**
 * How the system key protects saved credentials (#1443),
 * the recovery key, and what to do when this computer offers no protected
 * store. Shows nothing for password or operator protection.
 */
export default function SystemKeySettings({ protection, locked, status }: {
  protection: string;
  locked: boolean;
  status: SystemKeyStatus | null;
}) {
  const { t } = useI18n();
  const mayUseRecoveryKey = useMay('installation');
  const mayLockKeys = useMay('admin');
  if (protection === 'os-store') {
    const store = t(STORE_NAME_KEYS[status?.keptIn ?? status?.available ?? 'windows']);
    return (
      <>
        {locked ? (
          <Alert severity="error" sx={{ mb: 2 }}>
            {t('settings.systemKey.locked')} {status?.problem ?? ''}
          </Alert>
        ) : (
          <Typography color="textSecondary">{t('settings.systemKey.help', { store })}</Typography>
        )}
        {!locked && mayUseRecoveryKey && <RecoveryKeyPanel store={store} saved={status?.recoveryKeySaved === true} />}
      </>
    );
  }
  if (!mayLockKeys) return null;
  if (protection === 'uninitialized' && !status?.available) {
    return <Alert severity="warning" sx={{ mb: 1 }}>{t('settings.systemKey.unavailableHere')}</Alert>;
  }
  if (protection !== 'legacy-default') return null;
  return status?.available
    ? <Alert severity="info" sx={{ mb: 1 }}>{t('settings.systemKey.movePending', { store: t(STORE_NAME_KEYS[status.available]) })}</Alert>
    : <Alert severity="warning" sx={{ mb: 1 }}>{t('settings.encryption.migrationRequired')}</Alert>;
}

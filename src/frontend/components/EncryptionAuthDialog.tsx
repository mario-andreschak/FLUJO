"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  // eslint-disable-next-line flujo/dialog-through-shell -- a Question and a Sheet can be closed, and nothing works before this lock is open
  Dialog,
  Box,
  IconButton,
  InputAdornment,
  Stack,
  Typography,
} from '@mui/material';
import { Visibility, VisibilityOff } from '@mui/icons-material';
import { Field, Fold, MainButton } from './ui';
import { useStorage } from '@/frontend/contexts/StorageContext';
import {
  installEncryptionLockInterceptor,
  ENCRYPTION_LOCKED_EVENT,
  ENCRYPTION_UNLOCKED_EVENT,
} from '@/frontend/utils/encryptionLock';
import { useI18n } from '@/frontend/contexts/I18nContext';
import CredentialMigrationRecovery from './CredentialMigrationRecovery';
import { getSelectedWorkspace, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { TranslationKey } from '@/frontend/i18n';
import { parseSystemKeyStatus, STORE_NAME_KEYS, type SystemKeyStatus } from './Settings/SystemKeySettings';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { useMay } from '@/frontend/access/rights';

/** Looks again this often where something else than a person can open the lock: the key store of the system, or a file on the server. */
const RECHECK_MS = 10_000;
/** Somebody waits in front of this window. */
const APART_MS = 200;

/** What keeps the saved keys of the workspace locked. */
interface Lock {
  by: 'password' | 'system-key' | 'server-file' | 'unfinished-migration';
  systemKey?: SystemKeyStatus;
}

const LOCKED_BY: Readonly<Record<string, Lock['by']>> = {
  passphrase: 'password',
  'legacy-default': 'password',
  'os-store': 'system-key',
  'operator-file': 'server-file',
  'migration-pending': 'unfinished-migration',
};
const UNKNOWN_SYSTEM_KEY: SystemKeyStatus = { available: null, keptIn: null, recoveryKeySaved: false, problem: null };

async function readLock(workspace: string): Promise<Lock | null> {
  const response = await fetch(withWorkspaceUrl('/api/encryption/secure', workspace), { cache: 'no-store' });
  if (!response.ok) throw new Error('Encryption status unavailable');
  const { locked, protection, systemKey } = await response.json();
  if (locked === false) return null;
  const by = LOCKED_BY[protection];
  if (locked !== true || !by) throw new Error('Encryption status unavailable');
  return { by, ...(by === 'system-key' && { systemKey: parseSystemKeyStatus(systemKey) ?? UNKNOWN_SYSTEM_KEY }) };
}

/** What is locked, until somebody opens it here or in any other window. */
function useLock(workspace: string): { lock: Lock | null; lookAgain: () => void } {
  const [lock, setLock] = useState<Lock | null>(null);
  const [looks, setLooks] = useState(0);
  const isLocked = useRef(false);
  const lookAgain = useCallback(() => setLooks((before) => before + 1), []);
  const newest = useRef(0);

  useUpToDate(['keys'], async () => {
    const look = newest.current += 1;
    const found = await readLock(workspace);
    if (look !== newest.current) return;
    const isOpenNow = isLocked.current && !found;
    isLocked.current = found !== null;
    setLock(found);
    if (isOpenNow) window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT));
  }, { of: looks, apartMs: APART_MS });
  useEffect(() => {
    installEncryptionLockInterceptor();
    const onLocked = () => { if (!isLocked.current) lookAgain(); };
    window.addEventListener(ENCRYPTION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(ENCRYPTION_LOCKED_EVENT, onLocked);
  }, [lookAgain]);
  useInterval(lookAgain, lock?.by === 'system-key' || lock?.by === 'server-file' ? RECHECK_MS : null);

  return { lock, lookAgain };
}

function PasswordForm({ systemKey, onOpen }: { systemKey?: SystemKeyStatus; onOpen: () => void }) {
  const { verifyKey } = useStorage();
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [isShown, setIsShown] = useState(false);
  const [error, setError] = useState<TranslationKey>();
  const [isChecking, setIsChecking] = useState(false);
  const isUnderWay = useRef(false);

  const unlock = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isUnderWay.current) return;
    if (!password.trim()) {
      setError('encryption.unlock.required');
      return;
    }
    isUnderWay.current = true;
    setIsChecking(true);
    setError(undefined);
    try {
      if (await verifyKey(password)) onOpen();
      else setError('encryption.unlock.invalid');
    } catch {
      setError('encryption.unlock.error');
    } finally {
      setPassword('');
      isUnderWay.current = false;
      setIsChecking(false);
    }
  };

  return (
    <Stack component="form" spacing={2} noValidate onSubmit={unlock}>
      {systemKey?.problem && <Typography role="alert">{systemKey.problem}</Typography>}
      <Field
        autoFocus
        label={t(systemKey ? 'encryption.systemKey.label' : 'encryption.unlock.password')}
        help={systemKey
          ? t('encryption.systemKey.description', { store: t(STORE_NAME_KEYS[systemKey.keptIn ?? systemKey.available ?? 'windows']) })
          : t('encryption.unlock.description')}
        error={error && t(error)}
        type={isShown ? 'text' : 'password'}
        value={password}
        onChange={({ target }) => setPassword(target.value)}
        slotProps={{ input: {
          endAdornment: (
            <InputAdornment position="end">
              <IconButton
                aria-label={isShown ? t('encryption.unlock.hidePassword') : t('encryption.unlock.showPassword')}
                onClick={() => setIsShown(!isShown)}
                edge="end"
              >
                {isShown ? <VisibilityOff /> : <Visibility />}
              </IconButton>
            </InputAdornment>
          ),
        } }}
      />
      {!systemKey && (
        <Fold title={t('people.signIn.forgotten')}>
          <Typography variant="body2" color="textSecondary">{t('encryption.unlock.forgotten')}</Typography>
        </Fold>
      )}
      <Box><MainButton type="submit" loading={isChecking} loadingPosition="start">{t(isChecking ? 'encryption.unlock.verifying' : 'encryption.unlock.action')}</MainButton></Box>
    </Stack>
  );
}

export default function EncryptionAuthDialog() {
  const { t } = useI18n();
  const [workspace] = useState(getSelectedWorkspace);
  const { lock, lookAgain } = useLock(workspace);
  const mayUnlock = useMay('edit');
  if (!lock) return null;

  const wayIn = () => {
    if (!mayUnlock) return <Typography>{t('people.lookOnly.locked')}</Typography>;
    if (lock.by === 'unfinished-migration') return <CredentialMigrationRecovery workspace={workspace} onSettled={async () => lookAgain()} />;
    if (lock.by === 'server-file') return <Typography role="alert">{t('encryption.operator.unavailable')}</Typography>;
    return <PasswordForm systemKey={lock.systemKey} onOpen={lookAgain} />;
  };

  return (
    <Dialog open fullScreen aria-labelledby="keys-locked">
      <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 440, m: 'auto', p: 3 }}>
        <Typography id="keys-locked" component="h1" variant="h2">{t('encryption.unlock.title')}</Typography>
        {wayIn()}
      </Stack>
    </Dialog>
  );
}

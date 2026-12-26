"use client";

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/EncryptionAuthDialog');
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
import { useMay } from '@/frontend/access/rights';

/** Looks again this often while FLUJO does not answer, or somebody or something else has to unlock the keys. */
const RECHECK_MS = 10_000;

async function readEncryptionStatus(workspace: string) {
  const response = await fetch(withWorkspaceUrl('/api/encryption/secure', workspace), { cache: 'no-store' });
  if (!response.ok) throw new Error('Encryption status unavailable');
  return response.json();
}

export default function EncryptionAuthDialog() {
  const { verifyKey } = useStorage();
  const { t } = useI18n();
  
  const [workspace] = useState(getSelectedWorkspace);
  const statusGeneration = useRef(0);
  const mounted = useRef(true);
  const verifyBusy = useRef(false);
  const [migrationPending, setMigrationPending] = useState(false);
  const [password, setPassword] = useState('');
  const [operatorUnavailable, setOperatorUnavailable] = useState(false);
  const [systemKey, setSystemKey] = useState<SystemKeyStatus | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(true);
  const [isUnanswered, setIsUnanswered] = useState(false);
  const mayUnlock = useMay('edit');

  // Check if user encryption is enabled on component mount. The checking state
  // starts on; recheckEncryptionStatus shows it again for later checks.
  const checkEncryptionStatus = useCallback(() => {
      const generation = ++statusGeneration.current;
      const current = () => mounted.current && generation === statusGeneration.current;
      log.debug('Checking encryption status');
      return readEncryptionStatus(workspace)
      .then((status) => {
        if (!current()) return;
        setIsUnanswered(false);
        if (status.protection === 'migration-pending' && status.initialized === true && status.locked === true) {
          setMigrationPending(true); setOperatorUnavailable(false);
          setPassword(''); setError(null);
          setIsAuthenticated(false); setIsOpen(true); setIsCheckingStatus(false); return;
        }
        if (typeof status.initialized !== 'boolean' || typeof status.locked !== 'boolean'
            || !['uninitialized', 'legacy-default', 'passphrase', 'operator-file', 'os-store'].includes(status.protection)) {
          throw new Error('Encryption status unavailable');
        }
        setMigrationPending(false); setError(null);
        setSystemKey(status.protection === 'os-store' && status.locked ? parseSystemKeyStatus(status.systemKey) ?? {
          available: null, keptIn: null, recoveryKeySaved: false, problem: null,
        } : null);
        const initialized = status.initialized;
        setOperatorUnavailable(false);
        log.debug(`Encryption initialized: ${initialized}`);
        if (!initialized && status.protection !== 'operator-file') {
          // Password setup lives in Settings and never blocks first use.
          if (status.locked) throw new Error('Encryption status unavailable');
          setIsAuthenticated(true);
          setIsOpen(false);
          setIsCheckingStatus(false);
          return;
        }
        
        // Check if user encryption is enabled
        const userEncryption = status.protection === 'passphrase';
        log.debug(`User encryption enabled: ${userEncryption}`);
        if (!userEncryption) {
          setOperatorUnavailable(status.protection === 'operator-file' && status.locked);
          setIsAuthenticated(!status.locked);
          setIsOpen(status.locked);
          setIsCheckingStatus(false);
          return;
        }
        
        // Check if already authenticated in this session
        if (!status.locked) {
          log.info('Already authenticated in this session');
          setIsAuthenticated(true);
          setIsOpen(false);
          setIsCheckingStatus(false);
          return;
        }
        
        // User encryption is enabled and not authenticated, show dialog
        log.info('User encryption enabled and not authenticated, showing dialog');
        setIsOpen(true);
        setIsCheckingStatus(false);
      })
      .catch(() => {
        if (!current()) return;
        log.error('Failed to check encryption status');
        setIsCheckingStatus(false);
        setIsUnanswered(true);
      });
    }, [workspace]);
  const recheckEncryptionStatus = useCallback(() => {
    setIsCheckingStatus(true);
    return checkEncryptionStatus();
  }, [checkEncryptionStatus]);
  useEffect(() => {
    mounted.current = true;
    void checkEncryptionStatus();
    return () => { mounted.current = false; ++statusGeneration.current; };
  }, [checkEncryptionStatus]);

  // Global lockdown handling (issue #77): install the 423 interceptor once and
  // re-open the lock screen whenever any request reports the server is locked
  // (e.g. the process was restarted and lost its in-memory unlock state).
  useEffect(() => {
    installEncryptionLockInterceptor();
    const onLocked = () => {
      log.info('Encryption locked signal received; showing lock screen');
      setIsAuthenticated(false);
      setIsCheckingStatus(false);
      setIsOpen(true);
      void recheckEncryptionStatus();
    };
    window.addEventListener(ENCRYPTION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(ENCRYPTION_LOCKED_EVENT, onLocked);
  }, [recheckEncryptionStatus]);

  const handleVerify = async () => {
    if (verifyBusy.current || migrationPending || operatorUnavailable) return;
    if (!password.trim()) {
      log.warn('Empty password submitted');
      setError('encryption.unlock.required');
      return;
    }
    
    log.debug('Verifying encryption password');
    verifyBusy.current = true;
    const generation = statusGeneration.current;
    setIsLoading(true);
    setError(null);
    
    try {
      const isValid = await verifyKey(password);
      if (!mounted.current || generation !== statusGeneration.current) return;
      log.debug(`Password verification result: ${isValid}`);
      
      if (isValid) {
        // The verifyKey function now stores the token in session storage
        // We just need to set the authenticated flag in our component
        log.info('Authentication successful');
        setIsAuthenticated(true);
        setIsOpen(false);
        // Signal consumers that fell back to defaults while locked (e.g. the
        // StorageContext settings hydration behind the 423 gate) to re-read
        // their data now that gated routes will succeed.
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT));
        }
      } else {
        log.warn('Invalid password provided');
        setError('encryption.unlock.invalid');
      }
    } catch (error) {
      log.error('Failed to verify password');
      setError('encryption.unlock.error');
    } finally {
      setPassword('');
      verifyBusy.current = false;
      setIsLoading(false);
    }
  };

  useInterval(() => { if (!verifyBusy.current) void recheckEncryptionStatus(); },
    isUnanswered || ((systemKey || !mayUnlock) && isOpen && !isAuthenticated) ? RECHECK_MS : null);

  // If still checking status or already authenticated, don't show anything
  if ((isCheckingStatus && !migrationPending) || isAuthenticated) {
    return null;
  }

  const unlock = (event: React.FormEvent) => {
    event.preventDefault();
    void handleVerify();
  };

  const wayIn = () => {
    if (!mayUnlock) return <Typography>{t('people.lookOnly.locked')}</Typography>;
    if (migrationPending) return <CredentialMigrationRecovery workspace={workspace} onSettled={recheckEncryptionStatus} />;
    if (operatorUnavailable) return <Typography role="alert">{t('encryption.operator.unavailable')}</Typography>;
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
          type={showPassword ? 'text' : 'password'}
          value={password}
          onChange={({ target }) => setPassword(target.value)}
          slotProps={{ input: {
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  aria-label={showPassword ? t('encryption.unlock.hidePassword') : t('encryption.unlock.showPassword')}
                  onClick={() => setShowPassword(!showPassword)}
                  edge="end"
                >
                  {showPassword ? <VisibilityOff /> : <Visibility />}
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
        <Box><MainButton type="submit" loading={isLoading} loadingPosition="start">{t(isLoading ? 'encryption.unlock.verifying' : 'encryption.unlock.action')}</MainButton></Box>
      </Stack>
    );
  };

  return (
    <Dialog open={isOpen} fullScreen aria-labelledby="keys-locked">
      <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 440, m: 'auto', p: 3 }}>
        <Typography id="keys-locked" component="h1" variant="h2">{t('encryption.unlock.title')}</Typography>
        {wayIn()}
      </Stack>
    </Dialog>
  );
}

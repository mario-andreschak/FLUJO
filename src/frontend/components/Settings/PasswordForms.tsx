"use client";

import React, { useState } from 'react';
import { Alert, Box, IconButton, InputAdornment, TextField } from '@mui/material';
import { Visibility, VisibilityOff } from '@mui/icons-material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useLater } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n';
import { ENCRYPTION_LOCKED_EVENT } from '@/frontend/utils/encryptionLock';

const SHORTEST_PASSWORD = 12;
/** One that also opens the locked copy FLUJO keeps while it locks saved keys anew. */
const SHORTEST_FOR_SAVED_KEYS = 16;
const SUCCESS_SHOWS_MS = 800;

function PasswordField({ label, help, value, onChange, autoComplete, isShown, onToggle }: {
  label: string;
  help?: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  isShown: boolean;
  onToggle?: () => void;
}) {
  const { t } = useI18n();
  return (
    <TextField
      fullWidth
      label={label}
      helperText={help}
      value={value}
      type={isShown ? 'text' : 'password'}
      autoComplete={autoComplete}
      onChange={({ target }) => onChange(target.value)}
      slotProps={onToggle && {
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <IconButton edge="end" aria-label={t(isShown ? 'encryption.unlock.hidePassword' : 'encryption.unlock.showPassword')} onClick={onToggle}>
                {isShown ? <VisibilityOff /> : <Visibility />}
              </IconButton>
            </InputAdornment>
          ),
        },
      }}
    />
  );
}

/** The whole app starts over with the new password, once the success was readable. */
function usePasswordForm(send: () => Promise<TranslationKey | undefined>, success: TranslationKey) {
  const later = useLater();
  const [isWorking, setIsWorking] = useState(false);
  const [outcome, setOutcome] = useState<{ severity: 'success' | 'error'; text: TranslationKey } | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsWorking(true);
    setOutcome(null);
    const problem = await send();
    setIsWorking(false);
    setOutcome(problem ? { severity: 'error', text: problem } : { severity: 'success', text: success });
    if (!problem) later(() => window.location.reload(), SUCCESS_SHOWS_MS);
  };
  return { submit, isWorking, outcome };
}

function PasswordForm({ form, isFilled, action, children }: {
  form: ReturnType<typeof usePasswordForm>;
  isFilled: boolean;
  action: string;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Box component="form" onSubmit={form.submit} sx={{ display: 'grid', gap: 2, maxWidth: 440, py: 1.5 }}>
      {children}
      {form.outcome && (
        <Alert severity={form.outcome.severity} role={form.outcome.severity === 'error' ? 'alert' : 'status'}>{t(form.outcome.text)}</Alert>
      )}
      <Box><QuietButton type="submit" disabled={!isFilled || form.isWorking} sx={{ ml: -1.5 }}>{action}</QuietButton></Box>
    </Box>
  );
}

/** `locksSavedKeys`: the password every FLUJO starts with had them until now. */
export function SetPasswordForm({ locksSavedKeys = false }: { locksSavedKeys?: boolean }) {
  const { t } = useI18n();
  const { setKey } = useStorage();
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [isShown, setIsShown] = useState(false);
  const shortest = locksSavedKeys ? SHORTEST_FOR_SAVED_KEYS : SHORTEST_PASSWORD;
  const tooShort = locksSavedKeys ? 'encryption.recovery.minLength' : 'settings.encryption.minLength';
  const form = usePasswordForm(async () => {
    if (password.length < shortest) return tooShort;
    if (password !== repeated) return 'settings.encryption.mismatch';
    return setKey(password).then(() => undefined, () => {
      window.dispatchEvent(new CustomEvent(ENCRYPTION_LOCKED_EVENT));
      return 'settings.encryption.setFailed' as const;
    });
  }, 'settings.encryption.setSuccess');
  return (
    <PasswordForm form={form} isFilled={Boolean(password && repeated)} action={t('settings.encryption.setAction')}>
      <PasswordField
        label={t('settings.encryption.newPassword')}
        help={t(tooShort)}
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        isShown={isShown}
        onToggle={() => setIsShown((shown) => !shown)}
      />
      <PasswordField label={t('settings.encryption.confirmPassword')} value={repeated} onChange={setRepeated} autoComplete="new-password" isShown={isShown} />
    </PasswordForm>
  );
}

export function ChangePasswordForm() {
  const { t } = useI18n();
  const { changeKey, verifyKey } = useStorage();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [isCurrentShown, setIsCurrentShown] = useState(false);
  const [isNextShown, setIsNextShown] = useState(false);
  const form = usePasswordForm(async () => {
    if (next.length < SHORTEST_PASSWORD) return 'settings.encryption.minLength';
    try {
      if (!await verifyKey(current)) return 'settings.encryption.currentIncorrect';
      return await changeKey(current, next) ? undefined : 'settings.encryption.changeFailed';
    } catch {
      return 'settings.encryption.changeFailed';
    }
  }, 'settings.encryption.changeSuccess');
  return (
    <PasswordForm form={form} isFilled={Boolean(current && next)} action={t('settings.encryption.changeAction')}>
      <PasswordField
        label={t('settings.encryption.currentPassword')}
        value={current}
        onChange={setCurrent}
        autoComplete="current-password"
        isShown={isCurrentShown}
        onToggle={() => setIsCurrentShown((shown) => !shown)}
      />
      <PasswordField
        label={t('settings.encryption.newPassword')}
        value={next}
        onChange={setNext}
        autoComplete="new-password"
        isShown={isNextShown}
        onToggle={() => setIsNextShown((shown) => !shown)}
      />
    </PasswordForm>
  );
}

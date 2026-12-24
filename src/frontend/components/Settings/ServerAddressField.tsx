'use client';

import { useEffect, useState } from 'react';
import { TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isSetByAdministrator, type LiveAddressName } from '@/shared/runtimeEnvironment';

interface ServerAddressFieldProps {
  name: LiveAddressName;
  label: string;
  help: string;
  placeholder?: string;
  onSaved?: () => void;
}

/** One address FLUJO uses, saved when the field is left and used at once. */
export default function ServerAddressField({ name, label, help, placeholder, onSaved }: ServerAddressFieldProps) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [setByAdministrator, setSetByAdministrator] = useState(false);
  const [note, setNote] = useState<'saved' | 'invalid' | 'unusableForAppViews' | 'failed' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/runtime-environment', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const { active, configured } = await response.json() as Record<'active' | 'configured', Record<string, string>>;
        setValue(active[name] ?? '');
        setSaved(active[name] ?? '');
        setSetByAdministrator(isSetByAdministrator(name, active, configured));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [name]);

  if (saved === null) return null;

  const save = async () => {
    const address = value.trim();
    if (address === saved) return;
    try {
      const response = await fetch('/api/runtime-environment', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, value: address, page: window.location.origin }),
      });
      if (!response.ok) {
        const { error } = await response.json() as { error?: string };
        setNote(error === 'invalid' || error === 'unusableForAppViews' ? error : 'failed');
        return;
      }
      setSaved(address);
      setNote('saved');
      onSaved?.();
    } catch {
      setNote('failed');
    }
  };

  const helperText = setByAdministrator ? t('settings.setByAdministrator')
    : note ? t(`settings.address.${note}`) : help;

  return (
    <TextField
      fullWidth
      size="small"
      label={label}
      placeholder={placeholder}
      value={value}
      disabled={setByAdministrator}
      error={note !== null && note !== 'saved'}
      helperText={helperText}
      onChange={event => { setValue(event.target.value); setNote(null); }}
      onBlur={() => void save()}
      onKeyDown={event => { if (event.key === 'Enter') void save(); }}
      slotProps={{ inputLabel: { shrink: true }, htmlInput: { inputMode: 'url', spellCheck: false } }}
    />
  );
}

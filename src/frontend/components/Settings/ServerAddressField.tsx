'use client';

import { useEffect, useState } from 'react';
import { Field } from '@/frontend/components/ui';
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

  const said = note ? t(`settings.address.${note}`) : undefined;
  const hasProblem = note !== null && note !== 'saved';

  return (
    <Field
      label={label}
      placeholder={placeholder}
      value={value}
      disabled={setByAdministrator}
      error={hasProblem ? said : undefined}
      help={setByAdministrator ? t('settings.setByAdministrator') : hasProblem ? help : said ?? help}
      onChange={event => { setValue(event.target.value); setNote(null); }}
      onBlur={() => void save()}
      onKeyDown={event => { if (event.key === 'Enter') void save(); }}
      slotProps={{ htmlInput: { inputMode: 'url', spellCheck: false } }}
    />
  );
}

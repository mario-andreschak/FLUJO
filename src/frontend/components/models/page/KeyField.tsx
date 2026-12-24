'use client';

import { useState } from 'react';
import { ListItemText, Menu, MenuItem } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useI18n } from '@/frontend/contexts/I18nContext';

const SHARED_KEY = /^\$\{global:([^}]+)\}$/;

export const sharedKeyName = (key: string | undefined): string | undefined => SHARED_KEY.exec(key ?? '')?.[1];

/** A key typed here, or one that is kept in Settings and used in many places. */
export default function KeyField({ name = 'ApiKey', label, value, help, error, autoFocus, onType, onChooseShared }: {
  name?: string;
  /** "Key" when missing. */
  label?: string;
  value: string;
  help: string;
  error?: string;
  autoFocus?: boolean;
  onType: (key: string) => void;
  onChooseShared: (key: string) => void;
}) {
  const { t } = useI18n();
  const { globalEnvVars } = useStorage();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const shared = sharedKeyName(value);
  const names = Object.keys(globalEnvVars);

  return (
    <div>
      <Field
        name={name}
        label={label ?? t('aiModels.key.label')}
        type={shared ? 'text' : 'password'}
        autoComplete="off"
        autoFocus={autoFocus}
        value={shared ? t('aiModels.key.shared', { name: shared }) : value}
        help={help}
        error={error}
        onChange={event => onType(event.target.value)}
        slotProps={{ input: { readOnly: shared !== undefined } }}
      />
      {shared ? (
        <QuietButton size="small" onClick={() => onType('')}>{t('aiModels.key.typeOne')}</QuietButton>
      ) : names.length > 0 && (
        <QuietButton size="small" aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>
          {t('aiModels.key.useShared')}
        </QuietButton>
      )}
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {names.map(name => (
          <MenuItem key={name} onClick={() => { setAnchor(null); onChooseShared(`\${global:${name}}`); }}>
            <ListItemText primary={name} />
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

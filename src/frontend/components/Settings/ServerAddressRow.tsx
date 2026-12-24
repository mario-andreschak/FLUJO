"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isSetByAdministrator, type LiveAddressName } from '@/shared/runtimeEnvironment';
import { request, SettingsApiError, useReading } from './api';
import { TextRow } from './SavedRow';

interface ServerAddressRowProps {
  name: LiveAddressName;
  label: string;
  help: string;
  placeholder?: string;
  onSaved?: () => void;
}

/** One address FLUJO uses. It counts at once, without a restart. */
export default function ServerAddressRow({ name, label, help, placeholder, onSaved }: ServerAddressRowProps) {
  const { t } = useI18n();
  const { value, show } = useReading<Record<'active' | 'configured', Record<string, string>>>('/api/runtime-environment');
  if (!value) return null;
  const isFixed = isSetByAdministrator(name, value.active, value.configured);

  const save = async (typed: string) => {
    const address = typed.trim();
    try {
      await request('/api/runtime-environment', 'PATCH', { name, value: address, page: window.location.origin });
    } catch (cause) {
      const reason = cause instanceof SettingsApiError ? cause.message : undefined;
      if (reason !== 'invalid' && reason !== 'unusableForAppViews') throw cause;
      throw new SettingsApiError(t(`settings.address.${reason}`), 400);
    }
    show({ active: { ...value.active, [name]: address }, configured: { ...value.configured, [name]: address } });
    onSaved?.();
  };

  return (
    <TextRow
      name={name}
      label={label}
      description={isFixed ? t('settings.setByAdministrator') : help}
      placeholder={placeholder}
      disabled={isFixed}
      inputMode="url"
      stored={value.active[name] ?? ''}
      save={save}
    />
  );
}

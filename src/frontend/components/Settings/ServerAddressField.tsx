"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useReading } from '@/frontend/hooks/useReading';
import { request, RequestError } from '@/frontend/utils/request';
import { isSetByAdministrator, type LiveAddressName } from '@/shared/runtimeEnvironment';
import { TextRow } from './SavedRow';

type Values = Record<'active' | 'configured', Record<string, string>>;

interface ServerAddressFieldProps {
  name: LiveAddressName;
  label: string;
  help: string;
  placeholder?: string;
  onSaved?: () => void;
}

/** One address FLUJO uses. It counts at once, without a restart. */
export default function ServerAddressField({ name, label, help, placeholder, onSaved }: ServerAddressFieldProps) {
  const { t } = useI18n();
  const reading = useReading<Values>('/api/runtime-environment');

  const save = async (typed: string) => {
    const address = typed.trim();
    try {
      await request('/api/runtime-environment', 'PATCH', { name, value: address, page: window.location.origin });
    } catch (cause) {
      const reason = cause instanceof RequestError ? cause.message : undefined;
      if (reason !== 'invalid' && reason !== 'unusableForAppViews') throw cause;
      throw new RequestError(t(`settings.address.${reason}`), 400);
    }
    reading.show(({ active, configured }) => ({ active: { ...active, [name]: address }, configured: { ...configured, [name]: address } }));
    onSaved?.();
  };

  return (
    <WhenRead from={reading}>
      {({ active, configured }) => {
        const isFixed = isSetByAdministrator(name, active, configured);
        return (
          <TextRow
            name={name}
            label={label}
            description={isFixed ? t('settings.setByAdministrator') : help}
            placeholder={placeholder}
            disabled={isFixed}
            inputMode="url"
            stored={active[name] ?? ''}
            save={save}
          />
        );
      }}
    </WhenRead>
  );
}

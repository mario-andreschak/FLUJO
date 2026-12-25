'use client';

import { Stack, Switch } from '@mui/material';
import PathField from '@/frontend/components/shared/PathField';
import { Field, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { McpbUserConfigField } from '@/shared/types/mcp/mcpb';
import type { BundleValue, BundleValues } from './bundleValues';

const problemWith = ({ type }: McpbUserConfigField, value: BundleValue | undefined) => {
  if (value === undefined || value === '') return 'values.needed';
  return type === 'directory' || type === 'file' ? 'apps.bundle.wrongPath' : 'apps.bundle.wrongValue';
};

/** What a bundle asks for, in the words of its maker. */
export default function BundleFields({ fields, values, wrong, onChange }: {
  fields: readonly McpbUserConfigField[];
  values: BundleValues;
  /** The fields FLUJO did not accept. */
  wrong: readonly string[];
  onChange: (key: string, value: BundleValue) => void;
}) {
  const { t } = useI18n();
  return (
    <Stack spacing={2}>
      {fields.map(field => {
        const { key, title, description, type, min, max } = field;
        if (type === 'boolean') {
          return (
            <SettingRow key={key} label={title} description={description}>
              {({ id, descriptionId }) => (
                <Switch
                  checked={values[key] === true}
                  onChange={event => onChange(key, event.target.checked)}
                  slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
                />
              )}
            </SettingRow>
          );
        }
        const common = {
          name: key,
          label: title,
          value: String(values[key] ?? ''),
          required: field.required && !field.hasSavedSecret,
          error: wrong.includes(key) && t(problemWith(field, values[key])),
          help: [
            description,
            type === 'number' && min !== undefined && max !== undefined && t('mcp.bundle.numberRange', { min, max }),
            field.sensitive && t(field.hasSavedSecret ? 'mcp.bundle.keepSecret' : 'mcp.bundle.secretStored'),
          ].filter(Boolean).join(' '),
        };
        return type === 'directory' || type === 'file' ? (
          <PathField key={key} {...common} several={field.multiple} chooses={type === 'file' ? 'file' : 'folder'} onChange={value => onChange(key, value)} />
        ) : (
          <Field
            key={key}
            {...common}
            multiline={field.multiple}
            type={field.sensitive ? 'password' : 'text'}
            autoComplete={field.sensitive ? 'new-password' : 'off'}
            onChange={event => onChange(key, event.target.value)}
            slotProps={type === 'number' ? { htmlInput: { inputMode: 'decimal' } } : undefined}
          />
        );
      })}
    </Stack>
  );
}

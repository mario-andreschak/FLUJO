'use client';

import { MenuItem } from '@mui/material';
import { CheckedField, Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Editor } from './savedFields';

const NOT_SET = '';

const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

const dataIn = (text: string): { value: unknown } | null => {
  if (!text.trim()) return { value: undefined };
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
};

const numberIn = (text: string): { value: number | undefined } | null => {
  if (!text.trim()) return { value: undefined };
  const value = Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) ? { value } : null;
};

/** The control for one saved value. An empty one is not saved at all: then FLUJO does what it does anyway. */
export default function FieldEditor({ editor, label, help, value, onChange }: {
  editor: Editor;
  label: string;
  help?: React.ReactNode;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { t } = useI18n();
  const named = { label, help };
  const store = ({ value: next }: { value: unknown }) => onChange(next);
  switch (editor.as) {
    case 'yesNo':
    case 'choice': {
      const options: [string, string][] = 'options' in editor
        ? Object.entries(editor.options).map(([key, name]) => [key, t(name)])
        : [['true', t('setup.yes')], ['false', t('setup.no')]];
      const chosen = value === undefined || value === null ? NOT_SET : String(value);
      const isOther = chosen !== NOT_SET && !options.some(([key]) => key === chosen);
      return (
        <Field select {...named} value={chosen} onChange={({ target }) => onChange(target.value === NOT_SET ? undefined : editor.as === 'yesNo' ? target.value === 'true' : target.value)}>
          <MenuItem value={NOT_SET}>{t('setup.notSet')}</MenuItem>
          {isOther && <MenuItem value={chosen}>{chosen}</MenuItem>}
          {options.map(([key, name]) => <MenuItem key={key} value={key}>{name}</MenuItem>)}
        </Field>
      );
    }
    case 'number': return (
      <CheckedField
        {...named}
        inputMode="decimal"
        wrong={t('setup.wrongNumber')}
        placeholder={t('setup.notSet')}
        shown={value === undefined || value === null ? '' : String(value)}
        read={numberIn}
        onChange={store}
      />
    );
    case 'lines': return (
      <CheckedField
        {...named}
        multiline
        maxRows={10}
        wrong=""
        placeholder={t('setup.onePerLine')}
        shown={Array.isArray(value) ? value.map(String).join('\n') : String(value ?? '')}
        read={text => ({ value: lines(text).length ? lines(text) : undefined })}
        onChange={store}
      />
    );
    case 'data': return (
      <CheckedField
        {...named}
        multiline
        mono
        maxRows={16}
        wrong={t('setup.wrongData')}
        placeholder={t('setup.notSet')}
        shown={value === undefined ? '' : JSON.stringify(value, null, 2)}
        read={dataIn}
        onChange={store}
      />
    );
    default: return (
      <Field
        {...named}
        multiline={editor.as === 'text'}
        minRows={editor.as === 'text' ? 3 : undefined}
        maxRows={editor.as === 'text' ? 16 : undefined}
        placeholder={t('setup.notSet')}
        value={typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value)}
        onChange={({ target }) => onChange(target.value === '' ? undefined : target.value)}
      />
    );
  }
}

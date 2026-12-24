'use client';

import { useState } from 'react';
import { Box, Collapse } from '@mui/material';
import { Field, QuietButton, type FieldProps } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FolderPicker from './FolderPicker';

const parentOf = (path: string) => {
  const folder = path.replace(/[\\/][^\\/]*$/, '');
  return /^[A-Za-z]:$/.test(folder) ? `${folder}\\` : folder;
};

/** A path on the computer of FLUJO, typed or chosen right below the field. With `several` there is one per line. */
export default function PathField({ value, onChange, onChoose = onChange, chooses = 'folder', several = false, ...field }: Omit<FieldProps, 'value' | 'onChange' | 'multiline'> & {
  value: string;
  onChange: (value: string) => void;
  /** A path was chosen, so nothing is typed any more. */
  onChoose?: (value: string) => void;
  chooses?: 'folder' | 'file' | 'both';
  several?: boolean;
}) {
  const { t } = useI18n();
  const [startAt, setStartAt] = useState<string>();
  const action = t(startAt === undefined ? 'pathField.choose' : 'pathField.close');
  const last = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1) ?? '';
  return (
    <Box>
      <Field {...field} value={value} multiline={several} onChange={event => onChange(event.target.value)} />
      <QuietButton
        size="small"
        aria-expanded={startAt !== undefined}
        aria-label={`${action} ${field.label}`}
        disabled={field.disabled}
        onClick={() => setStartAt(startAt === undefined ? chooses === 'file' ? parentOf(last) : last : undefined)}
      >
        {action}
      </QuietButton>
      <Collapse in={startAt !== undefined} timeout={150} unmountOnExit>
        <FolderPicker
          initialPath={startAt || undefined}
          selectFiles={chooses !== 'folder'}
          selectFolders={chooses !== 'file'}
          onClose={() => setStartAt(undefined)}
          onSelect={path => onChoose(several && value.trim() ? `${value.trimEnd()}\n${path}` : path)}
        />
      </Collapse>
    </Box>
  );
}

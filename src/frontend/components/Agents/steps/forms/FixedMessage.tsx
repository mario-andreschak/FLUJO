'use client';

import { useRef } from 'react';
import { Chip, Stack } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { readAttachment, type MessageEntry, type Patch } from './fixedEntries';
import InstructionsField from './InstructionsField';
import { Choice } from './parts';

export default function FixedMessage({ entry, onChange }: { entry: MessageEntry; onChange: (patch: Patch<MessageEntry>) => void }) {
  const { t } = useI18n();
  const picker = useRef<HTMLInputElement>(null);
  const files = entry.attachments ?? [];
  const attach = async (picked: File[]) => {
    const read = await Promise.all(picked.map(readAttachment));
    onChange(({ attachments = [] }) => ({ attachments: [...attachments, ...read] }));
  };
  return (
    <Stack spacing={2}>
      <Choice
        label={t('agentEdit.fixed.from')}
        value={entry.role}
        options={(['user', 'assistant', 'system'] as const).map(value => ({ value, label: t(`agentEdit.fixed.from.${value}`) }))}
        onChange={role => onChange({ role })}
      />
      <InstructionsField label={t('agentEdit.fixed.text')} minRows={3} value={entry.content} onChange={content => onChange({ content })} />
      <Stack direction="row" useFlexGap spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        {files.map(file => (
          <Chip key={file.id} label={file.originalName || file.type} onDelete={() => onChange({ attachments: files.filter(({ id }) => id !== file.id) })} sx={{ height: 'auto', '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere' } }} />
        ))}
        <QuietButton onClick={() => picker.current?.click()}>{t('agentEdit.fixed.attach')}</QuietButton>
        <input ref={picker} type="file" hidden multiple aria-label={t('agentEdit.fixed.attach')} onChange={event => {
          const picked = [...event.target.files ?? []];
          event.target.value = '';
          if (picked.length) void attach(picked);
        }} />
      </Stack>
    </Stack>
  );
}

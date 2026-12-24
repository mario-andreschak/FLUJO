'use client';

import { useState } from 'react';
import { Checkbox, FormControlLabel, FormGroup, FormLabel, Stack, Typography } from '@mui/material';
import NumberField from '@/frontend/components/models/page/NumberField';
import FolderPickerDialog from '@/frontend/components/shared/FolderPickerDialog';
import { Field, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FileWatchEvent, FileWatchTriggerConfig } from '@/shared/types/plannedExecution';

const EVENTS: readonly FileWatchEvent[] = ['add', 'change', 'unlink'];
const QUIET_MS = 2000;

interface FileStartProps {
  config: FileWatchTriggerConfig;
  onChange: (config: FileWatchTriggerConfig) => void;
}

/** Which folder, and what has to happen in it. */
export default function FileStart({ config, onChange }: FileStartProps) {
  const { t } = useI18n();
  const [isPicking, setIsPicking] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(Boolean(config.glob) || config.debounceMs !== undefined);
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-end', '& > :first-of-type': { flex: 1 } }}>
        <Field label={t('automations.start.folder')} value={config.path} onChange={event => onChange({ ...config, path: event.target.value })} />
        <QuietButton onClick={() => setIsPicking(true)} sx={{ flexShrink: 0 }}>{t('automations.start.choose')}</QuietButton>
      </Stack>
      <FolderPickerDialog
        open={isPicking}
        title={t('automations.start.chooseFolder')}
        selectFiles
        initialPath={config.path || undefined}
        onClose={() => setIsPicking(false)}
        onSelect={path => onChange({ ...config, path })}
      />
      <div role="group" aria-label={t('automations.start.fileWhen')}>
        <FormLabel component="p" sx={{ m: 0, color: 'text.primary', fontWeight: 570 }}>{t('automations.start.fileWhen')}</FormLabel>
        <FormGroup row>
          {EVENTS.map(event => (
            <FormControlLabel
              key={event}
              control={(
                <Checkbox
                  checked={config.events.includes(event)}
                  onChange={({ target }) => onChange({ ...config, events: EVENTS.filter(item => item === event ? target.checked : config.events.includes(item)) })}
                />
              )}
              label={t(`automations.start.file.${event}`)}
            />
          ))}
        </FormGroup>
      </div>
      <Typography variant="body2" color="textSecondary">{t('automations.start.fileHelp')}</Typography>
      <Fold title={t('automations.start.fileFold')} open={isMoreOpen} onToggle={setIsMoreOpen}>
        <Stack spacing={1.5}>
          <Field label={t('automations.start.onlyFiles')} help={t('automations.start.onlyFilesHelp')} placeholder="*.pdf" value={config.glob ?? ''} onChange={event => onChange({ ...config, glob: event.target.value || undefined })} />
          <NumberField
            label={t('automations.start.quiet')}
            help={t('automations.start.quietHelp')}
            value={(config.debounceMs ?? QUIET_MS) / 1000}
            min={0}
            wrong={t('automations.start.notANumber')}
            onNumber={seconds => onChange({ ...config, debounceMs: seconds === null ? undefined : seconds * 1000 })}
          />
        </Stack>
      </Fold>
    </Stack>
  );
}

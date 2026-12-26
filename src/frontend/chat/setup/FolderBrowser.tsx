'use client';

import { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import ArrowUpwardRounded from '@mui/icons-material/ArrowUpwardRounded';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { Field, ItemRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSetupServices } from './services';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

/** The folders of the computer FLUJO runs on. The browser may run on another one. */
export function FolderBrowser({ from, isBusy, onChoose, onCancel }: {
  from: string;
  isBusy: boolean;
  onChoose: (path: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const [path, setPath] = useState(from);
  const [typed, setTyped] = useState<string>();
  const loaded = useReading(path, services.folder);
  const goTo = (next: string) => {
    setTyped(undefined);
    setPath(next);
  };

  return (
    <section aria-label={t('folderPicker.title')} className={styles.chooser}>
      <form
        onSubmit={event => {
          event.preventDefault();
          if (typed?.trim()) goTo(typed.trim());
        }}
      >
        <Field
          isLabelHidden
          label={t('folderPicker.pathPlaceholder')}
          fullWidth
          size="small"
          value={typed ?? loaded.value?.path ?? path}
          onChange={event => setTyped(event.target.value)}
          slotProps={{ htmlInput: { spellCheck: false } }}
        />
      </form>
      {loaded.failure ? (
        <Alert severity="warning" action={<QuietButton onClick={() => goTo('')}>{t('folderPicker.home')}</QuietButton>}>
          {t('chat.setup.folderNotRead')}
        </Alert>
      ) : (
        <Loaded from={loaded} failed={t('chat.setup.folderNotRead')}>
          {({ parent, drives, folders }) => (
            <div className={styles.folders} role="group" aria-label={t('folderPicker.title')}>
              {parent !== null && (
                <ItemRow leading={<ArrowUpwardRounded fontSize="small" />} primary={t('folderPicker.up')} onSelect={() => goTo(parent)} />
              )}
              {parent === null && drives.map(drive => (
                <ItemRow key={drive} primary={drive} onSelect={() => goTo(drive)} />
              ))}
              {folders.map(folder => (
                <ItemRow
                  key={folder.path}
                  leading={<FolderOutlined fontSize="small" />}
                  primary={folder.name}
                  onSelect={() => goTo(folder.path)}
                />
              ))}
              {!folders.length && <Typography color="textSecondary">{t('chat.setup.noFoldersInside')}</Typography>}
            </div>
          )}
        </Loaded>
      )}
      <div className={styles.actions}>
        <MainButton
          disabled={!loaded.value}
          loading={isBusy}
          onClick={() => { if (loaded.value) onChoose(loaded.value.path); }}
        >
          {t('folderPicker.select')}
        </MainButton>
        <QuietButton onClick={onCancel}>{t('common.cancel')}</QuietButton>
      </div>
    </section>
  );
}

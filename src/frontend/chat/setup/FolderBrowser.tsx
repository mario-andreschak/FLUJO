'use client';

import { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import ArrowUpwardRounded from '@mui/icons-material/ArrowUpwardRounded';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { CutText, Field, Fold, ItemRow, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSetupServices, type FolderContent } from './services';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

/** More do not fit into the two lines they have. */
const FILES_NAMED = 20;

const isHidden = ({ name }: { name: string }) => name.startsWith('.');

function FolderRows({ folders, onOpen }: { folders: FolderContent['folders']; onOpen: (path: string) => void }) {
  return folders.map(({ name, path }) => (
    <ItemRow key={path} leading={<FolderOutlined fontSize="small" />} primary={name} onSelect={() => onOpen(path)} />
  ));
}

/** What lies in a folder. The files only say that it is the right one. */
function Inside({ folders, files, onOpen }: Pick<FolderContent, 'folders' | 'files'> & { onOpen: (path: string) => void }) {
  const { t, tp } = useI18n();
  const hidden = folders.filter(isHidden);
  if (!folders.length && !files.length) return <Typography color="textSecondary">{t('folderPicker.empty')}</Typography>;
  return (
    <>
      <FolderRows folders={folders.filter(folder => !isHidden(folder))} onOpen={onOpen} />
      {files.length > 0 && (
        <div className={styles.filesInside}>
          <CutText component="p" lines={2}>
            {tp('chat.setup.filesInside', files.length, { names: files.slice(0, FILES_NAMED).join(', ') })}
          </CutText>
        </div>
      )}
      {hidden.length > 0 && <Fold title={tp('chat.setup.hiddenFolders', hidden.length)}><FolderRows folders={hidden} onOpen={onOpen} /></Fold>}
    </>
  );
}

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
          {({ path: here, parent, drives, folders, files }) => (
            <div className={styles.folders} role="group" aria-label={t('folderPicker.title')}>
              {parent !== null && (
                <ItemRow leading={<ArrowUpwardRounded fontSize="small" />} primary={t('folderPicker.up')} onSelect={() => goTo(parent)} />
              )}
              {parent === null && drives.map(drive => (
                <ItemRow key={drive} primary={drive} onSelect={() => goTo(drive)} />
              ))}
              <Inside key={here} folders={folders} files={files} onOpen={goTo} />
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

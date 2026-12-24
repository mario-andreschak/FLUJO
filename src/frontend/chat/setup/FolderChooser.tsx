'use client';

import { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import CheckRounded from '@mui/icons-material/CheckRounded';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { folderName, type ProjectInfo } from '@/frontend/hooks/useProjects';
import type { ChatSetup } from '@/shared/types/chatPage';
import { BranchChooser } from './BranchChooser';
import { FolderBrowser } from './FolderBrowser';
import { isSamePath } from './paths';
import { useSetupServices } from './services';
import { Loaded, useLoaded } from './useLoaded';
import { useDoing } from './useSetup';
import styles from './Setup.module.css';

type Folder = NonNullable<ChatSetup['folder']>;

const folderOf = (project: ProjectInfo): Folder => ({
  path: project.path,
  name: project.name,
  ...(project.git?.branch ? { branch: project.git.branch } : {}),
});

export function FolderChooser({ folder, onChange }: {
  folder: Folder | undefined;
  onChange: (folder: Folder | undefined) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const loaded = useLoaded(services.projects, 'folders');
  const [isBrowsing, setIsBrowsing] = useState(false);
  const adding = useDoing();
  const mark = <CheckRounded color="primary" fontSize="small" />;

  if (isBrowsing) {
    return (
      <div className={styles.chooser}>
        <FolderBrowser
          from={folder?.path ?? ''}
          isBusy={adding.isBusy}
          onCancel={() => setIsBrowsing(false)}
          onChoose={path => void adding.run(async () => {
            const project = (await services.changeProjects('add', { path })).find(added => isSamePath(added.path, path));
            onChange(project ? folderOf(project) : { path, name: folderName(path) });
            loaded.readAgain();
            setIsBrowsing(false);
          })}
        />
        {adding.failed !== undefined && <Alert severity="error">{t('chat.setup.folderNotAdded')}</Alert>}
      </div>
    );
  }

  return (
    <div className={styles.chooser}>
      <Loaded from={loaded} failed={t('chat.setup.foldersNotLoaded')}>
        {projects => {
          const project = folder && projects.find(({ path, git }) =>
            isSamePath(path, folder.path) || git?.worktrees.some(worktree => isSamePath(worktree.path, folder.path)));
          const others = folder && !project ? [{ ...folder, git: null }] : [];
          return (
            <>
              <div role="group" aria-label={t('chat.setup.folder')}>
                <ItemRow
                  primary={t('chat.setup.noFolder')}
                  secondary={t('chat.setup.noFolderHelp')}
                  selected={!folder}
                  trailing={folder ? undefined : mark}
                  onSelect={() => onChange(undefined)}
                />
                {[...projects, ...others].map(choice => {
                  const isChosen = folder !== undefined && (choice === project || isSamePath(choice.path, folder.path));
                  return (
                    <ItemRow
                      key={choice.path}
                      leading={<FolderOutlined fontSize="small" />}
                      primary={choice.name}
                      secondary={choice.path}
                      selected={isChosen}
                      trailing={isChosen ? mark : undefined}
                      onSelect={() => { if (!isChosen) onChange(folderOf(choice)); }}
                    />
                  );
                })}
              </div>
              <QuietButton onClick={() => setIsBrowsing(true)}>{t('chat.setup.otherFolder')}</QuietButton>
              {folder && project?.git && (
                <BranchChooser
                  folder={folder}
                  git={project.git}
                  project={project.path}
                  onChange={onChange}
                  onChanged={loaded.readAgain}
                />
              )}
            </>
          );
        }}
      </Loaded>
      {folder && <Typography variant="body2" color="textSecondary">{t('chat.setup.folderHelp')}</Typography>}
    </div>
  );
}

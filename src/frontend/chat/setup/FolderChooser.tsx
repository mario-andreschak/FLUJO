'use client';

import { useState } from 'react';
import { Alert, Typography } from '@mui/material';
import CheckRounded from '@mui/icons-material/CheckRounded';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { useMay, useWhoGivesRights } from '@/frontend/access/rights';
import { copyText } from '@/frontend/utils/copyText';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { folderName, type ProjectInfo } from './projects';
import { BranchChooser } from './BranchChooser';
import { Failed } from './Failed';
import { FolderBrowser } from './FolderBrowser';
import { folderOf, folderTrouble, projectOf, type Folder } from './folders';
import { useSetupServices } from './services';
import { useFolderThere } from './useFolderThere';
import { useDoing } from './useDoing';
import type { FolderInHand } from './useSetup';
import { isForbidden, Loaded, NotLoaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

function AddFolder({ from, onAdded, onChosen, onCancel }: {
  from: string;
  onAdded: (projects: ProjectInfo[]) => void;
  onChosen: (folder: Folder) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const { changeProjects } = useSetupServices();
  const adding = useDoing();
  const add = async (path: string): Promise<Folder> => {
    const { projects } = await changeProjects('add', { path });
    onAdded(projects);
    const project = projectOf(projects, path);
    return project ? folderOf(project) : { path, name: folderName(path) };
  };
  return (
    <div className={styles.chooser}>
      <FolderBrowser
        from={from}
        isBusy={adding.isBusy}
        onCancel={onCancel}
        onChoose={path => void adding.run(() => add(path), onChosen)}
      />
      <Failed reason={adding.failed}>{t('chat.setup.folderNotAdded')}</Failed>
    </div>
  );
}

export function FolderChooser({ folder, inHand, works, onChange }: {
  folder: Folder | undefined;
  inHand: FolderInHand;
  /** Who works in it, with which apps, and what lets one choose others. Missing where several do. */
  works?: Pick<ChatSetup, 'answerer' | 'apps'> & { onApps?: () => void };
  onChange: (folder: Folder | undefined) => void;
}) {
  const { t } = useI18n();
  const mayUseComputer = useMay('host');
  const whoGivesRights = useWhoGivesRights();
  const services = useSetupServices();
  const there = useFolderThere(works && { ...works, folder });
  const loaded = useReading('folders', services.projects, ['projects']);
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [copied, setCopied] = useState<string>();
  const leaving = useDoing();
  const mark = <CheckRounded color="primary" fontSize="small" />;
  const leave = (path: string) => void leaving.run(() => services.changeProjects('remove', { path }), ({ projects }) => {
    loaded.show(projects);
    onChange(undefined);
  });

  if (isBrowsing) {
    return (
      <AddFolder
        from={folder?.path ?? ''}
        onAdded={loaded.show}
        onChosen={chosen => {
          onChange(chosen);
          setIsBrowsing(false);
        }}
        onCancel={() => setIsBrowsing(false)}
      />
    );
  }

  return (
    <div className={styles.chooser}>
      {works && there === 'not-reached' && (
        <Alert severity="warning" action={works.onApps && <QuietButton size="small" onClick={works.onApps}>{t('chat.setup.chooseApps')}</QuietButton>}>
          {t('chat.setup.folderNotReached', { ai: works.answerer.name })}
        </Alert>
      )}
      <Loaded
        from={loaded}
        failed={t(isForbidden(loaded) ? 'chat.setup.foldersNotAllowed' : 'chat.setup.foldersNotLoaded')}
      >
        {projects => {
          const project = folder && projectOf(projects, folder.path);
          const choices = folder && !project ? [...projects, { ...folder, git: null }] : projects;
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
                {choices.map(choice => {
                  const trouble = 'missing' in choice ? folderTrouble(choice) : undefined;
                  const isChosen = folder !== undefined && choice.path === (project ?? folder).path;
                  return (
                    <ItemRow
                      key={choice.path}
                      leading={<FolderOutlined fontSize="small" />}
                      primary={choice.name}
                      secondary={trouble ? t(trouble, { folder: choice.path }) : choice.path}
                      selected={isChosen}
                      trailing={isChosen ? mark : undefined}
                      onSelect={() => { if (!isChosen) onChange(folderOf(choice)); }}
                    />
                  );
                })}
              </div>
              <div className={`${styles.actions} ${styles.below}`}>
                {mayUseComputer && <QuietButton onClick={() => setIsBrowsing(true)}>{t(folder ? 'chat.setup.otherFolder' : 'chat.setup.chooseFolder')}</QuietButton>}
                {folder && (
                  <QuietButton onClick={() => void copyText(folder.path).then(isCopied => setCopied(isCopied ? folder.path : undefined))}>
                    {t(copied === folder.path ? 'chat.setup.pathCopied' : 'chat.setup.copyPath')}
                  </QuietButton>
                )}
                {project && mayUseComputer && (
                  <QuietButton loading={leaving.isBusy} onClick={() => leave(project.path)}>
                    {t('chat.setup.takeOffList', { folder: project.name })}
                  </QuietButton>
                )}
              </div>
              <Failed reason={leaving.failed}>{t('chat.setup.folderNotTakenOff')}</Failed>
              {project?.gitFailed && <NotLoaded from={loaded}>{t('chat.setup.branchesNotLoaded')}</NotLoaded>}
              {folder && project?.git && (
                <BranchChooser
                  key={project.path}
                  folder={folder}
                  git={project.git}
                  project={project}
                  inHand={inHand}
                  onChange={onChange}
                  onChanged={loaded.show}
                />
              )}
            </>
          );
        }}
      </Loaded>
      {!mayUseComputer && !isForbidden(loaded) && <Typography variant="body2" color="textSecondary">{t('chat.setup.needsHost', { names: whoGivesRights })}</Typography>}
      {folder && there !== 'not-reached' && (
        <Typography variant="body2" color="textSecondary">
          {there ? t('chat.setup.folderThere', { ai: works!.answerer.name }) : t('chat.setup.folderHelp')}
        </Typography>
      )}
    </div>
  );
}

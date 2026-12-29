'use client';

import { useRef, useState } from 'react';
import { MenuItem, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { bringIntoView } from '@/frontend/utils/bringIntoView';
import {
  folderName,
  switchableBranches,
  type ProjectAction,
  type ProjectGitInfo,
  type ProjectInfo,
} from './projects';
import { Failed } from './Failed';
import { folderAt, folderOf, isSamePath, projectOf, type Folder } from './folders';
import { useSetupServices } from './services';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';

/** On which branch a chat works: in the folder itself, or in a separate copy of it. */
export function BranchChooser({ folder, git, project, onChange, onChanged }: {
  folder: Folder;
  git: ProjectGitInfo;
  project: ProjectInfo;
  onChange: (folder: Folder) => void;
  /** Something happened in the folder, and this is how it is now. */
  onChanged: (projects: ProjectInfo[]) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const [newBranch, setNewBranch] = useState('');
  const newBranchField = useRef<HTMLInputElement>(null);
  const doing = useDoing();
  const removing = useDoing();

  const copies = git.worktrees.filter(({ main, managed, path }) => main || managed || isSamePath(path, folder.path));
  const here = git.worktrees.find(({ path }) => isSamePath(path, folder.path));
  const isMain = !here || here.main;
  const act = (action: ProjectAction, change: { branch: string; createBranch?: true }, onDone?: () => void) => {
    const acting = services.changeProjects(action, { path: folder.path, ...change });
    void doing.run(() => acting, ({ worktree }) => {
      onChange({ path: worktree ?? folder.path, name: project.name, branch: change.branch });
      onDone?.();
    });
    acting.then(({ projects }) => onChanged(projects), () => undefined);
  };
  const removeCopy = () => void removing.run(
    () => services.changeProjects('removeWorktree', { path: project.path, worktree: folder.path }),
    ({ projects }) => {
      onChanged(projects);
      onChange(folderOf(projectOf(projects, project.path) ?? project));
    },
  );
  const start = (action: 'addWorktree' | 'createBranch') => act(action, { branch: newBranch, createBranch: true }, () => {
    setNewBranch('');
    newBranchField.current?.focus();
  });

  return (
    <section aria-label={t('chat.setup.branch')} className={styles.branch}>
      {copies.length > 1 && (
        <Field
          select
          size="small"
          label={t('chat.setup.where')}
          value={here?.path ?? copies.find(({ main }) => main)?.path ?? ''}
          onChange={event => {
            const copy = copies.find(({ path }) => path === event.target.value);
            if (copy) onChange(folderAt(project, copy));
          }}
        >
          {copies.map(({ path, main, branch }) => (
            <MenuItem key={path} value={path}>
              {main ? t('chat.setup.inTheFolder') : t('chat.setup.inCopy', { name: branch ?? folderName(path) })}
            </MenuItem>
          ))}
        </Field>
      )}
      {isMain && (
        <Field
          select
          size="small"
          label={t('chat.setup.branch')}
          value={git.branch ?? ''}
          disabled={git.changes > 0 || doing.isBusy}
          help={git.changes > 0 ? t('chat.setup.branchHasChanges') : t('chat.setup.branchShared')}
          onChange={event => { if (!doing.isBusy) act('switchBranch', { branch: event.target.value }); }}
        >
          {switchableBranches(git).map(branch => <MenuItem key={branch} value={branch}>{branch}</MenuItem>)}
        </Field>
      )}
      <Field
        size="small"
        label={t('chat.setup.newBranch')}
        value={newBranch}
        onChange={event => setNewBranch(event.target.value.replace(/\s+/g, '-'))}
        help={t('chat.setup.copyHelp')}
        inputRef={newBranchField}
        slotProps={{ htmlInput: { spellCheck: false } }}
      />
      {newBranch && (
        <div ref={bringIntoView} className={styles.actions}>
          <QuietButton loading={doing.isBusy} onClick={() => start('addWorktree')}>
            {t('chat.setup.makeCopy')}
          </QuietButton>
          <QuietButton loading={doing.isBusy} onClick={() => start('createBranch')}>{t('chat.setup.makeBranch')}</QuietButton>
        </div>
      )}
      {here?.managed && !here.main && (
        <QuietButton loading={removing.isBusy} onClick={removeCopy}>{t('chat.setup.deleteCopy')}</QuietButton>
      )}
      <Failed reason={removing.failed}>{t('chat.setup.copyNotDeleted')}</Failed>
      {doing.isBusy && <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>}
      <Failed reason={doing.failed}>{t('chat.setup.branchFailed')}</Failed>
    </section>
  );
}

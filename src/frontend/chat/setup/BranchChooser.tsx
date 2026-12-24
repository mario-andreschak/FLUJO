'use client';

import { useRef, useState } from 'react';
import { MenuItem, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  folderName,
  switchableBranches,
  type ProjectAction,
  type ProjectGitInfo,
  type ProjectInfo,
} from '@/frontend/hooks/useProjects';
import { Failed } from './Failed';
import { folderAt, isSamePath, projectOf, type Folder } from './folders';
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

  const copies = git.worktrees.filter(({ main, managed, path }) => main || managed || isSamePath(path, folder.path));
  const here = git.worktrees.find(({ path }) => isSamePath(path, folder.path));
  const isMain = !here || here.main;
  const act = async (action: ProjectAction, branch: string, more: Record<string, unknown> = {}): Promise<Folder> => {
    const projects = await services.changeProjects(action, { path: folder.path, branch, ...more });
    onChanged(projects);
    const made = action === 'addWorktree'
      ? projectOf(projects, project.path)?.git?.worktrees.find(copy => copy.branch === branch)
      : undefined;
    return made ? folderAt(project, made) : { ...folder, branch };
  };
  const start = (action: 'addWorktree' | 'createBranch', more?: Record<string, unknown>) =>
    void doing.run(() => act(action, newBranch, more), made => {
      onChange(made);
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
          disabled={git.changes > 0}
          help={git.changes > 0 ? t('chat.setup.branchHasChanges') : t('chat.setup.branchShared')}
          onChange={event => { if (!doing.isBusy) void doing.run(() => act('switchBranch', event.target.value), onChange); }}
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
        <div className={styles.actions}>
          <QuietButton loading={doing.isBusy} onClick={() => start('addWorktree', { createBranch: true })}>
            {t('chat.setup.makeCopy')}
          </QuietButton>
          <QuietButton loading={doing.isBusy} onClick={() => start('createBranch')}>{t('chat.setup.makeBranch')}</QuietButton>
        </div>
      )}
      {doing.isBusy && <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>}
      <Failed reason={doing.failed}>{t('chat.setup.branchFailed')}</Failed>
    </section>
  );
}

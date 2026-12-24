'use client';

import { useState } from 'react';
import { Alert, MenuItem, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { folderName, switchableBranches, type ProjectAction, type ProjectGitInfo } from '@/frontend/hooks/useProjects';
import type { ChatSetup } from '@/shared/types/chatPage';
import { isSamePath } from './paths';
import { useSetupServices } from './services';
import { useDoing } from './useSetup';
import styles from './Setup.module.css';

type Folder = NonNullable<ChatSetup['folder']>;
type Worktree = ProjectGitInfo['worktrees'][number];

/** On which branch a chat works: in the folder itself, or in a separate copy of it. */
export function BranchChooser({ folder, git, project, onChange, onChanged }: {
  folder: Folder;
  git: ProjectGitInfo;
  project: string;
  onChange: (folder: Folder) => void;
  /** Something happened in the folder, so what is known about it is old. */
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const [newBranch, setNewBranch] = useState('');
  const doing = useDoing();

  const copies = git.worktrees.filter(({ main, managed, path }) => main || managed || isSamePath(path, folder.path));
  const here = git.worktrees.find(({ path }) => isSamePath(path, folder.path));
  const isMain = !here || here.main;
  const go = (worktree: Worktree) => onChange({
    path: worktree.main ? project : worktree.path,
    name: folder.name,
    ...(worktree.branch ? { branch: worktree.branch } : {}),
  });
  const act = (action: ProjectAction, branch: string, more: Record<string, unknown> = {}) => void doing.run(async () => {
    const projects = await services.changeProjects(action, { path: folder.path, branch, ...more });
    const made = action === 'addWorktree'
      ? projects.flatMap(({ git: state }) => state?.worktrees ?? []).find(worktree => worktree.branch === branch)
      : undefined;
    if (made) go(made);
    else onChange({ ...folder, branch });
    setNewBranch('');
    onChanged();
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
            if (copy) go(copy);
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
          disabled={doing.isBusy || git.changes > 0}
          help={git.changes > 0 ? t('chat.setup.branchHasChanges') : t('chat.setup.branchShared')}
          onChange={event => act('switchBranch', event.target.value)}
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
        slotProps={{ htmlInput: { spellCheck: false } }}
      />
      {newBranch && (
        <div className={styles.actions}>
          <QuietButton loading={doing.isBusy} onClick={() => act('addWorktree', newBranch, { createBranch: true })}>
            {t('chat.setup.makeCopy')}
          </QuietButton>
          <QuietButton loading={doing.isBusy} onClick={() => act('createBranch', newBranch)}>{t('chat.setup.makeBranch')}</QuietButton>
        </div>
      )}
      {doing.failed !== undefined && (
        <Alert severity="error">
          {t('chat.setup.branchFailed')}
          <Typography component="div" variant="body2">{doing.failed}</Typography>
        </Alert>
      )}
    </section>
  );
}

"use client";

import React, { useState } from 'react';
import {
  Box,
  Button,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  Popover,
  Snackbar,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import CheckRounded from '@mui/icons-material/CheckRounded';
import DriveFileRenameOutlineRounded from '@mui/icons-material/DriveFileRenameOutlineRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { Failed } from '@/frontend/chat/setup/Failed';
import { CutText, Field, Question, QuietButton, Reason, Section, Sheet, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import NotSaved from '@/frontend/components/shared/NotSaved';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { useStayInView } from '@/frontend/hooks/useStayInView';
import { useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import { workspaceColor, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { lazyOptional } from '@/frontend/lazy';
import { reasonOf } from '@/frontend/utils/request';
import { ForOneself } from '@/frontend/access/LookOnly';
import Needs from '@/frontend/access/Needs';
import { useMay } from '@/frontend/access/rights';

const FolderPickerDialog = lazyOptional(() => import('@/frontend/components/shared/FolderPickerDialog'), { name: 'FolderPickerDialog' });

function NewWorkspace({ onCreate, onClose }: { onCreate: (name: string) => Promise<void>; onClose: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string>();
  const create = async () => {
    if (!name.trim() || isCreating) return;
    setIsCreating(true);
    try {
      await onCreate(name.trim());
    } catch (failure) {
      setError(reasonOf(failure));
      setIsCreating(false);
    }
  };
  return (
    <Question
      open
      title={t('workspace.create')}
      actionLabel={t('workspace.create.action')}
      safeLabel={t('common.cancel')}
      isActionOff={!name.trim()}
      isUnderWay={isCreating}
      onAction={() => void create()}
      onClose={onClose}
    >
      <ForOneself>
        <Field
          autoFocus
          value={name}
          label={t('workspace.name')}
            help={t('workspace.name.help')}
            error={error !== undefined && <Reason>{error}</Reason>}
          onChange={event => setName(event.target.value)}
          onKeyDown={({ key }) => { if (key === 'Enter') void create(); }}
        />
      </ForOneself>
    </Question>
  );
}

function DescribeWorkspace({ workspace, name, edit }: {
  workspace: WorkspaceInfo;
  name: string;
  edit: ReturnType<typeof useWorkspaces>['edit'];
}) {
  const { t } = useI18n();
  const mayUseComputer = useMay('host');
  const [isChoosing, setIsChoosing] = useState(false);
  const title = useSavedValue(
    `workspace:${workspace.name}:name`,
    name,
    value => edit(workspace.name, { title: value.trim() }),
    value => value.trim() !== '',
    true,
  );
  const folders = useSavedValue(
    `workspace:${workspace.name}:folders`,
    workspace.roots ?? [],
    roots => edit(workspace.name, { roots }),
  );
  const changeFolders = (roots: string[]) => {
    folders.change(roots);
    folders.flush();
  };
  const nameProblem = title.value.trim()
    ? Boolean(title.failure) && <NotSaved cause={title.failure} />
    : t('agentPage.setup.needsName');
  return (
    <Stack spacing={2.5} sx={{ pt: 1 }}>
      <Field
        autoFocus
        value={title.value}
        label={t('workspace.name')}
        help={t('workspace.name.help')}
        error={nameProblem}
        onChange={event => title.change(event.target.value)}
        onBlur={title.flush}
        onKeyDown={({ key }) => { if (key === 'Enter') title.flush(); }}
      />
      <Section title={t('workspace.folders')} description={t('workspace.folders.help')}>
        <Stack component="ul" divider={<Divider component="li" aria-hidden />} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {folders.value.map(folder => (
            <Box component="li" key={folder} sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
              <FolderOutlined fontSize="small" color="action" />
              <Typography sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{folder}</Typography>
              {mayUseComputer && (
                <Tooltip title={t('workspace.folders.remove')}>
                  <IconButton
                    size="small"
                    aria-label={`${t('workspace.folders.remove')}: ${folder}`}
                    onClick={() => changeFolders(folders.value.filter(other => other !== folder))}
                  >
                    <ActionIcon.Delete fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
          ))}
        </Stack>
        <Needs right="host" isShown>
          {mayUseComputer && (
            <QuietButton startIcon={<AddRounded />} onClick={() => setIsChoosing(true)} sx={{ ml: -1.5 }}>
              {t('workspace.folders.add')}
            </QuietButton>
          )}
        </Needs>
        {Boolean(folders.failure) && <NotSaved cause={folders.failure} />}
      </Section>
      <FolderPickerDialog
        open={isChoosing}
        title={t('workspace.folders.choose')}
        onClose={() => setIsChoosing(false)}
        onSelect={folder => { if (!folders.value.includes(folder)) changeFolders([...folders.value, folder]); }}
      />
    </Stack>
  );
}

const WHOSE = { me: 'workspace.of.me', person: 'workspace.of.person', team: 'workspace.of.team' } as const;

/** Which workspace this window works in, with everything that is done with workspaces. */
export default function WorkspaceMenu({ onSwitch }: { onSwitch?: () => void }) {
  const { t } = useI18n();
  const { workspaces, selected, select, create, edit, remove, refresh } = useWorkspaces();
  const nameOf = useWorkspaceNames(workspaces);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { action, content } = useStayInView();
  const [isCreating, setIsCreating] = useState(false);
  const [described, setDescribed] = useState<string>();
  const shown = workspaces.find(({ name }) => name === described);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [asked, setAsked] = useState<WorkspaceInfo>();

  const inMenu = (act: () => void) => () => {
    setAnchor(null);
    act();
  };
  const deletion = useDeletion<WorkspaceInfo>({
    idOf: ({ name }) => name,
    nameOf: ({ name }) => nameOf(name),
    deleteOne: name => remove(name).then(
      () => (name === selected ? {} : { deleted: { trashId: `workspace~${name}` } }),
      (error: unknown) => ({ error: reasonOf(error) }),
    ),
    failedText: t('workspace.delete.failed'),
    reload: refresh,
  });

  return (
    <>
      <Button
        variant="text"
        size="small"
        aria-label={t('workspace.selected', { workspace: nameOf(selected) })}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={event => {
          setAnchor(event.currentTarget);
          void refresh();
        }}
        endIcon={<ExpandMoreRounded />}
        sx={{ minWidth: 0, color: 'text.secondary', fontWeight: 400, '& .MuiButton-endIcon': { ml: 0.25 } }}
      >
        <CutText>{nameOf(selected)}</CutText>
      </Button>

      <Popover
        action={action}
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': t('workspace.all'), sx: { width: 320, maxWidth: 'calc(100vw - 24px)' } } }}
      >
        <Box ref={content}>
          <List aria-label={t('workspace.all')} dense sx={{ p: 0.5 }}>
            {workspaces.filter(({ name }) => !deletion.leaving.has(name)).map(workspace => {
              const { name, color, isDefault, may } = workspace;
              const mayChangeIt = !may || may.includes('admin');
              const isSelected = name === selected;
              return (
                <ListItem key={name} disablePadding>
                  <ListItemButton
                    selected={isSelected}
                    autoFocus={isSelected}
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={inMenu(() => {
                      select(name);
                      onSwitch?.();
                    })}
                    sx={{ gap: 1.25, minWidth: 0 }}
                  >
                    <Box aria-hidden sx={{ flex: 'none', width: 10, height: 10, borderRadius: '50%', bgcolor: color || workspaceColor(name) }} />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <CutText lines={2}>{nameOf(name)}</CutText>
                      {workspace.owner && <Typography component="div" variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{t(WHOSE[workspace.owner.kind], { name: workspace.owner.name })}</Typography>}
                    </Box>
                    {isSelected && <CheckRounded color="primary" fontSize="small" aria-hidden />}
                  </ListItemButton>
                  {mayChangeIt && (
                    <Tooltip title={t('workspace.edit')}>
                      <IconButton
                        size="small"
                        aria-label={`${t('workspace.edit')}: ${nameOf(name)}`}
                        onClick={inMenu(() => setDescribed(name))}
                      >
                        <DriveFileRenameOutlineRounded fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                  {mayChangeIt && !isDefault && (
                    <Tooltip title={t('workspace.delete')}>
                      <IconButton
                        size="small"
                        aria-label={`${t('workspace.delete')}: ${nameOf(name)}`}
                        onClick={inMenu(() => (!workspace.owner || workspace.owner.kind === 'me' ? void deletion.remove([workspace]) : setAsked(workspace)))}
                      >
                        <ActionIcon.Delete fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                </ListItem>
              );
            })}
          </List>
          <Divider />
          <QuietButton startIcon={<AddRounded />} onClick={inMenu(() => setIsCreating(true))} sx={{ m: 0.5 }}>
            {t('workspace.create')}
          </QuietButton>
          <QuietButton startIcon={<ActionIcon.Delete />} onClick={inMenu(() => setIsTrashOpen(true))} sx={{ m: 0.5 }}>
            {t('trash.recentlyDeleted')}
          </QuietButton>
        </Box>
      </Popover>

      {isCreating && (
        <NewWorkspace
          onClose={() => setIsCreating(false)}
          onCreate={async name => {
            await create(name);
            setIsCreating(false);
          }}
        />
      )}
      {asked?.owner && (
        <Question
          open
          title={t('workspace.delete.title', { name: nameOf(asked.name) })}
          description={t(asked.owner.kind === 'team' ? 'workspace.delete.ofTeam' : 'workspace.delete.ofPerson', { owner: asked.owner.name })}
          actionLabel={t('workspace.delete')}
          safeLabel={t('common.cancel')}
          onAction={() => {
            setAsked(undefined);
            void deletion.remove([asked]);
          }}
          onClose={() => setAsked(undefined)}
        />
      )}
      <Sheet open={shown !== undefined} title={t('workspace.edit')} onClose={() => setDescribed(undefined)}>
        {shown && (
          <DescribeWorkspace
            workspace={shown}
            name={shown.title ?? nameOf(shown.name)}
            edit={edit}
          />
        )}
      </Sheet>
      <RecentlyDeletedDialog kind="workspace" open={isTrashOpen} onClose={() => setIsTrashOpen(false)} onRestored={refresh} />
      <UndoToast items={deletion.toasts} onDismiss={deletion.dismiss} />
      <Snackbar open={deletion.failed !== undefined} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
        <Box><Failed reason={deletion.failed?.reason} onClose={deletion.forgetFailure}>{deletion.failed?.text}</Failed></Box>
      </Snackbar>
    </>
  );
}

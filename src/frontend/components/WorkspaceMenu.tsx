"use client";

import React, { useState } from 'react';
import {
  Box,
  Button,
  Chip,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  Popover,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import CheckRounded from '@mui/icons-material/CheckRounded';
import DriveFileRenameOutlineRounded from '@mui/icons-material/DriveFileRenameOutlineRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { CutText, MainButton, Question, QuietButton, Reason, Section, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import NotSaved from '@/frontend/components/shared/NotSaved';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { useWorkspaceNames } from '@/frontend/hooks/useWorkspaceNames';
import { useWorkspaces } from '@/frontend/hooks/useWorkspaces';
import { workspaceColor, type WorkspaceInfo } from '@/frontend/utils/workspaceSelection';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { lazyOptional } from '@/frontend/lazy';
import { reasonOf } from '@/frontend/utils/request';
import { ForOneself } from '@/frontend/access/LookOnly';
import Needs from '@/frontend/access/Needs';
import { useMay } from '@/frontend/access/rights';

const FolderPickerDialog = lazyOptional(() => import('@/frontend/components/shared/FolderPickerDialog'), { name: 'FolderPickerDialog' });

function NewWorkspace({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string>();
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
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
    <ForOneself>
      <Stack component="form" spacing={2} onSubmit={create} sx={{ alignItems: 'flex-start', pt: 1 }}>
        <TextField
          autoFocus
          fullWidth
          value={name}
          label={t('workspace.name')}
          helperText={error ? <Reason>{error}</Reason> : t('workspace.name.help')}
          error={error !== undefined}
          slotProps={{ formHelperText: { component: 'div' } }}
          onChange={event => setName(event.target.value)}
        />
        <MainButton type="submit" disabled={!name.trim()} loading={isCreating}>{t('workspace.create.action')}</MainButton>
      </Stack>
    </ForOneself>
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
      <TextField
        autoFocus
        fullWidth
        value={title.value}
        label={t('workspace.name')}
        helperText={nameProblem || t('workspace.name.help')}
        error={Boolean(nameProblem)}
        slotProps={{ formHelperText: { component: 'div' } }}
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
              {folder === workspace.activeProject && (
                <Chip size="small" variant="outlined" label={t('workspace.folders.newChats')} />
              )}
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

/** Which workspace this window works in, with everything that is done with workspaces. */
export default function WorkspaceMenu({ onSwitch }: { onSwitch?: () => void }) {
  const { t } = useI18n();
  const { workspaces, selected, select, create, edit, remove, refresh } = useWorkspaces();
  const nameOf = useWorkspaceNames(workspaces);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [described, setDescribed] = useState<string>();
  const shown = workspaces.find(({ name }) => name === described);
  const [deleting, setDeleting] = useState<{ workspace: string; isUnderWay?: boolean; error?: string }>();

  const inMenu = (act: () => void) => () => {
    setAnchor(null);
    act();
  };
  const deleteNow = async () => {
    if (!deleting || deleting.isUnderWay) return;
    const { workspace } = deleting;
    setDeleting({ workspace, isUnderWay: true });
    try {
      await remove(workspace);
      setDeleting(now => now?.workspace === workspace ? undefined : now);
    } catch (error) {
      setDeleting({ workspace, error: reasonOf(error) });
    }
  };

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
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': t('workspace.all'), sx: { width: 320, maxWidth: 'calc(100vw - 24px)' } } }}
      >
        <List aria-label={t('workspace.all')} dense sx={{ p: 0.5 }}>
          {workspaces.map(workspace => {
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
                  <Typography sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{nameOf(name)}</Typography>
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
                      onClick={inMenu(() => setDeleting({ workspace: name }))}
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
      </Popover>

      <Sheet open={isCreating} title={t('workspace.create')} onClose={() => setIsCreating(false)}>
        <NewWorkspace
          onCreate={async name => {
            await create(name);
            setIsCreating(false);
          }}
        />
      </Sheet>
      <Sheet open={shown !== undefined} title={t('workspace.edit')} onClose={() => setDescribed(undefined)}>
        {shown && (
          <DescribeWorkspace
            workspace={shown}
            name={shown.title ?? nameOf(shown.name)}
            edit={edit}
          />
        )}
      </Sheet>
      <Question
        open={Boolean(deleting)}
        title={t('workspace.delete.title')}
        description={(
          <>
            {t('workspace.delete.body', { workspace: deleting ? nameOf(deleting.workspace) : '' })}
            {deleting?.error && <Box component="span" role="alert" sx={{ display: 'block', mt: 1, color: 'error.main' }}><Reason>{deleting.error}</Reason></Box>}
          </>
        )}
        actionLabel={t('workspace.delete.action')}
        safeLabel={t(deleting?.isUnderWay ? 'common.close' : 'common.cancel')}
        isUnderWay={deleting?.isUnderWay}
        onAction={() => void deleteNow()}
        onClose={() => setDeleting(undefined)}
      />
    </>
  );
}

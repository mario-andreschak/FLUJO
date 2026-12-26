'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Box, Button, FormLabel, IconButton, InputAdornment, Menu, MenuItem, Stack, TextField, Tooltip, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { Found } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { problemOf, readStatuses } from '@/frontend/components/automations/start/apps';
import type { Pickable } from '@/frontend/components/ui';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { machineOfApp } from '@/frontend/components/mcp/page/appFacts';
import { mcpService } from '@/frontend/services/mcp';
import type { AppTrouble } from '@/frontend/utils/automationText';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { Flow, FlowNode } from '@/shared/types/flow';
import { compareNames } from '@/utils/shared/compareNames';
import { appLabel, useAgentEditor } from '../editor';
import { addApp, addHelper, appsOf, detach, filesOf, helpersOf, withToolsOfApp, type AppForStep } from '../stepEdits';
import { helpersToPick } from '../helpersToPick';
import { stepName } from '../stepWords';

/** From this many on, the menu can be searched. */
const LONG_MENU = 8;

/** Said below the name of the app. */
const PROBLEMS: Record<AppTrouble, TranslationKey> = { 'app-off': 'agentEdit.apps.off', 'app-signed-out': 'agentEdit.apps.signedOut', 'app-silent': 'agentEdit.apps.silent' };

/** What a step has as buttons that open it, and a menu to add more. */
export function Attached({ label, help, items, onOpen, onRemove, addLabel, addable, onLookedInto, onAdd, emptyMenu }: {
  label: string;
  help?: string;
  items: readonly { id: string; name: string; problem?: string; app?: string }[];
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
  addLabel: string;
  /** Missing until it is known. */
  addable: readonly Pickable[] | undefined;
  onLookedInto?: () => void;
  onAdd: (id: string) => void;
  emptyMenu: string;
}) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [search, setSearch] = useState('');
  const group = useRef<HTMLDivElement>(null);
  const [removed, setRemoved] = useState<{ place: number }>();
  useEffect(() => {
    if (!removed) return;
    const stops = group.current?.querySelectorAll<HTMLElement>('[data-stop]');
    stops?.[Math.min(removed.place, stops.length - 1)]?.focus();
  }, [removed]);
  const wanted = search.trim().toLocaleLowerCase();
  const hasSearch = (addable?.length ?? 0) > LONG_MENU;
  const field = useRef<HTMLInputElement>(null);
  const entries = useRef<HTMLUListElement>(null);
  const firstEntry = () => entries.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');
  const found = addable?.filter(({ name, about }) => `${name} ${about ?? ''}`.toLocaleLowerCase().includes(wanted));
  if (isLookOnly && !items.length) return null;
  return (
    <Box ref={group} role="group" aria-label={label} sx={{ minWidth: 0 }}>
      <FormLabel component="div" sx={{ mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{label}</FormLabel>
      <Stack direction="row" useFlexGap spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        {items.map(({ id, name, problem, app }, place) => (
          <Box key={id} data-tutorial-app-added={app} sx={{ display: 'inline-flex', alignItems: 'center', maxWidth: '100%', minHeight: 36, border: 1, borderColor: problem ? 'warning.main' : 'divider', borderRadius: 1 }}>
            <Button data-stop variant="text" color="inherit" onClick={() => onOpen(id)} sx={{ minWidth: 0, minHeight: 34, py: 0.25, pl: 1.25, pr: 0.5, textAlign: 'left', fontWeight: 'fontWeightRegular', overflowWrap: 'anywhere' }}>
              <span>{name}{problem && <Typography component="span" variant="body2" color="warning.main" sx={{ display: 'block' }}>{problem}</Typography>}</span>
            </Button>
            {!isLookOnly && (
              <Tooltip title={t('agentEdit.remove')}>
                <IconButton size="small" aria-label={t('agentEdit.removeOne', { name })} onClick={() => { onRemove(id); setRemoved({ place }); }}><CloseRounded fontSize="small" /></IconButton>
              </Tooltip>
            )}
          </Box>
        ))}
        {!isLookOnly && (
          <Button
            data-stop
            variant="text"
            color="inherit"
            startIcon={<AddRounded />}
            aria-haspopup="menu"
            onClick={event => { setSearch(''); setAnchor(event.currentTarget); onLookedInto?.(); }}
            sx={{ border: '1px dashed', borderColor: 'divider', color: 'text.secondary', fontWeight: 'fontWeightRegular' }}
          >
            {addLabel}
          </Button>
        )}
      </Stack>
      {help && <Typography variant="body2" color="textSecondary" sx={{ mt: 0.75 }}>{help}</Typography>}
      <Menu
        anchorEl={anchor}
        open={anchor !== null}
        autoFocus={!hasSearch}
        onClose={() => setAnchor(null)}
        slotProps={{
          list: {
            ref: entries,
            'aria-label': addLabel,
            onKeyDownCapture: (event: KeyboardEvent) => {
              if (event.key !== 'ArrowUp' || event.target !== firstEntry() || !field.current) return;
              event.preventDefault();
              event.stopPropagation();
              field.current.focus();
            },
          },
          paper: { sx: { width: 320, maxWidth: 'calc(100vw - 32px)' } },
        }}
      >
        {hasSearch && (
          <Box component="li" role="none" sx={{ px: 1, pb: 1 }} onKeyDown={event => {
            if (event.key === 'Escape' || event.key === 'Tab') return;
            event.stopPropagation();
            if (event.key !== 'ArrowDown') return;
            event.preventDefault();
            firstEntry()?.focus();
          }}>
            <TextField
              fullWidth
              size="small"
              type="search"
              autoFocus
              inputRef={field}
              value={search}
              placeholder={t('agentEdit.searchMenu')}
              onChange={event => setSearch(event.target.value)}
              slotProps={{ htmlInput: { 'aria-label': t('agentEdit.searchMenu') }, input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> } }}
            />
            <Found search={search} count={found?.length} />
          </Box>
        )}
        {found?.map(({ id, name, about, problem }) => (
          <MenuItem key={id} data-tutorial-app-to-add={id} onClick={() => { setAnchor(null); onAdd(id); }} sx={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
            <Typography component="div">{name}</Typography>
            {about && <Typography component="div" variant="body2" color="textSecondary">{about}</Typography>}
            {problem && <Typography component="div" variant="body2" color="warning.main">{problem}</Typography>}
          </MenuItem>
        ))}
        {!found?.length && <MenuItem disabled sx={{ whiteSpace: 'normal' }}>{addable ? wanted ? t('agentEdit.nothingFound') : emptyMenu : t('common.loading')}</MenuItem>}
      </Menu>
    </Box>
  );
}

/** All tools an app has now. Nothing from an app that cannot say it. */
export async function toolsOfApp(server: string): Promise<string[] | undefined> {
  const { tools, error } = await mcpService.listServerTools(server);
  return error === undefined ? tools.map(({ name }) => name) : undefined;
}

/** Brings an app into the agent at once, and writes down which tools it has as soon as it says so. */
export function useBringApp() {
  const { change, apps } = useAgentEditor();
  return (server: string, edit: (agent: Flow, app: AppForStep) => Flow) => {
    const app = apps?.find(({ name }) => name === server);
    if (!app) return;
    const group = `app:${server}`;
    change(current => edit(current, { server, name: appLabel(app) }), group);
    void toolsOfApp(server).then(tools => { if (tools) change(current => withToolsOfApp(current, server, tools), group); });
  };
}

export function StepApps({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, changeWithUndo, apps, open } = useAgentEditor();
  const bring = useBringApp();
  const [isLookedInto, setIsLookedInto] = useState(false);
  const statuses = useReading(isLookedInto ? 'statuses' : null, readStatuses, ['servers']);
  const awayText = useAwayText((apps ?? []).map(machineOfApp));
  const used = appsOf(agent, step.id);
  const serverOf = (node: FlowNode) => apps?.find(({ name }) => name === node.data.properties?.boundServer);
  const nameOf = (node: FlowNode) => stepName(node, t, apps);
  const hasNoTool = ({ data }: FlowNode) => Array.isArray(data.properties?.enabledTools) && data.properties.enabledTools.length === 0;
  return (
    <Box data-tour="agent-apps">
      <Attached
        label={t('agentEdit.apps')}
        items={used.map(node => {
          const app = serverOf(node);
          const isMissing = apps !== undefined && !app;
          return {
            id: node.id,
            name: nameOf(node),
            problem: isMissing ? t('agentEdit.apps.missing') : app?.disabled ? t(PROBLEMS['app-off']) : hasNoTool(node) ? t('agentEdit.apps.noTool') : app && awayText(machineOfApp(app)),
            app: app?.name,
          };
        })}
        onOpen={open}
        onRemove={id => changeWithUndo(current => detach(current, step.id, id), nameOf(used.find(node => node.id === id)!), t('agentEdit.removed'))}
        addLabel={t('agentEdit.apps.add')}
        addable={apps?.filter(({ name }) => !used.some(node => node.data.properties?.boundServer === name))
          .map(app => {
            const problem = problemOf(app, statuses.value);
            return { id: app.name, name: appLabel(app), problem: awayText(machineOfApp(app)) ?? (problem && t(PROBLEMS[problem])) };
          }).toSorted((left, right) => compareNames(left.name, right.name))}
        onLookedInto={() => setIsLookedInto(true)}
        onAdd={server => bring(server, (current, app) => addApp(current, step.id, app))}
        emptyMenu={t('agentEdit.apps.none')}
      />
    </Box>
  );
}

/** Files are laid on the map. A step that has some says so. */
export function StepFiles({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, open } = useAgentEditor();
  const files = filesOf(agent, step.id);
  if (!files.length) return null;
  return (
    <Box role="group" aria-label={t('agentEdit.files')}>
      <FormLabel component="div" sx={{ mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{t('agentEdit.files')}</FormLabel>
      <Stack direction="row" useFlexGap spacing={0.75} sx={{ flexWrap: 'wrap' }}>
        {files.map(file => <Button key={file.id} variant="outlined" onClick={() => open(file.id)} sx={{ overflowWrap: 'anywhere' }}>{stepName(file, t, undefined)}</Button>)}
      </Stack>
    </Box>
  );
}

export function StepHelpers({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, change, changeWithUndo, agents, open } = useAgentEditor();
  const used = helpersOf(agent, step.id);
  const helperOf = (node: FlowNode) => agents?.find(({ id }) => id === node.data.properties?.subflowId);
  const nameOf = (node: FlowNode) => helperOf(node)?.name ?? stepName(node, t, undefined);
  return (
    <Attached
      label={t('agentEdit.helpers')}
      help={used.length ? undefined : t('agentEdit.helpers.help')}
      items={used.map(node => ({ id: node.id, name: nameOf(node), problem: agents && !helperOf(node) ? t('agentEdit.helpers.missing') : undefined }))}
      onOpen={open}
      onRemove={id => changeWithUndo(current => detach(current, step.id, id), nameOf(used.find(node => node.id === id)!), t('agentEdit.removed'))}
      addLabel={t('agentEdit.helpers.add')}
      addable={helpersToPick(agents, agent.id, t)?.filter(({ id }) => !used.some(node => node.data.properties?.subflowId === id))}
      onAdd={id => {
        const helper = agents?.find(item => item.id === id);
        if (helper) change(current => addHelper(current, step.id, helper));
      }}
      emptyMenu={t('agentEdit.helpers.none')}
    />
  );
}

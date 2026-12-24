'use client';

import React, { useEffect, useState } from 'react';
import {
  Box, Button, Chip, CircularProgress, List, ListItem, ListItemButton, ListItemText, Stack, Tab, Tabs, Typography,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import type { FleetMachineView, FleetProblem, FleetRemoteResources } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { NEW_MEETING_PATH } from '@/frontend/components/Meetings/meetingLaunchIntent';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { SECOND_OPINION_TITLE } from '@/shared/types/meeting';
import { FLEET_API, fleetRequest } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { controlWhy, relativeTime } from './fleetText';
import { defaultOpenWindow, openMachine, reserveWindow, type OpenWindow } from './openMachine';
import { useFleetAction } from './useFleetAction';

type ResourceTab = 'models' | 'agents' | 'tools' | 'chats' | 'personas' | 'meetings';
const TABS: Array<{ key: ResourceTab; label: TranslationKey }> = [
  { key: 'models', label: 'fleet.resources.models' },
  { key: 'agents', label: 'fleet.resources.agents' },
  { key: 'tools', label: 'fleet.resources.tools' },
  { key: 'chats', label: 'fleet.resources.chats' },
  { key: 'personas', label: 'fleet.resources.personas' },
  { key: 'meetings', label: 'fleet.resources.meetings' },
];
/** What opens on the machine it is on. */
const OPENS_THERE: ReadonlySet<ResourceTab> = new Set(['agents', 'chats', 'personas', 'meetings']);

export interface MachineResourcesProps {
  machine: FleetMachineView;
  /** Opens a URL from the window reserved by the click that asked for it. */
  openWindow?: OpenWindow;
}

interface Row {
  key: string;
  primary: string;
  secondary?: string;
  chip?: string;
  /** The page that shows this item on that machine. */
  path?: string;
  /** What a screen reader says for it, when "Open … on …" does not fit. */
  openLabel?: string;
}

/** A tool server's state there, in plain words. */
export function toolStatusKey(status: string | undefined): TranslationKey | null {
  if (!status) return null;
  if (status === 'connected') return 'fleet.resources.running';
  if (status === 'disabled') return 'fleet.resources.toolOff';
  return 'fleet.resources.toolStopped';
}

/** The page on the other machine that shows a chat, agent, Persona or meeting. */
export function resourcePath(kind: 'chats' | 'agents' | 'personas' | 'meetings', id: string): string {
  switch (kind) {
    case 'chats': return magicLinkPath({ kind: 'conversation', id });
    case 'agents': return magicLinkPath({ kind: 'flow', id });
    case 'personas': return `/personas/${encodeURIComponent(id)}`;
    default: return `/meetings?${new URLSearchParams({ meeting: id }).toString()}`;
  }
}

function emptyResources(value: Partial<FleetRemoteResources> | null): FleetRemoteResources {
  return {
    models: Array.isArray(value?.models) ? value.models : [],
    agents: Array.isArray(value?.agents) ? value.agents : [],
    tools: Array.isArray(value?.tools) ? value.tools : [],
    chats: Array.isArray(value?.chats) ? value.chats : [],
    personas: Array.isArray(value?.personas) ? value.personas : [],
    ...(Array.isArray(value?.meetings) ? { meetings: value.meetings } : {}),
    ...(value?.older ? { older: value.older } : {}),
  };
}

/**
 * What another machine has: its models, agents, tool servers, chats, Personas and meetings ("Use here" picks from
 * what it shares). A chat, agent, Persona or meeting opens on that machine at its own page, and so does the setup of
 * a new meeting; what the person did there shows when they come back. A machine on a FLUJO from before meetings were
 * listed has no Meetings tab.
 */
export default function MachineResources({ machine, openWindow = defaultOpenWindow }: MachineResourcesProps) {
  const { t, localeInfo, formatNumber } = useI18n();
  const translate = useLatest(t);
  const actions = useFleetAction();
  const [tab, setTab] = useState<ResourceTab>('models');
  const [requested, setRequested] = useState(machine.state === 'online');
  const [resources, setResources] = useState<FleetRemoteResources | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [openProblem, setOpenProblem] = useState<FleetProblem | null>(null);
  const [read, setRead] = useState({ wake: true });
  const [wasThere, setWasThere] = useState(false);
  const canOpen = machine.controls?.open?.available !== false;

  useEffect(() => {
    if (!wasThere) return undefined;
    const lookAgain = () => setRead({ wake: false });
    window.addEventListener('focus', lookAgain);
    return () => window.removeEventListener('focus', lookAgain);
  }, [wasThere]);

  useEffect(() => {
    if (!requested) return undefined;
    let current = true;
    void fleetRequest<FleetRemoteResources>(FLEET_API.machineResources(machine.machineId, read), { timeoutMs: 60_000 }, translate.current).then((result) => {
      if (!current) return;
      if (result.ok) {
        setResources(emptyResources(result.data));
        setProblem(null);
      } else if (read.wake) {
        setProblem(result.problem);
      }
    });
    return () => { current = false; };
  }, [machine.machineId, requested, read, translate]);

  if (!requested) {
    return (
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="body2" color="text.secondary">{t('fleet.resources.asleep')}</Typography>
        <Button variant="outlined" size="small" onClick={() => setRequested(true)}>{t('fleet.resources.show')}</Button>
      </Stack>
    );
  }

  const tabs = TABS.filter((entry) => entry.key !== 'meetings' || resources?.meetings);
  const shown = tabs.some((entry) => entry.key === tab) ? tab : 'models';
  const olderOf = (key: ResourceTab) => (key === 'chats' || key === 'meetings' ? resources?.older?.[key] : undefined) ?? 0;
  const opensMachine = (name: string) => t('fleet.resources.opensMachine', { name, machine: machine.name });
  const openKey = (path: string) => `resource-open:${machine.machineId}:${path}`;
  const open = async (path: string) => {
    setOpenProblem(null);
    const failed = await openMachine(actions, openKey(path), machine.machineId, reserveWindow(), openWindow, path);
    if (failed) setOpenProblem(failed);
    else setWasThere(true);
  };

  const list = (() => {
    if (!resources) return null;
    const opens = (kind: 'chats' | 'agents' | 'personas' | 'meetings', id: string) => (canOpen ? resourcePath(kind, id) : undefined);
    const rows: Row[] = (() => {
      switch (shown) {
        case 'models': return resources.models.map((model) => ({ key: model.id, primary: model.name, secondary: model.provider }));
        case 'agents': return resources.agents.map((agent) => ({ key: agent.id, primary: agent.name, path: opens('agents', agent.id) }));
        case 'tools': return resources.tools.map((tool) => {
          const status = toolStatusKey(tool.status);
          return { key: tool.name, primary: tool.name, secondary: t('fleet.resources.toolCount', { count: tool.tools }), chip: status ? t(status) : undefined };
        });
        case 'chats': return resources.chats.map((chat) => ({
          key: chat.id, primary: chat.title, secondary: relativeTime(chat.updatedAt, localeInfo.languageTag, t),
          chip: chat.running ? t('fleet.resources.running') : undefined, path: opens('chats', chat.id),
        }));
        case 'meetings': return (resources.meetings ?? []).map((meeting) => ({
          key: meeting.id, primary: meeting.title === SECOND_OPINION_TITLE ? t('chat.consult.cardTitle') : meeting.title,
          secondary: relativeTime(meeting.updatedAt, localeInfo.languageTag, t),
          chip: meeting.running ? t('fleet.resources.running') : undefined, path: opens('meetings', meeting.id),
        }));
        default: return resources.personas.map((persona) => ({ key: persona.id, primary: persona.name, path: opens('personas', persona.id) }));
      }
    })();
    const older = olderOf(shown);
    if (older > 0) {
      const allThere = shown === 'chats' ? '/chat' : '/meetings';
      const primary = t('fleet.resources.older', { count: formatNumber(older) });
      rows.push({ key: 'older', primary, path: canOpen ? allThere : undefined, openLabel: opensMachine(primary) });
    }
    if (rows.length === 0) return <Typography variant="body2" color="text.secondary" sx={{ py: 1.5 }}>{t('fleet.resources.empty')}</Typography>;
    return (
      <List dense disablePadding aria-label={t(TABS.find((entry) => entry.key === shown)?.label ?? 'fleet.resources.models')}>
        {rows.map((row) => {
          const { path } = row;
          const text = (
            <>
              <ListItemText primary={row.primary} secondary={row.secondary} slotProps={{ primary: { noWrap: true, sx: { fontWeight: 600 } } }} sx={{ minWidth: 0 }} />
              {row.chip && <Chip size="small" label={row.chip} variant="outlined" />}
            </>
          );
          return (
            <ListItem key={row.key} disableGutters disablePadding sx={{ borderBottom: 1, borderColor: 'divider' }}>
              {path ? (
                <ListItemButton
                  onClick={() => void open(path)}
                  disabled={actions.isPending(openKey(path))}
                  aria-label={row.openLabel ?? t('fleet.resources.openThere', { name: row.primary, machine: machine.name })}
                  sx={{ gap: 1, py: 0.75, px: 0.5, borderRadius: 1.5 }}
                >
                  {text}
                  {actions.isPending(openKey(path))
                    ? <CircularProgress size={14} aria-hidden />
                    : <OpenInNewRounded fontSize="small" color="action" aria-hidden />}
                </ListItemButton>
              ) : (
                <Stack direction="row" sx={{ gap: 1, py: 0.75, alignItems: 'center', width: '100%', minWidth: 0 }}>{text}</Stack>
              )}
            </ListItem>
          );
        })}
      </List>
    );
  })();

  return (
    <Box>
      <Tabs
        value={shown}
        onChange={(_, next: ResourceTab) => setTab(next)}
        variant="scrollable"
        scrollButtons="auto"
        aria-label={t('fleet.resources.title')}
        sx={{ minHeight: 40, '& .MuiTab-root': { minHeight: 40, textTransform: 'none', fontWeight: 650, px: 1.25, minWidth: 0 } }}
      >
        {tabs.map((entry) => (
          <Tab
            key={entry.key}
            value={entry.key}
            label={resources ? `${t(entry.label)} (${formatNumber((resources[entry.key] ?? []).length + olderOf(entry.key))})` : t(entry.label)}
          />
        ))}
      </Tabs>
      <Box sx={{ pt: 1 }}>
        {!resources && !problem && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', py: 1.5 }} role="status">
            <CircularProgress size={16} />
            <Typography variant="body2" color="text.secondary">{t('fleet.resources.loading', { name: machine.name })}</Typography>
          </Stack>
        )}
        {problem && <FleetProblemAlert problem={problem} onRetry={() => setRead({ wake: true })} />}
        {openProblem && <FleetProblemAlert problem={openProblem} />}
        {!canOpen && OPENS_THERE.has(shown) && (
          <Typography variant="body2" color="text.secondary">{controlWhy(machine.controls?.open, t)}</Typography>
        )}
        {canOpen && shown === 'meetings' && (
          <Button
            aria-label={opensMachine(t('meetings.new'))}
            variant="outlined"
            size="small"
            startIcon={<AddRounded />}
            endIcon={actions.isPending(openKey(NEW_MEETING_PATH)) ? <CircularProgress size={14} color="inherit" aria-hidden /> : <OpenInNewRounded />}
            disabled={actions.isPending(openKey(NEW_MEETING_PATH))}
            onClick={() => void open(NEW_MEETING_PATH)}
            sx={{ mb: 0.5 }}
          >
            {t('meetings.new')}
          </Button>
        )}
        {list}
      </Box>
    </Box>
  );
}

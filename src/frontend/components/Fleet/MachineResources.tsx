'use client';

import React, { useEffect, useState } from 'react';
import { Box, Button, Chip, CircularProgress, List, ListItem, ListItemText, Stack, Tab, Tabs, Typography } from '@mui/material';
import type { FleetMachineView, FleetProblem, FleetRemoteResources, FleetScope } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { FLEET_API, fleetRequest } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { relativeTime } from './fleetText';
import type { UseAnswer, UseKind } from './routeShapes';
import type { FleetActionRunner } from './useFleetAction';

type ResourceTab = 'models' | 'agents' | 'tools' | 'chats' | 'personas';
const TABS: Array<{ key: ResourceTab; label: TranslationKey }> = [
  { key: 'models', label: 'fleet.resources.models' },
  { key: 'agents', label: 'fleet.resources.agents' },
  { key: 'tools', label: 'fleet.resources.tools' },
  { key: 'chats', label: 'fleet.resources.chats' },
  { key: 'personas', label: 'fleet.resources.personas' },
];

const USE_SCOPE: Record<UseKind, FleetScope> = { model: 'models', agent: 'models', 'tool-server': 'tools' };
const USE_NOTICE: Record<UseKind, TranslationKey> = {
  model: 'fleet.resources.modelAdded',
  agent: 'fleet.resources.agentAdded',
  'tool-server': 'fleet.resources.toolAdded',
};

export interface MachineResourcesProps {
  machine: FleetMachineView;
  actions: FleetActionRunner;
  onNotice: (text: string) => void;
}

function emptyResources(value: Partial<FleetRemoteResources> | null): FleetRemoteResources {
  return {
    models: Array.isArray(value?.models) ? value.models : [],
    agents: Array.isArray(value?.agents) ? value.agents : [],
    tools: Array.isArray(value?.tools) ? value.tools : [],
    chats: Array.isArray(value?.chats) ? value.chats : [],
    personas: Array.isArray(value?.personas) ? value.personas : [],
  };
}

/** What another machine offers (its models, agents, tool servers, chats and Personas), with "Use here". */
export default function MachineResources({ machine, actions, onNotice }: MachineResourcesProps) {
  const { t, localeInfo } = useI18n();
  const translate = useLatest(t);
  const [tab, setTab] = useState<ResourceTab>('models');
  const [requested, setRequested] = useState(machine.state === 'online');
  const [resources, setResources] = useState<FleetRemoteResources | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [useProblem, setUseProblem] = useState<FleetProblem | null>(null);

  useEffect(() => {
    if (!requested) return undefined;
    let current = true;
    void fleetRequest<FleetRemoteResources>(FLEET_API.machineResources(machine.machineId), { timeoutMs: 60_000 }, translate.current).then((result) => {
      if (!current) return;
      if (result.ok) {
        setResources(emptyResources(result.data));
        setProblem(null);
      } else {
        setProblem(result.problem);
      }
    });
    return () => { current = false; };
  }, [machine.machineId, requested, attempt, translate]);

  const use = async (kind: UseKind, id: string, name: string) => {
    setUseProblem(null);
    const result = await actions.run<UseAnswer>(`use:${kind}:${id}`, FLEET_API.machineUse(machine.machineId), { method: 'POST', body: { kind, id }, timeoutMs: 60_000 });
    if (!result.ok) {
      setUseProblem(result.problem);
      return;
    }
    onNotice(t(USE_NOTICE[kind], { name: result.data?.name ?? name, machine: machine.name }));
  };

  if (!requested) {
    return (
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="body2" color="text.secondary">{t('fleet.resources.asleep')}</Typography>
        <Button variant="outlined" size="small" onClick={() => setRequested(true)}>{t('fleet.resources.show')}</Button>
      </Stack>
    );
  }

  const hereButton = (kind: UseKind, id: string, name: string) => {
    const key = `use:${kind}:${id}`;
    return (
      <Button
        size="small"
        variant="outlined"
        disabled={actions.isPending(key) || !machine.scopesHeld.includes(USE_SCOPE[kind])}
        onClick={() => { void use(kind, id, name); }}
        aria-label={t('fleet.resources.useHereNamed', { name })}
        startIcon={actions.isPending(key) ? <CircularProgress size={12} color="inherit" /> : undefined}
        sx={{ flexShrink: 0, textTransform: 'none', fontWeight: 650 }}
      >
        {t('fleet.resources.useHere')}
      </Button>
    );
  };

  const list = (() => {
    if (!resources) return null;
    const rows: Array<{ key: string; primary: string; secondary?: string; action?: React.ReactNode; chip?: string }> = (() => {
      switch (tab) {
        case 'models': return resources.models.map((model) => ({ key: model.id, primary: model.name, secondary: model.provider, action: hereButton('model', model.id, model.name) }));
        case 'agents': return resources.agents.map((agent) => ({ key: agent.id, primary: agent.name, action: hereButton('agent', agent.id, agent.name) }));
        case 'tools': return resources.tools.map((tool) => ({
          key: tool.name, primary: tool.name, secondary: t('fleet.resources.toolCount', { count: tool.tools }), chip: tool.status, action: hereButton('tool-server', tool.name, tool.name),
        }));
        case 'chats': return resources.chats.map((chat) => ({
          key: chat.id, primary: chat.title, secondary: relativeTime(chat.updatedAt, localeInfo.languageTag, t), chip: chat.running ? t('fleet.resources.running') : undefined,
        }));
        default: return resources.personas.map((persona) => ({ key: persona.id, primary: persona.name }));
      }
    })();
    if (rows.length === 0) return <Typography variant="body2" color="text.secondary" sx={{ py: 1.5 }}>{t('fleet.resources.empty')}</Typography>;
    return (
      <List dense disablePadding aria-label={t(TABS.find((entry) => entry.key === tab)?.label ?? 'fleet.resources.models')}>
        {rows.map((row) => (
          <ListItem key={row.key} disableGutters sx={{ gap: 1, borderBottom: 1, borderColor: 'divider', py: 0.75 }}>
            <ListItemText primary={row.primary} secondary={row.secondary} slotProps={{ primary: { noWrap: true, sx: { fontWeight: 600 } } }} sx={{ minWidth: 0 }} />
            {row.chip && <Chip size="small" label={row.chip} variant="outlined" />}
            {row.action}
          </ListItem>
        ))}
      </List>
    );
  })();

  return (
    <Box>
      <Tabs
        value={tab}
        onChange={(_, next: ResourceTab) => setTab(next)}
        variant="scrollable"
        scrollButtons="auto"
        aria-label={t('fleet.resources.title')}
        sx={{ minHeight: 40, '& .MuiTab-root': { minHeight: 40, textTransform: 'none', fontWeight: 650, px: 1.25, minWidth: 0 } }}
      >
        {TABS.map((entry) => (
          <Tab
            key={entry.key}
            value={entry.key}
            label={resources ? `${t(entry.label)} (${resources[entry.key].length})` : t(entry.label)}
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
        {problem && <FleetProblemAlert problem={problem} onRetry={() => setAttempt((value) => value + 1)} />}
        {useProblem && <Box sx={{ mb: 1 }}><FleetProblemAlert problem={useProblem} dense /></Box>}
        {list}
      </Box>
    </Box>
  );
}

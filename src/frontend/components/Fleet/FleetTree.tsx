'use client';

import React, { useState } from 'react';
import { Box, IconButton, List, ListItemButton, Stack, Tooltip, Typography } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import GroupsRounded from '@mui/icons-material/GroupsRounded';
import type { FleetMachineView, FleetOverview, FleetSwarmSummary } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import KindLogo from './KindLogo';
import { MEMBER_STATE_KEYS, kindName, machineSubtitle } from './fleetText';
import { machinesInOrder, swarmsOf, type FleetSelection } from './layout';
import { MEMBER_COLORS, STATE_COLORS } from './visuals';
import CutText from '@/frontend/components/ui/CutText';

export interface FleetTreeProps {
  overview: FleetOverview;
  selection: FleetSelection | null;
  onSelect: (selection: FleetSelection) => void;
}

const AUTO_OPEN_MEMBERS = 6;

function Dot({ color, glow = false }: { color: string; glow?: boolean }) {
  return (
    <Box
      aria-hidden="true"
      sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: color, flexShrink: 0, boxShadow: glow ? `0 0 10px ${color}` : 'none' }}
    />
  );
}

/**
 * Every machine, swarm and agent on the map as a list of buttons with their plain names: the way to the map for
 * keyboards, screen readers and the test driver, and a quick index for everyone.
 */
export default function FleetTree({ overview, selection, onSelect }: FleetTreeProps) {
  const { t, tp, locale } = useI18n();
  const theme = useTheme();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const machines = machinesInOrder(overview.thisMachine, overview.machines);

  const isOpen = (key: string, swarm: FleetSwarmSummary) => {
    if (key in toggled) return toggled[key];
    if (selection && selection.kind !== 'machine' && `${selection.machineId}:${selection.swarmId}` === key) return true;
    return swarm.members.length <= AUTO_OPEN_MEMBERS;
  };

  const rowSx = (selected: boolean, depth: number) => ({
    borderRadius: 2,
    pl: 1 + depth * 2.2,
    pr: 1,
    py: depth === 0 ? 0.75 : 0.45,
    gap: 1.1,
    minHeight: depth === 0 ? 48 : 36,
    border: '1px solid',
    borderColor: selected ? alpha(theme.palette.primary.main, 0.45) : 'transparent',
    bgcolor: selected ? alpha(theme.palette.primary.main, 0.12) : 'transparent',
    '&:hover': { bgcolor: alpha(theme.palette.primary.main, 0.08) },
  });

  const machineRow = (machine: FleetMachineView) => {
    const selected = selection?.kind === 'machine' && selection.machineId === machine.machineId;
    const stateId = `fleet-tree-${machine.machineId}-state`;
    const swarms = swarmsOf(machine, overview.swarms);
    const machineState = [
      machine.isThis ? machineSubtitle(machine, t, locale) : `${kindName(machine.kind, t)} · ${machineSubtitle(machine, t, locale)}`,
      machine.introducedBy ? t('fleet.tree.introducedBy', { name: machine.introducedBy.name }) : null,
    ].filter(Boolean).join(' · ');
    return (
      <Box component="li" key={machine.machineId} sx={{ listStyle: 'none' }}>
        <ListItemButton
          aria-label={machine.name}
          aria-describedby={stateId}
          aria-current={selected ? 'true' : undefined}
          onClick={() => onSelect({ kind: 'machine', machineId: machine.machineId })}
          sx={rowSx(selected, 0)}
        >
          <KindLogo kind={machine.kind} isThis={machine.isThis} size={30} dimmed={machine.state === 'sleeping' || machine.state === 'offline'} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <CutText variant="body2" sx={{ fontWeight: 700 }}>{machine.name}</CutText>
            <Typography
              id={stateId}
              variant="caption"
              component="div"
              sx={{ color: machine.state === 'failed' ? 'error.main' : 'text.secondary', overflowWrap: 'anywhere' }}
            >
              {machineState}
            </Typography>
          </Box>
          <Dot color={STATE_COLORS[machine.state]} glow={machine.state === 'online' || machine.state === 'failed'} />
        </ListItemButton>
        {swarms.length > 0 && (
          <Box component="ul" aria-label={t('fleet.tree.swarmsOn', { name: machine.name })} sx={{ m: 0, p: 0 }}>
            {swarms.map((swarm) => swarmRow(machine, swarm))}
          </Box>
        )}
      </Box>
    );
  };

  const swarmRow = (machine: FleetMachineView, swarm: FleetSwarmSummary) => {
    const key = `${machine.machineId}:${swarm.swarmId}`;
    const selected = selection?.kind === 'swarm' && selection.machineId === machine.machineId && selection.swarmId === swarm.swarmId;
    const open = isOpen(key, swarm);
    const working = swarm.members.filter((member) => member.state === 'working').length;
    const swarmState = working > 0 ? tp('fleet.map.working', working) : tp('fleet.map.agents', swarm.members.length);
    const listId = `fleet-tree-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}-agents`;
    return (
      <Box component="li" key={key} sx={{ listStyle: 'none' }}>
        <Stack direction="row" sx={{ alignItems: 'center' }}>
          <ListItemButton
            aria-label={swarm.title}
            aria-current={selected ? 'true' : undefined}
            onClick={() => onSelect({ kind: 'swarm', machineId: machine.machineId, swarmId: swarm.swarmId })}
            sx={{ ...rowSx(selected, 1), flex: 1, minWidth: 0 }}
          >
            <GroupsRounded sx={{ fontSize: 18, color: '#c4b5fd' }} />
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <CutText variant="body2" sx={{ fontWeight: 650 }}>{swarm.title}</CutText>
              <Typography variant="caption" color="textSecondary" component="div">
                {swarmState}
              </Typography>
            </Box>
          </ListItemButton>
          {swarm.members.length > 0 && (
            <Tooltip title={open ? t('fleet.tree.hideAgents') : t('fleet.tree.showAgents')}>
              <IconButton
                size="small"
                aria-expanded={open}
                aria-controls={listId}
                aria-label={open ? t('fleet.tree.hideAgentsOf', { name: swarm.title }) : t('fleet.tree.showAgentsOf', { name: swarm.title })}
                onClick={() => setToggled((current) => ({ ...current, [key]: !open }))}
                sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 160ms ease' }}
              >
                <ExpandMoreRounded fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Stack>
        {open && (
          <Box component="ul" id={listId} aria-label={t('fleet.tree.agentsOf', { name: swarm.title })} sx={{ m: 0, p: 0 }}>
            {swarm.members.map((member) => {
              const agentSelected = selection?.kind === 'agent' && selection.machineId === machine.machineId
                && selection.swarmId === swarm.swarmId && selection.name === member.name;
              return (
                <Box component="li" key={member.name} sx={{ listStyle: 'none' }}>
                  <ListItemButton
                    aria-label={member.name}
                    aria-current={agentSelected ? 'true' : undefined}
                    onClick={() => onSelect({ kind: 'agent', machineId: machine.machineId, swarmId: swarm.swarmId, name: member.name })}
                    sx={rowSx(agentSelected, 2)}
                  >
                    <Dot color={MEMBER_COLORS[member.state]} glow={member.state === 'working'} />
                    <CutText variant="body2" sx={{ flex: 1 }}>{member.name}</CutText>
                    <Typography variant="caption" color={member.state === 'failed' ? 'error' : 'textSecondary'} sx={{ flexShrink: 0 }}>
                      {t(MEMBER_STATE_KEYS[member.state])}
                    </Typography>
                  </ListItemButton>
                </Box>
              );
            })}
          </Box>
        )}
      </Box>
    );
  };

  return (
    <Box component="nav" aria-label={t('fleet.tree.label')} data-testid="fleet-tree">
      <List component="ul" disablePadding sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 0.25 }}>
        {machines.map(machineRow)}
      </List>
    </Box>
  );
}

'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Chip, FormControl, IconButton, InputLabel, MenuItem, Paper, Select, Slider, Stack, Tooltip, Typography } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import { BaseEdge, Handle, Position, ReactFlow, ReactFlowProvider, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { frameLoop } from '@/frontend/hooks/timing';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { TeamMachine } from './api';
import { ReplayEngine, REPLAY_SPEEDS, curvePath, curvePoint, edgesOf, recipientOf, type MessageEvent, type ReplaySnapshot } from './replay';

/**
 * The Graph tab (#1870): members as nodes grouped by the machine they run on, one edge per sender → recipient with
 * the number of messages, and a replay that sends a pulse along each message's edge in order.
 */

const NODE_WIDTH = 132;
const NODE_HEIGHT = 46;
const GROUP_PAD = 28;
const GROUP_HEADER = 28;
const GROUP_GAP = 60;
const BEND = 26;
const CHAT = 'root';

type MemberNodeData = { label: string; role: string; active: boolean; failed: boolean };
type MachineNodeData = { label: string };
type MessageEdgeData = { count: number; pulse: number | null; color: string; pulseColor: string };
type MemberNode = Node<MemberNodeData, 'member'>;
type MachineNode = Node<MachineNodeData, 'machine'>;
type MessageEdge = Edge<MessageEdgeData, 'message'>;

/** Every line starts and ends in the middle of a member, so the handles are known without measuring the nodes. */
const CENTER_HANDLES: NonNullable<Node['handles']> = [
  { type: 'source', position: Position.Bottom, x: NODE_WIDTH / 2, y: NODE_HEIGHT / 2, width: 1, height: 1 },
  { type: 'target', position: Position.Top, x: NODE_WIDTH / 2, y: NODE_HEIGHT / 2, width: 1, height: 1 },
];

const CENTER_HANDLE: React.CSSProperties = { left: '50%', top: '50%', opacity: 0, pointerEvents: 'none', transform: 'translate(-50%, -50%)' };

const MemberNodeView: React.FC<NodeProps<MemberNode>> = ({ data }) => {
  const theme = useTheme();
  return (
    <Box data-graph-member={data.label} sx={{
      width: NODE_WIDTH, height: NODE_HEIGHT, borderRadius: 2, border: 2, px: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center',
      borderColor: data.active ? 'primary.main' : data.failed ? 'error.main' : 'divider',
      bgcolor: data.active ? alpha(theme.palette.primary.main, 0.12) : 'background.paper',
      boxShadow: data.active ? `0 0 0 4px ${alpha(theme.palette.primary.main, 0.18)}` : 'none',
      transition: 'all 160ms ease-out',
    }}>
      <Handle type="target" position={Position.Top} style={CENTER_HANDLE} isConnectable={false} />
      <Typography variant="body2" noWrap sx={{ fontWeight: 700, lineHeight: 1.2 }}>{data.label}</Typography>
      <Typography variant="caption" noWrap color="text.secondary" sx={{ lineHeight: 1.2 }}>{data.role}</Typography>
      <Handle type="source" position={Position.Bottom} style={CENTER_HANDLE} isConnectable={false} />
    </Box>
  );
};

const MachineNodeView: React.FC<NodeProps<MachineNode>> = ({ data, width, height }) => (
  <Box sx={{ width, height, borderRadius: 3, border: 1, borderStyle: 'dashed', borderColor: 'divider', bgcolor: 'action.hover', pointerEvents: 'none' }}>
    <Typography variant="caption" sx={{ display: 'block', px: 1.25, pt: 0.75, fontWeight: 700, color: 'text.secondary' }}>{data.label}</Typography>
  </Box>
);

const MessageEdgeView: React.FC<EdgeProps<MessageEdge>> = ({ id, sourceX, sourceY, targetX, targetY, data }) => {
  const path = curvePath(sourceX, sourceY, targetX, targetY, BEND);
  const middle = curvePoint(sourceX, sourceY, targetX, targetY, BEND, 0.5);
  const pulse = data?.pulse !== null && data?.pulse !== undefined ? curvePoint(sourceX, sourceY, targetX, targetY, BEND, data.pulse) : null;
  const count = data?.count ?? 1;
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke: data?.color, strokeWidth: 1.25 + Math.log2(count + 1), opacity: pulse ? 1 : 0.7 }} />
      <text x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="central" fontSize={11} fill={data?.color} style={{ pointerEvents: 'none' }}>{count}</text>
      {pulse && <circle data-testid="graph-pulse" cx={pulse.x} cy={pulse.y} r={6} fill={data?.pulseColor} stroke="white" strokeWidth={1.5} />}
    </>
  );
};

const nodeTypes = { member: MemberNodeView, machine: MachineNodeView };
const edgeTypes = { message: MessageEdgeView };

interface Layout { nodes: Array<MemberNode | MachineNode> }

/** Each machine is a box with its members on a circle inside it; the chat sits with the members on the team's own machine. */
function layout(team: UltrateamView, machines: TeamMachine[], withChat: boolean, labels: { teamMachine: string; chat: string; role: (role: string) => string }): Layout {
  const groups = new Map<string, Array<{ id: string; label: string; role: string; failed: boolean }>>();
  const add = (machineId: string, entry: { id: string; label: string; role: string; failed: boolean }) => {
    groups.set(machineId, [...(groups.get(machineId) ?? []), entry]);
  };
  if (withChat) add('', { id: CHAT, label: labels.chat, role: '', failed: false });
  for (const member of team.members) add(member.machineId ?? '', { id: member.name, label: member.name, role: labels.role(member.role), failed: member.state === 'failed' });
  const nodes: Array<MemberNode | MachineNode> = [];
  let x = 0;
  for (const [machineId, entries] of [...groups.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))) {
    const radius = entries.length === 1 ? 0 : Math.max(90, (entries.length * (NODE_WIDTH + 24)) / (2 * Math.PI));
    const width = radius * 2 + NODE_WIDTH + GROUP_PAD * 2;
    const height = radius * 2 + NODE_HEIGHT + GROUP_PAD * 2 + GROUP_HEADER;
    const groupId = `machine:${machineId || 'this'}`;
    const label = machineId ? machines.find((machine) => machine.machineId === machineId)?.name ?? machineId : labels.teamMachine;
    nodes.push({ id: groupId, type: 'machine', position: { x, y: 0 }, data: { label }, width, height, draggable: false, selectable: false, zIndex: -1 });
    entries.forEach((entry, index) => {
      const angle = -Math.PI / 2 + (index / entries.length) * Math.PI * 2;
      nodes.push({
        id: entry.id, type: 'member', parentId: groupId, extent: 'parent', draggable: false, width: NODE_WIDTH, height: NODE_HEIGHT, handles: CENTER_HANDLES,
        position: { x: GROUP_PAD + radius + Math.cos(angle) * radius, y: GROUP_HEADER + GROUP_PAD + radius + Math.sin(angle) * radius },
        data: { label: entry.label, role: entry.role, active: false, failed: entry.failed },
      });
    });
    x += width + GROUP_GAP;
  }
  return { nodes };
}

function time(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const GraphTab: React.FC<{ team: UltrateamView; messages: MessageEvent[]; machines: TeamMachine[]; teamMachineName?: string }> = ({ team, messages, machines, teamMachineName }) => {
  const { t } = useI18n();
  const theme = useTheme();
  const [engine] = useState(() => new ReplayEngine(messages.length));
  const [replay, setReplay] = useState<ReplaySnapshot>(() => engine.snapshot());
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const speedRef = useRef(speed);
  const last = useRef<number | null>(null);
  const loop = useRef<ReturnType<typeof frameLoop> | null>(null);

  useEffect(() => { speedRef.current = speed; }, [speed]);
  // New messages extend the replay; it goes on with them instead of starting over.
  useEffect(() => { engine.grow(messages.length); }, [engine, messages.length]);
  useEffect(() => () => loop.current?.stop(), []);

  const play = () => {
    if (!messages.length) return;
    if (engine.snapshot().finished) setReplay(engine.seek(0));
    last.current = null;
    loop.current ??= frameLoop((now) => {
      const delta = last.current === null ? 0 : now - last.current;
      last.current = now;
      const next = engine.advance(delta, speedRef.current);
      setReplay(next);
      if (next.finished) { setPlaying(false); return false; }
      return true;
    });
    loop.current.start();
    setPlaying(true);
  };
  const pause = () => {
    loop.current?.stop();
    setPlaying(false);
  };
  const seek = (index: number) => {
    last.current = null;
    setReplay(engine.seek(index));
  };

  const memberNames = useMemo(() => team.members.map((member) => member.name), [team.members]);
  const withChat = messages.some((message) => message.from === CHAT || message.to === CHAT);
  const edges = useMemo(() => edgesOf(messages, memberNames), [messages, memberNames]);
  const base = useMemo(() => layout(team, machines, withChat, {
    teamMachine: teamMachineName ?? t('ultrateam.member.thisMachine'), chat: t('ultrateam.graph.chat'), role: (role) => t(`ultrateam.role.${role}` as TranslationKey),
  }), [team, machines, withChat, teamMachineName, t]);

  const current = messages.length ? messages[Math.min(replay.index, messages.length - 1)] : undefined;
  const showPulse = Boolean(current) && (playing || replay.progress > 0);
  const activeEdges = new Set(current ? edgesOf([current], memberNames).map((edge) => edge.id) : []);
  const activeKey = current ? [current.from, ...(recipientOf(current) === 'team' ? memberNames : [current.to])].join('\n') : '';
  const nodes = useMemo(() => {
    const active = new Set(activeKey.split('\n'));
    return base.nodes.map((node) => node.type === 'member' ? { ...node, data: { ...node.data, active: active.has(node.id) } } : node);
  }, [base, activeKey]);
  const flowEdges: MessageEdge[] = edges.map((edge) => ({
    id: edge.id, source: edge.from, target: edge.to, type: 'message', selectable: false,
    data: {
      count: edge.count, pulse: showPulse && activeEdges.has(edge.id) ? replay.progress : null,
      color: activeEdges.has(edge.id) ? theme.palette.primary.main : theme.palette.text.secondary,
      pulseColor: theme.palette.secondary.main,
    },
  }));

  return (
    <Box>
      <Box role="img" aria-label={t('ultrateam.graph.label')} sx={{ height: 420, border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden' }}>
        <ReactFlowProvider>
          <ReactFlow nodes={nodes} edges={flowEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: 0.15 }}
            nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnDoubleClick={false} proOptions={{ hideAttribution: true }} />
        </ReactFlowProvider>
      </Box>
      {messages.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('ultrateam.graph.none')}</Typography>
      ) : (
        <>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 1 }}>
            {playing
              ? <Tooltip title={t('ultrateam.graph.pause')}><IconButton aria-label={t('ultrateam.graph.pause')} onClick={pause}><PauseRoundedIcon /></IconButton></Tooltip>
              : <Tooltip title={t('ultrateam.graph.play')}><IconButton aria-label={t('ultrateam.graph.play')} onClick={play}><ActionIcon.Run /></IconButton></Tooltip>}
            <Tooltip title={t('ultrateam.graph.restart')}><IconButton aria-label={t('ultrateam.graph.restart')} onClick={() => seek(0)}><ActionIcon.Restart /></IconButton></Tooltip>
            <Slider size="small" aria-label={t('ultrateam.graph.seek')} min={1} max={Math.max(1, messages.length)} step={1} value={Math.min(replay.index + 1, messages.length)}
              onChange={(_event, value) => seek((Array.isArray(value) ? value[0] : value) - 1)} sx={{ flex: 1, mx: 1 }} />
            <FormControl size="small" sx={{ minWidth: 96 }}>
              <InputLabel id="ultrateam-graph-speed">{t('ultrateam.graph.speed')}</InputLabel>
              <Select labelId="ultrateam-graph-speed" label={t('ultrateam.graph.speed')} value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
                {REPLAY_SPEEDS.map((value) => <MenuItem key={value} value={value}>{`${value}×`}</MenuItem>)}
              </Select>
            </FormControl>
          </Stack>
          {current && (
            <Paper variant="outlined" role="status" aria-live="polite" sx={{ p: 1, mt: 1, borderRadius: 2 }}>
              <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Chip size="small" color="primary" label={t('ultrateam.graph.focus')} />
                <Typography variant="caption" sx={{ fontWeight: 700 }}>{t('ultrateam.graph.position', { index: Math.min(replay.index + 1, messages.length), count: messages.length })}</Typography>
                <Typography variant="caption">
                  {t('ultrateam.messages.to', {
                    from: current.from === CHAT ? t('ultrateam.graph.chat') : current.from,
                    to: recipientOf(current) === 'team' ? t('ultrateam.graph.everyone') : current.to === CHAT ? t('ultrateam.graph.chat') : current.to,
                  })}
                </Typography>
                {current.kind && <Chip size="small" variant="outlined" label={t(`ultrateam.messages.kind.${current.kind}` as TranslationKey)} sx={{ height: 18 }} />}
                <Typography variant="caption" color="text.secondary">{time(current.at)}</Typography>
              </Stack>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', mt: 0.5, maxHeight: 140, overflow: 'auto' }}>{current.text}</Typography>
            </Paper>
          )}
        </>
      )}
    </Box>
  );
};

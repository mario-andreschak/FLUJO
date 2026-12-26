'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, IconButton, MenuItem, Slider, Stack, TextField, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import PauseRounded from '@mui/icons-material/PauseRounded';
import { BaseEdge, Handle, Position, ReactFlow, ReactFlowProvider, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { frameLoop } from '@/frontend/hooks/timing';
import type { UltrateamView, UltrateamViewRole } from '@/shared/types/ultrateam';
import type { TeamMachine } from './api';
import { ReplayEngine, REPLAY_SPEEDS, curvePath, curvePoint, edgesOf, recipientOf, type MessageEvent, type ReplaySnapshot } from './replay';
import { shortTime } from './teamText';
import { ForOneself } from '@/frontend/access/LookOnly';

const NODE_WIDTH = 132;
const NODE_HEIGHT = 46;
const GROUP_PAD = 28;
const GROUP_HEADER = 28;
const GROUP_GAP = 60;
const BEND = 26;
const CHAT = 'root';

type MemberNodeData = { label: string; role: string; active: boolean; failed: boolean };
type MachineNodeData = { label: string };
type MessageEdgeData = { count: number; pulse: number | null; isActive: boolean };
type MemberNode = Node<MemberNodeData, 'member'>;
type MachineNode = Node<MachineNodeData, 'machine'>;
type MessageEdge = Edge<MessageEdgeData, 'message'>;

/** Every line starts and ends in the middle of a member, so the handles are known without measuring the nodes. */
const CENTER_HANDLES: NonNullable<Node['handles']> = [
  { type: 'source', position: Position.Bottom, x: NODE_WIDTH / 2, y: NODE_HEIGHT / 2, width: 1, height: 1 },
  { type: 'target', position: Position.Top, x: NODE_WIDTH / 2, y: NODE_HEIGHT / 2, width: 1, height: 1 },
];

const CENTER_HANDLE: React.CSSProperties = { left: '50%', top: '50%', opacity: 0, pointerEvents: 'none', transform: 'translate(-50%, -50%)' };

function MemberNodeView({ data }: NodeProps<MemberNode>) {
  return (
    <Box
      data-graph-member={data.label}
      title={data.label}
      sx={{
        width: NODE_WIDTH, height: NODE_HEIGHT, borderRadius: 1, border: 1, px: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center',
        borderColor: data.active ? 'primary.main' : data.failed ? 'error.main' : 'divider', bgcolor: data.active ? 'action.selected' : 'background.paper',
      }}
    >
      <Handle type="target" position={Position.Top} style={CENTER_HANDLE} isConnectable={false} />
      <CutText variant="body2" sx={{ fontWeight: 570 }}>{data.label}</CutText>
      <CutText variant="body2" color="textSecondary">{data.role}</CutText>
      <Handle type="source" position={Position.Bottom} style={CENTER_HANDLE} isConnectable={false} />
    </Box>
  );
}

function MachineNodeView({ data, width, height }: NodeProps<MachineNode>) {
  return (
    <Box sx={{ width, height, borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'action.hover', pointerEvents: 'none' }}>
      <Typography variant="body2" color="textSecondary" sx={{ px: 1.25, pt: 0.75 }}>{data.label}</Typography>
    </Box>
  );
}

function MessageEdgeView({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<MessageEdge>) {
  const theme = useTheme();
  const path = curvePath(sourceX, sourceY, targetX, targetY, BEND);
  const middle = curvePoint(sourceX, sourceY, targetX, targetY, BEND, 0.5);
  const pulse = data?.pulse != null ? curvePoint(sourceX, sourceY, targetX, targetY, BEND, data.pulse) : null;
  const count = data?.count ?? 1;
  const color = data?.isActive ? theme.palette.primary.main : theme.palette.text.secondary;
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke: color, strokeWidth: 1.25 + Math.log2(count + 1) }} />
      <text x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="central" fontSize={theme.typography.body2.fontSize} fill={color} style={{ pointerEvents: 'none' }}>{count}</text>
      {pulse && <circle data-testid="graph-pulse" cx={pulse.x} cy={pulse.y} r={6} fill={theme.palette.primary.main} stroke={theme.palette.background.paper} strokeWidth={1.5} />}
    </>
  );
}

const nodeTypes = { member: MemberNodeView, machine: MachineNodeView };
const edgeTypes = { message: MessageEdgeView };

interface Layout { nodes: Array<MemberNode | MachineNode> }

/** Each machine is a box with its members on a circle inside it; the chat sits with the members on the team's own machine. */
function layout(team: UltrateamView, machines: TeamMachine[], withChat: boolean, labels: { teamMachine: string; chat: string; role: (role: UltrateamViewRole) => string }): Layout {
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

/**
 * Who talked to whom: the members by the machine they run on, one line for each pair with the number of messages, and
 * a replay that sends a pulse along the line of each message, in order.
 */
export default function TalkGraph({ team, messages, machines, teamMachineName }: { team: UltrateamView; messages: MessageEvent[]; machines: TeamMachine[]; teamMachineName?: string }) {
  const { t, formatDate } = useI18n();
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
    teamMachine: teamMachineName ?? t('ultrateam.member.thisMachine'), chat: t('ultrateam.graph.chat'), role: (role) => t(`ultrateam.role.${role}`),
  }), [team, machines, withChat, teamMachineName, t]);

  const shownIndex = Math.min(replay.index + 1, messages.length);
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
    data: { count: edge.count, isActive: activeEdges.has(edge.id), pulse: showPulse && activeEdges.has(edge.id) ? replay.progress : null },
  }));
  const who = (name: string) => (name === CHAT ? t('ultrateam.graph.chat') : name === 'team' ? t('ultrateam.graph.everyone') : name);

  return (
    <Stack spacing={1}>
      <Box role="img" aria-label={t('ultrateam.graph.label')} sx={{ height: 360, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        <ReactFlowProvider>
          <ReactFlow
            nodes={nodes}
            edges={flowEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            fitView
            fitViewOptions={{ padding: 0.15 }}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
          />
        </ReactFlowProvider>
      </Box>
      {messages.length === 0 && <Typography variant="body2" color="textSecondary">{t('ultrateam.graph.none')}</Typography>}
      {current && (
        <>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <IconButton aria-label={t(playing ? 'ultrateam.graph.pause' : 'ultrateam.graph.play')} onClick={playing ? pause : play}>{playing ? <PauseRounded /> : <ActionIcon.Run />}</IconButton>
            <IconButton aria-label={t('ultrateam.graph.restart')} onClick={() => seek(0)}><ActionIcon.Restart /></IconButton>
            <ForOneself>
              <Slider
                size="small"
                aria-label={t('ultrateam.graph.seek')}
                min={1}
                max={messages.length}
                step={1}
                value={shownIndex}
                onChange={(_event, value) => seek((Array.isArray(value) ? value[0] : value) - 1)}
                sx={{ flex: 1, mx: 1 }}
              />
            </ForOneself>
            <ForOneself>
              <TextField select size="small" value={speed} onChange={(event) => setSpeed(Number(event.target.value))} slotProps={{ htmlInput: { 'aria-label': t('ultrateam.graph.speed') } }}>
                {REPLAY_SPEEDS.map((value) => <MenuItem key={value} value={value}>{`${value}×`}</MenuItem>)}
              </TextField>
            </ForOneself>
          </Stack>
          <Box role="status" aria-live="polite">
            <Typography variant="body2" color="textSecondary">
              {[
                t('ultrateam.graph.position', { index: shownIndex, count: messages.length }),
                t('ultrateam.messages.to', { from: who(current.from), to: who(recipientOf(current)) }),
                current.kind && t(`ultrateam.messages.kind.${current.kind}`),
                shortTime(current.at, formatDate),
              ].filter(Boolean).join(' · ')}
            </Typography>
            <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{current.text}</Typography>
          </Box>
        </>
      )}
    </Stack>
  );
}

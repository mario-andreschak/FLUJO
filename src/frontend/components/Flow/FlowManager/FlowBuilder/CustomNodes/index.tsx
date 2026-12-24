import React, { memo, useContext, useState } from 'react';
import { 
  Handle, 
  Position, 
  NodeProps,
  Connection,
  NodeToolbar,
} from '@xyflow/react';
import { alpha, styled, useTheme, type Theme } from '@mui/material/styles';
import {
  Paper,
  Typography,
  Box,
  IconButton,
} from '@mui/material';
import ChatIcon from '@mui/icons-material/Chat';
import SettingsIcon from '@mui/icons-material/Settings';
import OutputIcon from '@mui/icons-material/Output';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import DescriptionIcon from '@mui/icons-material/Description';
import NotificationsActiveIcon from '@mui/icons-material/NotificationsActive';
import BoltIcon from '@mui/icons-material/Bolt';
import NoteAddIcon from '@mui/icons-material/NoteAdd';
import FrontHandRoundedIcon from '@mui/icons-material/FrontHandRounded';
import BuildRoundedIcon from '@mui/icons-material/BuildRounded';
import type { NodeType } from '@/frontend/types/flow/flow';
import { flowNodeColors, flowNodeLightColors } from '@/frontend/utils/flowPaletteTokens';
import { buildNodeInformation } from './nodeInformation';
import { FlowNamesContext, ShownServerNamesContext } from './flowNamesContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { HUMAN_ROUTE_HANDLES } from '@/utils/shared/humanStep';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

// Resource, signal, and trigger nodes use shared semantic tokens because the
// MUI palette slots are already occupied by the other FlowBuilder node types.
export const RESOURCE_COLOR = flowNodeColors.light.resource;
export const SIGNAL_COLOR = flowNodeColors.light.signal;
export const TRIGGER_COLOR = flowNodeColors.light.trigger;
export const TRIGGER_COLOR_LIGHT = flowNodeLightColors.trigger;
export const STATIC_COLOR = flowNodeColors.light.static;
export const STATIC_COLOR_LIGHT = flowNodeLightColors.static;
export const HUMAN_COLOR = flowNodeColors.light.human;
export const HUMAN_COLOR_LIGHT = flowNodeLightColors.human;

// One authority for per-type node colors instead of repeated ternary chains.
const NODE_TYPE_COLORS: Record<NodeType, (theme: Theme) => string> = {
  start: () => flowNodeColors.light.start,
  process: (t) => t.palette.primary.main,
  finish: (t) => t.palette.success.main,
  mcp: (t) => t.palette.info.main,
  subflow: (t) => t.palette.warning.main,
  resource: () => RESOURCE_COLOR,
  signal: () => SIGNAL_COLOR,
  trigger: () => TRIGGER_COLOR,
  static: () => STATIC_COLOR,
  human: () => HUMAN_COLOR,
};

const nodeMainColor = (type: NodeType, theme: Theme) => (NODE_TYPE_COLORS[type] ?? NODE_TYPE_COLORS.start)(theme);

const NodeContainer = styled(Paper, {
  shouldForwardProp: (prop) => !['nodeType', 'selected'].includes(prop as string),
})<{
  nodeType: NodeType;
  selected?: boolean;
}>(({ theme, nodeType, selected }) => ({
  padding: theme.spacing(0.75, 1.1),
  // Fixed (not min) width so every node is the same size: with equal widths and
  // grid snapping, node centers line up vertically, so top/bottom handles align
  // and edges run straight instead of jogging "around the corner".
  width: '210px',
  position: 'relative',
  overflow: 'visible',
  borderRadius: '10px',
  backgroundColor: theme.palette.background.paper,
  backgroundImage: `linear-gradient(145deg, ${alpha(nodeMainColor(nodeType, theme), 0.06)}, transparent 42%)`,
  border: `1px solid ${theme.palette.divider}`,
  borderLeft: `3px solid ${nodeMainColor(nodeType, theme)}`,
  boxShadow: selected
    ? `0 0 0 2px ${alpha(theme.palette.primary.main, 0.4)}, 0 6px 18px ${alpha(nodeMainColor(nodeType, theme), 0.18)}`
    : `0 1px 3px ${alpha(theme.palette.common.black, theme.palette.mode === 'dark' ? 0.3 : 0.08)}`,
  transition: 'transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease',
  '&:hover': {
    borderColor: alpha(nodeMainColor(nodeType, theme), 0.58),
    boxShadow: `0 0 0 1px ${alpha(nodeMainColor(nodeType, theme), 0.35)}, 0 6px 16px ${alpha(nodeMainColor(nodeType, theme), 0.14)}`,
    transform: 'translateY(-1px)',
  },
  // Keep the visible connector compact while giving fingers and slightly
  // imprecise mouse drops a much larger interactive target.
  '& .react-flow__handle::after': {
    content: '""',
    position: 'absolute',
    inset: -8,
    borderRadius: '50%',
  },
  '@media (pointer: coarse)': {
    '& .react-flow__handle::after': {
      inset: -14,
    },
  },
}));

const NodeHeader = styled(Box, {
  shouldForwardProp: (prop) => prop !== 'nodeType',
})<{ nodeType: NodeType }>(({ theme, nodeType }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  minWidth: 0,
  '& .MuiSvgIcon-root': { fontSize: 17, color: nodeMainColor(nodeType, theme) },
}));

const NodeContent = styled(Box)({
  display: 'flex',
  alignItems: 'center',
  gap: '7px',
  minWidth: 0,
});

const NodeDetails = styled(Box)(({ theme }) => ({
  marginTop: theme.spacing(0.25),
  paddingLeft: 24,
  fontSize: '0.7rem',
  lineHeight: 1.35,
}));

interface CustomNodeProps extends NodeProps {
  nodeType: NodeType;
}

export const FLOW_QUICK_CONNECT_EVENT = 'flowQuickConnect';
export type QuickConnectSide = 'top' | 'right' | 'bottom' | 'left';
export interface FlowQuickConnectEventDetail {
  nodeId: string;
  handleId: string;
  side: QuickConnectSide;
  clientX: number;
  clientY: number;
}

interface QuickConnectHandle {
  handleId: string;
  side: QuickConnectSide;
  /** Separates multiple semantic handles that share the same node side. */
  align?: 'start' | 'center' | 'end';
  /** Pins a control beside a semantic handle instead of a node corner. */
  anchor?: string;
}

// Only handles that can create a valid new neighbor get a quick-connect control.
// Target-only flow handles stay drag targets, and MCP nodes themselves never
// offer add-and-connect controls.
const QUICK_CONNECT_HANDLES: Record<NodeType, QuickConnectHandle[]> = {
  start: [{ handleId: 'start-bottom', side: 'bottom' }],
  process: [
    { handleId: 'process-bottom', side: 'bottom' },
    { handleId: 'process-left-mcp', side: 'left', anchor: '30%' },
    { handleId: 'process-right-mcp', side: 'right', anchor: '30%' },
    { handleId: 'process-left-resource', side: 'left', anchor: '70%' },
    { handleId: 'process-right-resource', side: 'right', anchor: '70%' },
  ],
  finish: [],
  mcp: [],
  subflow: [{ handleId: 'subflow-bottom', side: 'bottom' }],
  resource: [{ handleId: 'resource-out', side: 'right' }],
  signal: [{ handleId: 'signal-bottom', side: 'bottom' }],
  trigger: [{ handleId: 'trigger-bottom', side: 'bottom' }],
  static: [
    { handleId: 'static-bottom', side: 'bottom' },
    { handleId: 'static-left-mcp', side: 'left', anchor: '50%' },
    { handleId: 'static-right-mcp', side: 'right', anchor: '50%' },
  ],
  human: [{ handleId: 'human-bottom', side: 'bottom' }],
};

const quickConnectRotation: Record<QuickConnectSide, number> = {
  top: -90,
  right: 0,
  bottom: 90,
  left: 180,
};

const getNodeIcon = (type: NodeType) => {
  switch (type) {
    case 'start':
      return <ChatIcon sx={{ color: '#7E889E' }} />;
    case 'process':
      return <SettingsIcon color="primary" />;
    case 'finish':
      return <OutputIcon color="success" />;
    case 'mcp':
      return <SettingsIcon color="info" />;
    case 'subflow':
      return <AccountTreeIcon sx={{ color: 'warning.main' }} />;
    case 'resource':
      // Same icon vocabulary as the resource browser (ServerResources.tsx).
      return <DescriptionIcon sx={{ color: RESOURCE_COLOR }} />;
    case 'signal':
      return <NotificationsActiveIcon sx={{ color: SIGNAL_COLOR }} />;
    case 'trigger':
      return <BoltIcon sx={{ color: TRIGGER_COLOR }} />;
    case 'static':
      // Static node (issue #358): pre-authored conversation content.
      return <NoteAddIcon sx={{ color: STATIC_COLOR }} />;
    case 'human':
      return <FrontHandRoundedIcon sx={{ color: HUMAN_COLOR }} />;
    default:
      return <ChatIcon sx={{ color: '#7E889E' }} />;
  }
};

export const getNodeColor = (type: NodeType, theme: Theme) => nodeMainColor(type, theme);

// Custom handle styles for different connection types
const getMCPHandleStyle = (theme: Theme) => ({
  backgroundColor: theme.palette.info.main,
  borderColor: theme.palette.mode === 'dark' ? theme.palette.background.paper : 'white',
  width: 10,
  height: 10,
  borderRadius: 5,
  borderWidth: 1.5
});

const getProcessHandleStyle = (theme: Theme) => ({
  backgroundColor: theme.palette.primary.main,
  borderColor: theme.palette.mode === 'dark' ? theme.palette.background.paper : 'white',
  width: 10,
  height: 10,
  borderRadius: 5,
  borderWidth: 1.5
});

const getMCPConnectionHandleStyle = (theme: Theme) => ({
  backgroundColor: theme.palette.info.main,
  borderColor: theme.palette.mode === 'dark' ? theme.palette.background.paper : 'white',
  width: 10,
  height: 10,
  borderRadius: 5,
  borderWidth: 1.5
});

const getResourceHandleStyle = (theme: Theme) => ({
  backgroundColor: RESOURCE_COLOR,
  borderColor: theme.palette.mode === 'dark' ? theme.palette.background.paper : 'white',
  width: 10,
  height: 10,
  borderRadius: 5,
  borderWidth: 1.5
});

const CustomNode = ({ id, data, nodeType, selected }: CustomNodeProps & { selected?: boolean }) => {
  const theme = useTheme();
  const { t, tp, formatList } = useI18n();
  const flowNames = useContext(FlowNamesContext);
  const shownServerNames = useContext(ShownServerNamesContext);
  const [hoverReady, setHoverReady] = useState(false);
  const [hovering, setHovering] = useState(false);
  const information = buildNodeInformation(data, nodeType, { t, tp, formatList }, flowNames, shownServerNames);

  // Selection opens the inspector and pins the add-and-connect controls. This
  // keeps the common "select, then continue building" gesture to one click.
  const [wasSelected, setWasSelected] = useState(selected);
  if (selected !== wasSelected) {
    setWasSelected(selected);
    if (selected) {
      setHoverReady(false);
      setHovering(false);
    }
  }

  // Hovering an unselected step reveals the controls after a short pause and
  // hides them shortly after the pointer leaves, so passing over does not flash them.
  useTimeout(() => setHoverReady(true), hovering && !hoverReady ? 450 : null);
  useTimeout(() => setHoverReady(false), !hovering && hoverReady ? 180 : null);

  const quickConnectVisible = !!selected || hoverReady;

  const startHoverReveal = () => {
    if (!selected) setHovering(true);
  };

  const stopHoverReveal = () => setHovering(false);

  const requestQuickConnect = (
    event: React.MouseEvent<HTMLButtonElement>,
    quickConnect: QuickConnectHandle,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    document.dispatchEvent(new CustomEvent<FlowQuickConnectEventDetail>(FLOW_QUICK_CONNECT_EVENT, {
      detail: {
        nodeId: id,
        handleId: quickConnect.handleId,
        side: quickConnect.side,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      },
    }));
  };

  const stopNodeInteraction = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  
  // Render different handle configurations based on node type
  const renderHandles = () => {
    if (nodeType === 'mcp') {
      // MCP nodes have connectors on all 4 sides
      return (
        <>
          <Handle 
            id="mcp-top"
            type="target" 
            position={Position.Top} 
            style={getMCPHandleStyle(theme)} 
          />
          <Handle 
            id="mcp-right"
            type="target" 
            position={Position.Right} 
            style={getMCPHandleStyle(theme)} 
          />
          <Handle 
            id="mcp-bottom"
            type="source" 
            position={Position.Bottom} 
            style={getMCPHandleStyle(theme)} 
          />
          <Handle 
            id="mcp-left"
            type="target" 
            position={Position.Left} 
            style={getMCPHandleStyle(theme)} 
          />
        </>
      );
    } else if (nodeType === 'process') {
      // Process nodes have three types of connectors:
      // - Top/bottom: Connect to Entry, Finish, and other Process nodes
      // - Left/right at 30%: Connect ONLY to MCP nodes
      // - Left/right at 70%: Connect ONLY to Resource nodes (Tier 3)
      // (Edges reference handle IDS, so nudging the mcp handles to 30% is
      // purely cosmetic and never breaks existing flows.)
      return (
        <>
          {/* Standard process flow connectors (top/bottom) */}
          <Handle
            id="process-top"
            type="target"
            position={Position.Top}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="process-bottom"
            type="source"
            position={Position.Bottom}
            style={getProcessHandleStyle(theme)}
          />

          {/* MCP connection connectors (left/right, upper) */}
          <Handle
            id="process-left-mcp"
            type="source"
            position={Position.Left}
            style={{ ...getMCPConnectionHandleStyle(theme), top: '30%' }}
          />
          <Handle
            id="process-right-mcp"
            type="source"
            position={Position.Right}
            style={{ ...getMCPConnectionHandleStyle(theme), top: '30%' }}
          />

          {/* Resource connection connectors (left/right, lower). Both are
              `source` so a producer edge (Process → Resource) can be drawn from
              EITHER side — issue #210. Direction (produce vs consume) follows
              which end the drag starts from, and the canvas runs in
              ConnectionMode.Loose so a source handle may still be the drop
              target of a consume drag (resource-out → here). Handle IDs are
              unchanged, so existing saved flows keep rendering as-is. */}
          <Handle
            id="process-left-resource"
            type="source"
            position={Position.Left}
            style={{ ...getResourceHandleStyle(theme), top: '70%' }}
          />
          <Handle
            id="process-right-resource"
            type="source"
            position={Position.Right}
            style={{ ...getResourceHandleStyle(theme), top: '70%' }}
          />
        </>
      );
    } else if (nodeType === 'resource') {
      // Resource nodes (Tier 3): data flows out of the right handle into a
      // consuming step, and into the left handle from a producing step.
      return (
        <>
          <Handle
            id="resource-in"
            type="target"
            position={Position.Left}
            style={getResourceHandleStyle(theme)}
          />
          <Handle
            id="resource-out"
            type="source"
            position={Position.Right}
            style={getResourceHandleStyle(theme)}
          />
        </>
      );
    } else if (nodeType === 'start') {
      // Start nodes have a bottom connector (to the rest of the flow) and
      // a top target handle so a Trigger node can connect into it (issue #241).
      return (
        <>
          <Handle
            id="start-top"
            type="target"
            position={Position.Top}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="start-bottom"
            type="source"
            position={Position.Bottom}
            style={getProcessHandleStyle(theme)}
          />
        </>
      );
    } else if (nodeType === 'finish') {
      // Finish nodes only have a top connector
      return (
        <Handle
          id="finish-top"
          type="target"
          position={Position.Top}
          style={getProcessHandleStyle(theme)}
        />
      );
    } else if (nodeType === 'subflow') {
      // Subflow nodes sit inline in the vertical flow: in from above, out below.
      return (
        <>
          <Handle
            id="subflow-top"
            type="target"
            position={Position.Top}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="subflow-bottom"
            type="source"
            position={Position.Bottom}
            style={getProcessHandleStyle(theme)}
          />
        </>
      );
    } else if (nodeType === 'signal') {
      // Signal nodes (issue #117) sit inline like a subflow: in from above,
      // out below. They emit an event when traversed and pass through.
      return (
        <>
          <Handle
            id="signal-top"
            type="target"
            position={Position.Top}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="signal-bottom"
            type="source"
            position={Position.Bottom}
            style={getProcessHandleStyle(theme)}
          />
        </>
      );
    } else if (nodeType === 'static') {
      // Static nodes (issue #358) sit inline like a signal node: in from above,
      // out below. They inject pre-authored messages and pass through.
      return (
        <>
          <Handle
            id="static-top"
            type="target"
            position={Position.Top}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="static-bottom"
            type="source"
            position={Position.Bottom}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="static-left-mcp"
            type="source"
            position={Position.Left}
            style={{ ...getMCPConnectionHandleStyle(theme), top: '50%' }}
          />
          <Handle
            id="static-right-mcp"
            type="source"
            position={Position.Right}
            style={{ ...getMCPConnectionHandleStyle(theme), top: '50%' }}
          />
        </>
      );
    } else if (nodeType === 'human') {
      return (
        <>
          <Handle
            id="human-top"
            type="target"
            position={Position.Top}
            style={getProcessHandleStyle(theme)}
          />
          <Handle
            id="human-bottom"
            type="source"
            position={Position.Bottom}
            style={getProcessHandleStyle(theme)}
            title={t('flows.human.handleYes')}
            aria-label={t('flows.human.handleYes')}
          />
          {/* A connection from these goes where a no, or a time-out, should lead (#1095). */}
          <Handle
            id={HUMAN_ROUTE_HANDLES.rejected}
            type="source"
            position={Position.Left}
            style={{ ...getProcessHandleStyle(theme), backgroundColor: theme.palette.error.main }}
            title={t('flows.human.handleNo')}
            aria-label={t('flows.human.handleNo')}
          />
          <Handle
            id={HUMAN_ROUTE_HANDLES.timed_out}
            type="source"
            position={Position.Right}
            style={{ ...getProcessHandleStyle(theme), backgroundColor: theme.palette.warning.main }}
            title={t('flows.human.handleTimeout')}
            aria-label={t('flows.human.handleTimeout')}
          />
        </>
      );
    } else if (nodeType === 'trigger') {
      // Trigger nodes (issue #241) sit ABOVE the Start node. They have only a
      // bottom source handle — the edge flows Trigger → Start.
      return (
        <Handle
          id="trigger-bottom"
          type="source"
          position={Position.Bottom}
          style={{ ...getProcessHandleStyle(theme), backgroundColor: TRIGGER_COLOR }}
        />
      );
    }

    return null;
  };
  
  return (
    <>
      <NodeContainer
        data-tour={`flow-${nodeType}-node`}
        elevation={2}
        nodeType={nodeType}
        selected={selected}
        onMouseEnter={startHoverReveal}
        onMouseLeave={stopHoverReveal}
      >
        {renderHandles()}
        {QUICK_CONNECT_HANDLES[nodeType].map((quickConnect) => {
          const label = t('flows.canvas.quickConnect', {
            node: information.label,
            side: t(`flows.canvas.side.${quickConnect.side}`),
          });
          const isToolHandle = quickConnect.handleId.includes('-mcp');
          const isResourceHandle = quickConnect.handleId.includes('-resource');
          const controlColor = isToolHandle
            ? theme.palette.info.main
            : isResourceHandle
              ? RESOURCE_COLOR
              : theme.palette.primary.main;
          const control = (
            <IconButton
              className="nodrag nopan"
              size="small"
              aria-label={label}
              title={label}
              onPointerDown={stopNodeInteraction}
              onClick={(event) => requestQuickConnect(event, quickConnect)}
              sx={{
                width: 24,
                height: 24,
                p: 0,
                color: theme.palette.getContrastText(controlColor),
                bgcolor: controlColor,
                border: '2px solid',
                borderColor: 'background.paper',
                boxShadow: 2,
                '& .MuiSvgIcon-root': { fontSize: '14px !important' },
                transition: 'transform 140ms ease, filter 140ms ease',
                '&:hover, &:focus-visible': {
                  bgcolor: controlColor,
                  filter: 'brightness(0.9)',
                  transform: 'scale(1.08)',
                },
              }}
            >
              {isToolHandle ? (
                <BuildRoundedIcon sx={{ fontSize: 17 }} />
              ) : isResourceHandle ? (
                <DescriptionIcon sx={{ fontSize: 18 }} />
              ) : (
                <ActionIcon.Run
                  sx={{ fontSize: 19, transform: `rotate(${quickConnectRotation[quickConnect.side]}deg)` }}
                />
              )}
            </IconButton>
          );

          if ((nodeType === 'process' || nodeType === 'static') && quickConnect.anchor) {
            if (!quickConnectVisible) return null;
            return (
              <Box
                key={quickConnect.handleId}
                onMouseEnter={startHoverReveal}
                onMouseLeave={stopHoverReveal}
                sx={{
                  position: 'absolute',
                  top: quickConnect.anchor,
                  ...(quickConnect.side === 'left' ? { left: -38 } : { right: -38 }),
                  transform: 'translateY(-50%)',
                  zIndex: 5,
                }}
              >
                {control}
              </Box>
            );
          }

          return (
            <NodeToolbar
              key={quickConnect.handleId}
              nodeId={id}
              isVisible={quickConnectVisible}
              position={Position[quickConnect.side.charAt(0).toUpperCase() + quickConnect.side.slice(1) as keyof typeof Position]}
              align={quickConnect.align ?? 'center'}
              offset={8}
              onMouseEnter={startHoverReveal}
              onMouseLeave={stopHoverReveal}
            >
              {control}
            </NodeToolbar>
          );
        })}
        
        <NodeHeader nodeType={nodeType}>
          <NodeContent>
            {getNodeIcon(nodeType)}
            <Typography
              variant="subtitle2"
              noWrap
              title={information.label}
              sx={{ fontWeight: 650, fontSize: '0.8rem', lineHeight: 1.35 }}
            >
              {information.label}
            </Typography>
          </NodeContent>
        </NodeHeader>

        {information.summary.length > 0 && (
          <NodeDetails aria-label={t('flows.nodeInfo.summary')}>
            {information.summary.map((entry) => (
              <Box
                key={entry.key}
                title={`${entry.label}: ${entry.value}`}
                sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                <Typography
                  component="span"
                  sx={{ fontSize: 'inherit', fontWeight: 600, mr: 0.5 }}
                >
                  {entry.label}:
                </Typography>
                <Typography
                  component="span"
                  color="text.secondary"
                  sx={{ fontSize: 'inherit' }}
                >
                  {entry.value}
                </Typography>
              </Box>
            ))}
          </NodeDetails>
        )}

        {/* Technical details deliberately do NOT render on the canvas anymore
            (issue #412): they are the Inspector's last actionable option and
            open in a read-only modal, keeping nodes compact. */}
      </NodeContainer>
    </>
  );
};

export const StartNode = memo(function StartNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="start" selected={props.selected} />;
});

export const ProcessNode = memo(function ProcessNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="process" selected={props.selected} />;
});

export const FinishNode = memo(function FinishNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="finish" selected={props.selected} />;
});

export const MCPNode = memo(function MCPNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="mcp" selected={props.selected} />;
});

export const SubflowNode = memo(function SubflowNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="subflow" selected={props.selected} />;
});

export const ResourceNode = memo(function ResourceNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="resource" selected={props.selected} />;
});

export const SignalNode = memo(function SignalNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="signal" selected={props.selected} />;
});

export const TriggerNode = memo(function TriggerNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="trigger" selected={props.selected} />;
});

export const StaticNode = memo(function StaticNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="static" selected={props.selected} />;
});

export const HumanNode = memo(function HumanNode(props: NodeProps) {
  return <CustomNode {...props} nodeType="human" selected={props.selected} />;
});

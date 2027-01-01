'use client';

import { memo, useContext, useState, type CSSProperties, type MouseEvent, type SyntheticEvent } from 'react';
import { Box, IconButton, Paper, Stack } from '@mui/material';
import { alpha } from '@mui/material/styles';
import AddRounded from '@mui/icons-material/AddRounded';
import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded';
import { Handle, NodeToolbar, Position, type NodeProps } from '@xyflow/react';
import { StepIcon, isStepKind, useStepColors } from '@/frontend/components/Agents/steps/stepLook';
import { stepMarks, type StepMark } from '@/frontend/components/Agents/steps/stepMarks';
import { aboutStep, stepName, type StepData } from '@/frontend/components/Agents/steps/stepWords';
import StepState from '@/frontend/components/Agents/steps/StepState';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { MapEditingContext, type Side } from '../Canvas/mapEditing';
import { useWayColors } from '../CustomEdges/wayColors';
import { NamesContext } from './names';
import { STEP_HANDLES, type StepHandle } from './stepHandles';

const POSITION: Record<Side, Position> = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };
const ADDS = { step: 'agentEdit.addStepAfter', app: 'agentEdit.map.addApp', file: 'agentEdit.map.addFile' } as const;

const stopForMap = (event: SyntheticEvent) => event.stopPropagation();
/** Where a line begins or ends: a dot to draw from on the map, the bare edge of the step in a picture. */
const DOT = { width: 12, height: 12, bgcolor: 'background.paper', border: '1.5px solid', borderColor: 'var(--dot)', '&:hover, &.connectingfrom, &.connectingto': { borderColor: 'primary.main' } };
const EDGE = { width: '1px', height: '1px', minWidth: 0, minHeight: 0, visibility: 'hidden' };

const SIGN = { width: 14, height: 14, flexShrink: 0 };

function Mark({ mark: { icon: Icon, text, then, says } }: { mark: StepMark }) {
  return (
    <Stack direction="row" role="img" aria-label={says} title={says} spacing={0.5} sx={{ alignItems: 'center', minWidth: 0, maxWidth: '100%', color: 'text.secondary' }}>
      <Icon sx={SIGN} />
      {text && <CutText variant="body2">{text}</CutText>}
      {then && <ArrowForwardRounded sx={SIGN} />}
      {then && <CutText variant="body2">{then}</CutText>}
    </Stack>
  );
}

/** A step as the map and every picture of an agent draw it: its kind, its name, one line that says what it does, and what was chosen for it. */
const StepOnMap = memo(function StepOnMap({ id, type, data, selected }: NodeProps) {
  const { t, formatList, formatNumber } = useI18n();
  const colors = useStepColors();
  const wayColors = useWayColors();
  const map = useContext(MapEditingContext);
  const { agents, apps } = useContext(NamesContext);
  const [isNear, setNear] = useState(false);
  const [offers, setOffers] = useState(false);
  useTimeout(() => setOffers(true), isNear && !offers ? 450 : null);
  useTimeout(() => setOffers(false), !isNear && offers ? 180 : null);

  const kind = isStepKind(type) ? type : 'process';
  const color = colors[kind];
  const step = { ...data, type: kind } as StepData;
  const text = map?.textOf(id) ?? { name: stepName({ data: step }, t, apps), about: aboutStep(step, agents, { t, formatList }), problem: undefined };
  const { name, about, problem } = kind === 'start' ? { ...text, name: t('agentBuild.map.start'), about: text.about && `${text.name}: ${text.about}` } : text;
  const marks = stepMarks(step, { t, formatNumber });
  const near = { onMouseEnter: () => setNear(true), onMouseLeave: () => setNear(false) };
  const addable = map && (selected || offers) && map.canAddFrom(id) ? STEP_HANDLES[kind].filter(({ adds }) => adds) : [];

  const button = ({ id: handleId, side, adds = 'step' }: StepHandle) => {
    const label = t(ADDS[adds], { name });
    return (
      <IconButton
        className="nodrag nopan"
        size="small"
        aria-label={label}
        title={label}
        onPointerDown={stopForMap}
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation();
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          map?.addFrom({ nodeId: id, handleId }, side, { x: left, y: bottom });
        }}
        sx={{ width: 24, height: 24, p: 0, bgcolor: 'background.paper', border: 1, borderColor: 'divider', '&:hover, &:focus-visible': { bgcolor: 'background.paper', borderColor: 'primary.main', color: 'primary.main' } }}
      ><AddRounded fontSize="small" /></IconButton>
    );
  };

  return (
    <Paper
      variant="outlined"
      data-tour={`flow-${kind}-node`}
      {...near}
      sx={{
        width: 210,
        minHeight: 64,
        display: 'grid',
        position: 'relative',
        borderColor: selected ? color : alpha(color, 0.45),
        ...(selected ? { outline: 1, outlineColor: color } : {}),
        ...(map?.atWork?.step === id ? { outline: 2, outlineColor: 'primary.main' } : {}),
        '& .react-flow__handle': map ? DOT : EDGE,
        '& .react-flow__handle::after': { content: '""', position: 'absolute', inset: -8, borderRadius: '50%' },
        '@media (pointer: coarse)': { '& .react-flow__handle::after': { inset: -17 } },
      }}
    >
      {STEP_HANDLES[kind].map(({ id: handleId, side, type: end, at, title }) => (
        <Handle key={handleId} id={handleId} type={end} position={POSITION[side]} style={{ ...(at ? { top: at } : {}), '--dot': wayColors.fromDot(handleId) ?? color } as CSSProperties} title={map ? t(title) : undefined} />
      ))}
      <Box sx={{ minWidth: 0, px: 1.5, py: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 0.75, borderRadius: 'inherit', bgcolor: alpha(color, selected ? 0.12 : 0.04) }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
          <StepIcon type={kind} size={28} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <CutText sx={{ fontWeight: 570 }}>{name}</CutText>
            {about && <CutText variant="body2" color="textSecondary">{about}</CutText>}
          </Box>
        </Stack>
        {marks.length > 0 && (
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 1, rowGap: 0.25, minWidth: 0 }}>
            {marks.map(mark => <Mark key={mark.key} mark={mark} />)}
          </Stack>
        )}
        <StepState id={id} atWork={map?.atWork} problem={problem} />
      </Box>
      {addable.map(handle => handle.at ? (
        <Box key={handle.id} {...near} sx={{ position: 'absolute', top: handle.at, [handle.side]: -38, transform: 'translateY(-50%)', zIndex: 5 }}>{button(handle)}</Box>
      ) : (
        <NodeToolbar key={handle.id} nodeId={id} isVisible position={POSITION[handle.side]} offset={10} {...near}>{button(handle)}</NodeToolbar>
      ))}
    </Paper>
  );
});

export default StepOnMap;

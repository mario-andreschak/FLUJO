'use client';

import { createContext, memo, useContext, type ReactNode } from 'react';
import { Box, ButtonBase, Stack, Typography } from '@mui/material';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { stepName } from '@/frontend/components/Agents/steps/stepWords';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AutomationMapExecution } from '@/shared/types/waves/automationMap';
import type { MapAgentData, MapAgentFrameData, MapPackageData, MapRelationAnchorData, MapTriggerData } from './mapGraph';

const FAINT = 0.25;
const STARTS_SHOWN = 2;
const STEPS_SHOWN = 3;

export interface MapActionsValue {
  followedId?: string;
  whenOf: (id: string) => string | undefined;
  /** Shows only what this automation starts, or everything again. */
  follow: (id: string) => void;
}

export const MapActions = createContext<MapActionsValue>({ whenOf: () => undefined, follow: () => undefined });

const HIDDEN = { opacity: 0 } as const;
const SIDES = [['left', Position.Left], ['right', Position.Right], ['top', Position.Top], ['bottom', Position.Bottom]] as const;

function Group({ title, about, dimmed, width, height, isInner }: { title: string; about?: string; dimmed: boolean; width: number; height: number; isInner?: boolean }) {
  return (
    <Box sx={{ width, height, px: 2, py: 1.5, border: 1, borderColor: 'divider', borderRadius: 1.25, bgcolor: isInner ? 'background.default' : 'action.hover', opacity: dimmed ? FAINT : 1, pointerEvents: 'none' }}>
      <CutText sx={{ fontWeight: 600, color: 'text.primary' }}>{title}</CutText>
      {about && <CutText variant="body2" color="textSecondary">{about}</CutText>}
    </Box>
  );
}

function Start({ execution }: { execution: AutomationMapExecution }) {
  const { t } = useI18n();
  const { followedId, whenOf, follow } = useContext(MapActions);
  const isFollowed = execution.executionId === followedId;
  return (
    <ButtonBase
      className="nodrag nopan"
      aria-pressed={isFollowed}
      aria-label={execution.name}
      onClick={event => { event.stopPropagation(); follow(execution.executionId); }}
      sx={{ display: 'block', width: '100%', minWidth: 0, px: 1, py: 0.25, textAlign: 'left', borderRadius: 0.75, bgcolor: isFollowed ? 'action.selected' : 'action.hover' }}
    >
      <CutText variant="body2" sx={{ color: execution.enabled ? 'text.primary' : 'text.secondary' }}>
        {execution.enabled ? whenOf(execution.executionId) ?? execution.name : t('automations.state.off')}
      </CutText>
    </ButtonBase>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Stack direction="row" spacing={1} sx={{ minWidth: 0, alignItems: 'baseline' }}>
      <Typography component="span" variant="body2" color="textSecondary" sx={{ flexShrink: 0, minWidth: 52 }}>{label}</Typography>
      <Box sx={{ minWidth: 0, flex: 1, display: 'grid', gap: 0.5 }}>{children}</Box>
    </Stack>
  );
}

export const MapPackageNode = memo(function MapPackageNode({ data }: NodeProps<Node<MapPackageData>>) {
  return <Group title={data.label} about={data.subtitle} dimmed={data.dimmed} width={data.width} height={data.height} />;
});

export const MapAgentFrameNode = memo(function MapAgentFrameNode({ data }: NodeProps<Node<MapAgentFrameData>>) {
  return <Group isInner title={data.label} dimmed={data.dimmed} width={data.width} height={data.height} />;
});

export const MapAgentNode = memo(function MapAgentNode({ data }: NodeProps<Node<MapAgentData>>) {
  const { t, tp } = useI18n();
  const { name, description, executions, steps, appNames, signalTopics, subflowCount, dimmed, highlighted } = data;
  const more = executions.length - STARTS_SHOWN;
  const way = [...steps.slice(0, STEPS_SHOWN).map(step => stepName(step, t, appNames)), ...(steps.length > STEPS_SHOWN ? ['…'] : [])].join(' → ');
  const linesLeft = Math.max(0, STARTS_SHOWN - Math.max(1, executions.length)) + (more > 0 ? 0 : 1) + (description ? 0 : 1);
  const then = [...signalTopics.map(topic => t('automations.map.signal', { topic })), ...(subflowCount ? [tp('automations.map.helperCount', subflowCount)] : [])];
  return (
    <>
      {SIDES.map(([side, position]) => (
        <span key={side}>
          <Handle id={`relation-in-${side}`} type="target" position={position} isConnectable={false} style={HIDDEN} />
          <Handle id={`relation-out-${side}`} type="source" position={position} isConnectable={false} style={HIDDEN} />
        </span>
      ))}
      <Stack
        spacing={1}
        sx={{ height: '100%', p: 1.5, overflow: 'hidden', color: 'text.primary', bgcolor: 'background.paper', border: 1, borderColor: highlighted ? 'primary.main' : 'divider', borderRadius: 1.25, opacity: dimmed ? FAINT : 1 }}
      >
        <div>
          <CutText sx={{ fontWeight: 600 }}>{name}</CutText>
          {description && <CutText variant="body2" color="textSecondary">{description}</CutText>}
        </div>
        <Line label={t('automations.map.when')}>
          {executions.length === 0 && <CutText variant="body2">{t('automations.map.byHand')}</CutText>}
          {executions.slice(0, STARTS_SHOWN).map(execution => <Start key={execution.executionId} execution={execution} />)}
          {more > 0 && <Typography variant="body2" color="textSecondary">{tp('automations.map.moreStarts', more)}</Typography>}
        </Line>
        {way && <Line label={t('automations.map.steps')}><CutText variant="body2" lines={1 + linesLeft}>{way}</CutText></Line>}
        {then.length > 0 && <Line label={t('automations.map.then')}><CutText variant="body2">{then.join(' · ')}</CutText></Line>}
      </Stack>
    </>
  );
});

export const MapTriggerNode = memo(function MapTriggerNode({ data: { execution, dimmed } }: NodeProps<Node<MapTriggerData>>) {
  return (
    <>
      <Handle id="relation-in" type="target" position={Position.Left} isConnectable={false} style={HIDDEN} />
      <Box sx={{ height: '100%', p: 1, overflow: 'hidden', color: 'text.primary', bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 1.25, opacity: dimmed ? FAINT : 1 }}>
        <CutText variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>{execution.name}</CutText>
        <Start execution={execution} />
      </Box>
      <Handle id="trigger-out" type="source" position={Position.Bottom} isConnectable={false} style={HIDDEN} />
    </>
  );
});

export const MapRelationAnchorNode = memo(function MapRelationAnchorNode({ data }: NodeProps<Node<MapRelationAnchorData>>) {
  const style = { width: 2, height: 2, minWidth: 0, minHeight: 0, border: 0, opacity: 0 };
  return (
    <>
      <Handle id="in" type="target" position={data.targetPosition} isConnectable={false} style={style} />
      <Handle id="out" type="source" position={data.sourcePosition} isConnectable={false} style={style} />
    </>
  );
});

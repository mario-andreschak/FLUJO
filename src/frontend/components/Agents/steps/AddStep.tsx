'use client';

import { useState } from 'react';
import { Box, IconButton, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode, NodeType } from '@/shared/types/flow';
import { STEP_KINDS } from '@/shared/types/flow/stepKinds';
import { useAgentEditor } from './editor';
import { StepIcon } from './stepLook';
import { addStep, type Place } from './stepEdits';
import { useGoals, useNewStep } from './useGoals';
import { addWay, canBranch, setAfterAnswer, type Goal } from './wayEdits';

const WIDTH = { maxWidth: 'min(360px, calc(100vw - 32px))' };

interface Entry { key: string; label: string; about?: string; kind?: NodeType; onSelect: () => void }

/** A menu whose entries can lead to more entries in the same place. */
function StepMenu({ anchor, title, entries, onClose }: { anchor: HTMLElement | null; title: string; entries: readonly Entry[]; onClose: () => void }) {
  return (
    <Menu key={title} anchorEl={anchor} open={anchor !== null} onClose={onClose} slotProps={{ list: { 'aria-label': title }, paper: { sx: WIDTH } }}>
      {entries.map(({ key, label, about, kind, onSelect }) => (
        <MenuItem key={key} onClick={onSelect} sx={{ gap: 1.25, whiteSpace: 'normal' }}>
          {kind && <StepIcon type={kind} />}
          <Box sx={{ minWidth: 0 }}>
            <Typography component="div">{label}</Typography>
            {about && <Typography component="div" variant="body2" color="textSecondary">{about}</Typography>}
          </Box>
        </MenuItem>
      ))}
    </Menu>
  );
}

/** Adds a step at the end, or between two steps when it says where. After a step it also offers another way out of it. */
export default function AddStep({ place, between }: { place?: Place; between?: string }) {
  const { t } = useI18n();
  const { agent, change, open } = useAgentEditor();
  const isLookOnly = useIsLookOnly();
  const newStep = useNewStep();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [isWay, setIsWay] = useState(false);
  if (isLookOnly) return null;
  const from = place?.way ? undefined : agent.nodes.find(({ id }) => id === place?.after);
  const add = (type: NodeType) => {
    setAnchor(null);
    const step = newStep(type);
    change(current => addStep(current, step, place));
    open(step.id);
  };
  const kinds = STEP_KINDS.map(type => ({ key: type, kind: type, label: t(`agentEdit.kind.${type}`), about: t(`agentEdit.kind.${type}.about`), onSelect: () => add(type) }));
  const branch = from && canBranch(from) ? [{
    key: 'way',
    label: t(from.data.type === 'human' ? 'agentBuild.afterNo' : 'agentBuild.way.add'),
    about: t(from.data.type === 'human' ? 'agentBuild.afterNo.about' : 'agentBuild.way.add.about'),
    onSelect: () => setIsWay(true),
  }] : [];
  const start = (event: { currentTarget: HTMLElement }) => { setIsWay(false); setAnchor(event.currentTarget); };
  return (
    <>
      {between ? (
        <Tooltip title={t('agentEdit.addStep')}>
          <IconButton size="small" aria-haspopup="menu" aria-label={t('agentEdit.addStepAfter', { name: between })} onClick={start}><AddRounded fontSize="small" /></IconButton>
        </Tooltip>
      ) : <QuietButton startIcon={<AddRounded />} aria-haspopup="menu" onClick={start}>{t('agentEdit.addStep')}</QuietButton>}
      {isWay && from
        ? <WayMenu from={from} anchor={anchor} onClose={() => setAnchor(null)} />
        : <StepMenu anchor={anchor} title={t('agentEdit.addStep')} entries={[...kinds, ...branch]} onClose={() => setAnchor(null)} />}
    </>
  );
}

/** Where another way out of a step leads to: a new step of any kind, one that is there, or the end. After a person it is the way for a no. */
export function WayMenu({ from, anchor, onClose }: { from: FlowNode; anchor: HTMLElement | null; onClose: () => void }) {
  const { t } = useI18n();
  const { agent, change, open } = useAgentEditor();
  const newStep = useNewStep();
  const goals = useGoals(from);
  const [isNew, setIsNew] = useState(false);
  const lead = (goal: Goal) => {
    onClose();
    if (from.data.type === 'human') {
      change(current => setAfterAnswer(current, from.id, 'rejected', goal));
      open(typeof goal === 'object' && 'added' in goal ? goal.added.id : from.id);
      return;
    }
    const { agent: next, edge } = addWay(agent, from.id, goal);
    change(() => next);
    open(edge?.id);
  };
  const entries = isNew
    ? STEP_KINDS.map(type => ({ key: type, kind: type, label: t(`agentEdit.kind.${type}`), about: t(`agentEdit.kind.${type}.about`), onSelect: () => lead({ added: newStep(type) }) }))
    : [...goals.map(({ key, label, goal }) => ({ key, label, onSelect: () => lead(goal) })), { key: 'new', label: t('agentBuild.goal.new'), onSelect: () => setIsNew(true) }];
  return <StepMenu anchor={anchor} title={t(isNew ? 'agentEdit.addStep' : 'agentBuild.way.where')} entries={entries} onClose={onClose} />;
}

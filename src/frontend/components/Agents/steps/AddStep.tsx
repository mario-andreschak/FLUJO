'use client';

import { useState } from 'react';
import { IconButton, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { NodeType } from '@/shared/types/flow';
import { useAgentEditor } from './editor';
import { addStep, makeStep, type Place } from './stepEdits';

const ADDABLE_STEPS = ['process', 'human', 'subflow', 'static', 'signal'] as const satisfies readonly NodeType[];

/** Adds a step at the end, or between two steps when it says where. */
export default function AddStep({ place, between }: { place?: Place; between?: string }) {
  const { t } = useI18n();
  const { agent, change, open, models } = useAgentEditor();
  const isLookOnly = useIsLookOnly();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (isLookOnly) return null;
  const add = (type: NodeType) => {
    setAnchor(null);
    const before = agent.nodes.findLast(node => node.data.type === 'process' && models?.some(({ id }) => id === node.data.properties?.boundModel));
    const model = models?.find(({ id }) => id === before?.data.properties?.boundModel) ?? models?.[0];
    const step = makeStep(type, type === 'process' && model ? { properties: { boundModel: model.id, modelName: model.name } } : {});
    change(current => addStep(current, step, place));
    open(step.id);
  };
  return (
    <>
      {between ? (
        <Tooltip title={t('agentEdit.addStep')}>
          <IconButton size="small" aria-haspopup="menu" aria-label={t('agentEdit.addStepAfter', { name: between })} onClick={event => setAnchor(event.currentTarget)}><AddRounded fontSize="small" /></IconButton>
        </Tooltip>
      ) : <QuietButton startIcon={<AddRounded />} aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>{t('agentEdit.addStep')}</QuietButton>}
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': t('agentEdit.addStep') }, paper: { sx: { maxWidth: 'min(360px, calc(100vw - 32px))' } } }}>
        {ADDABLE_STEPS.map(type => (
          <MenuItem key={type} onClick={() => add(type)} sx={{ display: 'block', whiteSpace: 'normal' }}>
            <Typography component="div">{t(`agentEdit.kind.${type}`)}</Typography>
            <Typography component="div" variant="body2" color="textSecondary">{t(`agentEdit.kind.${type}.about`)}</Typography>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

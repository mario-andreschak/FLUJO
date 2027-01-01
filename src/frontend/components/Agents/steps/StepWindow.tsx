'use client';

import { useState, type ReactNode } from 'react';
import { Box, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAgentEditor } from './editor';
import { OpenWindow } from './openWindow';
import { StepIcon } from './stepLook';
import StepPanel, { hasOptions } from './StepPanel';
import { kindName, stepName } from './stepWords';

/** Offers the window to the steps inside. It follows the step that is open on the page, so a way from one step to the next works in it too. */
export default function StepWindows({ shown, children }: { shown?: string; children: ReactNode }) {
  const { open } = useAgentEditor();
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);
  if (isOpen && (shown === undefined || isPhone)) close();
  return (
    <OpenWindow value={isPhone ? null : id => { if (id !== shown) open(id); setIsOpen(true); }}>
      {children}
      {shown !== undefined && isOpen && <StepWindow id={shown} onClose={close} />}
    </OpenWindow>
  );
}

function StepWindow({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const { agent, apps } = useAgentEditor();
  const step = agent.nodes.find(node => node.id === id);
  const way = agent.edges.find(edge => edge.id === id);
  const nameOf = (stepId: string) => {
    const found = agent.nodes.find(node => node.id === stepId);
    return found ? stepName(found, t, apps) : '';
  };
  if (!step && !way) return null;
  const name = way ? t('agentEdit.way.title', { from: nameOf(way.source), to: nameOf(way.target) }) : nameOf(id);
  const kind = step ? kindName(step.data.type, t) : t('agentStep.connection');
  return (
    <Sheet
      open
      isWide={hasOptions(step)}
      title={(
        <Stack component="span" direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0 }}>
          {step && <StepIcon type={step.data.type} size={36} />}
          <Box component="span" sx={{ minWidth: 0 }}>
            <span>{name}</span>
            {kind !== name && <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{kind}</Typography>}
          </Box>
        </Stack>
      )}
      onClose={onClose}
    >
      <StepPanel id={id} isWindow />
    </Sheet>
  );
}

'use client';

import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { Box, Checkbox, Stack, Typography } from '@mui/material';
import AltRouteRounded from '@mui/icons-material/AltRouteRounded';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import ComputerRounded from '@mui/icons-material/ComputerRounded';
import StarRounded from '@mui/icons-material/StarRounded';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import { ItemRow, QuietButton, SIDE_BY_SIDE } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { connectionLine, type Connection } from './modelFacts';
import ModelStateText from './ModelStateText';
import type { ModelState } from './modelState';

const ICONS = { order: AltRouteRounded, agent: ComputerRounded, machine: ComputerRounded, here: ComputerRounded, ownServer: ComputerRounded, plan: AutoAwesomeOutlined, key: AutoAwesomeOutlined };

export type Side = 'above' | 'below';

export interface ModelRowProps {
  model: Model;
  /** Tells it apart from others with the same name. */
  name: string;
  answersNewChats: boolean;
  connection: Connection;
  state?: ModelState;
  /** Where the row leads in a new tab. */
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: the row is a checkbox then. */
  isChosen?: boolean;
  onSelect: () => void;
  onRepair: () => void;
  /** Set while the list stands in the person's own order. */
  moving?: {
    onDrag: () => void;
    onDrop: (side: Side) => void;
    onStep: (direction: -1 | 1) => void;
  };
}

const sideAt = (event: DragEvent<HTMLElement>): Side => {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY < top + height / 2 ? 'above' : 'below';
};

/** One AI: its name, whose plan or key it uses, and what is left or wrong. */
export default function ModelRow({ model, name, answersNewChats, connection, state, href, isOpen, isChosen, onSelect, onRepair, moving }: ModelRowProps) {
  const { t } = useI18n();
  const [dropSide, setDropSide] = useState<Side>();
  const Icon = ICONS[connection.kind];
  const isBroken = state?.kind === 'signedOut' || state?.kind === 'noKey' || state?.kind === 'fails';
  const isChoosing = isChosen !== undefined;
  const canRepair = isBroken && !isChoosing;
  const row = (
    <ItemRow
      roomy
      {...(isChoosing ? {} : { href, onSelect })}
      selected={isChosen ?? isOpen}
      leading={isChoosing ? (
        <Checkbox checked={isChosen} onChange={onSelect} sx={{ p: 0.75 }} />
      ) : (
        <Box aria-hidden="true" sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 1, bgcolor: 'action.hover', color: 'text.secondary', ...(isOpen ? { [SIDE_BY_SIDE]: { bgcolor: 'background.paper' } } : {}) }}>
          <Icon fontSize="small" />
        </Box>
      )}
      primary={(
        <Stack component="span" direction="row" spacing={0.75} sx={{ alignItems: 'center', fontWeight: 600 }}>
          <Typography component="span" sx={{ fontWeight: 'inherit', overflowWrap: 'anywhere', minWidth: 0 }}>{name}</Typography>
          {model.favorite && <StarRounded role="img" aria-label={t('aiModels.starred')} fontSize="inherit" sx={{ color: 'text.secondary' }} />}
        </Stack>
      )}
      secondary={(
        <>
          {connectionLine(connection, { t })}
          {answersNewChats && <Box component="span" sx={{ display: 'block', color: 'primary.dark' }}>{t('aiModels.answersNewChats')}</Box>}
        </>
      )}
      state={state && !canRepair && <ModelStateText state={state} />}
      trailing={canRepair ? (
        <Stack sx={{ alignItems: 'flex-end', pl: 1 }}>
          <ModelStateText state={state} />
          <QuietButton changes size="small" sx={{ color: 'error.main', p: 0, fontWeight: 'fontWeightRegular', textDecoration: 'underline' }} onClick={onRepair}>
            {t(`aiModels.repair.${state.kind}`)}
          </QuietButton>
        </Stack>
      ) : undefined}
    />
  );

  return (
    <Box
      component="li"
      data-model-id={model.id}
      draggable={moving !== undefined}
      onDragStart={event => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', name);
        moving?.onDrag();
      }}
      onDragOver={event => {
        if (!moving) return;
        event.preventDefault();
        setDropSide(sideAt(event));
      }}
      onDragLeave={() => setDropSide(undefined)}
      onDragEnd={() => setDropSide(undefined)}
      onDrop={event => {
        if (!moving) return;
        event.preventDefault();
        setDropSide(undefined);
        moving.onDrop(sideAt(event));
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (!moving || !event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        moving.onStep(event.key === 'ArrowUp' ? -1 : 1);
      }}
      sx={{
        position: 'relative',
        ...(dropSide ? {
          '&::after': { content: '""', position: 'absolute', left: 8, right: 8, height: 2, bgcolor: 'primary.main', [dropSide === 'above' ? 'top' : 'bottom']: -1 },
        } : {}),
      }}
    >
      {isChoosing ? <Box component="label" sx={{ display: 'block', cursor: 'pointer' }}>{row}</Box> : row}
      {!isChoosing && <Box sx={{ pl: 7.5, pb: 1, '&:empty': { display: 'none' } }}><MachineChangeMark kind="model" itemId={model.id} /></Box>}
    </Box>
  );
}

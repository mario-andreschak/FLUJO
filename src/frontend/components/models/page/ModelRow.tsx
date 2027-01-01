'use client';

import { Box } from '@mui/material';
import AltRouteRounded from '@mui/icons-material/AltRouteRounded';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import ComputerRounded from '@mui/icons-material/ComputerRounded';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import { ItemRow, RowName, QuietButton, SIDE_BY_SIDE } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { connectionLine } from './modelFacts';
import type { Connection } from '@/shared/types/model/connection';
import ModelStateText from './ModelStateText';
import { isBroken, type ModelState } from './modelState';

const ICONS = { order: AltRouteRounded, agent: ComputerRounded, machine: ComputerRounded, here: ComputerRounded, ownServer: ComputerRounded, cloud: AutoAwesomeOutlined, plan: AutoAwesomeOutlined, key: AutoAwesomeOutlined };

export interface ModelRowProps {
  model: Model;
  /** Tells it apart from others with the same name. */
  name: string;
  answersNewChats: boolean;
  connection: Connection;
  state?: ModelState;
  /** The list says the shared connection once above all rows. */
  hideConnectionLine?: boolean;
  /** Where the row leads in a new tab. */
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
  onRepair: () => void;
}

/** One AI: its name, whose plan or key it uses, and what is left or wrong. */
export default function ModelRow({ model, name, answersNewChats, connection, state, hideConnectionLine, href, isOpen, isChosen, onSelect, onRepair }: ModelRowProps) {
  const { t } = useI18n();
  const Icon = ICONS[connection.kind];
  const isChoosing = isChosen !== undefined;
  const toRepair = !isChoosing && isBroken(state) ? state : undefined;

  return (
    <Box data-model-id={model.id}>
      <ItemRow
        roomy
        href={isChoosing ? undefined : href}
        checked={isChosen}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={(
          <Box aria-hidden="true" sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 1, bgcolor: 'action.hover', color: 'text.secondary', ...(isOpen ? { [SIDE_BY_SIDE]: { bgcolor: 'background.paper' } } : {}) }}>
            <Icon fontSize="small" />
          </Box>
        )}
        primary={<RowName isStarred={model.favorite}>{name}</RowName>}
        secondary={(
          <>
            {!hideConnectionLine && connectionLine(connection, { t })}
            {answersNewChats && <Box component="span" sx={{ display: 'block', color: 'primary.dark' }}>{t('aiModels.answersNewChats')}</Box>}
          </>
        )}
        state={state && !toRepair && <ModelStateText state={state} />}
        repair={toRepair ? (
          <>
            <ModelStateText state={toRepair} />
            <QuietButton changes size="small" sx={{ color: 'error.main', p: 0, fontWeight: 'fontWeightRegular', textDecoration: 'underline' }} onClick={onRepair}>
              {t(`aiModels.repair.${toRepair.kind}`)}
            </QuietButton>
          </>
        ) : undefined}
      />
      {!isChoosing && <Box sx={{ pl: 7.5, pb: 1, '&:empty': { display: 'none' } }}><MachineChangeMark kind="model" itemId={model.id} /></Box>}
    </Box>
  );
}

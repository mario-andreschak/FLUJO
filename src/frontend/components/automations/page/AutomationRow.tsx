'use client';

import { Box, IconButton, Switch, Tooltip } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useGoneWords } from '@/frontend/components/trash/Gone';
import { CutText, ItemRow, RowName, SIDE_BY_SIDE } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MissingInChat } from '@/shared/types/gone';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { Shown } from './automationState';
import { START_ICONS } from './startIcons';
import StateText from './StateText';

export interface AutomationRowProps {
  execution: PlannedExecution;
  /** When it starts and whom, in one sentence. */
  sentence: string;
  shown: Shown;
  missing?: MissingInChat;
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
  onRun: () => void;
  onSwitch: (enabled: boolean) => void;
}

export default function AutomationRow({ execution, sentence, shown, missing, href, isOpen, isChosen, onSelect, onRun, onSwitch }: AutomationRowProps) {
  const { t } = useI18n();
  const wordsOf = useGoneWords();
  const isLookOnly = useIsLookOnly();
  const Icon = START_ICONS[execution.trigger.type];
  return (
    <div data-automation-id={execution.id}>
      <ItemRow
        roomy
        href={isChosen === undefined ? href : undefined}
        checked={isChosen}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={(
          <Box aria-hidden="true" sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 1, bgcolor: 'action.hover', color: 'text.secondary', ...(isOpen ? { [SIDE_BY_SIDE]: { bgcolor: 'background.paper' } } : {}) }}>
            <Icon fontSize="small" />
          </Box>
        )}
        primary={<RowName isStarred={execution.favorite}>{execution.name}</RowName>}
        secondary={sentence}
        state={<><StateText shown={shown} />{missing?.goesOnWith && <CutText variant="body2" color="warning.main">{wordsOf(missing)}</CutText>}</>}
        trailing={isChosen === undefined && (
          <>
            {!isLookOnly && (
              <Tooltip title={t('automations.page.runNow')}>
                <IconButton size="small" aria-label={`${t('automations.page.runNow')}: ${execution.name}`} onClick={onRun}><ActionIcon.Run fontSize="small" /></IconButton>
              </Tooltip>
            )}
            <Switch
              size="small"
              checked={execution.enabled}
              onChange={event => onSwitch(event.target.checked)}
              slotProps={{ input: { 'aria-label': `${t('automations.page.switch')}: ${execution.name}` } }}
            />
          </>
        )}
      />
    </div>
  );
}

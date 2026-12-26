'use client';

import { Box, Checkbox, Stack, Typography } from '@mui/material';
import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import LanguageRounded from '@mui/icons-material/LanguageRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import StarRounded from '@mui/icons-material/StarRounded';
import WidgetsOutlined from '@mui/icons-material/WidgetsOutlined';
import { ItemRow, SIDE_BY_SIDE } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecution, TriggerType } from '@/shared/types/plannedExecution';
import type { Shown } from './automationState';
import StateText from './StateText';

export const START_ICONS: Record<TriggerType, typeof AccessTimeRounded> = {
  schedule: AccessTimeRounded,
  webhook: LinkRounded,
  'file-watch': FolderOutlined,
  'mcp-poll': WidgetsOutlined,
  'mcp-event': WidgetsOutlined,
  'url-watch': LanguageRounded,
  'flow-event': AccountTreeOutlined,
};

export interface AutomationRowProps {
  execution: PlannedExecution;
  /** When it starts and whom, in one sentence. */
  sentence: string;
  shown: Shown;
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
}

export default function AutomationRow({ execution, sentence, shown, href, isOpen, isChosen, onSelect }: AutomationRowProps) {
  const { t } = useI18n();
  const Icon = START_ICONS[execution.trigger.type];
  return (
    <div data-automation-id={execution.id}>
      <ItemRow
        roomy
        href={isChosen === undefined ? href : undefined}
        checked={isChosen}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={isChosen === undefined ? (
          <Box aria-hidden="true" sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 1, bgcolor: 'action.hover', color: 'text.secondary', ...(isOpen ? { [SIDE_BY_SIDE]: { bgcolor: 'background.paper' } } : {}) }}>
            <Icon fontSize="small" />
          </Box>
        ) : (
          <Checkbox aria-hidden="true" checked={isChosen} tabIndex={-1} slotProps={{ input: { tabIndex: -1 } }} sx={{ p: 0.75 }} />
        )}
        primary={(
          <Stack component="span" direction="row" spacing={0.75} sx={{ alignItems: 'center', fontWeight: 600 }}>
            <Typography component="span" sx={{ fontWeight: 'inherit', overflowWrap: 'anywhere', minWidth: 0 }}>{execution.name}</Typography>
            {execution.favorite && <StarRounded role="img" aria-label={t('ui.list.starred')} fontSize="inherit" sx={{ color: 'text.secondary' }} />}
          </Stack>
        )}
        secondary={sentence}
        state={<StateText shown={shown} />}
      />
    </div>
  );
}

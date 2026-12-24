'use client';

import { Avatar, Box, Checkbox, Stack, Typography } from '@mui/material';
import EditNoteRounded from '@mui/icons-material/EditNoteRounded';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import StarRounded from '@mui/icons-material/StarRounded';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import { relativeTime } from '@/frontend/components/Fleet/fleetText';
import { CutText, ItemRow, QuietButton, SIDE_BY_SIDE, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AgentItem } from './agentItems';

export interface ListRowProps {
  item: AgentItem;
  /** When the list was read, for "2 hours ago". */
  at: number;
  /** Where the row leads in a new tab. */
  href: string;
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
  onGoOn: () => void;
}

/** "Claude Opus and 2 more" */
export function useAiText() {
  const { t } = useI18n();
  return ({ ais: [first, ...others], needsAi }: AgentItem) => {
    if (!first) return needsAi ? t('agents.noAi') : '';
    return others.length ? t('agents.andMore', { name: first, count: others.length }) : first;
  };
}

function Now({ item, at }: { item: AgentItem; at: number }) {
  const { t, localeInfo: { languageTag } } = useI18n();
  if (item.state) return <StatusLabel state={item.state} label={t(`agents.state.${item.state}`)} />;
  const used = item.usedAt ? t('agents.used', { when: relativeTime(new Date(item.usedAt).toISOString(), languageTag, t, at) })
    : item.kind === 'agent' ? t('agents.neverUsed') : '';
  return <Typography component="span" variant="body2" color="textSecondary">{used}</Typography>;
}

/** One agent: its name, what it does, who answers and what it does now. */
export default function ListRow({ item, at, href, isOpen, isChosen, onSelect, onGoOn }: ListRowProps) {
  const { t } = useI18n();
  const aiText = useAiText();
  const isChoosing = isChosen !== undefined;
  const isUnfinished = item.kind === 'unfinished';
  const name = item.name || t('agents.noName');
  const kind = item.kind === 'agent' ? '' : t('agents.withMemory');
  const about = [item.about, kind].filter(Boolean).join(' · ');
  const Icon = isUnfinished ? EditNoteRounded : PersonOutlineRounded;
  const ai = aiText(item);

  return (
    <Box component="li" data-agent-id={item.id}>
      <ItemRow
        roomy
        href={href}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={isChoosing ? (
          <Checkbox checked={isChosen} tabIndex={-1} slotProps={{ input: { 'aria-label': name } }} sx={{ p: 0.75 }} />
        ) : item.pictureUrl ? <Avatar src={item.pictureUrl} alt="" variant="rounded" sx={{ width: 36, height: 36 }} /> : (
          <Box aria-hidden="true" sx={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 1, bgcolor: 'action.hover', color: 'text.secondary', ...(isOpen ? { [SIDE_BY_SIDE]: { bgcolor: 'background.paper' } } : {}) }}>
            <Icon fontSize="small" />
          </Box>
        )}
        primary={(
          <Stack component="span" direction="row" spacing={0.75} sx={{ alignItems: 'center', fontWeight: 600 }}>
            <Typography component="span" sx={{ fontWeight: 'inherit', overflowWrap: 'anywhere', minWidth: 0 }}>{name}</Typography>
            {item.isStarred && <StarRounded role="img" aria-label={t('ui.list.starred')} fontSize="inherit" sx={{ color: 'text.secondary' }} />}
          </Stack>
        )}
        secondary={about && <CutText lines={2} variant="body2">{about}</CutText>}
        state={isUnfinished ? undefined : (
          <Stack sx={{ ml: 'auto', maxWidth: 200, textAlign: 'right' }}>
            {ai && <Typography component="span" variant="body2" color={item.needsAi ? 'error' : 'textSecondary'} sx={{ overflowWrap: 'anywhere' }}>{ai}</Typography>}
            <Now item={item} at={at} />
          </Stack>
        )}
        trailing={isUnfinished && !isChoosing ? <QuietButton size="small" onClick={onGoOn}>{t('agents.goOn')}</QuietButton> : undefined}
      />
      {!isChoosing && item.kind !== 'unfinished' && (
        <Box sx={{ pl: 7.5, pb: 1, '&:empty': { display: 'none' } }}><MachineChangeMark kind={item.kind === 'memory' ? 'persona' : 'agent'} itemId={item.id} /></Box>
      )}
    </Box>
  );
}

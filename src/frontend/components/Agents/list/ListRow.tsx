'use client';

import { Avatar, Box, Checkbox, Stack, Typography } from '@mui/material';
import EditNoteRounded from '@mui/icons-material/EditNoteRounded';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import StarRounded from '@mui/icons-material/StarRounded';
import MachineChangeMark from '@/frontend/components/MachineChanges/MachineChangeMark';
import { relativeTime } from '@/frontend/components/Fleet/fleetText';
import { useGoneWords } from '@/frontend/components/trash/Gone';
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

const NAME = '\u0000';

/** "Claude Opus and 2 more". A name that is too long is cut, how many more there are is not. */
function Ais({ ais: [first, ...others], needsAi }: AgentItem) {
  const { t } = useI18n();
  if (!first) return needsAi && <CutText variant="body2" color="warning.main">{t('agents.noAi')}</CutText>;
  const [before, after] = others.length ? t('agents.andMore', { name: NAME, count: others.length }).split(NAME) : [];
  return (
    <Typography component="span" variant="body2" color={needsAi ? 'warning.main' : 'textSecondary'} sx={{ display: 'inline-flex', maxWidth: '100%', whiteSpace: 'pre' }}>
      {before}<CutText variant="body2" color="inherit">{first}</CutText>{after && <Box component="span" sx={{ flexShrink: 0 }}>{after}</Box>}
    </Typography>
  );
}

function Now({ item, at }: { item: AgentItem; at: number }) {
  const { t, localeInfo: { languageTag } } = useI18n();
  if (item.state) return <StatusLabel state={item.state} label={t(`agents.state.${item.state}`)} />;
  const used = item.usedAt ? t('agents.used', { when: relativeTime(new Date(item.usedAt).toISOString(), languageTag, t, at) })
    : item.kind === 'agent' ? t('agents.neverUsed') : '';
  return used && <Typography component="span" variant="body2" color="textSecondary">{used}</Typography>;
}

function MissingApps({ missingApps: [first, ...others] }: AgentItem) {
  const { t } = useI18n();
  const wordsOf = useGoneWords();
  return first && <CutText variant="body2" color="warning.main">{others.length ? t('agents.appsDeleted', { count: others.length + 1 }) : wordsOf(first)}</CutText>;
}

/** One agent: its name, what it does, who answers and what it does now. */
export default function ListRow({ item, at, href, isOpen, isChosen, onSelect, onGoOn }: ListRowProps) {
  const { t } = useI18n();
  const isChoosing = isChosen !== undefined;
  const isUnfinished = item.kind === 'unfinished';
  const name = item.name || t('agents.noName');
  const kind = item.kind === 'agent' ? '' : t(isUnfinished ? 'agents.unfinished' : 'agents.withMemory');
  const Icon = isUnfinished ? EditNoteRounded : PersonOutlineRounded;

  return (
    <Box data-agent-id={item.id}>
      <ItemRow
        roomy
        href={isChoosing ? undefined : href}
        checked={isChosen}
        onSelect={onSelect}
        selected={isChosen ?? isOpen}
        leading={isChoosing ? (
          <Checkbox aria-hidden="true" checked={isChosen} tabIndex={-1} slotProps={{ input: { tabIndex: -1 } }} sx={{ p: 0.75 }} />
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
        secondary={(item.about || kind) && (
          <Box component="span" sx={{ display: 'flex', whiteSpace: 'pre' }}>
            {item.about && <CutText variant="body2">{item.about}</CutText>}
            {kind && <span>{item.about ? ` · ${kind}` : kind}</span>}
          </Box>
        )}
        state={isUnfinished ? undefined : (
          <Box sx={{ minWidth: 0 }}>
            <div><Ais {...item} /></div>
            <div><Now item={item} at={at} /></div>
            <MissingApps {...item} />
          </Box>
        )}
        trailing={isUnfinished && !isChoosing ? <QuietButton changes size="small" onClick={onGoOn}>{t('agents.goOn')}</QuietButton> : undefined}
      />
      {!isChoosing && item.kind !== 'unfinished' && (
        <Box sx={{ pl: 7.5, pb: 1, '&:empty': { display: 'none' } }}><MachineChangeMark kind={item.kind === 'memory' ? 'persona' : 'agent'} itemId={item.id} /></Box>
      )}
    </Box>
  );
}

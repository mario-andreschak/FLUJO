"use client";

import React, { useCallback, useState } from 'react';
import { Box, MenuItem, Stack, Typography } from '@mui/material';
import { Field, Fold, ItemRow, LongList, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { personasService } from '@/frontend/services/personas';
import type { PersonaHistory, PersonaHistoryEntry } from '@/shared/types/enduringAgent';
import { useAgentPage } from './AgentContext';
import { OUTCOME_STATUS } from './agentStatus';
import HistoryDetails from './HistoryDetails';
import PartWaits from './PartWaits';
import RecordLinks from './RecordLinks';
import { usePart } from './usePart';
import { useShownSection } from './useShownSection';

const FIRST_CHATS = 10;
const NO_FILTER = { kind: '', outcome: '', since: '' };

function Chats({ chats: { count, shown }, onMore }: Pick<PersonaHistory, 'chats'> & { onMore: (wanted: number) => void }) {
  const { t, tp, formatDate } = useI18n();
  return (
    <Section title={t('agentPage.chats')} anchor="chats">
      {count === 0 ? <Typography color="textSecondary">{t('agentPage.noChats')}</Typography> : (
        <LongList items={shown} total={count} onMore={onMore} itemKey={(chat) => chat.conversationId} first={FIRST_CHATS}>
          {(chat) => {
            const { state, key } = OUTCOME_STATUS[chat.active && chat.outcome === 'completed' ? 'working' : chat.outcome];
            const when = formatDate(chat.occurredAt, { dateStyle: 'medium', timeStyle: 'short' });
            return (
              <ItemRow
                href={withWorkspaceUrl(magicLinkPath({ kind: 'conversation', id: chat.conversationId }))}
                primary={chat.title || t('agentPage.chatFrom', { date: when })}
                secondary={(
                  <StatusLabel
                    state={state}
                    label={t(key)}
                    detail={[
                      chat.title ? when : '',
                      chat.origin === 'user_chat' ? '' : t('agentPage.startedBy', { origin: t(`agentPage.origin.${chat.origin}`) }),
                      chat.queuedInputCount > 0 ? tp('agentPage.messagesWait', chat.queuedInputCount) : '',
                    ].filter(Boolean).join(' · ')}
                  />
                )}
              />
            );
          }}
        </LongList>
      )}
    </Section>
  );
}

function useResult(): (entry: PersonaHistoryEntry) => string | undefined {
  const { t, tp } = useI18n();
  return ({ memoryUpkeep, resultSummary }) => {
    if (!memoryUpkeep) return resultSummary;
    if (memoryUpkeep.createdCount > 0) return tp('agentPage.wroteDown', memoryUpkeep.createdCount);
    if (memoryUpkeep.status === 'disabled') return t('agentPage.wroteDown.mayNot');
    return t(memoryUpkeep.status === 'invalid_output' || memoryUpkeep.status === 'rejected'
      ? 'agentPage.wroteDown.unusable' : 'agentPage.wroteDown.nothingNew');
  };
}

function Entry({ entry }: { entry: PersonaHistoryEntry }) {
  const { t, formatDate, formatNumber } = useI18n();
  const { state, key } = OUTCOME_STATUS[entry.outcome];
  const result = useResult()(entry);
  const read = entry.memoryUpkeep?.read;
  const unsure = entry.outcome === 'needs_attention' && entry.advanced.status === 'completed';
  return (
    <Box>
      <ItemRow
        primary={entry.summaryKind ? t(`agentPage.kind.${entry.summaryKind}`) : entry.summary}
        secondary={(
          <>
            <StatusLabel
              state={state}
              label={t(key)}
              detail={formatDate(entry.occurredAt, { dateStyle: 'medium', timeStyle: 'short' })}
            />
            {result ? <Box sx={{ color: 'text.primary' }}>{result}</Box> : null}
            {entry.memoryUpkeep?.passedOver ? (
              <div>{t('agentPage.wroteDown.passedOver', { message: formatNumber(entry.memoryUpkeep.passedOver) })}</div>
            ) : null}
            {read ? (
              <div>{t(read.percent === undefined ? 'agentPage.wroteDown.goesOn' : 'agentPage.wroteDown.goesOnInMessage', {
                done: formatNumber(read.done), of: formatNumber(read.of), percent: formatNumber((read.percent ?? 0) / 100, { style: 'percent' }),
              })}</div>
            ) : null}
            {entry.kind === 'maintenance' && entry.advanced.status === 'error' ? <div>{t('agentPage.wroteDown.triesAgain')}</div> : null}
            {unsure ? <div>{t('agentPage.history.unsure')}</div> : null}
            {entry.outcome === 'progress' ? <div>{t('agentPage.history.progress')}</div> : null}
          </>
        )}
        trailing={<RecordLinks links={entry.recordLinks} />}
      />
      <Typography component="div" variant="body2" color="textSecondary" sx={{ px: 1 }}>
        <Fold title={t('ui.details')}><HistoryDetails entry={entry} /></Fold>
      </Typography>
    </Box>
  );
}

export default function History({ section }: { section?: string }) {
  const { t } = useI18n();
  const { id } = useAgentPage();
  const [filter, setFilter] = useState(NO_FILTER);
  const [chats, setChats] = useState(FIRST_CHATS);
  const [wanted, setWanted] = useState<number>();
  const read = useCallback((query: string) => personasService.history(id, query), [id]);
  const part = usePart({
    chats, entries: wanted, ...filter, since: filter.since ? new Date(`${filter.since}T00:00:00`).getTime() : undefined,
  }, read);
  useShownSection(section, Boolean(part.value));
  const filtered = Boolean(filter.kind || filter.outcome || filter.since);
  if (!part.value) return <PartWaits part={part} />;
  const { total, kinds, outcomes, count, entries } = part.value;

  return (
    <Stack spacing={3}>
      <Chats chats={part.value.chats} onMore={setChats} />
      <Section title={t('agentPage.history.title')}>
        {total === 0 ? <Typography color="textSecondary">{t('agentPage.history.none')}</Typography> : (
          <>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 2, mb: 1.5 }}>
              <Field
                select
                label={t('agentPage.history.kind')}
                value={filter.kind}
                onChange={({ target }) => setFilter({ ...filter, kind: target.value })}
                slotProps={{ select: { displayEmpty: true } }}
              >
                <MenuItem value="">{t('agentPage.history.all')}</MenuItem>
                {kinds.map((kind) => <MenuItem key={kind} value={kind}>{t(`agentPage.kind.${kind}`)}</MenuItem>)}
              </Field>
              <Field
                select
                label={t('agentPage.history.outcome')}
                value={filter.outcome}
                onChange={({ target }) => setFilter({ ...filter, outcome: target.value })}
                slotProps={{ select: { displayEmpty: true } }}
              >
                <MenuItem value="">{t('agentPage.history.all')}</MenuItem>
                {outcomes.map((outcome) => <MenuItem key={outcome} value={outcome}>{t(OUTCOME_STATUS[outcome].key)}</MenuItem>)}
              </Field>
              <Field
                type="date"
                label={t('agentPage.history.since')}
                value={filter.since}
                onChange={({ target }) => setFilter({ ...filter, since: target.value })}
              />
            </Box>
            {filtered ? <QuietButton onClick={() => setFilter(NO_FILTER)}>{t('agentPage.history.showAll')}</QuietButton> : null}
            {count === 0
              ? <Typography color="textSecondary">{t('agentPage.history.noMatch')}</Typography>
              : (
                <LongList items={entries} total={count} onMore={setWanted} itemKey={(entry) => entry.key}>
                  {(entry) => <Entry entry={entry} />}
                </LongList>
              )}
          </>
        )}
      </Section>
    </Stack>
  );
}

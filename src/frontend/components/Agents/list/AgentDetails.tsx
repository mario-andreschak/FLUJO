'use client';

import { useEffect, useId, type ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { relativeTime } from '@/frontend/components/Fleet/fleetText';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { GoneLine } from '@/frontend/components/trash/Gone';
import { Fold, ItemRow, LongList, MainButton, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { AgentRow, AgentUse } from '@/shared/types/agents';
import { chatStateOf, chatTimeOf, type ConversationListItem } from '@/shared/types/chatPage';
import type { FlowAutomationRole, FlowUse } from '@/shared/types/flow/flowUsage';
import { agentPageAddress } from '../useAgentsAddress';

const readUse = (id: string) => flowService.agentUse(id);

interface Place {
  key: string;
  name: string;
  href: string;
  as: 'team' | FlowAutomationRole | Exclude<FlowUse['place']['kind'], 'automation'>;
}

const placeOf = ({ key, place }: FlowUse): Place => {
  switch (place.kind) {
    case 'persona-core':
    case 'persona-behavior': return { key, as: place.kind, name: place.personaName, href: `/personas/${encodeURIComponent(place.personaId)}?area=setup` };
    case 'automation': return { key, as: place.role, name: place.automationName, href: `/automation/triggers?automation=${encodeURIComponent(place.executionId)}` };
    case 'subflow': return { key, as: place.kind, name: place.flowName, href: magicLinkPath({ kind: 'flow', id: place.flowId }) };
  }
};

const placesOf = ({ uses, teams }: Pick<AgentUse, 'uses' | 'teams'>): Place[] => [
  ...uses.map(placeOf),
  ...teams.map(({ teamId, name, conversationId }): Place => ({ key: teamId, as: 'team', name, href: magicLinkPath({ kind: 'conversation', id: conversationId }) })),
];

function ChatNow({ chat, at }: { chat: ConversationListItem; at: number }) {
  const { t, localeInfo: { languageTag } } = useI18n();
  const state = chatStateOf(chat);
  if (state !== 'done') return <StatusLabel state={state} label={t(`agents.state.${state}`)} />;
  return <Typography component="span" variant="body2" color="textSecondary">{relativeTime(new Date(chatTimeOf(chat)).toISOString(), languageTag, t, at)}</Typography>;
}

/** What one agent does, who uses it and what it did last. */
export default function AgentDetails({ row, at, menu, onChat, onEdit }: {
  row: AgentRow;
  /** When the list was read. */
  at: number;
  menu: ReactNode;
  onChat: () => void;
  onEdit: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const use = useReading(row.id, readUse);
  const { readAgain } = use;
  useEffect(() => { void readAgain(); }, [readAgain, row.usedAt, row.state]);

  return (
    <Stack component="section" aria-labelledby={titleId} spacing={3} sx={{ minWidth: 0, pb: 4 }}>
      <Stack spacing={1.5}>
        <div>
          <Typography id={titleId} component="h2" variant="h2" sx={{ overflowWrap: 'anywhere' }}>{row.name}</Typography>
          {row.description && <Typography color="textSecondary" sx={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{row.description}</Typography>}
          {row.needsAi && (
            <Stack sx={{ alignItems: 'flex-start' }}>
              <StatusLabel state="needs-you" label={t('agents.needsAi')} />
              <QuietButton changes onClick={onEdit}>{t('agentEdit.model.choose')}</QuietButton>
            </Stack>
          )}
          {row.missingApps.map(app => <GoneLine key={app.id} gone={app} goesOn={t('gone.goesOn.agentWithout')} onChoose={onEdit} />)}
        </div>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <MainButton onClick={onChat}>{t('agents.chat')}</MainButton>
          <QuietButton data-tour="agent-edit" onClick={onEdit}>{t('agents.edit')}</QuietButton>
          {menu}
        </Box>
      </Stack>
      <Loaded from={use} failed={t('agents.useNotRead')}>
        {({ hasOutsidePrograms, chats, ...used }) => (
          <>
            <Section title={t('agents.usedBy')}>
              {placesOf(used).length === 0 && !hasOutsidePrograms && <Typography color="textSecondary">{t('agents.usedBy.nothing')}</Typography>}
              <LongList items={placesOf(used)} itemKey={({ key }) => key} first={5}>
                {({ name, href, as }) => <ItemRow href={href} primary={name} secondary={t(`agents.use.${as}`)} />}
              </LongList>
              {hasOutsidePrograms && <ItemRow href={agentPageAddress(row.id, { tab: 'share' })} primary={t('agents.usedBy.programs')} secondary={t('agents.use.program')} />}
            </Section>
            {chats.length > 0 && (
              <Section title={t('agents.lastChats')}>
                <LongList items={chats} itemKey={({ id }) => id}>
                  {chat => <ItemRow href={magicLinkPath({ kind: 'conversation', id: chat.id })} primary={chat.title} state={<ChatNow chat={chat} at={at} />} />}
                </LongList>
              </Section>
            )}
          </>
        )}
      </Loaded>
      {row.models.length > 0 && <AllowanceBar modelIds={row.models} />}
      <Fold title={t('agents.moreParts')}>
        {(['versions', 'improve', 'share'] as const).map(tab => (
          <ItemRow key={tab} href={agentPageAddress(row.id, { tab })} primary={t(`agentEdit.tab.${tab}`)} secondary={t(`agents.part.${tab}`)} />
        ))}
      </Fold>
    </Stack>
  );
}

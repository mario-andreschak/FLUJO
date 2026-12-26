'use client';

import { Stack, Typography } from '@mui/material';
import { stepName } from '@/frontend/components/Agents/steps/stepWords';
import { ItemRow, QuietButton, Section, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { flowService } from '@/frontend/services/flow';
import { chatStateOf, type ConversationListItem } from '@/shared/types/chatPage';
import { stateName } from '../store/stateName';
import { timeWords, useStartOfToday } from '../store/timeWords';
import type { SetupInHand } from './useSetup';

const readAgent = (id: string) => flowService.readFlow(id);

/** Before a try begins: which part of the agent it is about, what that part was given before, and the last tries. */
export function PartToTry({ agent: id, inHand: { setup, change }, onWrite, onOpenChat }: {
  agent: string;
  inHand: Pick<SetupInHand, 'setup' | 'change'>;
  onWrite: (text: string) => void;
  onOpenChat: (chatId: string) => void;
}) {
  const { t } = useI18n();
  const { startAt, alone } = setup.options ?? {};
  const { value: agent } = useReading(id, readAgent);
  const { value } = useReading(JSON.stringify([id, startAt]), () => flowService.agentTries(id, startAt), ['chats']);
  const step = agent?.nodes.find(node => node.id === startAt);
  return (
    <Stack spacing={3} sx={{ width: '100%', mt: 3 }}>
      {step && (
        <div>
          <Typography>{t(alone ? 'agentBuild.try.aloneNow' : 'agentBuild.try.fromNow', { name: stepName(step, t, undefined) })}</Typography>
          <Typography variant="body2" color="textSecondary">{t('agentBuild.try.input')}</Typography>
          <QuietButton size="small" onClick={() => void change({ options: undefined })}>{t('agentBuild.try.whole')}</QuietButton>
        </div>
      )}
      {step && value !== undefined && value.inputs.length > 0 && (
        <Section title={t('agentBuild.try.before')}>
          {value.inputs.map(({ chat, line, text }) => <ItemRow key={chat} primary={line} onSelect={() => onWrite(text)} />)}
        </Section>
      )}
      {value !== undefined && value.tries.length > 0 && (
        <Section title={t('agentBuild.try.last')}>
          {value.tries.map(row => <LastTry key={row.id} row={row} onOpen={() => onOpenChat(row.id)} />)}
        </Section>
      )}
    </Stack>
  );
}

function LastTry({ row, onOpen }: { row: ConversationListItem; onOpen: () => void }) {
  const i18n = useI18n();
  const today = useStartOfToday();
  const state = chatStateOf(row);
  return (
    <ItemRow
      primary={row.title}
      secondary={timeWords(row.updatedAt, today, i18n)}
      state={state !== 'done' && <StatusLabel state={state} label={i18n.t(stateName[state])} />}
      onSelect={onOpen}
    />
  );
}

'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { chatStateOf, type ChatHelper } from '@/shared/types/chatPage';
import { useChatActions } from '../../store/react';
import { Buttons, Card, LongList, Section, Took, Trouble, Waiting, type MarkState } from '../pieces';
import { useDetails } from '../place';
import { useDoing } from '../useDoing';
import type { ServerCopy } from '../useServerCopy';

export function markOfChat(row: ChatHelper): MarkState {
  if (row.recovery?.classification === 'cancelled') return 'stopped';
  return chatStateOf(row);
}

const goesOn = (state: MarkState) => state === 'working' || state === 'needs-you' || state === 'paused';

const canResume = ({ recovery }: ChatHelper) => recovery !== undefined
  && ['interrupted', 'retryable_failure', 'permanent_failure', 'cancelled', 'capped'].includes(recovery.classification);

/** Resuming a helper answers with a list of what did not start again. */
async function resume(chatId: string): Promise<void> {
  const { failed } = await chatService.retrySubflowRecovery(chatId, 'branch');
  if (failed.length) throw new Error(failed.map(({ error }) => error).join('\n'));
}

export function HelperCard({ helper, onChanged }: { helper: ChatHelper; onChanged: () => void }) {
  const { t, tp } = useI18n();
  const { stopChat } = useChatActions();
  const { openItem } = useDetails();
  const { isBusy, problem, start } = useDoing();
  const state = markOfChat(helper);
  const isWorking = goesOn(state);
  const facts = [
    helper.waitingText ?? (isWorking ? helper.activity : undefined) ?? t(`chat.details.state.${state}`),
    helper.machine && t('chat.details.onMachine', { machine: helper.machine }),
    helper.children.length > 0 && tp('chat.details.helperCount', helper.children.length),
  ];
  return (
    <Card
      state={state}
      title={helper.title}
      detail={facts.filter(Boolean).join(' · ')}
      side={<Took from={helper.createdAt} to={isWorking ? undefined : helper.finishedAt ?? helper.updatedAt} />}
      onOpen={() => openItem({ kind: 'chat', id: helper.id, title: helper.title })}
    >
      {(isWorking || canResume(helper)) && (
        <Buttons>
          {isWorking && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void start(() => stopChat(helper.id, helper.run)).then(onChanged)}>
              {t('chat.details.stop')}
            </QuietButton>
          )}
          {!isWorking && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void start(() => resume(helper.id)).then(onChanged)}>
              {t('chat.details.goOn')}
            </QuietButton>
          )}
        </Buttons>
      )}
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
    </Card>
  );
}

const rank: Record<MarkState, number> = {
  'needs-you': 0, working: 1, paused: 2, failed: 3, open: 4, stopped: 4, done: 4,
};

/** The helpers of this chat, those that need somebody first. A press shows the helper's own chat. */
export function Helpers({ copy }: { copy: ServerCopy<ChatHelper[]> }) {
  const { t } = useI18n();
  if (!copy.value?.length && (copy.refused || !copy.problem)) return null;
  const helpers = (copy.value ?? []).toSorted((left, right) =>
    rank[markOfChat(left)] - rank[markOfChat(right)] || right.createdAt - left.createdAt);
  return (
    <Section title={t('chat.details.helpers', { count: helpers.length })} section="helpers">
      <Waiting copy={copy} />
      <LongList
        items={helpers}
        render={helper => <li key={helper.id}><HelperCard helper={helper} onChanged={copy.reload} /></li>}
      />
    </Section>
  );
}

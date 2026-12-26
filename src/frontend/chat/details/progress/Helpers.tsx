'use client';

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { waitingWords } from '@/frontend/utils/waitingWords';
import { chatStateOf, nameOfHelper, type ChatHelper } from '@/shared/types/chatPage';
import { sayStep } from '@/shared/utils/stepLineOf';
import { problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { Buttons, Card, LongList, Section, Took, Trouble, Waiting, type MarkState } from '../pieces';
import { useDetails } from '../place';
import { useDoing } from '../useDoing';
import { hasNothing, type ServerCopy } from '../useServerCopy';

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

export function HelperCard({ helper, says, onChanged }: { helper: ChatHelper; says?: string; onChanged: () => void }) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const { stopChat } = useChatActions();
  const { openItem } = useDetails();
  const { isBusy, problem, start } = useDoing();
  const notStopped = useChatStore(({ problems }) => problems.get(problemId('stop', helper.id)));
  const isStopping = useChatStore(({ doing }) => doing.get(helper.id) === 'stopping');
  const state = markOfChat(helper);
  const isWorking = goesOn(state);
  const facts = [
    says,
    waitingWords(helper, i18n) ?? (isWorking && helper.activity ? sayStep(helper.activity, t, true) : t(`chat.details.state.${state}`)),
    helper.machine && t('chat.details.onMachine', { machine: helper.machine }),
    helper.children.length > 0 && tp('chat.details.helperCount', helper.children.length),
  ];
  return (
    <Card
      state={state}
      title={nameOfHelper(helper)}
      detail={facts.filter(Boolean).join(' · ')}
      side={<Took from={helper.createdAt} to={isWorking ? undefined : helper.finishedAt ?? helper.updatedAt} />}
      onOpen={() => openItem({ kind: 'chat', id: helper.id, title: nameOfHelper(helper) })}
    >
      {(isWorking || canResume(helper)) && (
        <Buttons>
          {isWorking && (
            <QuietButton size="small" disabled={isStopping} onClick={() => void stopChat(helper.id).then(onChanged)}>
              {t(isStopping ? 'chat.talk.stopping' : 'chat.details.stop')}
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
      {notStopped && <Trouble says={t(notStopped.key)} detail={notStopped.detail} />}
    </Card>
  );
}

const rank: Record<MarkState, number> = {
  'needs-you': 0, working: 1, paused: 2, failed: 3, open: 4, stopped: 4, done: 4,
};

/** Those that need somebody come first, but no card moves away while somebody points at the list. */
function useOrder(helpers: readonly ChatHelper[]) {
  const [isPointedAt, setPointedAt] = useState(false);
  const [order, setOrder] = useState<readonly string[]>([]);
  const sorted = helpers.toSorted((left, right) =>
    rank[markOfChat(left)] - rank[markOfChat(right)] || right.createdAt - left.createdAt);
  const wanted = sorted.map(({ id }) => id);
  if (!isPointedAt && wanted.join() !== order.join()) setOrder(wanted);
  const placeOf = ({ id }: ChatHelper) => order.includes(id) ? order.indexOf(id) : order.length;
  return {
    inOrder: isPointedAt ? sorted.toSorted((left, right) => placeOf(left) - placeOf(right)) : sorted,
    pointer: { onPointerEnter: () => setPointedAt(true), onPointerLeave: () => setPointedAt(false) },
  };
}

const none: readonly ChatHelper[] = [];

/** The rows go on with the words of the server, so they are newer than what was read. */
export function useNewestRows(helpers: readonly ChatHelper[]): readonly ChatHelper[] {
  const rows = useChatStore(state => helpers.map(({ id }) => state.rows.get(id)));
  return helpers.map((helper, index) => ({ ...rows[index] ?? helper, children: helper.children }));
}

/** The helpers of this chat, those that need somebody first. A press shows the helper's own chat. */
export function Helpers({ copy }: { copy: ServerCopy<ChatHelper[]> }) {
  const { t } = useI18n();
  const helpers = useNewestRows(copy.value ?? none);
  const { inOrder, pointer } = useOrder(helpers);
  if (hasNothing(copy)) return null;
  return (
    <Section title={t('chat.details.helpers', { count: helpers.length })} section="helpers">
      <Waiting copy={copy} />
      <div {...pointer}>
        <LongList
          items={inOrder}
          render={helper => <li key={helper.id}><HelperCard helper={helper} onChanged={copy.reload} /></li>}
        />
      </div>
    </Section>
  );
}

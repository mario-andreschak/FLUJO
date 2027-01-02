'use client';

import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { waitingWords } from '@/frontend/utils/waitingWords';
import { chatStateOf, nameOfHelper, type ChatHelper } from '@/shared/types/chatPage';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { sayStep } from '@/frontend/utils/shippedApps';
import { problemId } from '../../store';
import { useChatActions, useChatStore, useStuckHelpers } from '../../store/react';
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

interface HelperCardProps {
  helper: ChatHelper;
  says?: string;
  /** It goes on when its team does. */
  isInTeam?: boolean;
  onChanged: () => void;
}

export function HelperCard({ helper, says, isInTeam = false, onChanged }: HelperCardProps) {
  const i18n = useI18n();
  const { t, tp } = i18n;
  const { stopChat, letHelpersGoOn } = useChatActions();
  const { openItem } = useDetails();
  const { isBusy, problem, start } = useDoing();
  const notStopped = useChatStore(({ problems }) => problems.get(problemId('stop', helper.id)));
  const isStopping = useChatStore(({ doing }) => doing.get(helper.id) === 'stopping');
  const state = markOfChat(helper);
  const isWorking = goesOn(state);
  const canGoOn = !isWorking && !isInTeam && canResume(helper);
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
      {(isWorking || canGoOn) && (
        <Buttons>
          {isWorking && (
            <QuietButton size="small" disabled={isStopping} onClick={() => void stopChat(helper.id, helper.run).then(onChanged)}>
              {t(isStopping ? 'chat.talk.stopping' : 'chat.details.stop')}
            </QuietButton>
          )}
          {canGoOn && (
            <QuietButton size="small" disabled={isBusy} onClick={() => void start(() => letHelpersGoOn(helper.id, 'this')).then(onChanged)}>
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

function AllGoOn({ chatId, onChanged }: { chatId: string; onChanged: () => void }) {
  const { t, formatNumber } = useI18n();
  const { letHelpersGoOn } = useChatActions();
  const { isBusy, problem, start } = useDoing();
  const stuck = useStuckHelpers(chatId);
  return (
    <>
      {stuck > 0 && (
        <Buttons>
          <QuietButton size="small" disabled={isBusy} onClick={() => void start(() => letHelpersGoOn(chatId, 'all')).then(onChanged)}>
            {t('chat.talk.allGoOn', { count: formatNumber(stuck) })}
          </QuietButton>
        </Buttons>
      )}
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
    </>
  );
}

/** The helpers of this chat, those that need somebody first. A press shows the helper's own chat. */
export function Helpers({ chatId, copy, teams = [] }: { chatId: string; copy: ServerCopy<ChatHelper[]>; teams?: readonly UltrateamView[] }) {
  const { t } = useI18n();
  const helpers = useNewestRows(copy.value ?? none);
  const { inOrder, pointer } = useOrder(helpers);
  const inTeams = new Set(teams.flatMap(({ members }) => members.map(({ childConversationId }) => childConversationId)));
  if (hasNothing(copy)) return null;
  return (
    <Section title={t('chat.details.helpers', { count: helpers.length })} section="helpers">
      <Waiting copy={copy} />
      <AllGoOn chatId={chatId} onChanged={copy.reload} />
      <div {...pointer}>
        <LongList
          items={inOrder}
          render={helper => <li key={helper.id}><HelperCard helper={helper} isInTeam={inTeams.has(helper.id)} onChanged={copy.reload} /></li>}
        />
      </div>
    </Section>
  );
}

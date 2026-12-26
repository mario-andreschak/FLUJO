'use client';

import { useState } from 'react';
import { chatPath, defaultOpenWindow, openMachine, reserveWindow } from '@/frontend/components/Fleet/openMachine';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { useFleetAction } from '@/frontend/components/Fleet/useFleetAction';
import { CutText, MenuButton, QuietButton } from '@/frontend/components/ui';
import { offerToastPlace } from '@/frontend/components/ui/toastPlace';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { machineInId, MISSING, placeThere, type MatterMachine } from '@/shared/types/chatPage';
import type { FleetProblem } from '@/shared/types/fleet';
import { mattersOf } from './store';
import { useChatStore } from './store/react';
import { MatterCard } from './talk/cards/MatterCard';
import { TalkNotice } from './talk/TalkNotice';
import { useSeen } from './useSeen';
import { sayAnswer, timeWords, useStartOfToday } from './store/timeWords';
import styles from './ChatPage.module.css';

/**
 * A chat on a linked machine: what waits there for the person is answered here, everything else happens there. What is
 * missing stands here too, here or on a linked machine: it has no chat at all.
 */
export function ChatElsewhere({ chatId }: { chatId: string }) {
  const machineId = machineInId(chatId);
  const i18n = useI18n();
  const { t } = i18n;
  const today = useStartOfToday();
  const actions = useFleetAction();
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const row = useChatStore(({ rows }) => rows.get(chatId));
  const [known, setKnown] = useState(row);
  if (row && row !== known) setKnown(row);
  useSeen(machineId && chatId);
  const matters = useChatStore(state => mattersOf(state, chatId));
  const isLoaded = useChatStore(state => state.mattersLoaded);
  const open = matters.filter(({ answeredAt }) => answeredAt === undefined);
  const isMissing = placeThere(machineId ? chatId : `~${chatId}`).id.startsWith(`${MISSING}~`);
  const answered = matters.find(({ answeredAt }) => answeredAt !== undefined)?.machine;

  const sayWhere = (machine: MatterMachine | undefined) => {
    const name = machine?.name ?? known?.machine ?? t('chat.elsewhere.otherMachine');
    if (machine?.knownAt === undefined) return isMissing ? undefined : t('chat.elsewhere.isOn', { machine: name });
    return t(machine.isAsleep ? 'chat.elsewhere.asleep' : 'chat.elsewhere.away', { machine: name, time: timeWords(machine.knownAt, today, i18n) });
  };
  const openThere = async (machineId: string) => {
    setProblem(null);
    const { id, workspace } = placeThere(chatId);
    setProblem(await openMachine(actions, chatId, machineId, reserveWindow(), defaultOpenWindow, chatPath(id, workspace)));
  };

  return (
    <div className={styles.chat}>
      <header className={styles.head}>
        <MenuButton />
        {known && <h1 className={styles.title}><CutText variant="h3">{nameOfRow(known, t)}</CutText></h1>}
      </header>
      <TalkNotice chatId={chatId} />
      <div className={styles.cards}>
        <div>
          {open.map(matter => <MatterCard key={matter.id} matter={matter} />)}
          <p role="status" className={styles.quiet}>
            {answered ? sayAnswer(answered, i18n) : isLoaded && !open.length && t(isMissing ? 'chat.missing.solved' : 'chat.elsewhere.nothing')}
          </p>
        </div>
      </div>
      <div ref={offerToastPlace} className={styles.messages} />
      {machineId && (
        <footer className={styles.elsewhere}>
          {problem && <FleetProblemAlert dense problem={problem} />}
          {(isLoaded || known) && <p>{sayWhere(open[0]?.machine)}</p>}
          <QuietButton disabled={actions.isPending(chatId)} onClick={() => void openThere(machineId)}>{t('chat.elsewhere.open')}</QuietButton>
        </footer>
      )}
    </div>
  );
}

'use client';

import { useCallback, useState } from 'react';
import { defaultOpenWindow, openMachine, reserveWindow } from '@/frontend/components/Fleet/openMachine';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { pathThere } from '@/frontend/components/Fleet/page/thereLinks';
import { useFleetAction } from '@/frontend/components/Fleet/useFleetAction';
import { CutText, MenuButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetProblem } from '@/shared/types/fleet';
import { mattersOf } from './store';
import { useChatActions, useChatStore } from './store/react';
import { MatterCard } from './talk/cards/MatterCard';
import { ReadingColumn } from './talk/ReadingColumn';
import { TalkNotice } from './talk/TalkNotice';
import type { TalkSlot } from './talk/types';
import { timeWords, useStartOfToday } from './store/timeWords';
import styles from './ChatPage.module.css';

const nothing = () => undefined;
const nothingUnfolded: ReadonlySet<string> = new Set();
const renderSlot = (slot: TalkSlot) => slot.kind === 'matter' && <MatterCard matter={slot.matter} />;

/** A chat on a linked machine: what waits there for the person is answered here, everything else happens there. */
export function ChatElsewhere({ chatId, machineId }: { chatId: string; machineId: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const today = useStartOfToday();
  const { unfold } = useChatActions();
  const actions = useFleetAction();
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const row = useChatStore(({ rows }) => rows.get(chatId));
  const [known, setKnown] = useState(row);
  if (row && row !== known) setKnown(row);
  const matters = useChatStore(state => mattersOf(state, chatId));
  const isNothing = useChatStore(state => state.mattersLoaded) && !matters.length;
  const unfolded = useChatStore(state => state.unfolded.get(chatId)) ?? nothingUnfolded;
  const onUnfold = useCallback((id: string, isOpen: boolean) => unfold(chatId, id, isOpen), [unfold, chatId]);

  const machine = known?.machine ?? t('chat.elsewhere.otherMachine');
  const knownAt = matters.length ? known?.elsewhere?.knownAt : undefined;
  const open = async () => {
    setProblem(null);
    const path = pathThere('chats', chatId.slice(machineId.length + 1));
    setProblem(await openMachine(actions, chatId, machineId, reserveWindow(), defaultOpenWindow, path));
  };

  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <MenuButton />
        {known && <CutText component="h1" variant="h3">{known.title}</CutText>}
      </header>
      <TalkNotice chatId={chatId} />
      <div className={styles.talk}>
        <ReadingColumn
          pages={[]}
          matters={matters}
          unfolded={unfolded}
          renderSlot={renderSlot}
          end={isNothing && <p className={styles.quiet}>{t('chat.elsewhere.nothing')}</p>}
          onReadBefore={nothing}
          onReadAfter={nothing}
          onReadAround={nothing}
          onReadNewest={nothing}
          onLetGo={nothing}
          onPlace={nothing}
          onSeen={nothing}
          onUnfold={onUnfold}
          onAction={nothing}
        />
      </div>
      <footer className={styles.elsewhere}>
        {problem && <FleetProblemAlert dense problem={problem} />}
        <p>
          {knownAt === undefined
            ? t('chat.elsewhere.isOn', { machine })
            : t('chat.elsewhere.away', { machine, time: timeWords(knownAt, today, i18n) })}
        </p>
        <QuietButton disabled={actions.isPending(chatId)} onClick={() => void open()}>{t('chat.elsewhere.open')}</QuietButton>
      </footer>
    </div>
  );
}

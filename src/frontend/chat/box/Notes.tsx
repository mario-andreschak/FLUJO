'use client';

import CloseRounded from '@mui/icons-material/CloseRounded';
import { IconButton } from '@mui/material';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { problemId, type ProblemAbout } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import styles from './Above.module.css';

export interface Note {
  title: string;
  lines?: readonly string[];
  /** Why it did not work. */
  reason?: string;
  /** What did not work, where it is not a command. */
  says?: string;
  isBad?: boolean;
  link?: { text: string; href: string };
  act?: { text: string; onPress: () => void };
}

function NoteView({ note: { title, lines = [], reason, says, isBad, link, act }, onClose }: { note: Note; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className={styles.note} role="status" data-bad={isBad || undefined}>
      <div className={styles.noteWords}>
        <p className={styles.noteTitle}>{title}</p>
        {lines.map((line, index) => <p key={index}>{line}</p>)}
        {reason && <div><Reason says={says ?? t('chat.slash.failed')} fold={t('chat.page.errorDetails')}>{reason}</Reason></div>}
      </div>
      {act && <QuietButton className={styles.act} onClick={act.onPress}>{act.text}</QuietButton>}
      {link && <QuietButton className={styles.act} href={link.href}>{link.text}</QuietButton>}
      <IconButton className={styles.icon} aria-label={t('ui.close')} title={t('ui.close')} onClick={onClose}>
        <CloseRounded />
      </IconButton>
    </div>
  );
}

interface NotesProps {
  box: string;
  note: Note | undefined;
  onCloseNote: () => void;
}

/** What the box has to say: the answer of a command, or what did not work. */
export function Notes({ box, note, onCloseNote }: NotesProps) {
  const { t } = useI18n();
  const store = useChatActions();
  const abouts: Array<[ProblemAbout, string | undefined]> = [
    ['draft', box], ['device', undefined], ['setup', box], ['stop', box], ['message', box],
  ];
  const problems = useChatStore(state => abouts.map(([about, id]) => state.problems.get(problemId(about, id))));
  return (
    <>
      {note && <NoteView note={note} onClose={onCloseNote} />}
      {problems.map((problem, index) => {
        if (!problem) return null;
        const [about, id] = abouts[index];
        return (
          <NoteView
            key={problemId(about, id)}
            note={{ title: t(problem.key as TranslationKey), isBad: true }}
            onClose={() => store.dismissProblem(about, id)}
          />
        );
      })}
    </>
  );
}

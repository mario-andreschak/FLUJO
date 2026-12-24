import isEqual from 'lodash/isEqual';
import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { ChatProblem, ProblemAbout } from '../store/state';
import { useChatActions, useChatStore } from '../store/react';
import type { ListView } from './listView';
import styles from './ListHead.module.css';

const ofTheList = ['list', 'rename', 'marks', 'delete', 'restore', 'copy', 'stop', 'helpers'] satisfies ProblemAbout[];

function Problem({ chat, problem, onDismiss }: { chat?: string; problem: ChatProblem; onDismiss: () => void }) {
  const { t } = useI18n();
  const [detailed, setDetailed] = useState(false);
  return (
    <div className={styles.problem} role="alert">
      {chat && <strong>{chat}</strong>}
      <p>{t(problem.key as TranslationKey)}</p>
      {detailed && <p>{problem.detail}</p>}
      <div>
        {problem.detail && !detailed && (
          <QuietButton size="small" onClick={() => setDetailed(true)}>{t('chat.list.details')}</QuietButton>
        )}
        <QuietButton size="small" onClick={onDismiss}>{t('ui.close')}</QuietButton>
      </div>
    </div>
  );
}

/** What did not work, with the name of the chat it is about. */
export function ListProblems() {
  const { dismissProblem } = useChatActions();
  const problems = useChatStore(state => state.problems);
  const rows = useChatStore(state => state.rows);
  const shown = ofTheList.flatMap(about => [...problems]
    .filter(([id]) => id === about || id.startsWith(`${about}:`))
    .map(([id, problem]) => ({ about, id: id.slice(about.length + 1) || undefined, problem })));
  if (!shown.length) return null;
  return (
    <div className={styles.problems}>
      {shown.map(({ about, id, problem }) => (
        <Problem
          key={`${about} ${id}`}
          chat={id && rows.get(id)?.title}
          problem={problem}
          onDismiss={() => dismissProblem(about, id)}
        />
      ))}
    </div>
  );
}

/** Above the chats: which ones they are, when these are not all. */
export function FoundNote({ view }: { view: ListView }) {
  const { t, tp } = useI18n();
  const list = useChatStore(state => state.list);
  const isKnown = list.loaded && isEqual(list.query, view.query);
  const found = isKnown ? tp('chat.list.found', list.total) : t('chat.list.reading');
  const name = { active: '', all: '', archived: t('chat.list.menu.archived'), deleted: t('chat.list.menu.deleted') };

  return (
    <div role="status">
      {!view.isWhole && (
        <div className={styles.found}>
          <span>{[name[view.filter.view ?? 'active'], found].filter(Boolean).join(' · ')}</span>
          {view.text === undefined && (
            <QuietButton size="small" onClick={view.showEverything}>{t('chat.list.filter.clear')}</QuietButton>
          )}
        </div>
      )}
    </div>
  );
}

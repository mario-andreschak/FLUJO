import { useState } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { ChatProblem, ProblemAbout } from '../store/state';
import { useChatActions, useChatStore } from '../store/react';
import type { ListView } from './listView';
import styles from './ListHead.module.css';

const ofTheList = ['list', 'rename', 'marks', 'delete', 'restore', 'copy', 'stop'] satisfies ProblemAbout[];

function Problem({ problem, onDismiss }: { problem: ChatProblem; onDismiss: () => void }) {
  const { t } = useI18n();
  const [detailed, setDetailed] = useState(false);
  return (
    <div className={styles.problem} role="alert">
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

/** Above the chats: what did not work, and what the list shows when it does not show everything. */
export function ListNotes({ view }: { view: ListView }) {
  const { t, tp } = useI18n();
  const { dismissProblem } = useChatActions();
  const list = useChatStore(state => state.list);
  const problems = useChatStore(state => state.problems);
  const shown = ofTheList.flatMap(about => [...problems]
    .filter(([id]) => id === about || id.startsWith(`${about}:`))
    .map(([id, problem]) => ({ about, id: id.slice(about.length + 1) || undefined, problem })));
  const isKnown = list.loaded && list.query === view.query;
  const found = isKnown ? tp('chat.list.found', list.total) : t('chat.list.reading');
  const name = { active: '', all: '', archived: t('chat.list.menu.archived'), deleted: t('chat.list.menu.deleted') };

  return (
    <>
      {shown.map(({ about, id, problem }) => (
        <Problem key={`${about} ${id}`} problem={problem} onDismiss={() => dismissProblem(about, id)} />
      ))}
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
    </>
  );
}

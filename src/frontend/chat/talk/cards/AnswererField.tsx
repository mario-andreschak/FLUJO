'use client';

import { useCallback, useEffect, useState } from 'react';
import { ListSubheader, MenuItem } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { problemOf, type ChatProblem } from '../../store';
import { useChatActions } from '../../store/react';
import { Trouble } from '../Trouble';

export type Answerer = ChatSetup['answerer'];

/** The AIs and agents that can be chosen, read once for all fields that offer them. */
export function useAnswerers() {
  const { answerers } = useChatActions();
  const [known, setKnown] = useState<readonly Answerer[]>([]);
  const [problem, setProblem] = useState<ChatProblem>();
  const read = useCallback(() => answerers().then(list => {
    setKnown(list);
    setProblem(undefined);
  }, error => setProblem({ ...problemOf(error), key: 'chat.card.answerersNotLoaded' })), [answerers]);
  useEffect(() => { void read(); }, [read]);
  return { known, problem, read };
}

interface AnswererFieldProps {
  offered: ReturnType<typeof useAnswerers>;
  label: string;
  chosen: Answerer | undefined;
  /** What nothing chosen means. */
  nobody: string;
  onChoose: (answerer: Answerer | undefined) => void;
}

/** Who answers: a connected AI or an agent. */
export function AnswererField({ offered: { known, problem, read }, label, chosen, nobody, onChoose }: AnswererFieldProps) {
  const { t } = useI18n();
  const group = (kinds: ReadonlyArray<Answerer['kind']>, name: string) => {
    const members = known.filter(({ kind }) => kinds.includes(kind));
    return members.length
      ? [
          <ListSubheader key={name}>{name}</ListSubheader>,
          ...members.map(({ kind, id, name: member }) => (
            <MenuItem key={`${kind}:${id}`} value={`${kind}:${id}`}>{member}</MenuItem>
          )),
        ]
      : [];
  };
  return (
    <div style={{ minWidth: 0 }}>
      <Field
        select
        label={label}
        value={chosen ? `${chosen.kind}:${chosen.id}` : ''}
        slotProps={{ select: { displayEmpty: true } }}
        onChange={event => onChoose(known.find(({ kind, id }) => `${kind}:${id}` === event.target.value))}
      >
        <MenuItem value="">{nobody}</MenuItem>
        {group(['ai', 'choice'], t('chat.card.ais'))}
        {group(['agent', 'memory'], t('chat.card.agents'))}
      </Field>
      <Trouble problem={problem} onAgain={() => void read()} />
    </div>
  );
}

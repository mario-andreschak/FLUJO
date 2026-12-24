'use client';

import { useEffect, useState } from 'react';
import { ListSubheader, MenuItem } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useChatActions } from '../../store/react';

export type Answerer = ChatSetup['answerer'];

interface AnswererFieldProps {
  label: string;
  chosen: Answerer | undefined;
  /** What nothing chosen means. */
  nobody: string;
  onChoose: (answerer: Answerer | undefined) => void;
}

/** Who answers: a connected AI or an agent. */
export function AnswererField({ label, chosen, nobody, onChoose }: AnswererFieldProps) {
  const { t } = useI18n();
  const { answerers } = useChatActions();
  const [known, setKnown] = useState<readonly Answerer[]>([]);
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let isWanted = true;
    answerers().then(
      list => { if (isWanted) setKnown(list); },
      () => { if (isWanted) setProblem(t('chat.card.answerersNotLoaded')); },
    );
    return () => { isWanted = false; };
  }, [answerers, t]);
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
    <Field
      select
      label={label}
      error={problem}
      value={chosen ? `${chosen.kind}:${chosen.id}` : ''}
      slotProps={{ select: { displayEmpty: true } }}
      onChange={event => onChoose(known.find(({ kind, id }) => `${kind}:${id}` === event.target.value))}
    >
      <MenuItem value="">{nobody}</MenuItem>
      {group(['ai'], t('chat.card.ais'))}
      {group(['agent', 'memory', 'choice'], t('chat.card.agents'))}
    </Field>
  );
}

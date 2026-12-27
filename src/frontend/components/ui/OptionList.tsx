'use client';

import { Fragment, useEffect, useRef, type KeyboardEvent } from 'react';
import CheckRounded from '@mui/icons-material/CheckRounded';
import type { Option } from './options';
import styles from './OptionList.module.css';

export const optionId = (listId: string, index: number) => `${listId}-${index}`;

interface OptionListProps {
  id: string;
  label: string;
  options: readonly Option[];
  marked: number;
  onMark: (optionId: string) => void;
  /** Without a text field the list itself has the focus and gets the keys. */
  onKeyDown?: (event: KeyboardEvent) => void;
}

/** Options for a text field that keeps the focus: the field names the marked one with `aria-activedescendant`. */
export function OptionList({ id, label, options, marked, onMark, onKeyDown }: OptionListProps) {
  const list = useRef<HTMLUListElement>(null);
  const markedId = options[marked]?.id;
  useEffect(() => {
    const outer = list.current;
    const choice = outer?.querySelector('[data-marked]');
    if (!outer || !choice) return;
    const listEdge = outer.getBoundingClientRect();
    const choiceEdge = choice.getBoundingClientRect();
    if (choiceEdge.top < listEdge.top || choiceEdge.bottom > listEdge.bottom) choice.scrollIntoView({ block: 'nearest' });
  }, [markedId]);
  const hasFocus = onKeyDown !== undefined;
  useEffect(() => {
    if (hasFocus) list.current?.focus();
  }, [hasFocus]);
  return (
    <ul
      ref={list}
      id={id}
      role="listbox"
      aria-label={label}
      className={styles.list}
      tabIndex={hasFocus ? 0 : undefined}
      aria-activedescendant={hasFocus && options.length ? optionId(id, marked) : undefined}
      onKeyDown={onKeyDown}
    >
      {options.map((option, index) => {
        const { name, note, icon, group, reason, isChosen, pick } = option;
        return (
          <Fragment key={option.id}>
            {group && group !== options[index - 1]?.group && <li role="presentation" className={styles.group}>{group}</li>}
            <li
              id={optionId(id, index)}
              role="option"
              aria-selected={isChosen ?? index === marked}
              aria-disabled={reason ? true : undefined}
              data-marked={index === marked || undefined}
              className={styles.option}
              onPointerDown={event => event.preventDefault()}
              onPointerMove={() => { if (index !== marked) onMark(option.id); }}
              onClick={() => { if (!reason) pick(); }}
            >
              {icon && <span className={styles.icon} aria-hidden="true">{icon}</span>}
              <span className={styles.words}>
                <span className={styles.name}>{name}</span>
                {(reason ?? note) && <span className={styles.note}>{reason ?? note}</span>}
              </span>
              {isChosen && <CheckRounded className={styles.chosen} fontSize="small" aria-hidden="true" />}
            </li>
          </Fragment>
        );
      })}
    </ul>
  );
}

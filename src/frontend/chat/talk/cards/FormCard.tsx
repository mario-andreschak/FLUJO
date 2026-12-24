'use client';

import { useMemo, useState } from 'react';
import {
  elicitationContentOf, elicitationErrors, elicitationFieldsOf, initialElicitationValues,
  type ElicitationContent, type ElicitationField, type ElicitationValue,
} from '@/frontend/components/Chat/elicitationForm';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterAnswer, MatterOptions } from '@/shared/types/chatPage';
import { isSecretEnvVar } from '@/utils/shared/common';
import type { HumanField } from '@/utils/shared/humanStep';
import { AskCard } from './Card';
import { Deadline } from './Deadline';
import { FormField } from './FormField';
import { useMatter, useTyped } from './matterCards';

const kinds = {
  text: 'text', longText: 'text', number: 'number', integer: 'integer', boolean: 'boolean',
  choice: 'select', multiChoice: 'multiselect',
} as const satisfies Record<HumanField['type'], ElicitationField['kind']>;

function fieldOf({ name, label, type, required = false, options, min, max, maxLength }: HumanField): ElicitationField {
  return {
    key: name, label: label || name, kind: kinds[type], required, minimum: min, maximum: max, maxLength,
    options: options?.map(value => ({ value, label: value })),
  };
}

type Secrets = Record<string, ElicitationValue>;
/** Passwords stay in this window and go with their matter. */
const secretsOf = new WeakMap<Matter, Secrets>();

interface FormProps {
  matter: Matter;
  title: string;
  why?: string;
  fields: readonly ElicitationField[];
  /** Keys of the fields for longer texts. */
  long?: readonly string[];
  /** Until when it waits. */
  until?: string;
  answerOf: (content: ElicitationContent) => MatterAnswer;
}

function Form({ matter, title, why, fields, long, until, answerOf }: FormProps) {
  const { t } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const [kept, keep] = useTyped(matter, () => initialElicitationValues(fields));
  const [secrets, setSecrets] = useState<Secrets>(() => secretsOf.get(matter) ?? {});
  const values = { ...kept, ...secrets };
  const change = ({ key, label }: ElicitationField, value: ElicitationValue) => {
    if (!isSecretEnvVar(key) && !isSecretEnvVar(label)) return keep({ ...kept, [key]: value });
    const next = { ...secrets, [key]: value };
    secretsOf.set(matter, next);
    setSecrets(next);
  };
  const [hasTried, setTried] = useState(false);
  const errors = elicitationErrors(fields, values);
  const send = () => {
    if (Object.keys(errors).length === 0) answer(answerOf(elicitationContentOf(fields, values)));
    else setTried(true);
  };
  const no = ['decline', 'cancel'].find(offers);
  return (
    <AskCard
      from={from}
      title={title}
      why={why}
      problem={problem}
      onSubmit={send}
      buttons={(
        <>
          <MainButton type="submit">{t('chat.card.send')}</MainButton>
          {no && <QuietButton onClick={() => answer({ action: no })}>{t('chat.card.dontAnswer')}</QuietButton>}
        </>
      )}
    >
      <Deadline at={until} />
      {fields.map(field => (
        <FormField
          key={field.key}
          field={field}
          isLong={long?.includes(field.key) ?? false}
          value={values[field.key]}
          error={hasTried && errors[field.key]
            ? t(`chat.elicitation.error.${errors[field.key]}`, {
                min: field.minimum ?? field.minLength ?? field.minItems ?? '',
                max: field.maximum ?? field.maxLength ?? field.maxItems ?? '',
              })
            : undefined}
          onChange={value => change(field, value)}
        />
      ))}
    </AskCard>
  );
}

/** An app needs something from the person. */
export function FormCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { app } = (matter.options ?? {}) as MatterOptions['form'];
  const fields = useMemo(() => elicitationFieldsOf(matter.schema), [matter.schema]);
  return (
    <Form
      matter={matter}
      title={app ? t('chat.card.appAsks', { app }) : t('chat.card.someAppAsks')}
      why={matter.text}
      fields={fields}
      answerOf={content => ({ action: 'submit', content })}
    />
  );
}

/** A step of an agent waits for answers of the person, or for a text they may change first. */
export function TaskFormCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { mode, fields = [], candidate = '', digest, expiresAt } = matter.options as MatterOptions['task'];
  const asked = useMemo(() => mode === 'edit'
    ? [{ key: 'text', label: t('chat.card.changeText'), kind: 'text' as const, required: true, defaultValue: candidate }]
    : fields.map(fieldOf), [mode, fields, candidate, t]);
  return (
    <Form
      matter={matter}
      title={matter.title || matter.text}
      why={matter.title ? matter.text : undefined}
      fields={asked}
      until={expiresAt}
      long={mode === 'edit' ? ['text'] : fields.filter(({ type }) => type === 'longText').map(({ name }) => name)}
      answerOf={content => ({ action: 'submit', digest, value: mode === 'edit' ? content.text : content })}
    />
  );
}

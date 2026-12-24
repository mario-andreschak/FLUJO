'use client';

import { useState } from 'react';
import { Box, FormHelperText, Stack } from '@mui/material';
import { Field, Fold, MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { HUMAN_FIELD_TYPES, MAX_HUMAN_FIELDS, humanStepIssues, type HumanField, type HumanFieldType } from '@/utils/shared/humanStep';
import { moved } from '../stepEdits';
import { CheckedField, Choice, Group, Toggle } from './parts';

const isFine = (question: HumanField) => humanStepIssues({ mode: 'input', prompt: '?', fields: [question] }).length === 0;

const linesOf = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean);

/** What a person is asked to fill in. */
export default function PersonQuestions({ questions, onChange }: { questions: readonly HumanField[]; onChange: (questions: HumanField[]) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<number>();
  const replace = (index: number, change: Partial<HumanField>) => onChange(questions.map((question, at) => {
    if (at !== index) return question;
    return Object.fromEntries(Object.entries({ ...question, ...change }).filter(([, value]) => value !== undefined)) as unknown as HumanField;
  }));
  const add = () => {
    const names = new Set(questions.map(({ name }) => name));
    let number = questions.length + 1;
    while (names.has(`answer${number}`)) number += 1;
    onChange([...questions, { name: `answer${number}`, type: 'text' }]);
    setOpen(questions.length);
  };
  const changeType = (index: number, type: HumanFieldType) => replace(index, {
    type,
    options: type === 'choice' || type === 'multiChoice' ? questions[index].options ?? [] : undefined,
    min: type === 'number' || type === 'integer' ? questions[index].min : undefined,
    max: type === 'number' || type === 'integer' ? questions[index].max : undefined,
  });

  return (
    <Group title={t('flows.human.fieldsTitle')}>
      <Stack spacing={1}>
        {questions.map((question, index) => {
          const { name, label, type } = question;
          const title = label || t('flows.human.fieldRow', { number: index + 1 });
          const isTwice = questions.some((other, at) => at !== index && other.name === name);
          const isNumber = type === 'number' || type === 'integer';
          return (
            <Box key={index} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Fold title={title} open={open === index} onToggle={() => setOpen(open === index ? undefined : index)}>
                  <Stack spacing={2}>
                    <Field label={t('flows.human.fieldLabel')} value={label ?? ''} onChange={event => replace(index, { label: event.target.value || undefined })} />
                    <Choice label={t('flows.human.fieldType')} value={type} options={HUMAN_FIELD_TYPES.map(value => ({ value, label: t(`flows.human.fieldType.${value}`) }))} onChange={next => changeType(index, next)} />
                    {(type === 'choice' || type === 'multiChoice') && (
                      <CheckedField<string[]>
                        label={t('flows.human.fieldOptions')}
                        help={t('flows.human.fieldOptionsHelp')}
                        wrong={t('agentEdit.person.choicesNeeded')}
                        multiline
                        minRows={2}
                        shown={(question.options ?? []).join('\n')}
                        read={text => isFine({ name: 'x', type, options: linesOf(text) }) ? linesOf(text) : null}
                        onChange={options => replace(index, { options })}
                      />
                    )}
                    {isNumber && (['min', 'max'] as const).map(end => (
                      <CheckedField<{ number: number | undefined }>
                        key={end}
                        label={t(end === 'min' ? 'flows.human.fieldMin' : 'flows.human.fieldMax')}
                        wrong={t('agentEdit.person.numberNeeded')}
                        shown={question[end] === undefined ? '' : String(question[end])}
                        read={text => {
                          const number = text.trim() ? Number(text) : undefined;
                          return isFine({ ...question, name: 'x', [end]: number }) ? { number } : null;
                        }}
                        onChange={({ number }) => replace(index, { [end]: number })}
                      />
                    ))}
                    <CheckedField<string>
                      label={t('flows.human.fieldName')}
                      help={t('flows.human.fieldNameHelp')}
                      wrong={t('agentEdit.saved.wrongName')}
                      shown={name}
                      read={text => isFine({ name: text.trim(), type: 'text' }) && !questions.some((other, at) => at !== index && other.name === text.trim()) ? text.trim() : null}
                      onChange={next => replace(index, { name: next })}
                    />
                    <Toggle label={t('flows.human.fieldRequired')} checked={question.required === true} onChange={isOn => replace(index, { required: isOn || undefined })} />
                  </Stack>
                </Fold>
                {(isTwice || !isFine(question)) && open !== index && <FormHelperText error>{t('agentEdit.person.questionUnfinished')}</FormHelperText>}
              </Box>
              <MoreMenu label={t('agentEdit.moreFor', { name: title })} items={[
                ...(index > 0 ? [{ key: 'up', label: t('flows.human.moveUp'), onSelect: () => onChange(moved(questions, index, index - 1)) }] : []),
                ...(index < questions.length - 1 ? [{ key: 'down', label: t('flows.human.moveDown'), onSelect: () => onChange(moved(questions, index, index + 1)) }] : []),
                { key: 'remove', label: t('flows.human.removeField'), onSelect: () => { setOpen(undefined); onChange(questions.filter((_, at) => at !== index)); } },
              ]} />
            </Box>
          );
        })}
      </Stack>
      {questions.length < MAX_HUMAN_FIELDS && <QuietButton onClick={add} sx={{ alignSelf: 'flex-start' }}>{t('flows.human.addField')}</QuietButton>}
      {!questions.length && <FormHelperText error>{t('flows.human.issue.noFields')}</FormHelperText>}
    </Group>
  );
}

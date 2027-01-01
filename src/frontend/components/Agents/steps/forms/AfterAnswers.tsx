'use client';

import { Alert, MenuItem, Stack } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Group, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import type { HumanRoute, HumanStepProperties } from '@/utils/shared/humanStep';
import { useAgentEditor, useStep } from '../editor';
import { answersOf, stepsBefore } from '../stepTree';
import { stepName } from '../stepWords';
import { useGoals } from '../useGoals';
import { afterAnswerOf, linesBothWays, separateLines, setAfterAnswer } from '../wayEdits';
import { answersInWords, leadsToInWords } from '../wayWords';

const MESSAGES = {
  rejected: { name: 'rejectedText', label: 'flows.human.rejectedText', usual: 'flows.human.rejectedTextDefault' },
  timed_out: { name: 'timedOutText', label: 'flows.human.timedOutText', usual: 'flows.human.timedOutTextDefault' },
} as const;

/** What the agent does after each answer of a person. */
export default function AfterAnswers({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent } = useAgentEditor();
  const answers = answersOf(agent, step).map(({ answer }) => answer);
  return (
    <Group title={t('agentBuild.person.then')}>
      <LineBothWays step={step} />
      {answers.map(answer => <AfterAnswer key={answer} step={step} answer={answer} />)}
    </Group>
  );
}

function AfterAnswer({ step, answer }: { step: FlowNode; answer: HumanRoute }) {
  const { t } = useI18n();
  const { agent, change } = useAgentEditor();
  const { values, set } = useStep(step);
  const goals = useGoals(step);
  const { goesTo, does } = afterAnswerOf(agent, step, answer);
  const setting = answer === 'rejected' ? 'properties.onReject' : answer === 'timed_out' && 'properties.onTimeout';
  const message = answer !== 'accepted' && does === 'stop' ? MESSAGES[answer] : undefined;
  useHasControl(setting, message && `properties.${message.name}`);
  const special = answer === 'accepted' ? [] : [
    { key: 'stop', label: t('flows.human.choiceStop'), goal: 'stop' as const },
    { key: 'goOn', label: t('agentEdit.person.goOn'), goal: 'goOn' as const },
  ];
  const options = [...special, ...goals];
  return (
    <>
      <Field
        select
        label={answersInWords([answer], t)}
        value={goesTo ?? does}
        onChange={event => {
          const chosen = options.find(({ key }) => key === event.target.value);
          if (chosen) change(current => setAfterAnswer(current, step.id, answer, chosen.goal));
        }}
      >
        {options.map(({ key, label }) => <MenuItem key={key} value={key} sx={{ whiteSpace: 'normal' }}>{label}</MenuItem>)}
      </Field>
      {message && (
        <Field
          label={t(message.label)}
          value={(values as HumanStepProperties)[message.name] ?? ''}
          placeholder={t(message.usual)}
          onChange={event => set({ [message.name]: event.target.value || undefined })}
        />
      )}
    </>
  );
}

/** Agents of earlier versions can have one line for both directions. This says what it does and offers two lines instead. */
function LineBothWays({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, apps, changeWithUndo } = useAgentEditor();
  const [line] = linesBothWays(agent, step.id);
  const before = agent.nodes.find(({ id }) => id === line?.source);
  if (!before) return null;
  const been = stepsBefore(agent, step.id);
  return (
    <Alert severity="warning">
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <span>{t('agentBuild.both', { name: stepName(before, t, apps) })}</span>
        <Stack component="ul" sx={{ m: 0, pl: 2.5 }}>
          {answersOf(agent, step).map(({ answer, to }) => (
            <li key={answer}>{t('agentBuild.both.one', {
              answer: answersInWords([answer], t),
              then: to ? leadsToInWords(to, stepName(to, t, apps), been.has(to.id), t) : t(answer === 'accepted' ? 'agentEdit.kind.finish.about' : 'agentBuild.stops'),
            })}</li>
          ))}
        </Stack>
        <QuietButton changes onClick={() => changeWithUndo(current => separateLines(current, step.id), stepName(step, t, apps), t('agentBuild.both.repaired'))}>{t('agentBuild.both.repair')}</QuietButton>
      </Stack>
    </Alert>
  );
}

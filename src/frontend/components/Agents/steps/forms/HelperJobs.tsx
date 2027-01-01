'use client';

import { Box, FormHelperText, IconButton, Stack, Tooltip } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { ChoiceCards, Field, Group, QuietButton } from '@/frontend/components/ui';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor, useStep } from '../editor';
import { helpersToPick } from '../helpersToPick';
import { DEFAULT_AT_ONCE, atOnceOf, jobsOf, severalAgents, textOf, withJobs, writtenJobs } from '../stepValues';
import InstructionsField from './InstructionsField';
import { Choice, NumberValue, SavedName } from './parts';
import { Attached } from './StepApps';

/** How many jobs the helper gets, from where, and whether they are done side by side. */
export default function HelperJobs({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const jobs = jobsOf(values);
  const isInTurn = atOnceOf(values) === 1;
  useHasControl('properties.concurrencyLimit', ...{
    one: ['properties.mapOverList'],
    list: ['properties.spawnBriefs'],
    each: ['properties.mapOverList', 'properties.itemSplit'],
    several: ['properties.parallelSubflowIds', 'properties.parallelSubflowIdsVar'],
  }[jobs]);
  return (
    <>
      <ChoiceCards
        label={t('agentStep.jobs')}
        value={jobs}
        options={(['one', 'list', 'each', 'several'] as const).map(value => ({ value, label: t(`agentStep.jobs.${value}`), about: t(`agentStep.jobs.${value}.about`) }))}
        onChange={next => set(withJobs(values, next))}
      />
      {jobs === 'list' && <WrittenJobs step={step} />}
      {jobs === 'each' && (
        <Choice
          label={t('agentStep.jobs.split')}
          value={values.itemSplit === 'lines' ? 'lines' : 'json-array'}
          options={[{ value: 'lines', label: t('agentStep.jobs.split.lines') }, { value: 'json-array', label: t('agentStep.jobs.split.json') }]}
          onChange={next => set({ itemSplit: next === 'json-array' ? undefined : next })}
        />
      )}
      {jobs === 'several' && <SeveralAgents step={step} />}
      <ChoiceCards
        label={t('agentStep.order')}
        value={isInTurn ? 'inTurn' : 'together'}
        options={(['together', 'inTurn'] as const).map(value => ({ value, label: t(`agentStep.order.${value}`), about: t(`agentStep.order.${value}.about`) }))}
        onChange={next => set({ concurrencyLimit: next === 'inTurn' ? 1 : undefined })}
      />
      {!isInTurn && (
        <NumberValue
          label={t('agentEdit.helper.atOnce')}
          help={t('agentEdit.helper.atOnce.help')}
          wrong={t('agentStep.order.wrong')}
          min={2}
          placeholder={String(DEFAULT_AT_ONCE)}
          value={atOnceOf(values)}
          onChange={concurrencyLimit => set({ concurrencyLimit })}
        />
      )}
    </>
  );
}

function WrittenJobs({ step }: { step: FlowNode }) {
  const { t, formatNumber } = useI18n();
  const isLookOnly = useIsLookOnly();
  const { values, set } = useStep(step);
  const jobs = writtenJobs(values);
  const store = (spawnBriefs: string[]) => set({ spawnBriefs });
  return (
    <Group title={t('agentStep.jobs.written')}>
      {jobs.map((job, index) => {
        const name = t('agentStep.jobs.number', { number: formatNumber(index + 1) });
        return (
          <Box key={`${index} of ${jobs.length}`} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <InstructionsField label={name} minRows={2} value={job} onChange={text => store(jobs.map((other, at) => at === index ? text : other))} />
            </Box>
            {jobs.length > 1 && !isLookOnly && (
              <Tooltip title={t('agentEdit.remove')}>
                <IconButton size="small" aria-label={t('agentEdit.removeOne', { name })} onClick={() => store(jobs.filter((_, at) => at !== index))}><CloseRounded fontSize="small" /></IconButton>
              </Tooltip>
            )}
          </Box>
        );
      })}
      {!jobs.some(job => job.trim()) && <FormHelperText sx={{ m: 0 }}>{t('agentStep.jobs.needed')}</FormHelperText>}
      <QuietButton changes startIcon={<AddRounded />} onClick={() => store([...jobs, ''])} sx={{ alignSelf: 'flex-start' }}>{t('agentStep.jobs.add')}</QuietButton>
    </Group>
  );
}

function SeveralAgents({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, agents, openAgent } = useAgentEditor();
  const { values, set } = useStep(step);
  const chosen = severalAgents(values);
  const nameOf = (id: string) => agents?.find(other => other.id === id)?.name;
  return (
    <>
      <Attached
        label={t('agentStep.several.which')}
        items={chosen.map(id => ({ id, name: nameOf(id) ?? id, problem: agents && nameOf(id) === undefined ? t('agentEdit.helpers.missing') : undefined }))}
        onOpen={openAgent}
        onRemove={id => set({ parallelSubflowIds: chosen.filter(other => other !== id) })}
        addLabel={t('agentStep.several.add')}
        addable={helpersToPick(agents, agent.id, t)?.filter(({ id }) => !chosen.includes(id))}
        onAdd={id => set({ parallelSubflowIds: [...chosen, id] })}
        emptyMenu={t('agentEdit.helpers.none')}
      />
      <SavedName
        label={t('agentStep.several.saved')}
        help={t('agentStep.several.saved.help')}
        value={textOf(values.parallelSubflowIdsVar)}
        onChange={parallelSubflowIdsVar => set({ parallelSubflowIdsVar })}
      />
    </>
  );
}

/** What happens with the answers of several jobs. */
export function JobsTogether({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const isOne = jobsOf(values) === 'one';
  useHasControl(!isOne && 'properties.errorStrategy', !isOne && 'properties.joinSeparator');
  if (isOne) return null;
  return (
    <Group title={t('agentStep.jobs.list')}>
      <Choice
        label={t('agentStep.fails')}
        value={values.errorStrategy === 'fail-fast' ? 'fail-fast' : 'collect-all'}
        options={[{ value: 'collect-all', label: t('agentStep.fails.goOn') }, { value: 'fail-fast', label: t('agentStep.fails.stop') }]}
        onChange={next => set({ errorStrategy: next === 'collect-all' ? undefined : next })}
      />
      <Field
        label={t('agentStep.between')}
        help={t('agentStep.between.help')}
        multiline
        value={textOf(values.joinSeparator)}
        onChange={event => set({ joinSeparator: event.target.value || undefined })}
      />
    </Group>
  );
}

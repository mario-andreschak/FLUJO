'use client';

import { useState, type ComponentType } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { Field, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode, NodeType } from '@/shared/types/flow';
import { useAgentEditor, useStep } from './editor';
import AiStepForm from './forms/AiStepForm';
import AiStepOptions from './forms/AiStepOptions';
import AppForm, { AppOptions } from './forms/AppForm';
import AutomationForm from './forms/AutomationForm';
import FileForm from './forms/FileForm';
import FixedStepForm, { FixedStepOptions } from './forms/FixedStepForm';
import HelperForm, { HelperOptions } from './forms/HelperForm';
import PersonStepForm, { PersonStepOptions } from './forms/PersonStepForm';
import { FinishForm, SignalForm, StartForm } from './forms/SmallForms';
import WayForm from './forms/WayForm';
import NextSteps from './NextSteps';
import { ownerOf, renameStep } from './stepEdits';
import { hasOwnName, kindName, stepName } from './stepWords';

type Form = ComponentType<{ step: FlowNode }>;

const FORMS: Record<NodeType, { form: Form; options?: Form; hasName?: boolean }> = {
  process: { form: AiStepForm, options: AiStepOptions, hasName: true },
  human: { form: PersonStepForm, options: PersonStepOptions, hasName: true },
  subflow: { form: HelperForm, options: HelperOptions, hasName: true },
  static: { form: FixedStepForm, options: FixedStepOptions, hasName: true },
  signal: { form: SignalForm },
  start: { form: StartForm },
  finish: { form: FinishForm },
  mcp: { form: AppForm, options: AppOptions },
  resource: { form: FileForm, hasName: true },
  trigger: { form: AutomationForm },
};

/** Everything about the chosen step, or about an app, a helper, a file or a way of it. The list and the map show the same. */
export default function StepPanel({ id }: { id: string }) {
  const { agent } = useAgentEditor();
  const step = agent.nodes.find(node => node.id === id);
  if (step) return <StepSettings key={id} step={step} />;
  const way = agent.edges.find(edge => edge.id === id);
  if (!way) return null;
  return <WaySettings key={id} edgeId={id} />;
}

function StepSettings({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, apps, open } = useAgentEditor();
  const [showsOptions, setShowsOptions] = useState(false);
  const { form: Form, options: Options, hasName } = FORMS[step.data.type as NodeType] ?? FORMS.process;
  const owner = ownerOf(agent, step.id);
  return (
    <Stack spacing={2.5} data-tour="agent-step">
      {owner && <BackTo name={stepName(owner, t, apps)} onClick={() => open(owner.id)} />}
      {hasName ? <NameField step={step} /> : <Typography component="h3" variant="subtitle1" sx={{ overflowWrap: 'anywhere' }}>{stepName(step, t, apps)}</Typography>}
      <Form step={step} />
      <NextSteps step={step} />
      {Options && (
        <Fold title={t('agentEdit.moreOptions')} open={showsOptions} onToggle={setShowsOptions}>
          <Box sx={{ pt: 2 }}><Options step={step} /></Box>
        </Fold>
      )}
    </Stack>
  );
}

function BackTo({ name, onClick }: { name: string; onClick: () => void }) {
  const { t } = useI18n();
  return <QuietButton startIcon={<ArrowBackRounded fontSize="small" />} onClick={onClick} sx={{ alignSelf: 'flex-start', textAlign: 'left' }}>{t('agentEdit.backTo', { name })}</QuietButton>;
}

function NameField({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { changeData } = useStep(step);
  const [typed, setTyped] = useState<string>();
  return (
    <Field
      label={t(step.data.type === 'resource' ? 'agentEdit.name' : 'agentEdit.stepName')}
      value={typed ?? (hasOwnName(step) ? step.data.label : '')}
      placeholder={kindName(step.data.type, t)}
      onChange={event => {
        setTyped(event.target.value);
        changeData(data => renameStep(data, event.target.value), 'name');
      }}
      onBlur={() => setTyped(undefined)}
    />
  );
}

function WaySettings({ edgeId }: { edgeId: string }) {
  const { t } = useI18n();
  const { agent, apps, open } = useAgentEditor();
  const edge = agent.edges.find(({ id }) => id === edgeId)!;
  const [from, to] = [edge.source, edge.target].map(id => agent.nodes.find(node => node.id === id));
  return (
    <Stack spacing={2.5}>
      {from && <BackTo name={stepName(from, t, apps)} onClick={() => open(from.id)} />}
      {from && to && <Typography component="h3" variant="subtitle1" sx={{ overflowWrap: 'anywhere' }}>{t('agentEdit.way.title', { from: stepName(from, t, apps), to: stepName(to, t, apps) })}</Typography>}
      <WayForm edge={edge} />
    </Stack>
  );
}

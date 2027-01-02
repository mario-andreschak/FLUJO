'use client';

import { useState, type ReactNode } from 'react';
import isUndefined from 'lodash/isUndefined';
import mapValues from 'lodash/mapValues';
import omitBy from 'lodash/omitBy';
import pickBy from 'lodash/pickBy';
import type { Edge } from '@xyflow/react';
import { Box, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import AppsRounded from '@mui/icons-material/AppsRounded';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import EditNoteRounded from '@mui/icons-material/EditNoteRounded';
import LibraryAddRounded from '@mui/icons-material/LibraryAddRounded';
import PsychologyRounded from '@mui/icons-material/PsychologyRounded';
import RouteRounded from '@mui/icons-material/RouteRounded';
import SwapHorizRounded from '@mui/icons-material/SwapHorizRounded';
import TuneRounded from '@mui/icons-material/TuneRounded';
import OtherFields from '@/frontend/components/shared/setup/OtherFields';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor } from './editor';
import { Instructions } from './forms/AiStepForm';
import { MemoryAbilities, Thinking, Tools } from './forms/AiStepOptions';
import InputAndOutput from './forms/InputAndOutput';
import InstructionParts from './forms/InstructionParts';
import ModelField from './forms/ModelField';
import SavedAnswer from './forms/SavedAnswer';
import { StepApps, StepFiles, StepHelpers } from './forms/StepApps';
import WayForm from './forms/WayForm';
import NextSteps, { hasNextSteps } from './NextSteps';
import { OpenWindow } from './openWindow';
import { savedStep, stepPlaces, WAY_FIELDS } from './stepFields';
import { StepIcon } from './stepLook';
import { BackTo, BackToOwner, formOf, NameField } from './StepPanel';
import { kindName, stepName } from './stepWords';

/** Offers the window to the steps inside. It follows the step that is open on the page, so a way from one step to the next works in it too. */
export default function StepWindows({ shown, children }: { shown?: string; children: ReactNode }) {
  const { open } = useAgentEditor();
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);
  if (isOpen && (shown === undefined || isPhone)) close();
  return (
    <OpenWindow value={isPhone ? null : id => { if (id !== shown) open(id); setIsOpen(true); }}>
      {children}
      {shown !== undefined && isOpen && <StepWindow id={shown} onClose={close} />}
    </OpenWindow>
  );
}

function StepWindow({ id, onClose }: { id: string; onClose: () => void }) {
  const { agent } = useAgentEditor();
  const step = agent.nodes.find(node => node.id === id);
  const way = agent.edges.find(edge => edge.id === id);
  if (step) return <OneStep key={id} step={step} onClose={onClose} />;
  return way ? <OneWay key={id} way={way} onClose={onClose} /> : null;
}

const Stacked = ({ children }: { children: ReactNode }) => <Stack spacing={3}>{children}</Stack>;

const Title = ({ icon, name, kind }: { icon?: string; name: string; kind: string }) => (
  <Stack component="span" direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0 }}>
    {icon && <StepIcon type={icon} size={36} />}
    <Box component="span" sx={{ minWidth: 0 }}>
      <span>{name}</span>
      {kind !== name && <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{kind}</Typography>}
    </Box>
  </Stack>
);

/** `changes` in the part that holds these fields already, and everything else in `other`. */
const splitBy = (fields: object, changes: Record<string, unknown>) => ({
  own: pickBy(changes, (_value, name) => Object.hasOwn(fields, name)),
  other: pickBy(changes, (_value, name) => !Object.hasOwn(fields, name)),
});

/** What FLUJO cannot do without stays when it is taken out. */
const changed = <Saved extends object>(saved: Saved, changes: Record<string, unknown>, needed: readonly (keyof Saved & string)[]): Saved =>
  omitBy({ ...saved, ...mapValues(changes, (value, name) => value ?? (needed.some(field => field === name) ? saved[name as keyof Saved] : value)) }, isUndefined) as Saved;

function OneStep({ step, onClose }: { step: FlowNode; onClose: () => void }) {
  const { t } = useI18n();
  const { agent, apps, change } = useAgentEditor();
  const { type } = step.data;
  const { form: Form, options: Options, hasName } = formOf(step);
  const store = (changes: Record<string, unknown>) => change(current => ({
    ...current,
    nodes: current.nodes.map(node => {
      if (node.id !== step.id) return node;
      const { data, ...drawn } = node;
      const { own, other } = splitBy(drawn, changes);
      return { ...changed(drawn, own, ['id', 'position']), data: changed(data, other, ['label', 'type']) };
    }),
  }), `${step.id}:${Object.keys(changes).join()}`);

  const head = <><BackToOwner step={step} />{hasName && <NameField step={step} />}</>;
  const next: SetupPart[] = hasNextSteps(step) ? [{ key: 'next', label: t('agentBuild.next'), icon: <RouteRounded />, content: <NextSteps step={step} /> }] : [];
  const other: SetupPart = {
    key: 'other',
    label: t('setup.other'),
    icon: <DataObjectRounded />,
    content: <OtherFields into="properties" saved={savedStep(step)} places={stepPlaces(type)} onChange={store} />,
  };
  const parts: SetupPart[] = type === 'process' ? [
    { key: 'task', label: t('setup.step.task'), icon: <EditNoteRounded />, content: <Stacked>{head}<Instructions step={step} /></Stacked> },
    { key: 'ai', label: t('agentEdit.model'), icon: <PsychologyRounded />, content: <Stacked><ModelField step={step} /><Thinking step={step} /></Stacked> },
    { key: 'apps', label: t('setup.step.apps'), icon: <AppsRounded />, content: <Stacked><StepApps step={step} /><StepHelpers step={step} /><StepFiles step={step} /><Tools step={step} /></Stacked> },
    { key: 'io', label: t('agentEdit.io'), icon: <SwapHorizRounded />, content: <Stacked><InputAndOutput step={step} /><SavedAnswer step={step} /></Stacked> },
    { key: 'parts', label: t('agentEdit.parts'), icon: <LibraryAddRounded />, content: <InstructionParts step={step} /> },
    ...(agent.personaOwnership ? [{ key: 'memory', label: t('agentEdit.abilities'), icon: <TuneRounded />, content: <MemoryAbilities step={step} /> }] : []),
    ...next,
    other,
  ] : [
    { key: 'task', label: t('setup.step.task'), icon: <EditNoteRounded />, content: <Stacked>{head}<Form step={step} /></Stacked> },
    ...(Options ? [{ key: 'options', label: t('setup.step.options'), icon: <TuneRounded />, content: <Options step={step} /> }] : []),
    ...next,
    other,
  ];
  return <SetupWindow title={<Title icon={type} name={stepName(step, t, apps)} kind={kindName(type, t)} />} parts={parts} onClose={onClose} />;
}

function OneWay({ way, onClose }: { way: Edge; onClose: () => void }) {
  const { t } = useI18n();
  const { agent, apps, change, open } = useAgentEditor();
  const [from, to] = [way.source, way.target].map(id => agent.nodes.find(node => node.id === id));
  const nameOf = (step: FlowNode | undefined) => step ? stepName(step, t, apps) : '';
  const store = (changes: Record<string, unknown>) => change(current => ({
    ...current,
    edges: current.edges.map(edge => edge.id === way.id ? changed(edge, changes, ['id', 'source', 'target']) : edge),
  }), `${way.id}:${Object.keys(changes).join()}`);
  const { selected: _whileDrawn, ...saved } = way;
  const parts: SetupPart[] = [
    {
      key: 'rule',
      label: t('agentEdit.way.when'),
      icon: <RouteRounded />,
      content: <Stacked>{from && <BackTo name={nameOf(from)} onClick={() => open(from.id)} />}<WayForm edge={way} /></Stacked>,
    },
    { key: 'other', label: t('setup.other'), icon: <DataObjectRounded />, content: <OtherFields into="data" saved={saved} places={WAY_FIELDS} onChange={store} /> },
  ];
  return <SetupWindow title={<Title name={t('agentEdit.way.title', { from: nameOf(from), to: nameOf(to) })} kind={t('agentStep.connection')} />} parts={parts} onClose={onClose} />;
}

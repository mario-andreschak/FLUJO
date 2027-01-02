'use client';

import { Checkbox, FormControlLabel, FormGroup, Stack, Switch, Typography } from '@mui/material';
import AccountTreeRounded from '@mui/icons-material/AccountTreeRounded';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import LabelRounded from '@mui/icons-material/LabelRounded';
import PsychologyRounded from '@mui/icons-material/PsychologyRounded';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import OtherFields from '@/frontend/components/shared/setup/OtherFields';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import { Field, ItemRow, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/shared/types/flow';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { useAgentEditor } from '../steps/editor';
import { StepIcon } from '../steps/stepLook';
import { kindName, stepName } from '../steps/stepWords';
import { AGENT_FIELDS } from './agentFields';

const NEEDED: readonly string[] = ['name', 'nodes', 'edges'] satisfies (keyof Flow)[];

function About() {
  const { t } = useI18n();
  const { agent, agents, change } = useAgentEditor();
  const isShipped = agents?.some(({ id, isShipped: isOurs }) => id === agent.id && isOurs);
  useHasControl('name', 'description');
  return (
    <Stack spacing={2.5}>
      <Field label={t('agentEdit.rename')} value={agent.name} onChange={event => change(current => ({ ...current, name: event.target.value }), 'name')} />
      <Field
        multiline
        minRows={4}
        maxRows={16}
        label={t('agentEdit.changeDescription')}
        value={agent.description ?? ''}
        placeholder={isShipped ? t('agents.flujo.about') : undefined}
        onChange={event => change(({ description: _old, ...current }) => event.target.value ? { ...current, description: event.target.value } : current, 'description')}
      />
    </Stack>
  );
}

/** Which AIs may work for this agent. Without a list all of them may. */
function AllowedAis() {
  const { t } = useI18n();
  const { agent, models = [], change } = useAgentEditor();
  const { allowedModels } = agent;
  const names = distinctModelNames(models);
  useHasControl('allowedModels');
  const store = (next: string[] | undefined) => change(({ allowedModels: _old, ...current }) => next ? { ...current, allowedModels: next } : current, 'allowedModels');
  const ids = [...names.keys(), ...(allowedModels ?? []).filter(id => !names.has(id))];
  return (
    <Stack spacing={2}>
      <SettingRow label={t('setup.agent.allAis')} description={t('setup.agent.allAis.about')}>
        {({ id, descriptionId }) => (
          <Switch checked={!allowedModels} onChange={(_event, isAll) => store(isAll ? undefined : [...names.keys()])} slotProps={{ input: { id, 'aria-describedby': descriptionId } }} />
        )}
      </SettingRow>
      {allowedModels && (
        <FormGroup>
          {ids.map(id => (
            <FormControlLabel
              key={id}
              label={names.get(id) ?? t('setup.agent.aiGone', { id })}
              control={<Checkbox checked={allowedModels.includes(id)} onChange={(_event, isOn) => store(isOn ? [...allowedModels, id] : allowedModels.filter(other => other !== id))} />}
            />
          ))}
        </FormGroup>
      )}
      {allowedModels?.length === 0 && <Typography color="error">{t('setup.agent.noAi')}</Typography>}
    </Stack>
  );
}

function Steps({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const { agent, apps } = useAgentEditor();
  useHasControl('nodes', 'edges');
  return (
    <Stack>
      {agent.nodes.map(step => {
        const [name, kind] = [stepName(step, t, apps), kindName(step.data.type, t)];
        return <ItemRow key={step.id} leading={<StepIcon type={step.data.type} size={28} />} primary={name} secondary={kind === name ? undefined : kind} onSelect={() => onOpen(step.id)} />;
      })}
    </Stack>
  );
}

/** What holds for the whole agent, and the way to each of its steps. */
export default function AgentSetup({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { agent, change, open } = useAgentEditor();
  const openStep = (id: string) => { onClose(); open(id); };
  const store = (changes: Record<string, unknown>) => change(current => {
    const next: Flow & Record<string, unknown> = { ...current };
    for (const [name, value] of Object.entries(changes)) {
      if (value !== undefined) next[name] = value;
      else if (!NEEDED.includes(name)) delete next[name];
    }
    return next;
  }, Object.keys(changes).join());
  const parts: SetupPart[] = [
    { key: 'about', label: t('agentEdit.about'), icon: <LabelRounded />, content: <About /> },
    { key: 'ais', label: t('setup.agent.ais'), icon: <PsychologyRounded />, content: <AllowedAis /> },
    { key: 'steps', label: t('setup.agent.steps'), icon: <AccountTreeRounded />, content: <Steps onOpen={openStep} /> },
    { key: 'other', label: t('setup.other'), icon: <DataObjectRounded />, content: <OtherFields saved={agent} places={AGENT_FIELDS} onChange={store} /> },
  ];
  return <SetupWindow title={agent.name} parts={parts} onClose={onClose} />;
}

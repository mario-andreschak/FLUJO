'use client';

import { useRef } from 'react';
import { Stack } from '@mui/material';
import { ChoiceCards } from '@/frontend/components/ui';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Persona } from '@/shared/types/enduringAgent';
import type { AgentToChoose } from '@/shared/utils/agentsToChoose';
import { catchesUp, type TriggerConfig, type TriggerType } from '@/shared/types/plannedExecution';
import AddressStart from '../start/AddressStart';
import AgentStart from '../start/AgentStart';
import AppChangeStart from '../start/AppChangeStart';
import AppEventStart from '../start/AppEventStart';
import FileStart from '../start/FileStart';
import HowOften from '../start/HowOften';
import WebsiteStart from '../start/WebsiteStart';
import { START_ICONS } from '../page/startIcons';
import { newStart, START_TYPES } from './automationDraft';
import { controlsOfStart } from './automationFields';

interface WhenPartProps {
  trigger: TriggerConfig;
  onChange: (trigger: TriggerConfig) => void;
  /** Missing until they are read. */
  flows?: readonly AgentToChoose<Flow>[];
  withMemory?: readonly Persona[];
  automationId: string;
  isSaved: boolean;
  /** That of FLUJO's computer. A start that names no time zone follows it. */
  timezone?: string;
}

function StartSettings({ trigger: saved, onChange, flows, withMemory, automationId, isSaved, timezone }: WhenPartProps) {
  const trigger = 'cron' in saved ? { ...saved, timezone: saved.timezone ?? timezone } : saved;
  switch (trigger.type) {
    case 'schedule': return (
      <HowOften
        timetable={trigger}
        onChange={next => onChange({ ...trigger, ...next })}
        catchUp={catchesUp(trigger)}
        onCatchUpChange={catchUp => onChange({ ...trigger, catchUp })}
      />
    );
    case 'webhook': return <AddressStart config={trigger} onChange={onChange} executionId={automationId} saved={isSaved} />;
    case 'file-watch': return <FileStart config={trigger} onChange={onChange} />;
    case 'mcp-poll': return <AppChangeStart config={trigger} onChange={onChange} />;
    case 'mcp-event': return <AppEventStart config={trigger} onChange={onChange} />;
    case 'url-watch': return <WebsiteStart config={trigger} onChange={onChange} />;
    case 'flow-event': return <AgentStart config={trigger} onChange={onChange} flows={flows} withMemory={withMemory} currentExecutionId={automationId} />;
  }
}

/** Seven ways to start, and what the chosen one needs to know. */
export default function WhenPart(props: WhenPartProps) {
  const { t } = useI18n();
  const { trigger, onChange } = props;
  useHasControl(...controlsOfStart(trigger.type));
  // Going back to a way to start brings back what was filled in there.
  const filledIn = useRef(new Map<TriggerType, TriggerConfig>());
  const choose = (type: TriggerType) => {
    filledIn.current.set(trigger.type, trigger);
    onChange(filledIn.current.get(type) ?? newStart(type));
  };
  return (
    <Stack spacing={1.5}>
      <ChoiceCards<TriggerType>
        isLabelHidden
        autoFocus={!props.isSaved}
        label={t('automations.form.when')}
        value={trigger.type}
        onChange={choose}
        options={START_TYPES.map(type => {
          const Icon = START_ICONS[type];
          return { value: type, label: t(`automations.form.when.${type}`), about: t(`automations.form.when.${type}.about`), icon: <Icon fontSize="small" /> };
        })}
      />
      <StartSettings key={trigger.type} {...props} />
    </Stack>
  );
}

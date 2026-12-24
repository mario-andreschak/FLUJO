"use client";

import React from 'react';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  AGENT_CAPACITY_FIELDS,
  AGENT_CAPACITY_RANGES,
  type AgentCapacityField,
  type AgentCapacityPatch,
  type AgentCapacitySettings as SavedCapacity,
} from '@/shared/agentCapacity';
import type { WorkflowSizeGuide } from '@/shared/types/workflow';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { ChoiceRow, TextRow } from './SavedRow';

const ADDRESS = '/api/agent-capacity';
const USUAL_SIZE: WorkflowSizeGuide = 'medium';

interface Capacity {
  saved: SavedCapacity;
  automatic: Record<AgentCapacityField, number>;
}

/** How much FLUJO does at once (#1706). It follows the computer; a number typed here counts instead. */
export default function AgentCapacitySettings({ open }: { open: boolean }) {
  const reading = useReading<Capacity>(ADDRESS);
  return <WhenRead from={reading}>{(capacity) => <Capacities {...capacity} show={reading.show} open={open} />}</WhenRead>;
}

function Capacities({ saved, automatic, show, open }: Capacity & { show: (capacity: Capacity) => void; open: boolean }) {
  const { t, formatNumber } = useI18n();
  const save = async (patch: AgentCapacityPatch) => show(await request<Capacity>(ADDRESS, 'PATCH', patch));
  const hasOwnNumbers = AGENT_CAPACITY_FIELDS.some((field) => saved[field] !== undefined);

  const problemOf = (field: AgentCapacityField) => (typed: string) => {
    const { min, max } = AGENT_CAPACITY_RANGES[field];
    const number = Number(typed);
    return typed.trim() && !(Number.isSafeInteger(number) && number >= min && number <= max)
      ? t('settings.agentCapacity.invalid', { min: formatNumber(min), max: formatNumber(max) })
      : undefined;
  };

  return (
    <>
      <ChoiceRow<WorkflowSizeGuide>
        name="team-size"
        label={t('settings.agentCapacity.workflowSize')}
        description={t('settings.agentCapacity.workflowSizeHelp')}
        stored={saved.workflowSize ?? USUAL_SIZE}
        save={(size) => save({ workflowSize: size === USUAL_SIZE ? null : size })}
        options={[
          { value: 'small', label: t('settings.agentCapacity.sizeSmall') },
          { value: 'medium', label: t('settings.agentCapacity.sizeMedium') },
          { value: 'large', label: t('settings.agentCapacity.sizeLarge') },
          { value: 'none', label: t('settings.agentCapacity.sizeNone') },
        ]}
      />
      <Fold title={t('settings.agentCapacity.ownNumbers')} defaultOpen={open || hasOwnNumbers}>
        {AGENT_CAPACITY_FIELDS.map((field) => (
          <TextRow
            key={field}
            name={field}
            label={t(`settings.agentCapacity.${field}`)}
            description={t('settings.agentCapacity.automatic', { value: formatNumber(automatic[field]) })}
            placeholder={String(automatic[field])}
            inputMode="numeric"
            width={120}
            stored={saved[field] === undefined ? '' : String(saved[field])}
            save={(typed) => save({ [field]: typed.trim() ? Number(typed) : null })}
            problemOf={problemOf(field)}
          />
        ))}
      </Fold>
    </>
  );
}

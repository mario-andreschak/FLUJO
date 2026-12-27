'use client';

import { useMemo } from 'react';
import { Typography } from '@mui/material';
import { LongList } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { whenText } from '@/frontend/utils/automationText';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { AutomationSection } from './automationOrder';
import AutomationRow from './AutomationRow';
import { automationState } from './automationState';
import type { PageNames } from './useAutomationNames';

type Line = { heading: string } | { entry: PlannedExecutionListEntry };

export interface AutomationListProps {
  sections: readonly AutomationSection[];
  at: number;
  names: PageNames;
  openId?: string;
  /** Set while the person chooses several. */
  chosen?: ReadonlySet<string>;
  hrefOf: (id: string) => string;
  onSelect: (id: string) => void;
}

/** "Every day at 08:00 · Research assistant" */
function useSentence(names: PageNames) {
  const i18n = useI18n();
  return (execution: PlannedExecution) => [whenText(execution.trigger, i18n, names), names.runs(execution)].filter(Boolean).join(' · ');
}

export default function AutomationList({ sections, at, names, openId, chosen, hrefOf, onSelect }: AutomationListProps) {
  const i18n = useI18n();
  const sentenceOf = useSentence(names);
  const lines = useMemo<Line[]>(() => sections.flatMap(({ title, entries }) => [
    ...(title === undefined ? [] : [{ heading: title }]),
    ...entries.map(entry => ({ entry })),
  ]), [sections]);

  return (
    <LongList main items={lines} itemKey={line => ('heading' in line ? `heading:${line.heading}` : line.entry.execution.id)} atLeast={lines.findIndex(line => 'entry' in line && line.entry.execution.id === openId)}>
      {line => {
        if ('heading' in line) {
          return (
            <Typography component="h2" variant="body2" color="textSecondary" sx={{ fontWeight: 570, px: 2, pt: 2, pb: 0.5, overflowWrap: 'anywhere' }}>
              {line.heading}
            </Typography>
          );
        }
        const { execution } = line.entry;
        return (
          <AutomationRow
            execution={execution}
            sentence={sentenceOf(execution)}
            shown={automationState(line.entry, at, i18n, names)}
            missing={line.entry.missing}
            href={hrefOf(execution.id)}
            isOpen={execution.id === openId}
            isChosen={chosen?.has(execution.id)}
            onSelect={() => onSelect(execution.id)}
          />
        );
      }}
    </LongList>
  );
}

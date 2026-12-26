'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import ValueDifference from '@/frontend/components/MachineChanges/ValueDifference';
import Spinner from '@/frontend/components/shared/Spinner';
import { Field, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { flowService, type FlowVersionRecord, type FlowVersionSummary } from '@/frontend/services/flow';
import { VERSION_IN_USE } from '@/shared/types/flow/versions';
import { useAgentEditor } from '../steps/editor';
import { shownName } from '../steps/stepWords';

interface VersionChangesProps {
  agentId: string;
  versions: readonly FlowVersionSummary[];
  first: string;
  nameOf: (version: FlowVersionSummary) => string;
  onUse: (version: FlowVersionSummary, record: FlowVersionRecord) => void;
}

/** Every value in which two versions of an agent differ, the older one first. */
export default function VersionChanges({ agentId, versions, first, nameOf, onUse }: VersionChangesProps) {
  const { t } = useI18n();
  const { apps } = useAgentEditor();
  const [compared, setCompared] = useState({ before: first, after: VERSION_IN_USE });
  const { value: record } = useReading(`${compared.before} ${compared.after}`, () => flowService.getFlowVersion(agentId, compared.before, compared.after));
  const versionOf = (id: string) => versions.find(({ versionId }) => versionId === id);
  const [before, after] = [versionOf(compared.before), versionOf(compared.after)];
  const choices = versions.map(version => <MenuItem key={version.versionId} value={version.versionId}>{nameOf(version)}</MenuItem>);
  return (
    <Stack spacing={2.5}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <Field select label={t('agentBuild.versions.one')} value={compared.before} onChange={event => setCompared({ ...compared, before: event.target.value })}>{choices}</Field>
        <Field select label={t('agentBuild.versions.other')} value={compared.after} onChange={event => setCompared({ ...compared, after: event.target.value })}>{choices}</Field>
      </Stack>
      {record === undefined && <Spinner />}
      {(record === null || !before || !after) && <Typography role="alert">{t('agentEdit.versions.gone')}</Typography>}
      {record && before && after && (
        <>
          {record.values.length === 0 && <Typography>{t('agentEdit.versions.same')}</Typography>}
          {record.values.map(value => (
            <ValueDifference
              key={`${value.step ?? ''}:${value.field}`}
              value={{ ...value, ...(value.step ? { step: shownName(value.step, t, apps) } : {}) }}
              labels={[nameOf(before), nameOf(after)]}
            />
          ))}
          {record.values.length > 0 && !before.isInUse && <MainButton onClick={() => onUse(before, record)} sx={{ alignSelf: 'flex-start' }}>{t('agentBuild.versions.use', { version: nameOf(before) })}</MainButton>}
        </>
      )}
    </Stack>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { EmptyState, ItemRow, LongList, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { flowService, type FlowVersionRecord, type FlowVersionSummary } from '@/frontend/services/flow';
import type { FlowDifference } from '@/shared/utils/flowDifference';
import { useAgentEditor } from '../steps/editor';
import { valuesInStep } from './placeWords';
import VersionChanges from './VersionChanges';

/** What the agent was before: who made it, when, and what was different. */
export default function VersionsTab() {
  const { t, formatDate, formatList } = useI18n();
  const { agent, changeWithUndo, save } = useAgentEditor();
  const [versions, setVersions] = useState<FlowVersionSummary[]>();
  const [hasFailed, setHasFailed] = useState(false);
  const latest = useRef('');
  const [reading, setReading] = useState<string>();
  const [compared, setCompared] = useState<{ version: FlowVersionSummary; record: FlowVersionRecord | null }>();
  const { readNow } = useFreshRead(
    () => save().then(() => flowService.listFlowVersions(agent.id)),
    found => { setVersions(found); setHasFailed(false); },
    () => setHasFailed(true),
  );
  useEffect(() => { void readNow(); }, [readNow, agent.updatedAt]);

  const timeOf = ({ madeAt, savedAt }: FlowVersionSummary) => formatDate(madeAt ?? savedAt, { dateStyle: 'medium', timeStyle: 'short' });
  const look = async (version: FlowVersionSummary, button: string, onRead: (record: FlowVersionRecord | null) => void) => {
    latest.current = button;
    setReading(button);
    const record = await flowService.getFlowVersion(agent.id, version.versionId);
    if (latest.current !== button) return;
    setReading(undefined);
    onRead(record);
  };
  const bringIn = (version: FlowVersionSummary, record: FlowVersionRecord) => {
    const { flow: { name, description, nodes, edges } } = record;
    const isDifferent = changeWithUndo(
      ({ description: _now, ...current }) => ({ ...current, name, ...(description ? { description } : {}), nodes, edges }),
      agent.name, t('agentEdit.versions.back', { time: timeOf(version) }),
    );
    setCompared(isDifferent ? undefined : { version, record });
  };
  const words = ({ added, removed, changed, renamed, reconnected }: FlowDifference): string => [
    added.length > 0 && t('agentEdit.versions.added', { names: formatList(added) }),
    removed.length > 0 && t('agentEdit.versions.removed', { names: formatList(removed) }),
    changed.length > 0 && t('agentEdit.versions.changed', { names: formatList(changed.map(({ step, values }) => valuesInStep(step, values, { t, formatList }))) }),
    renamed && t('agentEdit.versions.renamed'),
    reconnected && t('agentEdit.versions.reconnected'),
  ].filter(Boolean).join(' · ') || t('agentEdit.versions.same');

  if (!versions && hasFailed) {
    return <EmptyState title={t('agentEdit.versions.failed')} action={<QuietButton onClick={() => { setHasFailed(false); void readNow(); }}>{t('ui.tryAgain')}</QuietButton>} />;
  }
  if (!versions) return <Spinner />;
  if (versions.length === 0) return <Typography color="textSecondary">{t('agentEdit.versions.none')}</Typography>;
  return (
    <Stack spacing={2} sx={{ maxWidth: 820 }}>
      <Typography color="textSecondary">{t('agentEdit.versions.about')}</Typography>
      <LongList items={versions} itemKey={({ versionId }) => versionId} label={t('agentEdit.tab.versions')}>
        {version => {
          const who = version.changedBy?.name ?? version.person;
          const [compare, use] = ['compare', 'use'].map(button => `${button}:${version.versionId}`);
          return (
            <ItemRow
              primary={who ? t('agentEdit.versions.by', { time: timeOf(version), name: who }) : timeOf(version)}
              secondary={[
                version.difference ? words(version.difference) : t('agentEdit.versions.first'),
                version.replaced && (version.replaced.by ? t('agentEdit.versions.replacedBy', { name: version.replaced.by }) : t('agentEdit.versions.replaced')),
              ].filter(Boolean).join(' · ')}
              state={(
                <Box sx={{ ml: { xs: -1, sm: 0 } }}>
                  <QuietButton size="small" loading={reading === compare} onClick={() => void look(version, compare, record => setCompared({ version, record }))}>{t('agentEdit.versions.compare')}</QuietButton>
                  <QuietButton changes size="small" loading={reading === use} onClick={() => void look(version, use, record => record ? bringIn(version, record) : setCompared({ version, record }))}>{t('agentEdit.versions.use')}</QuietButton>
                </Box>
              )}
            />
          );
        }}
      </LongList>
      {compared && (
        <Sheet open title={t('agentEdit.versions.compareTitle', { time: timeOf(compared.version) })} onClose={() => setCompared(undefined)}>
          {compared.record ? <VersionChanges values={compared.record.values} onUse={() => bringIn(compared.version, compared.record!)} /> : <Typography role="alert">{t('agentEdit.versions.gone')}</Typography>}
        </Sheet>
      )}
    </Stack>
  );
}

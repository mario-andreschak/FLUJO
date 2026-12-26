'use client';

import { useEffect, useRef, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { EmptyState, ItemRow, LongList, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useFreshRead } from '@/frontend/hooks/useFreshRead';
import { flowService, type FlowVersionRecord, type FlowVersionSummary } from '@/frontend/services/flow';
import type { FlowDifference, WayDifference } from '@/shared/utils/flowDifference';
import { useAgentEditor } from '../steps/editor';
import { shownName } from '../steps/stepWords';
import { valuesInStep } from './placeWords';
import VersionChanges from './VersionChanges';

/** What the agent was before: who made it, when, and what was different. */
export default function VersionsTab() {
  const { t, formatDate, formatList } = useI18n();
  const { agent, apps, changeWithUndo, save } = useAgentEditor();
  const [versions, setVersions] = useState<FlowVersionSummary[]>();
  const [hasFailed, setHasFailed] = useState(false);
  const latest = useRef('');
  const [reading, setReading] = useState<string>();
  const [compared, setCompared] = useState<string>();
  const { readNow } = useFreshRead(
    () => save().then(() => flowService.listFlowVersions(agent.id)),
    found => { setVersions(found); setHasFailed(false); },
    () => setHasFailed(true),
  );
  useEffect(() => { void readNow(); }, [readNow, agent.updatedAt]);

  const timeOf = ({ madeAt, savedAt }: FlowVersionSummary) => formatDate(madeAt ?? savedAt, { dateStyle: 'medium', timeStyle: 'short' });
  const nameOf = (version: FlowVersionSummary) => version.isInUse ? t('agentBuild.versions.inUse') : timeOf(version);
  const use = async (version: FlowVersionSummary) => {
    latest.current = version.versionId;
    setReading(version.versionId);
    const record = await flowService.getFlowVersion(agent.id, version.versionId);
    if (latest.current !== version.versionId) return;
    setReading(undefined);
    if (record) bringIn(version, record);
    else setCompared(version.versionId);
  };
  const bringIn = (version: FlowVersionSummary, record: FlowVersionRecord) => {
    const { flow: { name, description, nodes, edges } } = record;
    const isDifferent = changeWithUndo(
      ({ description: _now, ...current }) => ({ ...current, name, ...(description ? { description } : {}), nodes, edges }),
      agent.name, t('agentEdit.versions.back', { time: timeOf(version) }),
    );
    setCompared(isDifferent ? undefined : version.versionId);
  };
  const named = (saved: string) => shownName(saved, t, apps);
  const waysInWords = (ways: readonly WayDifference[]) => formatList(ways.map(({ from, to, answer }) => {
    const names = { from: named(from), to: named(to) };
    return answer ? t('agentBuild.versions.wayAfter', { ...names, answer: t(`agentEdit.answer.${answer}`) }) : t('agentBuild.versions.way', names);
  }));
  const words = ({ added, removed, changed, renamed, ways, reordered }: FlowDifference): string => {
    const [drawn, gone, ruled] = (['added', 'removed', 'changed'] as const).map(what => ways.filter(way => way.what === what));
    return [
      added.length > 0 && t('agentEdit.versions.added', { names: formatList(added.map(named)) }),
      removed.length > 0 && t('agentEdit.versions.removed', { names: formatList(removed.map(named)) }),
      changed.length > 0 && t('agentEdit.versions.changed', { names: formatList(changed.map(({ step, values }) => valuesInStep(named(step), values, { t, formatList }))) }),
      renamed && t('agentEdit.versions.renamed'),
      reordered && t('agentEdit.versions.reconnected'),
      drawn.length > 0 && t('agentBuild.versions.wayNew', { ways: waysInWords(drawn) }),
      gone.length > 0 && t('agentBuild.versions.wayGone', { ways: waysInWords(gone) }),
      ruled.length > 0 && t('agentBuild.versions.wayRule', { ways: waysInWords(ruled) }),
    ].filter(Boolean).join(' · ') || t('agentEdit.versions.same');
  };

  if (!versions && hasFailed) {
    return <EmptyState title={t('agentEdit.versions.failed')} action={<QuietButton onClick={() => { setHasFailed(false); void readNow(); }}>{t('ui.tryAgain')}</QuietButton>} />;
  }
  if (!versions) return <Spinner />;
  if (versions.every(({ isInUse }) => isInUse)) return <Typography color="textSecondary">{t('agentEdit.versions.none')}</Typography>;
  return (
    <Stack spacing={2} sx={{ maxWidth: 820 }}>
      <Typography color="textSecondary">{t('agentEdit.versions.about')}</Typography>
      <LongList items={versions} itemKey={({ versionId }) => versionId} label={t('agentEdit.tab.versions')}>
        {version => {
          const who = version.changedBy?.name ?? version.person;
          const time = version.isInUse ? `${nameOf(version)} · ${timeOf(version)}` : timeOf(version);
          return (
            <ItemRow
              primary={who ? t('agentEdit.versions.by', { time, name: who }) : time}
              secondary={[
                version.difference ? words(version.difference) : t('agentEdit.versions.first'),
                version.replaced && (version.replaced.by ? t('agentEdit.versions.replacedBy', { name: version.replaced.by }) : t('agentEdit.versions.replaced')),
              ].filter(Boolean).join(' · ')}
              state={!version.isInUse && (
                <Box sx={{ ml: { xs: -1, sm: 0 } }}>
                  <QuietButton size="small" onClick={() => setCompared(version.versionId)}>{t('agentEdit.versions.compare')}</QuietButton>
                  <QuietButton changes size="small" loading={reading === version.versionId} onClick={() => void use(version)}>{t('agentEdit.versions.use')}</QuietButton>
                </Box>
              )}
            />
          );
        }}
      </LongList>
      {compared && (
        <Sheet open title={t('agentBuild.versions.title')} onClose={() => setCompared(undefined)}>
          <VersionChanges key={compared} agentId={agent.id} versions={versions} first={compared} nameOf={nameOf} onUse={bringIn} />
        </Sheet>
      )}
    </Stack>
  );
}

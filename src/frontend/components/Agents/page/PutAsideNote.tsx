'use client';

import { useRef, useState } from 'react';
import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { flowService, type FlowVersionSummary } from '@/frontend/services/flow';
import { withValueAt } from '@/shared/utils/flowPlaces';
import type { AgentDocument, Written } from './agentDocument';
import type { NamedApps } from '../steps/stepWords';
import { placeName } from './placeWords';
import { useAgentState } from './useAgentDocument';

const isSamePlace = (left: readonly string[], right: readonly string[]) => left.join('\n') === right.join('\n');

/** Says that somebody wrote in the same place at the same time and theirs counts, and gives the own one back. */
export default function PutAsideNote({ work, apps }: { work: AgentDocument; apps: NamedApps | undefined }) {
  const { t, formatList } = useI18n();
  const { agent, putAside } = useAgentState(work);
  const told = useRef(new Set<string>());
  const [note, setNote] = useState<{ by?: string; mine: Written[] }>();

  useUpToDate([], async () => {
    if (putAside.length === 0) return;
    const holds = ({ savedAt, madeAt = savedAt, replaced }: FlowVersionSummary, { place, savedWith }: Written) =>
      savedWith <= madeAt && replaced?.places.some(other => isSamePlace(other, place));
    const news = (await flowService.listFlowVersions(agent.id))
      .filter(version => !told.current.has(version.versionId) && putAside.some(mine => holds(version, mine)));
    if (news.length === 0) return;
    news.forEach(({ versionId }) => told.current.add(versionId));
    setNote({ by: news[0].replaced?.by, mine: putAside.filter(mine => news.some(version => holds(version, mine))) });
  }, { of: putAside });

  if (!note) return null;
  const what = formatList(note.mine.map(({ place }) => placeName(agent, place, { t, formatList }, apps)));
  const takeMine = () => {
    work.replace(current => note.mine.reduce((all, { place, value }) => withValueAt(all, place, value), current));
    setNote(undefined);
  };
  return (
    <Alert
      severity="info"
      sx={{ mt: 1.5, flexWrap: 'wrap' }}
      action={(
        <>
          <QuietButton size="small" onClick={takeMine}>{t('agentEdit.putAside.takeMine')}</QuietButton>
          <QuietButton size="small" onClick={() => setNote(undefined)}>{t('common.close')}</QuietButton>
        </>
      )}
    >
      {note.by ? t('agentEdit.putAside.by', { name: note.by, what }) : t('agentEdit.putAside.elsewhere', { what })}
    </Alert>
  );
}

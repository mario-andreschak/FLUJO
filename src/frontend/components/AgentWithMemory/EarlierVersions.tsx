"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { Box, CircularProgress, Stack, Typography } from '@mui/material';
import { Fold, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { personasService } from '@/frontend/services/personas';
import type { PersonaVersion, PersonaVersionPage } from '@/shared/types/enduringAgent';
import { useAgentPage } from './AgentContext';

const FIELD_LABEL: Record<PersonaVersion['fields'][number]['field'], TranslationKey> = {
  name: 'agentPage.setup.name',
  mission: 'agentPage.setup.mission',
  presentation: 'agentPage.versions.presentation',
  roleVersionId: 'agentPage.setup.template',
  autonomyLevel: 'agentPage.setup.learning',
  interruptionPolicy: 'agentPage.setup.newWork',
  coreBinding: 'agentPage.setup.steps',
  behaviors: 'agentPage.abilities',
  apps: 'agentPage.apps',
  title: 'agentPage.task.what',
  description: 'agentPage.task.about',
  nextAction: 'agentPage.task.next',
  deadline: 'agentPage.task.deadline',
  priority: 'agentPage.priority',
  dependencyIds: 'agentPage.task.first',
  successCriteria: 'agentPage.goal.reachedWhen',
  goalPlan: 'agentPage.goal.limits',
};

function Versions({ taskId, updatedAt }: { taskId?: string; updatedAt: number }) {
  const { t, formatDate } = useI18n();
  const { id, act, offerUndo } = useAgentPage();
  const [pages, setPages] = useState<PersonaVersionPage | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback((before?: number) => personasService.versions(id, { taskId, before }).then((page) => {
    setPages((shown) => (before !== undefined && shown ? { ...page, versions: [...shown.versions, ...page.versions] } : page));
    setFailed(false);
  }, () => setFailed(true)), [id, taskId]);
  useEffect(() => { void load(); }, [load, updatedAt]);

  const bringBack = (version: PersonaVersion) => act(async () => {
    const newest = pages?.versions[0]?.id;
    await personasService.restoreVersion(id, version.id, taskId);
    const { versions: [kept] } = await personasService.versions(id, { taskId });
    if (kept && kept.id !== newest) {
      offerUndo({ message: t('agentPage.versions.backNote'), run: () => personasService.restoreVersion(id, kept.id, taskId) });
    }
  });

  if (failed) return <QuietButton onClick={() => void load()}>{t('ui.tryAgain')}</QuietButton>;
  if (!pages) return <CircularProgress size={20} aria-label={t('agentPage.loading')} />;
  if (pages.versions.length === 0) return <Typography color="textSecondary">{t('agentPage.versions.none')}</Typography>;
  return (
    <>
      <LongList items={pages.versions} itemKey={(version) => version.id}>
        {(version) => {
          const date = formatDate(version.changedAt, { dateStyle: 'medium', timeStyle: 'short' });
          return (
            <Stack sx={{ py: 1.5, alignItems: 'flex-start' }}>
              <Typography variant="body2" color="textSecondary">
                {version.changedBy
                  ? t('agentPage.versions.untilBy', { date, name: version.changedBy })
                  : t('agentPage.versions.until', { date })}
              </Typography>
              {version.fields.map(({ field, text }) => (
                <Box key={field} sx={{ minWidth: 0, maxWidth: '100%' }}>
                  <Typography component="span" sx={{ fontWeight: 570 }}>{t(FIELD_LABEL[field])}</Typography>
                  {text ? <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</Typography> : null}
                </Box>
              ))}
              <QuietButton changes size="small" sx={{ ml: -1.25 }} onClick={() => void bringBack(version)}>{t('ui.bringBack')}</QuietButton>
            </Stack>
          );
        }}
      </LongList>
      {pages.older === null ? null : (
        <QuietButton onClick={() => void load(pages.older!)}>{t('agentPage.versions.older')}</QuietButton>
      )}
    </>
  );
}

/** What was there before each change of the agent or of one task, to read and to bring back. */
export default function EarlierVersions(props: { taskId?: string; updatedAt: number }) {
  const { t } = useI18n();
  return <Fold title={t('agentPage.versions')}><Versions {...props} /></Fold>;
}

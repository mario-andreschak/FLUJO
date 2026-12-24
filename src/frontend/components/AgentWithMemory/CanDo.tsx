"use client";

import React, { useEffect, useState } from 'react';
import { CircularProgress, Typography } from '@mui/material';
import { ItemRow, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService, type PersonaExecutionPreview } from '@/frontend/services/personas';
import { useAgentPage } from './AgentContext';

const CHANGES_MEMORY = new Set<string>(['remember', 'correct', 'forget', 'pin', 'unpin']);

/** What the agent can use right now, as the server would hand it over for the next task. */
export default function CanDo() {
  const { t, formatList } = useI18n();
  const { detail, hrefTo } = useAgentPage();
  const { id, updatedAt } = detail.persona;
  const [preview, setPreview] = useState<PersonaExecutionPreview | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    personasService.executionPreview(id).then(
      (next) => { if (current) { setPreview(next); setFailed(false); } },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [id, updatedAt]);

  const rows = preview ? [
    {
      key: 'memory',
      label: t('agentPage.can.memory'),
      value: t(preview.nativeAbilities.some((ability) => CHANGES_MEMORY.has(ability))
        ? 'agentPage.can.memoryOn'
        : preview.nativeAbilities.includes('recall') ? 'agentPage.can.memoryReads' : 'agentPage.can.off'),
    },
    {
      key: 'tasks',
      label: t('agentPage.can.tasks'),
      value: t(preview.nativeAbilities.some((ability) => ability.startsWith('work_item_')) ? 'agentPage.can.tasksOn' : 'agentPage.can.off'),
    },
    {
      key: 'better',
      label: t('agentPage.can.better'),
      value: t(preview.nativeAbilities.includes('suggest_improvement') ? 'agentPage.can.betterOn' : 'agentPage.can.off'),
    },
    {
      key: 'apps',
      label: t('agentPage.apps'),
      value: preview.apps.length > 0 ? formatList(preview.apps) : t('agentPage.can.noApps'),
    },
    {
      key: 'abilities',
      label: t('agentPage.abilities'),
      value: preview.behaviors.length > 0
        ? formatList(preview.behaviors.map(({ name }) => name))
        : t('agentPage.can.noAbilities'),
    },
  ] : [];

  return (
    <Section
      title={t('agentPage.can.title')}
      action={<QuietButton href={hrefTo({ tab: 'setup', section: 'abilities' })}>{t('agentPage.change')}</QuietButton>}
    >
      {preview ? (
        <LongList items={rows} itemKey={(row) => row.key}>
          {(row) => <ItemRow primary={row.label} secondary={row.value} />}
        </LongList>
      ) : failed
        ? <Typography color="textSecondary">{t('agentPage.can.failed')}</Typography>
        : <CircularProgress size={20} aria-label={t('agentPage.loading')} />}
    </Section>
  );
}

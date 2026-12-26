"use client";

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CircularProgress, Typography } from '@mui/material';
import { LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { BehaviorProposal, BehaviorProposalWithOutcome } from '@/shared/types/enduringAgent';
import { useAgentPage, type UndoOffer } from '../AgentContext';
import ShareSheet from './ShareSheet';
import SuggestionItem from './SuggestionItem';

const isOver = ({ status }: BehaviorProposal) => status === 'rejected' || status === 'rolled_back';

export default function Suggestions() {
  const { t } = useI18n();
  const { id, detail, act } = useAgentPage();
  const [suggestions, setSuggestions] = useState<BehaviorProposalWithOutcome[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sharing, setSharing] = useState<BehaviorProposal | null>(null);
  const { updatedAt } = detail.persona;

  const load = useCallback(() => personasService.improvements(id).then((next) => {
    setSuggestions(next);
    setFailed(false);
  }, () => setFailed(true)), [id]);
  useEffect(() => { void load(); }, [load, updatedAt]);

  const shown = useMemo(() => [...suggestions ?? []].sort((left, right) => (
    Number(isOver(left)) - Number(isOver(right)) || right.updatedAt - left.updatedAt
  )), [suggestions]);
  const decide = (run: () => Promise<unknown>, undo?: UndoOffer) => act(async () => {
    await run();
    await load();
  }, undo);

  return (
    <Section title={t('agentPage.suggestions')} description={t('agentPage.suggestions.help')} anchor="suggestions">
      {suggestions === null ? (
        failed ? (
          <Typography component="div" color="textSecondary">
            {t('agentPage.suggestions.failed')}
            <QuietButton onClick={() => void load()}>{t('ui.tryAgain')}</QuietButton>
          </Typography>
        ) : <CircularProgress size={20} aria-label={t('agentPage.loading')} />
      ) : shown.length === 0 ? <Typography color="textSecondary">{t('agentPage.suggestions.none')}</Typography> : (
        <LongList items={shown} itemKey={(suggestion) => suggestion.id} first={10}>
          {(suggestion) => (
            <SuggestionItem
              suggestion={suggestion}
              onUse={() => void decide(() => personasService.applyImprovement(id, suggestion.id), {
                message: t('agentPage.suggestions.usedNote'),
                run: async () => {
                  await personasService.undoImprovement(id, suggestion.id);
                  await load();
                },
              })}
              onReject={() => void decide(() => personasService.rejectImprovement(id, suggestion.id), {
                message: t('agentPage.suggestions.refusedNote'),
                run: async () => {
                  await personasService.reopenImprovement(id, suggestion.id);
                  await load();
                },
              })}
              onStop={() => void decide(() => personasService.undoImprovement(id, suggestion.id), {
                message: t('agentPage.suggestions.stoppedNote'),
                run: async () => {
                  await personasService.applyImprovement(id, suggestion.id);
                  await load();
                },
              })}
              onShare={() => setSharing(suggestion)}
            />
          )}
        </LongList>
      )}
      <ShareSheet suggestion={sharing} onClose={() => setSharing(null)} onShared={load} />
    </Section>
  );
}

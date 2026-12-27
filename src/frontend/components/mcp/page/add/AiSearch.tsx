'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Failed } from '@/frontend/chat/setup/Failed';
import { NotLoaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { Field, ItemRow, MainButton, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useCancelableWork } from '@/frontend/hooks/useCancelableWork';
import { researchMcpConnection } from '@/frontend/services/mcp/assistant';
import { modelService } from '@/frontend/services/model';
import { supportsMcpModelRiskAssessment } from '@/shared/mcpModelRiskAssessment';
import type { McpAssistantResearchResult } from '@/shared/types/mcp/assistant';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { offerFromAi, type AppOffer } from './offers';
import { reasonOf } from '@/frontend/utils/request';

const loadModels = async () => (await modelService.loadModels()).filter(supportsMcpModelRiskAssessment);

/** The person says what is needed; an AI looks for the app that fits. */
export default function AiSearch({ wish: wished, onOffer }: { wish: string; onOffer: (offer: AppOffer) => void }) {
  const { t } = useI18n();
  const models = useReading('models', loadModels);
  const [chosen, setChosen] = useState<string>();
  const [wish, setWish] = useState(wished);
  const [doing, setDoing] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [result, setResult] = useState<McpAssistantResearchResult>();
  const work = useCancelableWork();
  const modelId = chosen ?? models.value?.[0]?.id ?? '';
  const isBusy = doing !== undefined;

  const search = async () => {
    if (!wish.trim() || isBusy) return;
    const signal = work.begin();
    setDoing(t('apps.add.searching'));
    setFailed(undefined);
    setResult(undefined);
    try {
      const answer = await researchMcpConnection({ query: wish.trim(), modelId }, event => {
        if (event.type === 'progress') setDoing(event.message);
      }, signal);
      if (!signal.aborted) setResult(answer);
    } catch (error) {
      if (!signal.aborted) setFailed(reasonOf(error));
    }
    setDoing(undefined);
  };

  return (
    <Stack spacing={2}>
      <Stack component="form" spacing={2} onSubmit={event => { event.preventDefault(); void search(); }}>
        <Field
          multiline
          name="wish"
          label={t('apps.ai.wish')}
          placeholder={t('mcp.ai.placeholder')}
          value={wish}
          onChange={event => setWish(event.target.value)}
          slotProps={{ htmlInput: { maxLength: 400 } }}
        />
        {models.value && models.value.length > 1 && (
          <Field select name="searchModel" label={t('apps.help.ai')} value={modelId} onChange={event => setChosen(event.target.value)}>
            {[...distinctModelNames(models.value)].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
          </Field>
        )}
        {Boolean(models.failure) && !models.value && <NotLoaded from={models}>{t('models.error.description')}</NotLoaded>}
        {models.value?.length === 0 && <Typography color="textSecondary">{t('apps.ai.none')}</Typography>}
        <Stack direction="row" spacing={1} aria-live="polite" sx={{ alignItems: 'center' }}>
          {isBusy
            ? <><StatusLabel state="working" label={doing} /><QuietButton onClick={work.cancel}>{t('apps.tool.stop')}</QuietButton></>
            : <MainButton type="submit" disabled={!models.value || !wish.trim()}>{t('apps.ai.search')}</MainButton>}
        </Stack>
      </Stack>
      <Failed reason={failed}>{t('apps.ai.failed')}</Failed>
      {result && (
        <section aria-label={t('apps.ai.found')}>
          <Typography role="status" sx={{ mb: 1 }}>{result.summary}</Typography>
          {result.candidates.map(candidate => (
            <ItemRow
              key={candidate.id}
              primary={candidate.title}
              secondary={candidate.description}
              state={candidate.id === result.recommendedId && <Typography variant="body2" color="textSecondary">{t('mcp.ai.bestMatch')}</Typography>}
              trailing={<ChevronRightRounded fontSize="small" />}
              onSelect={() => onOffer(offerFromAi(candidate))}
            />
          ))}
        </section>
      )}
    </Stack>
  );
}

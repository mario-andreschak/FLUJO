'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Alert, Box, Link as TextLink, MenuItem, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useReading } from '@/frontend/hooks/useReading';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { troubleshootMcpConnection } from '@/frontend/services/mcp/assistant';
import { modelService } from '@/frontend/services/model';
import type { McpTroubleshootPatch, McpTroubleshootResult } from '@/shared/types/mcp/assistant';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import type { AppConfig } from './appFacts';
import { changesFrom, questionAbout } from './appHelp';
import type { AppChanges, AppProblem } from './appsStore';
import PlainText from './PlainText';
import SaveFailed from './SaveFailed';

const loadModels = () => modelService.loadModels();

const PROPOSED = ['command', 'args', 'serverUrl', 'rootPath', 'installCommand', 'buildCommand', 'addEnvNames', 'addHeaderNames'] as const;

function Proposal({ patch, onUse }: { patch: McpTroubleshootPatch; onUse: () => void }) {
  const { t } = useI18n();
  const lines = PROPOSED.flatMap(part => {
    const value = patch[part];
    return value === undefined || value.length === 0 ? [] : [[part, Array.isArray(value) ? value.join('\n') : value] as const];
  });
  if (!lines.length) return null;
  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Typography sx={{ fontWeight: 570 }}>{t('apps.help.proposal')}</Typography>
      {lines.map(([part, value]) => (
        <Box key={part} sx={{ alignSelf: 'stretch' }}>
          <Typography variant="body2" color="textSecondary">{t(`apps.help.${part}`)}</Typography>
          <PlainText>{value}</PlainText>
        </Box>
      ))}
      <MainButton onClick={onUse}>{t('apps.help.use')}</MainButton>
    </Stack>
  );
}

/** An AI reads why an app does not start and proposes what to change. */
export default function AppHelper({ app, reason, output, onSave }: {
  app: AppConfig;
  reason?: string;
  output?: string;
  /** Resolves to what went wrong, or to nothing. */
  onSave: (changes: AppChanges) => Promise<AppProblem | undefined>;
}) {
  const { t } = useI18n();
  const models = useReading('models', loadModels);
  const [chosen, setChosen] = useState<string>();
  const [answer, setAnswer] = useState<McpTroubleshootResult>();
  const [problem, setProblem] = useState<AppProblem>();
  const { isBusy, failed, run } = useDoing();
  const modelId = chosen ?? models.value?.[0]?.id;

  if (!models.value) return <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>;
  if (!modelId) return <TextLink component={Link} href="/models?add=1">{t('apps.help.addAi')}</TextLink>;

  const ask = () => {
    setProblem(undefined);
    void run(() => troubleshootMcpConnection({ ...questionAbout(app, { reason, output }), modelId }), setAnswer);
  };
  const use = async (patch: McpTroubleshootPatch) => {
    const refused = await onSave(changesFrom(app, patch));
    setProblem(refused);
    if (!refused) setAnswer(undefined);
  };

  return (
    <Stack spacing={2}>
      {models.value.length > 1 && (
        <Field select name="helperModel" label={t('apps.help.ai')} value={modelId} onChange={event => setChosen(event.target.value)}>
          {[...distinctModelNames(models.value)].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
        </Field>
      )}
      <Typography variant="body2" color="textSecondary">{t('apps.help.privacy')}</Typography>
      <QuietButton loading={isBusy} onClick={ask} sx={{ alignSelf: 'flex-start', ml: -1.5 }}>{t('apps.help.ask')}</QuietButton>
      <Failed reason={failed}>{t('apps.help.failed')}</Failed>
      {answer && (
        <Stack spacing={1.5} role="status">
          <Typography>{answer.diagnosis}</Typography>
          {answer.steps.length > 0 && (
            <Box component="ol" sx={{ m: 0, pl: 3 }}>
              {answer.steps.map(step => <Typography component="li" key={step}>{step}</Typography>)}
            </Box>
          )}
          {answer.authHelp && <Alert severity="info">{answer.authHelp}</Alert>}
          {answer.researchedUrls?.map(url => (
            <TextLink key={url} href={url} target="_blank" rel="noreferrer" sx={{ overflowWrap: 'anywhere' }}>{url}</TextLink>
          ))}
          {answer.patch && <Proposal patch={answer.patch} onUse={() => void use(answer.patch!)} />}
        </Stack>
      )}
      <SaveFailed problem={problem} />
    </Stack>
  );
}

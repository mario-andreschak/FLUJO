'use client';

import { useState } from 'react';
import { Alert, Box, Button, Chip, FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { HarnessPolicySchema, type HarnessPolicy } from '@/shared/types/harnessIntegration';
import { errorKey, shownRubric, type ModelOption, type ProfileAction, type ProfileView, type TargetOption } from './harnessApi';

/** The settings and versions of one step: improving by itself, and going back or forward. */
export default function TargetVersions({ option, profile, models, busy, onChange, onExperiment }: {
  option: TargetOption; profile: ProfileView | undefined; models: ModelOption[]; busy: boolean;
  onChange: (action: ProfileAction) => void; onExperiment: (id: string) => void;
}) {
  const { t, formatDate } = useI18n();
  const saved = profile?.policy ?? HarnessPolicySchema.parse({ modelId: option.modelId ?? models[0]?.id ?? 'none' });
  const [draft, setDraft] = useState<HarnessPolicy>();
  const [inspected, setInspected] = useState<string>();
  const policy = draft ?? saved;
  const usable = models.some(model => model.id === policy.modelId);
  const save = (change: Partial<HarnessPolicy> = {}) => {
    onChange({ action: 'configure', target: option.target, policy: { ...policy, ...change } });
    setDraft(undefined);
  };
  const time = (at: number) => formatDate(at, { dateStyle: 'medium', timeStyle: 'short' });
  const running = profile?.runningExperimentId ?? profile?.queue.experimentId;
  const activeIndex = profile?.versions.findIndex(version => version.id === profile.activeVersionId) ?? -1;
  return <Stack spacing={2}>
    <FormControlLabel label={t('harness.automatic')} control={<Switch disabled={busy || (!usable && !saved.automatic)} checked={saved.automatic}
      onChange={event => save({ automatic: event.target.checked })} />} />
    <Typography variant="body2" color="text.secondary">{t('harness.automaticHelp')}</Typography>
    {saved.automatic && profile && <Typography variant="body2">{running ? t('harness.auto.working') : t('harness.auto.waiting', { count: profile.queue.pendingTasks })}
      {running && <Button size="small" onClick={() => onExperiment(running)}>{t('harness.show')}</Button>}</Typography>}
    {profile?.lastErrorCode && <Alert severity="warning">{t(errorKey(profile.lastErrorCode))}</Alert>}
    <Box component="details">
      <Box component="summary" sx={{ cursor: 'pointer' }}>{t('harness.auto.settings')}</Box>
      <Stack spacing={2} sx={{ mt: 2 }}>
        <TextField select label={t('harness.model')} value={usable ? policy.modelId : ''} disabled={busy} onChange={event => setDraft({ ...policy, modelId: event.target.value })}>
          {models.map(item => <MenuItem key={item.id} value={item.id}>{item.label}</MenuItem>)}
        </TextField>
        <TextField label={t('harness.rubric')} multiline minRows={2} value={shownRubric(policy.rubric, t)} disabled={busy} onChange={event => setDraft({ ...policy, rubric: event.target.value })} />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField fullWidth type="number" label={t('harness.rounds')} value={policy.rounds} disabled={busy} slotProps={{ htmlInput: { min: 1 } }}
            onChange={event => setDraft({ ...policy, rounds: Math.max(1, Math.round(Number(event.target.value)) || 1) })} />
          <TextField fullWidth type="number" label={t('harness.cooldown')} value={policy.cooldownMinutes} disabled={busy} slotProps={{ htmlInput: { min: 0 } }}
            onChange={event => setDraft({ ...policy, cooldownMinutes: Math.max(0, Number(event.target.value) || 0) })} />
          <TextField fullWidth type="number" label={t('harness.probeCalls')} value={policy.maxModelCallsPerProbe ?? ''} disabled={busy} slotProps={{ htmlInput: { min: 1 } }}
            onChange={event => setDraft({ ...policy, maxModelCallsPerProbe: Math.round(Number(event.target.value)) || undefined })} />
        </Stack>
        <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={busy || !draft || !policy.rubric.trim()} onClick={() => save()}>{t('harness.save')}</Button>
      </Stack>
    </Box>
    {profile && <>
      <Typography variant="h6" component="h3">{t('harness.versions')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('harness.activationHelp')}</Typography>
      {profile.versions.map((version, index) => <Box key={version.id} sx={{ border: 1, borderColor: 'divider', p: 2, borderRadius: 2 }}>
        <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography sx={{ overflowWrap: 'anywhere' }}>{t('harness.version', { number: index + 1 })} · {version.label ?? t(index ? 'harness.version.edited' : 'harness.version.first')} · {time(version.createdAt)}</Typography>
          {version.id === profile.activeVersionId
            ? <Chip size="small" color="success" label={t('harness.active')} />
            : <Button disabled={busy} onClick={() => onChange({ action: 'activate', profileId: profile.id, versionId: version.id })}>{t(index < activeIndex ? 'harness.goBack' : 'harness.activate')}</Button>}
          <Button size="small" aria-expanded={inspected === version.id} onClick={() => setInspected(inspected === version.id ? undefined : version.id)}>{t('harness.show')}</Button>
          {version.experimentId && <Button size="small" onClick={() => onExperiment(version.experimentId!)}>{t('harness.evidence')}</Button>}
        </Stack>
        {inspected === version.id && <Box component="pre" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit', bgcolor: 'action.hover', p: 2 }}>{version.prompt}</Box>}
      </Box>).reverse()}
      <Box component="details">
        <Box component="summary" sx={{ cursor: 'pointer' }}>{t('harness.events')}</Box>
        {[...profile.events].reverse().map((event, index) => <Typography key={index} variant="body2" color="text.secondary">{time(event.at)} · {t(`harness.event.${event.action}`)}</Typography>)}
      </Box>
    </>}
  </Stack>;
}

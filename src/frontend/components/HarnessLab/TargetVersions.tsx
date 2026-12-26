'use client';

import { useState } from 'react';
import { Alert, Box, MenuItem, Stack, Switch, Typography } from '@mui/material';
import { NumberValue } from '@/frontend/components/Agents/steps/forms/parts';
import { Field, Fold, LongList, QuietButton, Section, SettingRow, StatusLabel } from '@/frontend/components/ui';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { HarnessPolicySchema, type HarnessPolicy } from '@/shared/types/harnessIntegration';
import { errorKey, shownRubric, type ModelOption, type ProfileAction, type ProfileView, type TargetOption } from './harnessApi';
import WrittenText from './WrittenText';

/** The settings and versions of one step: improving by itself, and going back or forward. */
export default function TargetVersions({ option, profile, models, busy, onChange, onExperiment }: {
  option: TargetOption; profile: ProfileView | undefined; models: ModelOption[]; busy: boolean;
  onChange: (action: ProfileAction) => void; onExperiment: (id: string) => void;
}) {
  const { t, formatDate } = useI18n();
  const saved = profile?.policy ?? HarnessPolicySchema.parse({ modelId: option.modelId ?? models[0]?.id ?? 'none' });
  const [typed, setTyped] = useState<Partial<HarnessPolicy>>({});
  const isLookOnly = useIsLookOnly();
  const [inspected, setInspected] = useState<string>();
  const policy = { ...saved, ...typed };
  const usable = models.some(model => model.id === policy.modelId);
  const save = (change: Partial<HarnessPolicy> = {}) => {
    const wanted = { ...policy, ...change, rubric: policy.rubric.trim() || saved.rubric };
    if (JSON.stringify(wanted) !== JSON.stringify(saved)) onChange({ action: 'configure', target: option.target, policy: wanted });
  };
  const time = (at: number) => formatDate(at, { dateStyle: 'medium', timeStyle: 'short' });
  const running = profile?.runningExperimentId ?? profile?.queue.experimentId;
  const activeIndex = profile?.versions.findIndex(version => version.id === profile.activeVersionId) ?? -1;
  return (
    <Stack spacing={1}>
      <SettingRow label={t('harness.automatic')} description={t('harness.automaticHelp')}>
        {({ id, descriptionId }) => (
          <Switch id={id} disabled={isLookOnly || busy || (!usable && !saved.automatic)} checked={saved.automatic} onChange={event => save({ automatic: event.target.checked })} slotProps={{ input: { 'aria-describedby': descriptionId } }} />
        )}
      </SettingRow>
      {saved.automatic && profile && (
        <Typography variant="body2" role="status">
          {running ? t('harness.auto.working') : t('harness.auto.waiting', { count: profile.queue.pendingTasks })}
          {running && <QuietButton size="small" onClick={() => onExperiment(running)}>{t('harness.show')}</QuietButton>}
        </Typography>
      )}
      {profile?.lastErrorCode && <Alert severity="warning">{t(errorKey(profile.lastErrorCode))}</Alert>}
      <Fold title={t('harness.auto.settings')}>
        <Stack spacing={2.5} sx={{ pt: 1 }} onBlur={() => save()}>
          <Field select label={t('harness.model')} value={usable ? policy.modelId : ''} onChange={event => { setTyped({ ...typed, modelId: event.target.value }); save({ modelId: event.target.value }); }}>
            {models.map(item => <MenuItem key={item.id} value={item.id}>{item.label}</MenuItem>)}
          </Field>
          <Field label={t('harness.rubric')} multiline minRows={2} value={shownRubric(policy.rubric, t)} onChange={event => setTyped({ ...typed, rubric: event.target.value })} />
          <NumberValue label={t('harness.rounds')} wrong={t('agentEdit.wholeNumber')} isRequired value={policy.rounds} onChange={rounds => setTyped({ ...typed, rounds })} />
          <NumberValue label={t('harness.cooldown')} wrong={t('harness.cooldown.wrong')} min={0} isRequired value={policy.cooldownMinutes} onChange={cooldownMinutes => setTyped({ ...typed, cooldownMinutes })} />
          <NumberValue label={t('harness.probeCalls')} wrong={t('agentEdit.wholeNumber')} value={policy.maxModelCallsPerProbe} onChange={maxModelCallsPerProbe => setTyped({ ...typed, maxModelCallsPerProbe })} />
        </Stack>
      </Fold>
      {profile && (
        <Section title={t('harness.versions')} description={t('harness.activationHelp')}>
          <LongList items={profile.versions.map((version, index) => ({ version, index })).reverse()} itemKey={({ version }) => version.id}>
            {({ version, index }) => (
              <Box sx={{ py: 1 }}>
                <Typography sx={{ overflowWrap: 'anywhere' }}>{t('harness.version', { number: index + 1 })} · {version.label ?? t(index ? 'harness.version.edited' : 'harness.version.first')}</Typography>
                <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1 }}>
                  <Typography variant="body2" color="textSecondary">{time(version.createdAt)}</Typography>
                  {version.id === profile.activeVersionId
                    ? <StatusLabel state="done" label={t('harness.active')} />
                    : <QuietButton size="small" disabled={busy} onClick={() => onChange({ action: 'activate', profileId: profile.id, versionId: version.id })}>{t(index < activeIndex ? 'harness.goBack' : 'harness.activate')}</QuietButton>}
                  <QuietButton size="small" aria-expanded={inspected === version.id} onClick={() => setInspected(inspected === version.id ? undefined : version.id)}>{t('harness.show')}</QuietButton>
                  {version.experimentId && <QuietButton size="small" onClick={() => onExperiment(version.experimentId!)}>{t('harness.evidence')}</QuietButton>}
                </Stack>
                {inspected === version.id && <WrittenText>{version.prompt}</WrittenText>}
              </Box>
            )}
          </LongList>
          <Fold title={t('harness.events')}>
            {[...profile.events].reverse().map((event, index) => <Typography key={index} variant="body2" color="textSecondary">{time(event.at)} · {t(`harness.event.${event.action}`)}</Typography>)}
          </Fold>
        </Section>
      )}
    </Stack>
  );
}

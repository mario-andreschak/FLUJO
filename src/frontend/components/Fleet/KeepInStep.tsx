'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Box, Stack, Switch, Typography } from '@mui/material';
import {
  FLEET_KEPT_KINDS, type FleetCopyItem, type FleetKeepInStepChange, type FleetKeepInStepView, type FleetKeptKind, type FleetMachineView, type FleetProblem,
} from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { Question, QuietButton, SettingRow, StatusLabel } from '@/frontend/components/ui';
import { DEFAULT_WORKSPACE, getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { FLEET_API, fleetRequest, type FleetResult } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { problemWords } from './problemWords';
import { changedItem, KEPT_AS } from './settingNames';

const LOOK_AGAIN_MS = 2_000;

function Status({ view, name }: { view: FleetKeepInStepView; name: string }) {
  const { t, tp } = useI18n();
  if (view.working) return <StatusLabel state="working" label={t('fleet.inStep.sending', { name })} />;
  if (view.waiting > 0) return <StatusLabel state="paused" label={tp(view.away ? 'fleet.inStep.away' : 'fleet.inStep.waiting', view.waiting, { name })} />;
  const rest = view.leftAlone.length + view.failed.length > 0;
  return <StatusLabel state="done" label={t(rest ? 'fleet.inStep.restUpToDate' : 'fleet.inStep.upToDate')} />;
}

/** "Keep up to date there" (#1892): what is changed here goes to this machine by itself, and never over what was changed there. */
export default function KeepInStep({ machine }: { machine: FleetMachineView }) {
  const { t, locale } = useI18n();
  const translate = useLatest(t);
  const [view, setView] = useState<FleetKeepInStepView | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [saving, setSaving] = useState(false);
  const [askingKeys, setAskingKeys] = useState(false);
  const newest = useRef(0);
  const titleId = useId();
  const { machineId, name } = machine;
  const workspace = getSelectedWorkspace();
  const mayChange = machine.scopesHeld.includes('manage');
  const mayTakeKeys = machine.scopesHeld.includes('logins');
  const itemName = ({ item, name: own }: { item: FleetCopyItem; name: string }) => changedItem({ kind: KEPT_AS[item.kind as FleetKeptKind], name: own }, t);

  const ask = useCallback(async (change?: FleetKeepInStepChange) => {
    const round = ++newest.current;
    const result = await fleetRequest<FleetKeepInStepView>(FLEET_API.machineInStep(machineId), change ? { method: 'PATCH', body: change } : {}, translate.current);
    return round === newest.current ? result : null;
  }, [machineId, translate]);
  const show = useCallback((result: FleetResult<FleetKeepInStepView> | null) => {
    if (!result) return;
    if (result.ok) setView(result.data);
    setProblem(result.ok ? null : result.problem);
  }, []);

  useEffect(() => { void ask().then(show); }, [ask, show, machine]);
  useTimeout(() => { void ask().then(show); }, view?.working && !saving ? LOOK_AGAIN_MS : null, view);

  const save = async (change: FleetKeepInStepChange) => {
    setSaving(true);
    show(await ask(change));
    setSaving(false);
  };
  const choose = (kind: FleetKeptKind, on: boolean) => {
    void save({ kinds: FLEET_KEPT_KINDS.filter(entry => entry === kind ? on : view?.kinds.includes(entry)) });
  };

  const active = Boolean(view?.kinds.length);
  const travelsWithKeys = view?.kinds.some(kind => kind !== 'setting');
  return (
    <Box component="section" aria-labelledby={titleId} data-testid="fleet-in-step">
      <Typography id={titleId} variant="subtitle2" sx={{ fontWeight: 760 }}>{t('fleet.inStep.title')}</Typography>
      <Typography variant="body2" color="textSecondary">{t('fleet.inStep.help', { name })}</Typography>
      {workspace !== DEFAULT_WORKSPACE && (
        <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>{t('fleet.inStep.workspace', { workspace })}</Typography>
      )}
      {!mayChange && <Typography variant="body2" sx={{ mt: 1 }}>{t('fleet.inStep.needManage', { name })}</Typography>}
      {view && (mayChange || active) && (
        <Box sx={{ mt: 0.5 }}>
          {FLEET_KEPT_KINDS.map(kind => {
            const on = view.kinds.includes(kind);
            return (
              <SettingRow key={kind} label={t(`fleet.inStep.kind.${kind}`)} description={kind === 'flow' ? t('fleet.inStep.agentsHelp') : undefined}>
                {({ id, descriptionId }) => (
                  <Switch
                    id={id}
                    checked={on}
                    disabled={saving || (!mayChange && !on)}
                    onChange={(event) => choose(kind, event.target.checked)}
                    slotProps={{ input: { 'aria-describedby': descriptionId } }}
                  />
                )}
              </SettingRow>
            );
          })}
          {travelsWithKeys && (
            <SettingRow label={t('fleet.inStep.keys')} description={t(mayTakeKeys ? 'fleet.inStep.keysHelp' : 'fleet.inStep.needLogins', { name })}>
              {({ id, descriptionId }) => (
                <Switch
                  id={id}
                  checked={view.withKeys}
                  disabled={saving || (!mayTakeKeys && !view.withKeys)}
                  onChange={(event) => { if (event.target.checked) setAskingKeys(true); else void save({ withKeys: false }); }}
                  slotProps={{ input: { 'aria-describedby': descriptionId } }}
                />
              )}
            </SettingRow>
          )}
        </Box>
      )}
      {problem && <Box sx={{ mt: 1 }}><FleetProblemAlert problem={problem} dense onRetry={() => { void ask().then(show); }} /></Box>}
      {view && active && (
        <Stack spacing={1.5} sx={{ mt: 1 }}>
          <Box role="status"><Status view={view} name={name} /></Box>
          {view.problem && !view.working && <FleetProblemAlert problem={view.problem} dense />}
          {view.leftAlone.length > 0 && (
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.inStep.leftAlone', { name })}</Typography>
              <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {view.leftAlone.map(entry => {
                  const gone = entry.why === 'deleted';
                  return (
                    <Box component="li" key={`${entry.item.kind}:${entry.item.id}`} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 1, py: 0.5 }}>
                      <Box sx={{ minWidth: 0, flex: '1 1 180px', overflowWrap: 'anywhere' }}>
                        <Typography variant="body2">{itemName(entry)}</Typography>
                        <Typography variant="body2" color="textSecondary">{t(`fleet.inStep.why.${entry.why}`)}</Typography>
                      </Box>
                      <QuietButton
                        size="small"
                        disabled={saving}
                        aria-label={t(gone ? 'fleet.inStep.addAgainNamed' : 'fleet.inStep.replaceNamed', { item: itemName(entry) })}
                        onClick={() => { void save({ replace: [entry.item] }); }}
                      >
                        {t(gone ? 'fleet.inStep.addAgain' : 'fleet.inStep.replace')}
                      </QuietButton>
                    </Box>
                  );
                })}
              </Box>
              {view.leftAlone.length > 1 && (
                <Box sx={{ textAlign: 'right' }}>
                  <QuietButton size="small" disabled={saving} onClick={() => { void save({ replace: view.leftAlone.map(entry => entry.item) }); }}>
                    {t('fleet.inStep.replaceAll')}
                  </QuietButton>
                </Box>
              )}
              <Typography variant="body2" color="textSecondary">{t('fleet.inStep.replaceHelp', { name })}</Typography>
            </Box>
          )}
          {view.failed.length > 0 && (
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.inStep.failed')}</Typography>
              <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {view.failed.map(entry => {
                  const words = problemWords(entry.problem, t, locale);
                  return (
                    <Box component="li" key={`${entry.item.kind}:${entry.item.id}`} sx={{ py: 0.5, overflowWrap: 'anywhere' }}>
                      <Typography variant="body2">{itemName(entry)}</Typography>
                      <Typography variant="body2" color="textSecondary">{[words.title, words.action].filter(Boolean).join(' ')}</Typography>
                    </Box>
                  );
                })}
              </Box>
              <Typography variant="body2" color="textSecondary">{t('fleet.inStep.failedHelp')}</Typography>
            </Box>
          )}
        </Stack>
      )}
      <Question
        open={askingKeys}
        title={t('fleet.copy.secretsTitle', { name })}
        description={t('fleet.inStep.keysText', { name })}
        actionLabel={t('fleet.copy.secretsSend')}
        safeLabel={t('fleet.common.cancel')}
        onClose={() => setAskingKeys(false)}
        onAction={() => { setAskingKeys(false); void save({ withKeys: true }); }}
      />
    </Box>
  );
}

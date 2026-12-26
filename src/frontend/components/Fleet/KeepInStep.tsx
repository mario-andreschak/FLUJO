'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { List, Stack, Switch, Typography } from '@mui/material';
import {
  FLEET_KEPT_KINDS, KEPT_AS, type FleetCopyItem, type FleetKeepInStepChange, type FleetKeepInStepView, type FleetKeptKind, type FleetMachineView, type FleetProblem,
} from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { Fold, ItemRow, Question, QuietButton, Section, SettingRow, StatusLabel } from '@/frontend/components/ui';
import { DEFAULT_WORKSPACE, getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { FLEET_API, fleetRequest, type FleetResult } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import { changedItem } from './settingNames';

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
  const { t } = useI18n();
  const translate = useLatest(t);
  const [view, setView] = useState<FleetKeepInStepView | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [saving, setSaving] = useState(false);
  const [askingKeys, setAskingKeys] = useState(false);
  const newest = useRef(0);
  const savingNow = useRef(false);
  const { machineId, name } = machine;
  const workspace = getSelectedWorkspace();
  const mayChange = machine.scopesHeld.includes('manage');
  const mayTakeKeys = machine.scopesHeld.includes('logins');
  const itemName = ({ item, name: own }: { item: FleetCopyItem; name: string }) => changedItem({ kind: KEPT_AS[item.kind as FleetKeptKind], name: own }, t);

  const show = useCallback((result: FleetResult<FleetKeepInStepView>) => {
    if (result.ok) setView(result.data);
    setProblem(result.ok ? null : result.problem);
  }, []);
  const look = useCallback(async () => {
    if (savingNow.current) return;
    const round = ++newest.current;
    const result = await fleetRequest<FleetKeepInStepView>(FLEET_API.machineInStep(machineId), {}, translate.current);
    if (round === newest.current) show(result);
  }, [machineId, show, translate]);

  useEffect(() => { void look(); }, [look, machine]);
  useTimeout(() => { void look(); }, view?.working && !saving ? LOOK_AGAIN_MS : null, view);

  const save = async (change: FleetKeepInStepChange) => {
    savingNow.current = true;
    newest.current += 1;
    setSaving(true);
    show(await fleetRequest<FleetKeepInStepView>(FLEET_API.machineInStep(machineId), { method: 'PATCH', body: change }, translate.current));
    savingNow.current = false;
    setSaving(false);
  };
  const choose = (kind: FleetKeptKind, on: boolean) => {
    void save({ kinds: FLEET_KEPT_KINDS.filter(entry => entry === kind ? on : view?.kinds.includes(entry)) });
  };

  const active = Boolean(view?.kinds.length);
  const travelsWithKeys = view?.kinds.some(kind => kind !== 'setting');
  const help = [t('fleet.inStep.help', { name }), workspace !== DEFAULT_WORKSPACE && t('fleet.inStep.workspace', { workspace })].filter(Boolean).join(' ');
  return (
    <div data-testid="fleet-in-step">
      <Section title={t('fleet.inStep.title')} description={mayChange ? help : t('fleet.inStep.needManage', { name })}>
        {problem && <FleetProblemAlert problem={problem} dense onRetry={() => { void look(); }} />}
        {view && active && (
          <Stack spacing={1.5} sx={{ mb: 1 }}>
            <div role="status"><Status view={view} name={name} /></div>
            {view.problem && !view.working && view.problem.code !== machine.problem?.code && <FleetProblemAlert problem={view.problem} dense />}
            {view.leftAlone.length > 0 && (
              <div>
                <Typography sx={{ fontWeight: 570 }}>{t('fleet.inStep.leftAlone', { name })}</Typography>
                <List disablePadding sx={{ mx: -1 }}>
                  {view.leftAlone.map(entry => {
                    const isGone = entry.why === 'deleted';
                    return (
                      <li key={`${entry.item.kind}:${entry.item.id}`}>
                        <ItemRow
                          primary={itemName(entry)}
                          secondary={t(`fleet.inStep.why.${entry.why}`)}
                          trailing={(
                            <QuietButton
                              size="small"
                              disabled={saving}
                              aria-label={t(isGone ? 'fleet.inStep.addAgainNamed' : 'fleet.inStep.replaceNamed', { item: itemName(entry) })}
                              onClick={() => { void save({ replace: [entry.item] }); }}
                            >
                              {t(isGone ? 'fleet.inStep.addAgain' : 'fleet.inStep.replace')}
                            </QuietButton>
                          )}
                        />
                      </li>
                    );
                  })}
                </List>
                <Typography variant="body2" color="textSecondary">{t('fleet.inStep.replaceHelp', { name })}</Typography>
                {view.leftAlone.length > 1 && (
                  <QuietButton size="small" disabled={saving} sx={{ ml: -1 }} onClick={() => { void save({ replace: view.leftAlone.map(entry => entry.item) }); }}>
                    {t('fleet.inStep.replaceAll')}
                  </QuietButton>
                )}
              </div>
            )}
            {view.failed.length > 0 && (
              <Stack spacing={1}>
                <Typography sx={{ fontWeight: 570 }}>{t('fleet.inStep.failed')}</Typography>
                {view.failed.map(entry => <FleetProblemAlert key={`${entry.item.kind}:${entry.item.id}`} problem={entry.problem} heading={itemName(entry)} dense />)}
                <Typography variant="body2" color="textSecondary">{t('fleet.inStep.failedHelp')}</Typography>
              </Stack>
            )}
          </Stack>
        )}
        {view && (mayChange || active) && (
          <Fold title={t('machines.inStep.choose')}>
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
          </Fold>
        )}
      </Section>
      <Question
        open={askingKeys}
        title={t('fleet.copy.secretsTitle', { name })}
        description={t('fleet.inStep.keysText', { name })}
        actionLabel={t('fleet.copy.secretsSend')}
        safeLabel={t('fleet.common.cancel')}
        onClose={() => setAskingKeys(false)}
        onAction={() => { setAskingKeys(false); void save({ withKeys: true }); }}
      />
    </div>
  );
}

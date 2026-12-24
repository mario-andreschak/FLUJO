'use client';

import React, { useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItem, ListItemIcon, ListItemText, Stack, Typography,
  useMediaQuery, useTheme,
} from '@mui/material';
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import LoginRounded from '@mui/icons-material/LoginRounded';
import type { FleetCopyItem, FleetCopyResult, FleetCopyResultItem, FleetMachineView, FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { FLEET_API } from './api';
import { secretWords } from './secretWords';
import CopyPicker, { itemLabel, sameItem, useLocalItems, type LocalItems } from './CopyPicker';
import FleetProblemAlert from './FleetProblemAlert';
import { problemWords } from './problemWords';
import { defaultOpenWindow, openMachine, reserveWindow, type OpenWindow } from './openMachine';
import SecretsConfirm, { secretsToSend, travelsAnything, withoutSecrets } from './SecretsConfirm';
import type { FleetActionRunner } from './useFleetAction';

export interface CopyDialogProps {
  machine: FleetMachineView | null;
  actions: FleetActionRunner;
  onClose: () => void;
  onCopied: (notice: string) => void;
  openWindow?: OpenWindow;
  /** What is chosen already when it opens. */
  initial?: FleetCopyItem[];
}

const NOTHING: FleetCopyItem[] = [];

const COPY_TIMEOUT_MS = 5 * 60_000;
/** Where a person signs in to Antigravity and other AI logins on the other machine. */
const MODELS_PATH = '/models';

function localItemOf(item: FleetCopyItem, items: LocalItems | null) {
  const all = items ? [...items.models, ...items.agents, ...items.personas, ...items.tools, ...items.logins, ...items.settings] : [];
  return all.find((entry) => sameItem(entry.item, item)) ?? null;
}

/**
 * The note for a copied item in the person's language when the page knows what it means (an Antigravity model, a
 * Claude login); otherwise the server's own words.
 */
export function noticeText(entry: FleetCopyResultItem, items: LocalItems | null, t: Translator, locale: string): string | undefined {
  if (!entry.notice) return undefined;
  if (locale === 'en') return entry.notice;
  const hint = localItemOf(entry.item, items)?.hint;
  if (entry.item.kind === 'model' && hint === 'antigravity-cli') return t('fleet.copy.antigravityModelNotice');
  if (hint === 'claude-cli' || hint === 'claude') return t('fleet.copy.claudeNote');
  return entry.notice;
}

/** Copy models, agents, agents with memory, tool servers, logins and settings to another machine; each item answers on its own. */
export default function CopyDialog({ machine, actions, onClose, onCopied, openWindow = defaultOpenWindow, initial = NOTHING }: CopyDialogProps) {
  const { t, tp, locale } = useI18n();
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const { items, loading } = useLocalItems(Boolean(machine));
  const [chosen, setChosen] = useState<FleetCopyItem[]>(initial);
  const [withSecrets, setWithSecrets] = useState(false);
  const [withMemories, setWithMemories] = useState(true);
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<(FleetCopyResult & { loginsStayed: boolean }) | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const busy = actions.isPending('copy');
  const travel = secretsToSend(chosen, items);

  const close = () => {
    setChosen(initial);
    setResult(null);
    setProblem(null);
    setAsking(false);
    setWithSecrets(false);
    setWithMemories(true);
    onClose();
  };

  const send = async (secrets: boolean) => {
    if (!machine) return;
    setAsking(false);
    setProblem(null);
    const sending = secrets ? chosen : withoutSecrets(chosen);
    const answer = await actions.run<FleetCopyResult>('copy', FLEET_API.machineCopy(machine.machineId), {
      method: 'POST', body: { items: sending, withSecrets: secrets, ...(withMemories ? {} : { withMemories: false }) }, timeoutMs: COPY_TIMEOUT_MS,
    });
    if (!answer.ok) {
      setProblem(answer.problem);
      return;
    }
    const results = Array.isArray(answer.data?.results) ? answer.data.results : [];
    setResult({ results, ...(answer.data?.problem ? { problem: answer.data.problem } : {}), loginsStayed: sending.length < chosen.length });
    const copied = results.filter((entry) => entry.ok).length;
    onCopied(tp('fleet.copy.copiedNotice', copied, { name: machine.name }));
  };

  const start = () => {
    if (withSecrets && travelsAnything(travel)) setAsking(true);
    else void send(withSecrets);
  };

  const signInThere = async () => {
    if (!machine) return;
    const failed = await openMachine(actions, `copy-open:${machine.machineId}`, machine.machineId, reserveWindow(), openWindow, MODELS_PATH);
    if (failed) setProblem(failed);
  };

  return (
    <Dialog open={Boolean(machine)} onClose={busy ? undefined : close} fullWidth maxWidth="md" fullScreen={phone} aria-labelledby="fleet-copy-title">
      <DialogTitle id="fleet-copy-title" sx={{ fontWeight: 750 }}>
        {machine ? t('fleet.copy.title', { name: machine.name }) : ''}
      </DialogTitle>
      <DialogContent dividers>
        {!result && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">{t('fleet.copy.intro')}</Typography>
            <CopyPicker
              items={items}
              loading={loading}
              value={chosen}
              onChange={setChosen}
              withSecrets={withSecrets}
              onWithSecretsChange={setWithSecrets}
              withMemories={withMemories}
              onWithMemoriesChange={setWithMemories}
              signInThere={machine ? { name: machine.name, open: () => { void signInThere(); }, busy: actions.isPending(`copy-open:${machine.machineId}`) } : undefined}
            />
            {problem && <FleetProblemAlert problem={problem} onRetry={start} retrying={busy} />}
          </Stack>
        )}
        {result && (
          <Stack spacing={1.5}>
            {result.problem && <FleetProblemAlert problem={result.problem} />}
            {problem && <FleetProblemAlert problem={problem} />}
            <Typography variant="body2" color="text.secondary">{t('fleet.copy.resultIntro')}</Typography>
            <List dense aria-label={t('fleet.copy.results')}>
              {result.results.map((entry) => {
                const signIn = !entry.ok && entry.problem?.code === 'LOGIN_NOT_COPYABLE' ? problemWords(entry.problem, t, locale) : null;
                const notice = noticeText(entry, items, t, locale);
                const local = localItemOf(entry.item, items);
                const neededBy = entry.neededBy ? localItemOf(entry.neededBy, items) : null;
                return (
                  <ListItem key={`${entry.item.kind}:${entry.item.id}`} sx={{ alignItems: 'flex-start', px: 0, gap: 1, flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
                    <ListItemIcon sx={{ minWidth: 34, mt: 0.5 }}>
                      {entry.ok ? <CheckCircleRounded color="success" fontSize="small" /> : signIn ? <LoginRounded color="info" fontSize="small" /> : <ErrorOutlineRounded color="error" fontSize="small" />}
                    </ListItemIcon>
                    <ListItemText
                      primary={local?.labelKey ? itemLabel(local, t) : entry.name ?? local?.label ?? entry.item.id}
                      secondary={(
                        <>
                          {entry.ok && <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.itemDone')}</Box>}
                          {entry.neededBy && <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.neededBy', { name: neededBy ? itemLabel(neededBy, t) : entry.neededBy.id })}</Box>}
                          {notice && <Box component="span" sx={{ display: 'block' }}>{notice}</Box>}
                          {entry.ok && entry.item.kind === 'persona' && <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.personaStays')}</Box>}
                          {entry.item.kind !== 'persona' && entry.leftOut && entry.leftOut.length > 0 && (
                            <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.leftOut', { list: entry.leftOut.map((secret) => secretWords(secret, t)).join(', ') })}</Box>
                          )}
                        </>
                      )}
                      slotProps={{ primary: { sx: { fontWeight: 650, overflowWrap: 'anywhere' } }, secondary: { component: 'div' } }}
                      sx={{ minWidth: 0, flex: '1 1 200px' }}
                    />
                    {signIn && machine && (
                      <Alert
                        severity="info"
                        variant="outlined"
                        icon={false}
                        sx={{ flex: '2 1 260px', minWidth: 0, borderRadius: 2.5, py: 0.25 }}
                        action={(
                          <Button
                            size="small"
                            color="inherit"
                            onClick={() => { void signInThere(); }}
                            disabled={actions.isPending(`copy-open:${machine.machineId}`)}
                            sx={{ whiteSpace: 'nowrap', fontWeight: 700 }}
                          >
                            {t('fleet.copy.signInThere', { name: machine.name })}
                          </Button>
                        )}
                      >
                        <Typography variant="body2" sx={{ fontWeight: 700 }}>{signIn.action ?? signIn.title}</Typography>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{signIn.title}</Typography>
                      </Alert>
                    )}
                    {!entry.ok && !signIn && entry.problem && (
                      <Box sx={{ flex: '2 1 260px', minWidth: 0 }}><FleetProblemAlert problem={entry.problem} dense /></Box>
                    )}
                  </ListItem>
                );
              })}
            </List>
            {result.loginsStayed && <Typography variant="body2" color="text.secondary">{t('fleet.copy.loginsStayed')}</Typography>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={close} disabled={busy}>{result ? t('fleet.common.done') : t('fleet.common.cancel')}</Button>
        {!result && (
          <Button
            variant="contained"
            disabled={busy || chosen.length === 0}
            onClick={start}
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
          >
            {busy ? t('fleet.copy.sending') : tp('fleet.copy.send', chosen.length)}
          </Button>
        )}
      </DialogActions>
      {machine && (
        <SecretsConfirm
          open={asking}
          machineName={machine.name}
          travel={travel}
          onSend={() => { void send(true); }}
          onWithout={() => { setWithSecrets(false); void send(false); }}
          onCancel={() => setAsking(false)}
        />
      )}
    </Dialog>
  );
}

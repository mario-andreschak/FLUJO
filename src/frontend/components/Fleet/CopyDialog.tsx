'use client';

import React, { useState } from 'react';
import {
  Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItem, ListItemIcon, ListItemText, Stack, Typography,
  useMediaQuery, useTheme,
} from '@mui/material';
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import type { FleetCopyItem, FleetMachineView, FleetProblem } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_API } from './api';
import CopyPicker, { sameItem, useLocalItems, type LocalItems } from './CopyPicker';
import FleetProblemAlert from './FleetProblemAlert';
import type { CopyResultEntry } from './routeShapes';
import type { FleetActionRunner } from './useFleetAction';

export interface CopyDialogProps {
  machine: FleetMachineView | null;
  actions: FleetActionRunner;
  onClose: () => void;
  onCopied: (notice: string) => void;
}

const COPY_TIMEOUT_MS = 5 * 60_000;

function labelOf(item: FleetCopyItem, items: LocalItems | null): string {
  const all = items ? [...items.models, ...items.agents, ...items.tools, ...items.logins] : [];
  return all.find((entry) => sameItem(entry.item, item))?.label ?? item.id;
}

/** Copy models, agents, tool servers and logins to another machine; each item answers on its own. */
export default function CopyDialog({ machine, actions, onClose, onCopied }: CopyDialogProps) {
  const { t, tp } = useI18n();
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const { items, loading } = useLocalItems(Boolean(machine));
  const [chosen, setChosen] = useState<FleetCopyItem[]>([]);
  const [withSecrets, setWithSecrets] = useState(true);
  const [result, setResult] = useState<{ results: CopyResultEntry[] } | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const busy = actions.isPending('copy');

  const close = () => {
    setChosen([]);
    setResult(null);
    setProblem(null);
    onClose();
  };

  const send = async () => {
    if (!machine) return;
    setProblem(null);
    const answer = await actions.run<{ results?: CopyResultEntry[] }>('copy', FLEET_API.machineCopy(machine.machineId), {
      method: 'POST', body: { items: chosen, withSecrets }, timeoutMs: COPY_TIMEOUT_MS,
    });
    if (!answer.ok) {
      setProblem(answer.problem);
      return;
    }
    const results = Array.isArray(answer.data?.results) ? answer.data.results : [];
    setResult({ results });
    const copied = results.filter((entry) => entry.ok).length;
    onCopied(tp('fleet.copy.copiedNotice', copied, { name: machine.name }));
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
            <CopyPicker items={items} loading={loading} value={chosen} onChange={setChosen} withSecrets={withSecrets} onWithSecretsChange={setWithSecrets} />
            {problem && <FleetProblemAlert problem={problem} onRetry={() => { void send(); }} retrying={busy} />}
          </Stack>
        )}
        {result && (
          <Stack spacing={1.5}>
            <Typography variant="body2" color="text.secondary">{t('fleet.copy.resultIntro')}</Typography>
            <List dense aria-label={t('fleet.copy.results')}>
              {result.results.map((entry) => (
                <ListItem key={`${entry.item.kind}:${entry.item.id}`} sx={{ alignItems: 'flex-start', px: 0 }}>
                  <ListItemIcon sx={{ minWidth: 34, mt: 0.5 }}>
                    {entry.ok ? <CheckCircleRounded color="success" fontSize="small" /> : <ErrorOutlineRounded color="error" fontSize="small" />}
                  </ListItemIcon>
                  <ListItemText
                    primary={entry.name ?? labelOf(entry.item, items)}
                    secondary={(
                      <>
                        {entry.ok && <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.itemDone')}</Box>}
                        {entry.neededBy && <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.neededBy', { name: labelOf(entry.neededBy, items) })}</Box>}
                        {entry.notice && <Box component="span" sx={{ display: 'block' }}>{entry.notice}</Box>}
                        {entry.leftOut && entry.leftOut.length > 0 && (
                          <Box component="span" sx={{ display: 'block' }}>{t('fleet.copy.leftOut', { list: entry.leftOut.join(', ') })}</Box>
                        )}
                      </>
                    )}
                    slotProps={{ secondary: { component: 'div' } }}
                  />
                  {!entry.ok && entry.problem && (
                    <Box sx={{ flex: 2, minWidth: 0 }}><FleetProblemAlert problem={entry.problem} dense /></Box>
                  )}
                </ListItem>
              ))}
            </List>
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={close} disabled={busy}>{result ? t('fleet.common.done') : t('fleet.common.cancel')}</Button>
        {!result && (
          <Button
            variant="contained"
            disabled={busy || chosen.length === 0}
            onClick={() => { void send(); }}
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
          >
            {busy ? t('fleet.copy.sending') : tp('fleet.copy.send', chosen.length)}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

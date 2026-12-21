'use client';

import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItem, ListItemText, Stack, Typography,
  useMediaQuery, useTheme,
} from '@mui/material';
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import type { FleetDirectoryEntry, FleetMachineView, FleetOffers, FleetProblem, FleetScope, FleetUseKind, FleetUseResult } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { FLEET_API, fleetRequest, made } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import type { FleetActionRunner } from './useFleetAction';

export interface UseHereDialogProps {
  machine: FleetMachineView | null;
  actions: FleetActionRunner;
  onClose: () => void;
  onNotice: (text: string) => void;
}

/** One thing another machine offers, as the picker lists it. */
export interface Offer {
  kind: FleetUseKind;
  /** What `POST .../use` takes as `id`: the model or agent id, or the tool server's name. */
  id: string;
  name: string;
  isDefault?: boolean;
  /** Tool servers switched off on that machine can still be added; they work once switched on there. */
  off?: boolean;
}

export interface OfferSection {
  kind: 'models' | 'agents' | 'tools';
  title: TranslationKey;
  scope: FleetScope;
  offers: Offer[];
}

/** The scope `POST .../use` needs that machine to have granted, per kind. */
export const USE_SCOPE: Record<FleetUseKind, FleetScope> = { model: 'models', agent: 'models', 'tool-server': 'tools' };

const ADDED_NOTICE: Record<FleetUseKind, TranslationKey> = {
  model: 'fleet.resources.modelAdded',
  agent: 'fleet.resources.agentAdded',
  'tool-server': 'fleet.resources.toolAdded',
};

/** A machine's offers (`GET /api/fleet/directory`) as the picker's sections, in a stable order. */
export function offerSections(offers: FleetOffers | undefined): OfferSection[] {
  const byName = (a: Offer, b: Offer) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)) || a.name.localeCompare(b.name);
  return [
    { kind: 'models', title: 'fleet.resources.models', scope: 'models', offers: (offers?.models ?? []).map((model): Offer => ({ kind: 'model', id: model.id, name: model.name })).sort(byName) },
    {
      kind: 'agents', title: 'fleet.resources.agents', scope: 'models',
      offers: (offers?.agents ?? []).map((agent): Offer => ({ kind: 'agent', id: agent.id, name: agent.name, ...(agent.isDefault ? { isDefault: true } : {}) })).sort(byName),
    },
    {
      kind: 'tools', title: 'fleet.resources.tools', scope: 'tools',
      offers: (offers?.tools ?? []).map((tool): Offer => ({ kind: 'tool-server', id: tool.name, name: tool.name, ...(tool.enabled ? {} : { off: true }) })).sort(byName),
    },
  ];
}

type Directory = { entry: FleetDirectoryEntry | null; problem: FleetProblem | null } | null;

/**
 * "Use here": what another machine shares with this one (`GET /api/fleet/directory`), each with a button that makes
 * it usable in this FLUJO (`POST /api/fleet/machines/[id]/use`). The work itself still runs on that machine.
 */
export default function UseHereDialog({ machine, actions, onClose, onNotice }: UseHereDialogProps) {
  const { t } = useI18n();
  const translate = useLatest(t);
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const [directory, setDirectory] = useState<Directory>(null);
  const [attempt, setAttempt] = useState(0);
  const [done, setDone] = useState<Record<string, FleetUseResult>>({});
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const machineId = machine?.machineId ?? null;

  useEffect(() => {
    if (!machineId) return undefined;
    let current = true;
    void fleetRequest<{ machines?: FleetDirectoryEntry[] }>(FLEET_API.directory, { timeoutMs: 90_000 }, translate.current).then((result) => {
      if (!current) return;
      if (!result.ok) {
        setDirectory({ entry: null, problem: result.problem });
        return;
      }
      const entry = Array.isArray(result.data?.machines) ? result.data.machines.find((candidate) => candidate.machineId === machineId) ?? null : null;
      setDirectory({ entry, problem: entry ? null : made('NOT_LINKED', translate.current('fleet.use.notListed'), { action: translate.current('fleet.problem.tryAgainAction') }) });
    });
    return () => { current = false; };
  }, [machineId, attempt, translate]);

  const close = () => {
    setDirectory(null);
    setDone({});
    setProblem(null);
    onClose();
  };

  if (!machine) return null;
  const entry = directory?.entry ?? null;
  const sections = offerSections(entry?.offers);
  const nothing = sections.every((section) => section.offers.length === 0);
  const keyOf = (offer: Offer) => `use:${machine.machineId}:${offer.kind}:${offer.id}`;

  const use = async (offer: Offer) => {
    setProblem(null);
    const result = await actions.run<FleetUseResult>(keyOf(offer), FLEET_API.machineUse(machine.machineId), {
      method: 'POST', body: { kind: offer.kind, id: offer.id }, timeoutMs: 60_000,
    });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    setDone((current) => ({ ...current, [keyOf(offer)]: result.data }));
    onNotice(t(ADDED_NOTICE[offer.kind], { name: offer.name, machine: machine.name }));
  };

  const body = (() => {
    if (!directory) {
      return (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', py: 2 }} role="status">
          <CircularProgress size={18} />
          <Typography variant="body2" color="text.secondary">{t('fleet.use.loading', { name: machine.name })}</Typography>
        </Stack>
      );
    }
    if (directory.problem || !entry) {
      return directory.problem ? <FleetProblemAlert problem={directory.problem} onRetry={() => { setDirectory(null); setAttempt((value) => value + 1); }} /> : null;
    }
    if (entry.problem) return <FleetProblemAlert problem={entry.problem} onRetry={() => { setDirectory(null); setAttempt((value) => value + 1); }} />;
    if (!entry.offers) {
      return <Alert severity="info" variant="outlined" sx={{ borderRadius: 2.5 }}>{t(entry.state === 'sleeping' ? 'fleet.use.asleep' : 'fleet.use.nothing', { name: machine.name })}</Alert>;
    }
    if (nothing) return <Alert severity="info" variant="outlined" sx={{ borderRadius: 2.5 }}>{t('fleet.use.nothing', { name: machine.name })}</Alert>;
    return (
      <Stack spacing={2}>
        {sections.map((section) => {
          const allowed = entry.scopesHeld.includes(section.scope);
          return (
            <Box key={section.kind} role="group" aria-label={t(section.title)}>
              <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 0.5 }}>{t(section.title)}</Typography>
              {!allowed && section.offers.length > 0 && (
                <Alert severity="info" variant="outlined" sx={{ borderRadius: 2.5, mb: 1 }}>
                  {t(section.scope === 'tools' ? 'fleet.use.needTools' : 'fleet.use.needModels', { name: machine.name })}
                </Alert>
              )}
              {section.offers.length === 0 && (
                <Typography variant="body2" color="text.secondary">
                  {section.kind === 'models' ? t('fleet.use.noModels', { name: machine.name }) : t('fleet.resources.empty')}
                </Typography>
              )}
              <List dense disablePadding>
                {section.offers.map((offer) => {
                  const key = keyOf(offer);
                  const result = done[key];
                  return (
                    <ListItem key={key} disableGutters sx={{ gap: 1, borderBottom: 1, borderColor: 'divider', py: 0.75, flexWrap: 'wrap' }}>
                      <ListItemText
                        primary={offer.name}
                        secondary={result ? t(result.updated ? 'fleet.use.updatedAs' : 'fleet.use.addedAs', { name: result.name }) : offer.off ? t('fleet.use.toolOff') : undefined}
                        slotProps={{ primary: { sx: { fontWeight: 600, overflowWrap: 'anywhere' } }, secondary: { sx: result ? { color: 'success.main', fontWeight: 600 } : undefined } }}
                        sx={{ minWidth: 0, flex: '1 1 180px' }}
                      />
                      {offer.isDefault && <Chip size="small" variant="outlined" label={t('fleet.use.default')} />}
                      <Button
                        size="small"
                        variant={result ? 'text' : 'outlined'}
                        disabled={!allowed || actions.isPending(key)}
                        onClick={() => { void use(offer); }}
                        aria-label={t('fleet.resources.useHereNamed', { name: offer.name })}
                        startIcon={actions.isPending(key) ? <CircularProgress size={12} color="inherit" /> : result ? <CheckCircleRounded fontSize="small" color="success" /> : undefined}
                        sx={{ flexShrink: 0, textTransform: 'none', fontWeight: 650 }}
                      >
                        {t('fleet.resources.useHere')}
                      </Button>
                    </ListItem>
                  );
                })}
              </List>
            </Box>
          );
        })}
      </Stack>
    );
  })();

  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" fullScreen={phone} aria-labelledby="fleet-use-title" data-testid="fleet-use-dialog">
      <DialogTitle id="fleet-use-title" sx={{ fontWeight: 750 }}>{t('fleet.use.title', { name: machine.name })}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2" color="text.secondary">{t('fleet.use.intro', { name: machine.name })}</Typography>
          {problem && <FleetProblemAlert problem={problem} />}
          {body}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={close}>{t('fleet.common.done')}</Button>
      </DialogActions>
    </Dialog>
  );
}

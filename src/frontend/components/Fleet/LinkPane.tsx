'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import ContentPasteRounded from '@mui/icons-material/ContentPasteRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import type { FleetLinkPreview, FleetLinkResult, FleetProblem } from '@/shared/types/fleet';
import { parseFleetInviteLink } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { FLEET_API, made } from './api';
import FingerprintWords from './FingerprintWords';
import FleetProblemAlert from './FleetProblemAlert';
import KindLogo from './KindLogo';
import type { JoinedMachine } from './Celebration';
import type { FleetActionRunner } from './useFleetAction';

export interface LinkPaneProps {
  actions: FleetActionRunner;
  onLinked: (joined: JoinedMachine) => void;
}

const LINK_TIMEOUT_MS = 2 * 60_000;

type PreviewState =
  | { kind: 'none' }
  | { kind: 'ready'; preview: FleetLinkPreview }
  | { kind: 'unavailable' }
  | { kind: 'failed'; problem: FleetProblem };

/** Paste the link another FLUJO made, compare the four words, and link. */
export default function LinkPane({ actions, onLinked }: LinkPaneProps) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [pasteDenied, setPasteDenied] = useState(false);
  const [preview, setPreview] = useState<{ invite: string; round: number; state: PreviewState }>({ invite: '', round: 0, state: { kind: 'none' } });
  const [round, setRound] = useState(0);
  const settled = useDebouncedValue(text.trim(), 350);
  const parsed = parseFleetInviteLink(text);
  const settledInvite = parseFleetInviteLink(settled);
  const settledValid = Boolean(settledInvite?.address);
  const noAddress = Boolean(parsed && !parsed.address);
  const run = actions.run;

  useEffect(() => {
    if (!settledValid) return undefined;
    let current = true;
    void run<FleetLinkPreview>('preview', FLEET_API.linkPreview, { method: 'POST', body: { invite: settled }, timeoutMs: 45_000 }).then((result) => {
      if (!current) return;
      if (result.ok && result.data?.fingerprint) setPreview({ invite: settled, round, state: { kind: 'ready', preview: result.data } });
      else if (!result.ok && (result.status === 404 || result.status === 405)) setPreview({ invite: settled, round, state: { kind: 'unavailable' } });
      else if (!result.ok) setPreview({ invite: settled, round, state: { kind: 'failed', problem: result.problem } });
    });
    return () => { current = false; };
  }, [settled, settledValid, run, round]);

  const state: PreviewState = parsed && preview.invite === text.trim() && preview.round === round ? preview.state : { kind: 'none' };
  const checking = Boolean(parsed) && !noAddress && state.kind === 'none';
  const checkAgain = () => setRound((value) => value + 1);
  const linking = actions.isPending('link');

  const paste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      setPasteDenied(false);
      if (clip && clip.trim() === text.trim()) checkAgain();
      else if (clip) setText(clip.trim());
    } catch {
      setPasteDenied(true);
    }
  };

  const link = async () => {
    setProblem(null);
    const result = await actions.run<FleetLinkResult>('link', FLEET_API.links, {
      method: 'POST', body: { invite: text.trim(), name: name.trim() || undefined }, timeoutMs: LINK_TIMEOUT_MS,
    });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    const linked = result.data?.link;
    if (!linked?.machineId) return;
    onLinked({
      machineId: linked.machineId,
      name: linked.localName || linked.card?.name || ready?.name || t('fleet.link.anotherFlujo'),
      words: ready ? undefined : result.data?.inviteFingerprint,
    });
  };

  const showError = text.trim().length > 0 && !parsed;
  const ready = state.kind === 'ready' ? state.preview : null;

  return (
    <Stack spacing={2.25} data-testid="fleet-link-pane" component="form" onSubmit={(event) => { event.preventDefault(); if (parsed && !noAddress && !linking) void link(); }}>
      <Typography variant="body1" color="text.secondary">{t('fleet.link.intro')}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'flex-start' } }}>
        <TextField
          label={t('fleet.link.pasteLabel')}
          placeholder="flujo-fleet:1:…"
          value={text}
          onChange={(event) => { setText(event.target.value); setProblem(null); }}
          error={showError}
          helperText={showError ? t('fleet.link.notALink') : pasteDenied ? t('fleet.link.pasteDenied') : t('fleet.link.pasteHelp')}
          fullWidth
          multiline
          minRows={2}
          maxRows={4}
          slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: 'var(--font-geist-mono, monospace)', fontSize: '0.85rem', wordBreak: 'break-all' } } }}
        />
        {typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function' && (
          <Button variant="outlined" startIcon={<ContentPasteRounded />} onClick={() => { void paste(); }} sx={{ flexShrink: 0, mt: { sm: 1 } }}>
            {t('fleet.link.paste')}
          </Button>
        )}
      </Stack>

      {checking && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} role="status">
          <CircularProgress size={16} />
          <Typography variant="body2" color="text.secondary">{t('fleet.link.checking')}</Typography>
        </Stack>
      )}
      {ready && (
        <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 3, p: 2 }}>
          <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', mb: 1.5 }}>
            <KindLogo kind={ready.kind ?? 'desktop'} size={36} />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 760 }} noWrap>{ready.name ?? t('fleet.link.anotherFlujo')}</Typography>
              {ready.flujoVersion && <Typography variant="caption" color="text.secondary">{t('fleet.link.version', { version: ready.flujoVersion })}</Typography>}
            </Box>
          </Stack>
          <Typography variant="subtitle2" sx={{ fontWeight: 760, mb: 1 }}>{t('fleet.link.compare')}</Typography>
          <FingerprintWords fingerprint={ready.fingerprint} />
        </Box>
      )}
      {state.kind === 'unavailable' && <Alert severity="info" variant="outlined">{t('fleet.link.wordsAfter')}</Alert>}
      {state.kind === 'failed' && <FleetProblemAlert problem={state.problem} onRetry={checkAgain} retrying={actions.isPending('preview')} />}
      {noAddress && (
        <FleetProblemAlert
          severity="warning"
          problem={made('PEER_UNREACHABLE', t('fleet.link.noAddress'), { action: t('fleet.link.noAddressAction') })}
        />
      )}

      {parsed && (
        <TextField
          label={t('fleet.link.nameLabel')}
          helperText={t('fleet.link.nameHelp')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={ready?.name}
          size="small"
          slotProps={{ htmlInput: { maxLength: 64 } }}
        />
      )}
      {problem && <FleetProblemAlert problem={problem} onRetry={() => { void link(); }} retrying={linking} />}
      <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
        <Button
          type="submit"
          variant="contained"
          size="large"
          disabled={!parsed || noAddress || linking || state.kind === 'failed'}
          startIcon={linking ? <CircularProgress size={18} color="inherit" /> : <LinkRounded />}
          sx={{ fontWeight: 750, borderRadius: 2.5 }}
        >
          {linking ? t('fleet.link.linking') : ready ? t('fleet.link.wordsMatch') : t('fleet.link.linkIt')}
        </Button>
      </Stack>
    </Stack>
  );
}

'use client';

import React, { useCallback, useEffect, useId, useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Stack, Typography,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import type { A2APeerView } from '@/shared/types/a2a';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import Field from '@/frontend/components/ui/Field';
import MainButton from '@/frontend/components/ui/MainButton';
import Question from '@/frontend/components/ui/Question';
import QuietButton from '@/frontend/components/ui/QuietButton';
import Sheet from '@/frontend/components/ui/Sheet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService, OutsideAgentError } from '@/frontend/services/a2a';

export interface OutsideAgentsProps {
  onNotice: (text: string) => void;
}

interface Failure { text: string; otherAddress?: string }

const failureOf = (error: unknown): Failure => ({
  text: error instanceof Error ? error.message : String(error),
  otherAddress: error instanceof OutsideAgentError ? error.otherAddress : undefined,
});

/** What went wrong with an agent. When it answers at another address, the person can agree to that one. */
function AgentFailure({ failure, busy, onAgree }: { failure: Failure; busy: boolean; onAgree: (address: string) => void }) {
  const { t } = useI18n();
  const { text, otherAddress } = failure;
  return (
    <Alert
      severity={otherAddress ? 'warning' : 'error'}
      variant="outlined"
      sx={{ overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0 } }}
    >
      {otherAddress ? t('fleet.outside.otherAddress', { address: otherAddress }) : text}
      {otherAddress && (
        <Button size="small" color="inherit" disabled={busy} onClick={() => onAgree(otherAddress)} sx={{ display: 'block', mt: 0.5, px: 0.5, fontWeight: 650 }}>
          {t('fleet.outside.useAddress')}
        </Button>
      )}
    </Alert>
  );
}

function ConnectForm({ busy, setBusy, onClose, onConnected }: {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onClose: () => void;
  onConnected: (agent: A2APeerView) => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const encrypted = /^\s*https:/i.test(url);

  const connect = async (confirmedOrigin?: string) => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      onConnected(await a2aService.registerPeer({
        url: url.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(accessKey.trim() ? { authToken: accessKey.trim() } : {}),
        ...(confirmedOrigin ? { confirmedOrigin } : {}),
      }));
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack component="form" spacing={2} onSubmit={(event: React.FormEvent) => { event.preventDefault(); void connect(); }}>
      <Typography color="text.secondary">{t('fleet.outside.connectHelp')}</Typography>
      <Field autoFocus required inputMode="url" label={t('fleet.outside.address')} placeholder="https://" value={url} onChange={(event) => { setUrl(event.target.value); setFailure(null); }} disabled={busy} />
      <Field label={t('fleet.outside.name')} value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
      <Field
        type="password"
        autoComplete="new-password"
        label={t('fleet.outside.accessKey')}
        help={accessKey && !encrypted ? t('fleet.outside.notEncrypted') : t('fleet.outside.accessKeyHelp')}
        value={accessKey}
        onChange={(event) => setAccessKey(event.target.value)}
        disabled={busy}
      />
      <Typography variant="caption" color="text.secondary">{t('fleet.outside.forDevelopers')}</Typography>
      {failure && <AgentFailure failure={failure} busy={busy} onAgree={(address) => { void connect(address); }} />}
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <QuietButton onClick={onClose} disabled={busy}>{t('common.cancel')}</QuietButton>
        <MainButton type="submit" disabled={busy || !url.trim()} startIcon={busy ? <CircularProgress size={14} color="inherit" /> : undefined}>
          {t('fleet.outside.connectButton')}
        </MainButton>
      </Stack>
    </Stack>
  );
}

function AgentRow({ agent, onChanged, onRemove, onNotice }: {
  agent: A2APeerView;
  onChanged: (agent: A2APeerView) => void;
  onRemove: () => void;
  onNotice: (text: string) => void;
}) {
  const { t } = useI18n();
  const [checking, setChecking] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const check = async (confirmedOrigin?: string) => {
    setChecking(true);
    setFailure(null);
    try {
      onChanged(await a2aService.refreshPeer(agent.id, confirmedOrigin ? { confirmedOrigin } : {}));
      onNotice(t('fleet.outside.checked', { name: agent.name }));
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setChecking(false);
    }
  };

  return (
    <Box component="li" sx={{ py: 0.75, minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 650, overflowWrap: 'anywhere' }}>{agent.name}</Typography>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>{agent.card.description || agent.endpointUrl}</Typography>
      <Stack direction="row" spacing={0.5} sx={{ ml: -0.625 }}>
        <Button size="small" color="inherit" disabled={checking} onClick={() => { void check(); }} aria-label={t('fleet.outside.checkNamed', { name: agent.name })} startIcon={checking ? <CircularProgress size={14} color="inherit" /> : <ActionIcon.Refresh fontSize="small" />}>
          {t('fleet.outside.check')}
        </Button>
        <Button size="small" color="inherit" onClick={onRemove} aria-label={t('fleet.outside.removeNamed', { name: agent.name })} startIcon={<ActionIcon.Delete fontSize="small" />}>
          {t('fleet.outside.remove')}
        </Button>
      </Stack>
      {failure && <AgentFailure failure={failure} busy={checking} onAgree={(address) => { void check(address); }} />}
    </Box>
  );
}

/** The agents of other programs that this FLUJO can ask: connect one by its address, check it or remove it. */
export default function OutsideAgents({ onNotice }: OutsideAgentsProps) {
  const { t } = useI18n();
  const titleId = useId();
  const [agents, setAgents] = useState<A2APeerView[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [removing, setRemoving] = useState<A2APeerView | null>(null);

  const load = useCallback(() => a2aService.listPeers().then(
    (items) => { setAgents(items); setProblem(null); },
    (error) => setProblem(failureOf(error).text),
  ), []);
  useEffect(() => { void load(); }, [load]);

  const keep = (agent: A2APeerView) => setAgents((items) => [...(items ?? []).filter(({ id }) => id !== agent.id), agent].toSorted((a, b) => a.name.localeCompare(b.name)));

  const remove = async () => {
    const agent = removing;
    setRemoving(null);
    if (!agent) return;
    try {
      const modelsLeft = await a2aService.deletePeer(agent.id);
      setAgents((items) => items?.filter(({ id }) => id !== agent.id) ?? null);
      onNotice(modelsLeft.length > 0 ? t('fleet.outside.removedModelsLeft', { name: agent.name, models: modelsLeft.join(', ') }) : t('fleet.outside.removed', { name: agent.name }));
    } catch (error) {
      setProblem(failureOf(error).text);
    }
  };

  return (
    <Box component="section" aria-labelledby={titleId} data-testid="fleet-outside-agents">
      <Typography id={titleId} variant="subtitle2" component="h2" sx={{ fontWeight: 780, mb: 0.5 }}>{t('fleet.outside.title')}</Typography>
      {problem && (
        <Alert severity="error" variant="outlined" sx={{ mb: 1, overflowWrap: 'anywhere' }} action={<Button size="small" color="inherit" onClick={() => { void load(); }}>{t('chat.target.retry')}</Button>}>
          {problem}
        </Alert>
      )}
      {agents && agents.length > 0 && (
        <Box component="ul" aria-labelledby={titleId} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {agents.map((agent) => <AgentRow key={agent.id} agent={agent} onChanged={keep} onRemove={() => setRemoving(agent)} onNotice={onNotice} />)}
        </Box>
      )}
      {agents?.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>{t('fleet.outside.empty')}</Typography>}
      <Button size="small" startIcon={<AddRounded />} onClick={() => setConnectOpen(true)} sx={{ ml: -0.625 }}>{t('fleet.outside.connect')}</Button>
      <Sheet open={connectOpen} title={t('fleet.outside.connect')} onClose={() => { if (!connecting) setConnectOpen(false); }}>
        {connectOpen && (
          <ConnectForm
            busy={connecting}
            setBusy={setConnecting}
            onClose={() => setConnectOpen(false)}
            onConnected={(agent) => { keep(agent); onNotice(t('fleet.outside.connected', { name: agent.name })); }}
          />
        )}
      </Sheet>
      {removing && (
        <Question
          open
          title={t('common.deleteConfirm.title', { name: removing.name })}
          description={t('common.deleteConfirm.body')}
          actionLabel={t('fleet.outside.remove')}
          safeLabel={t('common.cancel')}
          onAction={() => { void remove(); }}
          onClose={() => setRemoving(null)}
        />
      )}
    </Box>
  );
}

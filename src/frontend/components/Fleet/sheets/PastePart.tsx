'use client';

import { useEffect, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { parseFleetInviteLink, type FleetLinkPreview, type FleetLinkResult, type FleetProblem } from '@/shared/types/fleet';
import { FLEET_API, made } from '../api';
import FingerprintWords from '../FingerprintWords';
import FleetProblemAlert from '../FleetProblemAlert';
import type { FleetActionRunner } from '../useFleetAction';
import SheetButtons from './SheetButtons';

const TYPING_MS = 350;
const PREVIEW_TIMEOUT_MS = 45_000;
const LINK_TIMEOUT_MS = 2 * 60_000;

export interface LinkedMachine {
  machineId: string;
  name: string;
  /** The four words of its invitation, when they could not be compared before. */
  words?: string;
}

type Preview = { preview: FleetLinkPreview } | { problem: FleetProblem } | 'not-known';

/** Asks the machine that made the invitation who it is, so its four words can be compared first. */
function usePreview(invite: string, actions: FleetActionRunner) {
  const { run } = actions;
  const settled = useDebouncedValue(invite, TYPING_MS);
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{ of: string; answer: Preview } | null>(null);
  const isAsked = Boolean(parseFleetInviteLink(settled)?.address);
  useEffect(() => {
    if (!isAsked) return undefined;
    let isCurrent = true;
    void run<FleetLinkPreview>('preview', FLEET_API.linkPreview, { method: 'POST', body: { invite: settled }, timeoutMs: PREVIEW_TIMEOUT_MS }).then((result) => {
      if (!isCurrent) return;
      const isOlder = !result.ok && (result.status === 404 || result.status === 405);
      setRead({ of: settled, answer: result.ok ? { preview: result.data } : isOlder ? 'not-known' : { problem: result.problem } });
    });
    return () => { isCurrent = false; };
  }, [isAsked, round, run, settled]);
  return { answer: read?.of === invite ? read.answer : null, again: () => { setRead(null); setRound((value) => value + 1); } };
}

/** Links with the machine that made an invitation. */
export default function PastePart({ actions, onLinked }: { actions: FleetActionRunner; onLinked: (linked: LinkedMachine) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const invite = text.trim();
  const parsed = parseFleetInviteLink(invite);
  const hasAddress = Boolean(parsed?.address);
  const { answer, again } = usePreview(invite, actions);
  const preview = answer !== null && answer !== 'not-known' && 'preview' in answer ? answer.preview : null;
  const previewProblem = answer !== null && answer !== 'not-known' && 'problem' in answer ? answer.problem : null;
  const isLinking = actions.isPending('link');

  const link = async () => {
    setProblem(null);
    const result = await actions.run<FleetLinkResult>('link', FLEET_API.links, {
      method: 'POST', body: { invite, name: name.trim() || undefined }, timeoutMs: LINK_TIMEOUT_MS,
    });
    if (!result.ok) {
      setProblem(result.problem);
      return;
    }
    const { link: linked, inviteFingerprint } = result.data;
    onLinked({
      machineId: linked.machineId,
      name: linked.localName || linked.card.name,
      words: preview ? undefined : inviteFingerprint,
    });
  };

  return (
    <Stack component="form" spacing={2} onSubmit={(event) => { event.preventDefault(); void link(); }}>
      <Typography color="textSecondary">{t('fleet.link.intro')}</Typography>
      <Field
        autoFocus
        multiline
        minRows={2}
        maxRows={4}
        label={t('fleet.link.pasteLabel')}
        help={t('fleet.link.pasteHelp')}
        error={invite && !parsed ? t('fleet.link.notALink') : undefined}
        value={text}
        onChange={(event) => { setText(event.target.value); setProblem(null); }}
        slotProps={{ htmlInput: { spellCheck: false } }}
      />
      {parsed && !hasAddress && <FleetProblemAlert severity="warning" problem={made('PEER_UNREACHABLE', t('fleet.link.noAddress'), { action: t('fleet.link.noAddressAction') })} />}
      {hasAddress && !answer && <Typography role="status" color="textSecondary">{t('fleet.link.checking')}</Typography>}
      {previewProblem && <FleetProblemAlert problem={previewProblem} onRetry={again} retrying={actions.isPending('preview')} />}
      {answer === 'not-known' && <Typography color="textSecondary">{t('fleet.link.wordsAfter')}</Typography>}
      {preview && (
        <div>
          <Typography component="h3" variant="h3" sx={{ overflowWrap: 'anywhere' }}>{preview.name ?? t('fleet.link.anotherFlujo')}</Typography>
          <Typography sx={{ mb: 1 }}>{t('fleet.link.compare')}</Typography>
          <FingerprintWords fingerprint={preview.fingerprint} />
        </div>
      )}
      {hasAddress && !previewProblem && (
        <Field label={t('fleet.link.nameLabel')} help={t('fleet.link.nameHelp')} value={name} placeholder={preview?.name} onChange={(event) => setName(event.target.value)} slotProps={{ htmlInput: { maxLength: 64 } }} />
      )}
      {problem && <FleetProblemAlert problem={problem} onRetry={() => { void link(); }} retrying={isLinking} />}
      <SheetButtons>
        <MainButton type="submit" disabled={!hasAddress || !answer || Boolean(previewProblem) || isLinking}>
          {t(isLinking ? 'fleet.link.linking' : preview ? 'fleet.link.wordsMatch' : 'fleet.link.linkIt')}
        </MainButton>
      </SheetButtons>
    </Stack>
  );
}

/** For a machine whose words could only be read after linking. */
export function CompareWords({ linked, onMatch, onUnlink }: { linked: LinkedMachine; onMatch: () => void; onUnlink: () => void }) {
  const { t } = useI18n();
  return (
    <Stack spacing={2}>
      <Typography>{t('fleet.joined.compare')}</Typography>
      <FingerprintWords fingerprint={linked.words ?? ''} />
      <SheetButtons>
        <QuietButton onClick={onUnlink}>{t('machines.link.different')}</QuietButton>
        <MainButton onClick={onMatch}>{t('machines.link.same')}</MainButton>
      </SheetButtons>
    </Stack>
  );
}

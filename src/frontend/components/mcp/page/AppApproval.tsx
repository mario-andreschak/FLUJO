'use client';

import { useState, type FormEvent } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, Question, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppConfig } from './appFacts';
import PlainText from './PlainText';

const DAYS = 28;

interface Proposal { policyDigest: string; command: string; args?: string[]; cwd?: string }

const PROBLEMS = {
  401: 'signIn.owner.invalid',
  403: 'signIn.owner.notAuthorized',
  409: 'apps.approval.notFixed',
  503: 'apps.approval.noKeys',
} as const;

/** Allowing a protected app where it says that it needs that. The owner credential goes with these two requests only and is kept nowhere. */
export default function AppApproval({ app, onAllowed }: { app: AppConfig; onAllowed: () => void }) {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const [credential, setCredential] = useState('');
  const [proposal, setProposal] = useState<Proposal>();
  const [problem, setProblem] = useState<string>();
  const [isUnderWay, setIsUnderWay] = useState(false);
  const runtimeHome = 'runtimeHomeMode' in app && app.runtimeHomeMode === 'isolated' ? 'isolated' : 'host';

  const close = () => {
    setIsOpen(false);
    setCredential('');
    setProposal(undefined);
    setProblem(undefined);
  };
  const ask = async (query: string, init?: RequestInit): Promise<Proposal | undefined> => {
    setIsUnderWay(true);
    setProblem(undefined);
    try {
      const response = await fetch(`/api/mcp/servers/${encodeURIComponent(app.name)}/host-consent${query}`, {
        ...init, cache: 'no-store', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` },
      });
      if (response.ok) return await response.json() as Proposal;
      setProblem(t(PROBLEMS[response.status as keyof typeof PROBLEMS] ?? 'signIn.owner.unreachable'));
    } catch {
      setProblem(t('signIn.owner.unreachable'));
    } finally {
      setIsUnderWay(false);
    }
    return undefined;
  };
  const goOn = async () => {
    if (!proposal) return setProposal(await ask(`?runtimeHome=${runtimeHome}`));
    const isAllowed = await ask('', { method: 'POST', body: JSON.stringify({
      runtimeHome, reviewedDigest: proposal.policyDigest, expiresAt: Date.now() + DAYS * 24 * 60 * 60 * 1000,
    }) });
    if (!isAllowed) return;
    close();
    onAllowed();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (credential && !isUnderWay) void goOn();
  };

  return (
    <>
      <QuietButton changes onClick={() => setIsOpen(true)}>{t('apps.approval.allow')}</QuietButton>
      <Question
        open={isOpen}
        title={t('apps.approval.title', { name: app.name })}
        description={t(proposal ? 'apps.approval.starts' : 'apps.approval.about')}
        actionLabel={proposal ? t('apps.approval.forDays', { days: DAYS }) : t('apps.approval.look')}
        safeLabel={t('common.cancel')}
        isActionOff={!credential}
        isUnderWay={isUnderWay}
        onAction={() => void goOn()}
        onClose={close}
      >
        <Stack component="form" onSubmit={submit} spacing={1.5} sx={{ pt: 2 }}>
          {proposal
            ? <PlainText label={app.name}>{[[proposal.command, ...proposal.args ?? []].join(' '), proposal.cwd].filter(Boolean).join('\n')}</PlainText>
            : <Field autoFocus type="password" autoComplete="off" label={t('signIn.owner.credential')} value={credential} onChange={event => setCredential(event.target.value)} />}
          {problem && <Typography role="alert" color="error">{problem}</Typography>}
        </Stack>
      </Question>
    </>
  );
}

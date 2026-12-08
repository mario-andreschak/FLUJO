"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Paper, Stack, TextField, Typography } from '@mui/material';
import LoginRoundedIcon from '@mui/icons-material/LoginRounded';
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { modelService } from '@/frontend/services/model';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { useInterval, useTimeout } from '@/frontend/hooks/timing';
import {
  antigravityProblemReply,
  type AntigravityProblemReply,
  type AntigravitySignInStart,
} from '@/shared/types/model/antigravitySignInFlow';

/**
 * Whether Antigravity on the computer running FLUJO is signed in to Google.
 * The model list load on that sign-in is the check: it lists models when
 * signed in and fails with FLUJO's reason otherwise. Nothing checks on a timer.
 */
export type AntigravityAccountStatus =
  | { kind: 'loading' }
  | { kind: 'signed_in' }
  | { kind: 'failed'; error: unknown };

export interface AntigravitySignInPanelProps {
  status: AntigravityAccountStatus;
  /** Loads the model list again after a sign-in or sign-out. */
  onChanged: () => void;
}

type ShownLink = Extract<AntigravitySignInStart, { state: 'link' }>;
type Busy = 'starting' | 'finishing' | 'signing_out';
interface PanelProblem { code?: string; message?: string }

/** FLUJO's texts for these reasons come in every language; any other reason shows the server's text. */
const PROBLEM_TEXTS: Readonly<Record<string, TranslationKey>> = {
  sign_in_required: 'models.antigravitySignIn.notSignedIn',
  sign_in_not_approved: 'models.antigravitySignIn.problem.notApproved',
  sign_in_expired: 'models.antigravitySignIn.problem.expired',
  sign_in_attempt_ended: 'models.antigravitySignIn.problem.attemptEnded',
  sign_in_code_invalid: 'models.antigravitySignIn.problem.codeInvalid',
  sign_in_not_finished: 'models.antigravitySignIn.problem.notFinished',
  subscription_required: 'models.antigravitySignIn.problem.subscriptionRequired',
  verification_required: 'models.antigravitySignIn.problem.verificationRequired',
  sign_in_in_progress: 'models.antigravitySignIn.problem.inProgress',
};

/** Reasons after which signing in (again) is what helps. */
const SIGN_IN_HELPS = new Set([
  'sign_in_required', 'antigravity_sign_in_suspended', 'sign_in_not_approved', 'sign_in_expired', 'sign_in_attempt_ended',
  'sign_in_not_finished', 'subscription_required', 'verification_required',
]);

/** Reasons after which the attempt can still finish: a mistyped code, or a sign-in not yet done at Google. */
const ATTEMPT_GOES_ON = new Set(['sign_in_code_invalid', 'sign_in_not_finished']);

function problemOf(error: unknown): PanelProblem {
  return antigravityProblemReply(error) ?? {};
}

function remaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * Signs Antigravity on the computer running FLUJO in to Google and out again,
 * through Google's own Antigravity CLI. Used by the setup wizard and the model
 * editor for Antigravity models without an API key.
 */
export default function AntigravitySignInPanel({ status, onChanged }: AntigravitySignInPanelProps) {
  const { t } = useI18n();
  const [link, setLink] = useState<ShownLink>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<Busy>();
  const [actionProblem, setActionProblem] = useState<PanelProblem>();
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  /** The attempt to cancel if the panel closes while Google's link is shown. */
  const openAttempt = useRef<string | undefined>(undefined);

  // The countdown reads the clock right after a new link shows, then every second.
  useTimeout(() => setNow(Date.now()), link ? 0 : null, link?.attemptId);
  useInterval(() => setNow(Date.now()), link ? 1000 : null);
  useEffect(() => () => {
    if (openAttempt.current) void modelService.cancelAntigravitySignIn(openAttempt.current).catch(() => undefined);
  }, []);

  const showLink = (next: ShownLink | undefined) => {
    openAttempt.current = next?.attemptId;
    setLink(next);
    setCode('');
  };

  const textOf = (problem: PanelProblem | undefined): string => {
    const key = problem?.code ? PROBLEM_TEXTS[problem.code] : undefined;
    return key ? t(key) : problem?.message ?? t('models.antigravitySignIn.failed');
  };

  const start = async () => {
    setBusy('starting');
    setActionProblem(undefined);
    setConfirmingSignOut(false);
    try {
      const started = await modelService.startAntigravitySignIn();
      if (started.state === 'link') showLink(started);
      else onChanged();
    } catch (error) {
      setActionProblem(problemOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const finish = async (attempt: ShownLink) => {
    setBusy('finishing');
    setActionProblem(undefined);
    try {
      await modelService.finishAntigravitySignIn(attempt.attemptId, attempt.mode === 'code' ? code.trim() || undefined : undefined);
      showLink(undefined);
      onChanged();
    } catch (error) {
      const problem = problemOf(error);
      setActionProblem(problem);
      if (!problem.code || !ATTEMPT_GOES_ON.has(problem.code)) showLink(undefined);
    } finally {
      setBusy(undefined);
    }
  };

  const cancel = async (attempt: ShownLink) => {
    showLink(undefined);
    setActionProblem(undefined);
    try {
      await modelService.cancelAntigravitySignIn(attempt.attemptId);
    } catch (error) {
      setActionProblem(problemOf(error));
    }
  };

  const signOut = async () => {
    setConfirmingSignOut(false);
    setBusy('signing_out');
    setActionProblem(undefined);
    try {
      await modelService.signOutAntigravity();
      onChanged();
    } catch (error) {
      setActionProblem(problemOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const expired = link !== undefined && now >= link.expiresAt;
  const attempt = expired ? undefined : link;
  const shownProblem = expired ? { code: 'sign_in_expired' } : actionProblem;
  const loadProblem: PanelProblem | undefined = status.kind === 'failed' ? problemOf(status.error) : undefined;
  const signInButton = (
    <Button variant="contained" startIcon={<LoginRoundedIcon />} onClick={() => void start()} sx={{ alignSelf: 'flex-start' }}>
      {t('models.antigravitySignIn.signIn')}
    </Button>
  );

  const body = () => {
    if (busy === 'starting') return <Waiting text={t('models.antigravitySignIn.starting')} />;
    if (busy === 'signing_out') return <Waiting text={t('models.antigravitySignIn.signingOut')} />;
    if (attempt) {
      return (
        <Stack spacing={1.2}>
          <Typography variant="body2">
            {attempt.mode === 'code' ? t('models.antigravitySignIn.codeStep') : t('models.antigravitySignIn.loopbackStep')}
          </Typography>
          <Button variant="contained" href={attempt.url} target="_blank" rel="noopener noreferrer" startIcon={<OpenInNewRoundedIcon />}
            sx={{ alignSelf: 'flex-start' }}>
            {t('models.antigravitySignIn.openLink')}
          </Button>
          {attempt.mode === 'code' ? (
            <TextField
              label={t('models.antigravitySignIn.codeLabel')}
              value={code}
              onChange={event => setCode(event.target.value)}
              autoComplete="off"
              disabled={busy === 'finishing'}
              slotProps={{ htmlInput: { spellCheck: false, maxLength: 4000 } }}
              helperText={t('models.antigravitySignIn.browserNote')}
              fullWidth
            />
          ) : null}
          <Typography variant="caption" color="text.secondary">
            {t('models.antigravitySignIn.expiresIn', { time: remaining(attempt.expiresAt - now) })}
          </Typography>
          {busy === 'finishing' ? <Waiting text={t('models.antigravitySignIn.finishing')} /> : (
            <Stack direction="row" spacing={1}>
              <Button variant="contained" onClick={() => void finish(attempt)}>{t('models.antigravitySignIn.finish')}</Button>
              <Button onClick={() => void cancel(attempt)}>{t('models.antigravitySignIn.cancel')}</Button>
            </Stack>
          )}
        </Stack>
      );
    }
    if (status.kind === 'loading') return <Waiting text={t('models.antigravitySignIn.loading')} />;
    if (status.kind === 'signed_in') {
      return (
        <Stack spacing={1.2}>
          <Alert severity="success" role="status">{t('models.antigravitySignIn.signedIn')}</Alert>
          {confirmingSignOut ? (
            <>
              <Typography variant="body2">{t('models.antigravitySignIn.signOutNote')}</Typography>
              <Stack direction="row" spacing={1}>
                <Button variant="contained" color="warning" startIcon={<LogoutRoundedIcon />} onClick={() => void signOut()}>
                  {t('models.antigravitySignIn.confirmSignOut')}
                </Button>
                <Button onClick={() => setConfirmingSignOut(false)}>{t('models.antigravitySignIn.keepSignedIn')}</Button>
              </Stack>
            </>
          ) : (
            <Button startIcon={<LogoutRoundedIcon />} onClick={() => setConfirmingSignOut(true)} sx={{ alignSelf: 'flex-start' }}>
              {t('models.antigravitySignIn.signOut')}
            </Button>
          )}
        </Stack>
      );
    }
    const reason = loadProblem?.code || loadProblem?.message ? loadProblem : undefined;
    const signInHelps = reason?.code !== undefined && SIGN_IN_HELPS.has(reason.code);
    return (
      <Stack spacing={1.2}>
        <Alert severity={reason?.code === 'sign_in_required' ? 'info' : 'warning'} role="status">
          {reason ? textOf(reason) : t('models.modal.antigravityCli.unavailable')}
        </Alert>
        {signInHelps || shownProblem?.code && SIGN_IN_HELPS.has(shownProblem.code) ? signInButton : null}
      </Stack>
    );
  };

  return (
    <Paper variant="outlined" component="section" aria-label={t('models.antigravitySignIn.title')} sx={{ p: 2, borderRadius: 2 }}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>{t('models.antigravitySignIn.title')}</Typography>
      {shownProblem ? <Alert severity="error" sx={{ mb: 1.2 }}>{textOf(shownProblem)}</Alert> : null}
      {body()}
    </Paper>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <CircularProgress size={18} />
      <Typography variant="body2">{text}</Typography>
    </Box>
  );
}

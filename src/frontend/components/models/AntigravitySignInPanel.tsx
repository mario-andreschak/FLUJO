"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Link, Paper, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import LoginRoundedIcon from '@mui/icons-material/LoginRounded';
import LogoutRoundedIcon from '@mui/icons-material/LogoutRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { modelService } from '@/frontend/services/model';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval, useTimeout } from '@/frontend/hooks/timing';
import {
  antigravityProblemReply,
  type AntigravitySignInStart,
} from '@/shared/types/model/antigravitySignInFlow';
import { Reason } from '@/frontend/components/ui';
import { antigravityProblemWords, type AntigravityPanelProblem } from './antigravityProblemText';

/**
 * Whether Antigravity on the computer running FLUJO is signed in to Google.
 * The model list load on that sign-in is the check: it lists models when
 * signed in and fails with FLUJO's reason otherwise. Nothing checks on a timer.
 */
export type AntigravityAccountStatus =
  /** Nobody asked yet: asking can open Google's sign-in page. */
  | { kind: 'not_asked' }
  | { kind: 'loading' }
  | { kind: 'signed_in' }
  | { kind: 'failed'; error: unknown };

export interface AntigravitySignInPanelProps {
  status: AntigravityAccountStatus;
  /** Loads the model list again after a sign-in or sign-out. */
  onChanged: () => void;
}

/** Google's link, and when it runs out by this browser's clock: the server's time left, counted from its answer. */
type ShownLink = Extract<AntigravitySignInStart, { state: 'link' }> & { endsAt: number };
type Busy = 'starting' | 'finishing' | 'signing_out';

/** Reasons after which signing in (again) is what helps. */
const SIGN_IN_HELPS = new Set([
  'sign_in_required', 'sign_in_not_approved', 'sign_in_expired', 'sign_in_attempt_ended',
  'sign_in_not_finished', 'subscription_required', 'verification_required',
]);

/** Google kept a sign-in it will not serve: signing out lets the person move to another Google account. */
const SIGN_OUT_HELPS = new Set(['subscription_required', 'verification_required', 'antigravity_sign_in_suspended']);

/** Reasons after which the attempt can still finish: a mistyped code, or a sign-in not yet done at Google. */
const ATTEMPT_GOES_ON = new Set(['sign_in_code_invalid', 'sign_in_not_finished']);

function problemOf(error: unknown): AntigravityPanelProblem {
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
  const [actionProblem, setActionProblem] = useState<AntigravityPanelProblem>();
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  /** The attempt to cancel if the panel closes while Google's link is shown. */
  const openAttempt = useRef<string | undefined>(undefined);

  const showLink = (next: ShownLink | undefined) => {
    openAttempt.current = next?.attemptId;
    setLink(next);
    setCode('');
  };

  /** A link that ran out is gone: the expiry becomes the shown reason once, unless a finish is still deciding. */
  const tick = () => {
    const current = Date.now();
    setNow(current);
    if (!link || busy === 'finishing' || current < link.endsAt) return;
    showLink(undefined);
    setActionProblem({ code: 'sign_in_expired' });
    void modelService.cancelAntigravitySignIn(link.attemptId).catch(() => undefined);
  };

  // The countdown reads the clock right after a new link shows, then every second.
  useTimeout(tick, link ? 0 : null, link?.attemptId);
  useInterval(tick, link ? 1000 : null);
  useEffect(() => () => {
    if (openAttempt.current) void modelService.cancelAntigravitySignIn(openAttempt.current).catch(() => undefined);
  }, []);

  const start = async () => {
    showLink(undefined);
    setBusy('starting');
    setActionProblem(undefined);
    setConfirmingSignOut(false);
    try {
      const started = await modelService.startAntigravitySignIn();
      if (started.state === 'link') showLink({ ...started, endsAt: Date.now() + started.expiresInMs });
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

  const loadProblem: AntigravityPanelProblem | undefined = status.kind === 'failed' ? problemOf(status.error) : undefined;
  const signInButton = (
    <Button variant="contained" startIcon={<LoginRoundedIcon />} onClick={() => void start()}>
      {t('models.antigravitySignIn.signIn')}
    </Button>
  );
  const signOutButton = (
    <Button startIcon={<LogoutRoundedIcon />} onClick={() => setConfirmingSignOut(true)}>
      {t('models.antigravitySignIn.signOut')}
    </Button>
  );
  const signOutConfirmation = (
    <>
      <Typography variant="body2">{t('models.antigravitySignIn.signOutNote')}</Typography>
      <Typography variant="body2">{t('models.antigravitySignIn.stopsRunning')}</Typography>
      <Stack direction="row" spacing={1}>
        <Button variant="contained" color="warning" startIcon={<LogoutRoundedIcon />} onClick={() => void signOut()}>
          {t('models.antigravitySignIn.confirmSignOut')}
        </Button>
        <Button onClick={() => setConfirmingSignOut(false)}>{t('models.antigravitySignIn.keepSignedIn')}</Button>
      </Stack>
    </>
  );

  const body = () => {
    if (busy === 'starting') return <Waiting text={t('models.antigravitySignIn.starting')} note={t('models.antigravitySignIn.stopsRunning')} />;
    if (busy === 'signing_out') return <Waiting text={t('models.antigravitySignIn.signingOut')} note={t('models.antigravitySignIn.stopsRunning')} />;
    if (link) {
      return (
        <Stack spacing={1.2}>
          <Typography variant="body2">
            {link.mode === 'code' ? t('models.antigravitySignIn.codeStep') : t('models.antigravitySignIn.loopbackStep')}
          </Typography>
          <Button variant="contained" href={link.url} target="_blank" rel="noopener noreferrer" startIcon={<OpenInNewRoundedIcon />}
            sx={{ alignSelf: 'flex-start' }}>
            {t('models.antigravitySignIn.openLink')}
          </Button>
          {link.mode === 'code' ? (
            <Field
              label={t('models.antigravitySignIn.codeLabel')}
              value={code}
              onChange={event => setCode(event.target.value)}
              autoComplete="off"
              disabled={busy === 'finishing'}
              slotProps={{ htmlInput: { spellCheck: false, maxLength: 4000 } }}
              help={t('models.antigravitySignIn.browserNote')}
            />
          ) : null}
          <Typography variant="caption" color="text.secondary">
            {t('models.antigravitySignIn.expiresIn', { time: remaining(link.endsAt - now) })}
          </Typography>
          {busy === 'finishing' ? <Waiting text={t('models.antigravitySignIn.finishing')} /> : (
            <Stack direction="row" spacing={1}>
              <Button variant="contained" onClick={() => void finish(link)}>{t('models.antigravitySignIn.finish')}</Button>
              <Button onClick={() => void cancel(link)}>{t('models.antigravitySignIn.cancel')}</Button>
            </Stack>
          )}
        </Stack>
      );
    }
    if (status.kind === 'not_asked') return <Box>{signInButton}</Box>;
    if (status.kind === 'loading') return <Waiting text={t('models.antigravitySignIn.loading')} />;
    if (status.kind === 'signed_in') {
      return (
        <Stack spacing={1.2}>
          <Alert severity="success" role="status">{t('models.antigravitySignIn.signedIn')}</Alert>
          {confirmingSignOut ? signOutConfirmation : <Box>{signOutButton}</Box>}
        </Stack>
      );
    }
    const reason = loadProblem?.code || loadProblem?.message ? loadProblem : undefined;
    const signInHelps = [reason?.code, actionProblem?.code].some(found => found !== undefined && SIGN_IN_HELPS.has(found));
    const signOutHelps = reason?.code !== undefined && SIGN_OUT_HELPS.has(reason.code);
    return (
      <Stack spacing={1.2}>
        <Alert severity={reason?.code === 'sign_in_required' ? 'info' : 'warning'} role="status">
          {reason ? <ProblemText problem={reason} /> : t('models.modal.antigravityCli.unavailable')}
        </Alert>
        {reason?.code === 'sign_in_required'
          ? <Typography variant="caption" color="text.secondary">{t('models.antigravitySignIn.strayBrowserNote')}</Typography>
          : null}
        {confirmingSignOut && signOutHelps ? signOutConfirmation : (
          <Stack direction="row" spacing={1}>
            {signInHelps ? signInButton : null}
            {signOutHelps ? signOutButton : null}
          </Stack>
        )}
      </Stack>
    );
  };

  return (
    <Paper variant="outlined" component="section" aria-label={t('models.antigravitySignIn.title')} sx={{ p: 2, borderRadius: 2 }}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>{t('models.antigravitySignIn.title')}</Typography>
      {actionProblem ? <Alert severity="error" sx={{ mb: 1.2 }}><ProblemText problem={actionProblem} /></Alert> : null}
      {body()}
    </Paper>
  );
}

/** FLUJO's words for a reason in the chosen language, with Google's address as a link; otherwise the server's text. */
function ProblemText({ problem }: { problem: AntigravityPanelProblem }) {
  const { t } = useI18n();
  const words = antigravityProblemWords(problem);
  if (!words) return problem.message ? <Reason says={t('models.antigravitySignIn.failed')}>{problem.message}</Reason> : <>{t('models.antigravitySignIn.failed')}</>;
  const parts = t(words.key, words.values).split('{link}');
  const address = words.link;
  if (!address) return <>{parts.join('')}</>;
  return (
    <>
      {parts.map((part, index) => (
        <React.Fragment key={index}>
          {index > 0 ? <Link href={address} target="_blank" rel="noopener noreferrer">{address}</Link> : null}
          {part}
        </React.Fragment>
      ))}
    </>
  );
}

function Waiting({ text, note }: { text: string; note?: string }) {
  return (
    <Box role="status">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <CircularProgress size={18} />
        <Typography variant="body2">{text}</Typography>
      </Box>
      {note ? <Typography variant="caption" color="text.secondary">{note}</Typography> : null}
    </Box>
  );
}

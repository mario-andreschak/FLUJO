"use client";

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

const OWNER_KEY = /^flo_v1_[A-Za-z0-9_-]{43}$/;

/** `onPaired`: this browser is signed in as the new owner, and the person kept the credential. */
export default function FirstOwnerPairing({ onPaired }: { onPaired: () => void }) {
  const { t } = useI18n();
  const [proof, setProof] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [ownerToken, setOwnerToken] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requestRef.current?.abort(); };
  }, []);
  const pair = async (event: FormEvent) => {
    event.preventDefault();
    if (requestRef.current || !confirmed || !OWNER_KEY.test(proof)) return;
    const request = new AbortController(); requestRef.current = request;
    setBusy(true); setError(false);
    try {
      const response = await fetch('/api/owner/bootstrap', { method: 'POST', credentials: 'same-origin',
        cache: 'no-store', signal: request.signal, headers: { Authorization: `Bearer ${proof}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmOwnerEnrollment: true }) });
      const data = await response.json();
      if (!mounted.current || request.signal.aborted) return;
      if (response.status !== 201 || !OWNER_KEY.test(data.ownerToken)
          || typeof data.authenticated !== 'boolean') throw new Error();
      setOwnerToken(data.ownerToken); setAuthenticated(data.authenticated);
    } catch { if (mounted.current) setError(true); }
    finally {
      if (mounted.current) { setProof(''); setConfirmed(false); setBusy(false); requestRef.current = null; }
    }
  };
  const takeOver = () => {
    setOwnerToken('');
    if (authenticated) onPaired();
  };
  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="textSecondary">{t('signIn.owner.pairing.intro')}</Typography>
      {ownerToken ? (
        <>
          <Field label={t('signIn.owner.pairing.newCredential')} help={t('signIn.owner.pairing.save')} type="password" autoComplete="off" value={ownerToken}
            slotProps={{ htmlInput: { readOnly: true } }} />
          <Box><QuietButton onClick={takeOver}>{t(authenticated ? 'signIn.owner.pairing.savedContinue' : 'signIn.owner.pairing.savedSignIn')}</QuietButton></Box>
        </>
      ) : (
        <Stack component="form" spacing={2} onSubmit={pair}>
          <Field label={t('signIn.owner.pairing.capability')} type="password" autoComplete="off" value={proof} disabled={busy}
            onChange={event => setProof(event.target.value)} />
          <FormControlLabel label={t('signIn.owner.pairing.confirm')}
            control={<Checkbox checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />} />
          <Box><QuietButton type="submit" loading={busy} disabled={!confirmed || !OWNER_KEY.test(proof)}>{t('signIn.owner.pairing.submit')}</QuietButton></Box>
        </Stack>
      )}
      {busy && (
        <Box>
          <QuietButton onClick={() => { setProof(''); setConfirmed(false); setError(true); requestRef.current?.abort(); }}>{t('signIn.owner.pairing.cancel')}</QuietButton>
        </Box>
      )}
      {error && <Typography role="status">{t('signIn.owner.pairing.failed')}</Typography>}
    </Stack>
  );
}

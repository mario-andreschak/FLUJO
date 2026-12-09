"use client";

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/frontend/contexts/I18nContext';

export default function FirstOwnerPairing() {
  const { t } = useI18n();
  const router = useRouter();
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
    if (requestRef.current || !confirmed || !/^flo_v1_[A-Za-z0-9_-]{43}$/.test(proof)) return;
    const request = new AbortController(); requestRef.current = request;
    setBusy(true); setError(false);
    try {
      const response = await fetch('/api/owner/bootstrap', { method: 'POST', credentials: 'same-origin',
        cache: 'no-store', signal: request.signal, headers: { Authorization: `Bearer ${proof}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmOwnerEnrollment: true }) });
      const data = await response.json();
      if (!mounted.current || request.signal.aborted) return;
      if (response.status !== 201 || !/^flo_v1_[A-Za-z0-9_-]{43}$/.test(data.ownerToken)
          || typeof data.authenticated !== 'boolean') throw new Error();
      setOwnerToken(data.ownerToken); setAuthenticated(data.authenticated);
    } catch { if (mounted.current) setError(true); }
    finally {
      if (mounted.current) { setProof(''); setConfirmed(false); setBusy(false); requestRef.current = null; }
    }
  };
  return <section className="mt-8 border-t pt-4">
    <h2 className="text-lg font-semibold">{t('signIn.owner.pairing.title')}</h2>
    <p>{t('signIn.owner.pairing.intro')}</p>
    {ownerToken ? <>
      <p>{t('signIn.owner.pairing.save')}</p>
      <label htmlFor="new-owner-credential">{t('signIn.owner.pairing.newCredential')}</label>
      <input id="new-owner-credential" readOnly type="password" autoComplete="off" value={ownerToken} className="w-full rounded border p-2" />
      <button type="button" onClick={() => {
        setOwnerToken('');
        if (authenticated) { router.replace('/'); router.refresh(); }
      }}>{t(authenticated ? 'signIn.owner.pairing.savedContinue' : 'signIn.owner.pairing.savedSignIn')}</button>
    </> : <form onSubmit={pair}>
      <label htmlFor="owner-pairing-capability">{t('signIn.owner.pairing.capability')}</label>
      <input id="owner-pairing-capability" type="password" autoComplete="off" value={proof} disabled={busy}
        onChange={event => setProof(event.target.value)} className="my-2 w-full rounded border p-2" />
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
        {t('signIn.owner.pairing.confirm')}</label>
      <button disabled={busy || !confirmed || !/^flo_v1_[A-Za-z0-9_-]{43}$/.test(proof)} type="submit" className="mt-2 rounded border px-4 py-2">
        {t('signIn.owner.pairing.submit')}
      </button>
    </form>}
    {busy && <button type="button" onClick={() => { setProof(''); setConfirmed(false); setError(true); requestRef.current?.abort(); }}>
      {t('signIn.owner.pairing.cancel')}
    </button>}
    {error && <p role="status">{t('signIn.owner.pairing.failed')}</p>}
  </section>;
}

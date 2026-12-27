'use client';
import { useEffect, useRef, useState } from 'react';
import type { AvatarConnectionCandidate, AvatarConnectionDiscovery } from '@/shared/types/avatar';
import type { Model } from '@/shared/types/model';
import type { ModelTestResult } from '@/shared/types/model/response';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf, reasonText, RequestError } from '@/frontend/utils/request';
import { Reason } from '@/frontend/components/ui';
import { BASE_REVISION_HEADER, CURRENT_REVISION_HEADER } from '@/shared/sharedItems';
import styles from './world.module.css';

async function readConnections(): Promise<AvatarConnectionDiscovery> {
  const response = await fetch('/api/avatar/connections');
  if (!response.ok) throw new Error(`Flujo (${response.status})`);
  return response.json() as Promise<AvatarConnectionDiscovery>;
}

export default function ConnectionSetup({ onClose, onVerified, onOther }: { onClose: () => void; onVerified: () => Promise<void>; onOther: () => void }) {
  const { t, formatDate } = useI18n();
  const [discovery, setDiscovery] = useState<AvatarConnectionDiscovery | null>(null);
  const [candidate, setCandidate] = useState<AvatarConnectionCandidate | null>(null);
  const [choice, setChoice] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<ModelTestResult | null>(null);
  const savedDraft = useRef<{ signature: string; id: string; revision?: string } | null>(null);
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    sheet.current?.focus();
    return () => { previous?.focus(); };
  }, []);
  // Loads the discovery; the caller shows the loading state first.
  const discover = () => readConnections()
    .then(value => setDiscovery(value))
    .catch(() => setError(reasonText(t('world.discoveryFailed'))))
    .finally(() => setLoading(false));
  const refresh = () => { setLoading(true); setError(null); void discover(); };
  useEffect(() => { void discover(); /* User explicitly refreshes discovery after changes. */ }, []);
  const select = (value: AvatarConnectionCandidate) => { setCandidate(value); setChoice(value.modelId ? value.modelChoices[0]?.id ?? '' : ''); setToken(''); setTest(null); setError(null); savedDraft.current = null; };
  const verify = async () => {
    if (!candidate || busy) return;
    setBusy(true); setError(null); setTest(null);
    try {
      let id = candidate.modelId;
      if (!id) {
        const signature = JSON.stringify([candidate.id, choice, token]);
        if (savedDraft.current?.signature === signature) id = savedDraft.current.id;
        else {
          const savedId = savedDraft.current?.id;
          const model: Model = { id: savedId ?? crypto.randomUUID(), name: choice.trim(), displayName: `${candidate.label} · ${choice.trim()}`,
            ApiKey: candidate.kind === 'claude-subscription' ? token.trim() : '',
            provider: candidate.kind === 'claude-subscription' ? 'claude-subscription' : 'codex',
            adapter: candidate.kind === 'claude-subscription' ? 'claude-cli' : 'codex-cli', supportsTools: true };
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (savedId && savedDraft.current?.revision) headers[BASE_REVISION_HEADER] = savedDraft.current.revision;
          const saved = await fetch(savedId ? `/api/model/${encodeURIComponent(savedId)}` : '/api/model', {
            method: savedId ? 'PUT' : 'POST', headers, body: JSON.stringify(model),
          });
          const value = await saved.json().catch(() => null);
          if (!saved.ok) {
            const draft = savedDraft.current;
            if (draft && saved.status === 409 && value?.code === 'EDIT_CONFLICT'
              && typeof value.currentRevision === 'string' && draft.id === savedId) {
              savedDraft.current = { signature: draft.signature, id: draft.id, revision: value.currentRevision };
            }
            throw new RequestError(value, saved.status);
          }
          const savedModelId = typeof value?.id === 'string' ? value.id : model.id;
          const revision = saved.headers?.get?.(CURRENT_REVISION_HEADER) ?? savedDraft.current?.revision;
          id = savedModelId;
          savedDraft.current = { signature, id: savedModelId, ...(revision ? { revision } : {}) };
        }
      }
      const response = await fetch('/api/avatar/work-model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelId: id }) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new RequestError(result, response.status);
      setTest(result.test);
      if (result.ready) { setToken(''); await onVerified(); onClose(); }
      else setError(reasonText(t('world.connectFailed')));
    } catch (err) {
      if (err instanceof RequestError && err.status === 404) savedDraft.current = null;
      setError(reasonOf(err));
    }
    finally { setBusy(false); }
  };
  const description = (value: AvatarConnectionCandidate) => value.runtime === 'missing' ? t('world.runtimeMissing')
    : value.authentication === 'login-detected' ? t('world.login') : value.authentication === 'configured' ? t('world.saved')
      : value.authentication === 'incompatible' ? t('world.incompatible') : value.authentication === 'unknown' ? t('world.unknown')
        : value.kind === 'claude-subscription' ? t('world.needsToken') : t('world.needsLogin');
  return <section ref={sheet} tabIndex={-1} className={styles.setup} role="dialog" aria-modal="true" aria-labelledby="world-setup-title" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); if (!busy) onClose(); }
    if (event.key !== 'Tab') return;
    const controls = [...(sheet.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]') ?? [])];
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet.current)) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && (document.activeElement === last || document.activeElement === sheet.current)) { event.preventDefault(); first?.focus(); }
  }}>
    <div className={styles.sheetHead}><span className={styles.eyebrow}>FLUJO</span><button onClick={onClose} disabled={busy} aria-label={t('world.close')}>×</button></div>
    <h2 id="world-setup-title">{t('world.connect')}</h2><p>{t('world.discoveryNote')}</p>
    {loading && <p role="status">{t('world.scanning')}</p>}
    {!candidate && <div className={styles.candidates}>
      {discovery?.candidates.map(value => <button key={value.id} type="button" className={styles.candidate} onClick={() => select(value)}>
        <span>{value.kind === 'saved-model' ? '◈' : value.kind === 'codex-subscription' ? '◎' : '✳'}</span>
        <div><strong>{value.label}</strong><small>{description(value)}</small></div><span>↗</span>
      </button>)}
      <button className={styles.candidate} onClick={onOther}><span>＋</span><div><strong>{t('world.other')}</strong><small>Ollama · OpenRouter · API</small></div><span>↗</span></button>
    </div>}
    {candidate && <div className={styles.connectionForm}>
      <button className={styles.textButton} onClick={() => { setCandidate(null); setToken(''); }} disabled={busy}>← {t('world.back')}</button>
      <h3>{candidate.label}</h3><p>{description(candidate)}</p>
      {candidate.kind === 'codex-subscription' && candidate.authentication !== 'login-detected' && <p className={styles.help}>{t('world.codexHelp')}</p>}
      {candidate.kind === 'claude-subscription' && candidate.authentication !== 'login-detected' && <><p className={styles.help}>{t('world.claudeHelp')}</p><label>{t('world.token')}<input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="off" spellCheck={false} disabled={busy} /></label></>}
      {!candidate.modelId && <><label>{t('world.model')}<input list="avatar-model-choices" value={choice} onChange={event => setChoice(event.target.value)} disabled={busy} maxLength={128} autoComplete="off" /></label><datalist id="avatar-model-choices">{candidate.modelChoices.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</datalist><small>{t('world.fallback')}{candidate.modelChoices[0]?.updatedAt && <> · {formatDate(candidate.modelChoices[0].updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}</>}</small></>}
      <button className={styles.primary} onClick={() => void verify()} disabled={busy || !choice || candidate.runtime !== 'available' || candidate.kind === 'claude-subscription' && candidate.authentication !== 'login-detected' && !token.trim()
        || candidate.kind === 'codex-subscription' && candidate.authentication !== 'login-detected'}>{busy ? t('world.verifying') : t('world.verify')}</button>
      {candidate.runtime !== 'available' && <button onClick={onOther} disabled={busy}>{t('world.other')}</button>}
    </div>}
    {error && <div className={styles.error} role="alert"><Reason>{error}</Reason></div>}
    {test && <details className={styles.testDetails}><summary>{test.diagnosis}</summary><pre>{JSON.stringify({ model: test.model, adapter: test.adapter, tool: test.tool }, null, 2)}</pre></details>}
    <button className={styles.textButton} onClick={() => { setCandidate(null); void refresh(); }} disabled={busy || loading}>↻ {t('world.retry')}</button>
  </section>;
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useRefusalWords } from '@/frontend/hooks/useRefusalWords';
import { callApi } from './accountsApi';
import type { ApiResult, Notice } from './types';

/** What went wrong before is no news any more once something works, whichever part of the page it is in. */
const forgetsErrors = new Set<() => void>();

/** One request at a time per panel, with its own busy flag and message. Requests stop when the panel goes away. */
export function useAccountRequest() {
  const { t } = useI18n();
  const wordsOf = useRefusalWords();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    const forget = () => setNotice(current => (current?.severity === 'error' ? null : current));
    forgetsErrors.add(forget);
    return () => { forgetsErrors.delete(forget); };
  }, []);

  const send = useCallback(async (url: string, method: string, body?: unknown): Promise<ApiResult | null> => {
    if (active.current) return null;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      const result = await callApi(url, method, body, controller.signal);
      if (controller.signal.aborted) return null;
      if (result.ok) forgetsErrors.forEach(forget => forget());
      else setNotice({ severity: 'error', text: wordsOf(result, result.error ?? t('settings.users.failed')) });
      return result;
    } catch {
      if (!controller.signal.aborted) setNotice({ severity: 'error', text: t('settings.users.unreachable') });
      return null;
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [t, wordsOf]);

  return { busy, notice, setNotice, send };
}

export function NoticeAlert({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'}>{notice.text}</Alert>;
}

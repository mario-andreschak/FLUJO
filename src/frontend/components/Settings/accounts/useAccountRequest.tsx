'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box } from '@mui/material';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { callApi } from './accountsApi';
import type { AccountField, ApiResult, Notice } from './types';

const FIELDS: Readonly<Partial<Record<string, AccountField>>> = {
  SIGN_IN_NAME_UNUSABLE: 'signInName', SIGN_IN_NAME_TAKEN: 'signInName', NAME_TOO_LONG: 'name',
  PASSWORD_TOO_SHORT: 'password', PASSWORD_TOO_LONG: 'password', PASSWORD_TOO_EASY: 'password', PASSWORD_IS_NAME: 'password',
};

/** What went wrong before is no news any more once something works, whichever part of the page it is in. */
const forgetsErrors = new Set<() => void>();

/** One request at a time per panel, with its own busy flag and message. Requests stop when the panel goes away. */
export function useAccountRequest() {
  const { t } = useI18n();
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
      else setNotice({ severity: 'error', reason: result.error ?? '', field: FIELDS[result.code ?? ''] });
      return result;
    } catch {
      if (!controller.signal.aborted) setNotice({ severity: 'error', text: t('settings.users.unreachable') });
      return null;
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [t]);

  return { busy, notice, setNotice, send };
}

const wordsOf = (notice: Notice) => ('reason' in notice ? <Reason>{notice.reason}</Reason> : notice.text);

/** What is wrong with what stands in this field. */
export const problemAt = (notice: Notice | null, field: AccountField) => (notice?.field === field ? wordsOf(notice) : undefined);

/** What is said about one field stands there. `onClose` is for the end of a long list: it stays in sight while the list goes on. */
export function NoticeAlert({ notice, onClose }: { notice: Notice | null; onClose?: () => void }) {
  if (!notice || notice.field) return null;
  return (
    <Box sx={onClose && { position: 'sticky', bottom: 16, zIndex: 1, borderRadius: 1, bgcolor: 'background.default' }}>
      <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'} onClose={onClose}>{wordsOf(notice)}</Alert>
    </Box>
  );
}

'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService } from '@/frontend/services/a2a';
import type { A2APeerView } from '@/shared/types/a2a';
import OutsideFailure, { failureOf, type Failure } from '../page/OutsideFailure';
import SheetButtons from './SheetButtons';

/** Connects an agent of another program by its address. */
export default function AgentPart({ onConnected }: { onConnected: (agent: A2APeerView) => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [accessKey, setAccessKey] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const isReadable = accessKey && !/^\s*https:/i.test(url);

  const connect = async (confirmedOrigin?: string) => {
    setIsBusy(true);
    setFailure(null);
    try {
      onConnected(await a2aService.registerPeer({
        url: url.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(accessKey.trim() ? { authToken: accessKey.trim() } : {}),
        ...(confirmedOrigin ? { confirmedOrigin } : {}),
      }));
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <Stack component="form" spacing={2} onSubmit={(event) => { event.preventDefault(); void connect(); }}>
      <Typography color="textSecondary">{t('fleet.outside.connectHelp')}</Typography>
      <Field autoFocus required inputMode="url" label={t('fleet.outside.address')} placeholder="https://" value={url} onChange={(event) => { setUrl(event.target.value); setFailure(null); }} />
      <Field label={t('fleet.outside.name')} value={name} onChange={(event) => setName(event.target.value)} />
      <Field
        type="password"
        autoComplete="new-password"
        label={t('fleet.outside.accessKey')}
        help={t(isReadable ? 'fleet.outside.notEncrypted' : 'fleet.outside.accessKeyHelp')}
        value={accessKey}
        onChange={(event) => setAccessKey(event.target.value)}
      />
      <Typography variant="body2" color="textSecondary">{t('fleet.outside.forDevelopers')}</Typography>
      {failure && <OutsideFailure failure={failure} isBusy={isBusy} onAgree={(address) => { void connect(address); }} />}
      <SheetButtons><MainButton type="submit" disabled={isBusy || !url.trim()}>{t('fleet.outside.connectButton')}</MainButton></SheetButtons>
    </Stack>
  );
}

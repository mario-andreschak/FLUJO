'use client';

import { useState } from 'react';
import { Alert, Box, MenuItem, Stack, Typography } from '@mui/material';
import KeyField from '@/frontend/components/models/page/KeyField';
import { copyText } from '@/frontend/utils/copyText';
import PathField from '@/frontend/components/shared/PathField';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { WAYS, type ConnectionDraft, type ConnectionProblem } from './connectionDraft';

/** FLUJO as a provider knows it, for the few providers that do not know it by themselves. */
function OwnClient({ draft, isOpen, problems, onChange }: {
  draft: ConnectionDraft;
  isOpen: boolean;
  problems: readonly ConnectionProblem[];
  onChange: (changes: Partial<ConnectionDraft>) => void;
}) {
  const { t } = useI18n();
  const [isShown, setIsShown] = useState(isOpen || draft.clientId !== '');
  const [copied, setCopied] = useState<boolean>();
  const backTo = withWorkspaceUrl(`${window.location.origin}/api/oauth/callback`);
  return (
    <Fold title={t('apps.client')} open={isShown || problems.includes('issuer')} onToggle={setIsShown}>
      <Stack spacing={2} sx={{ pt: 1 }}>
        <Typography variant="body2" color="textSecondary">{t('apps.client.about')}</Typography>
        <Box>
          <Typography variant="body2">{t('apps.client.address')}</Typography>
          <Typography component="code" variant="body2" sx={{ display: 'block', overflowWrap: 'anywhere' }}>{backTo}</Typography>
          <QuietButton size="small" onClick={() => void copyText(backTo).then(setCopied)}>
            <span aria-live="polite">{t(copied ? 'apps.copied' : 'apps.copy')}</span>
          </QuietButton>
        </Box>
        <Field name="oauthClientId" label={t('apps.client.id')} value={draft.clientId} onChange={event => onChange({ clientId: event.target.value })} />
        <KeyField
          name="oauthClientSecret"
          label={t('apps.client.secret')}
          help={t('apps.client.secretHelp')}
          value={draft.clientSecret}
          onType={clientSecret => onChange({ clientSecret })}
          onChooseShared={clientSecret => onChange({ clientSecret })}
        />
        <Field
          name="oauthIssuer"
          label={t('apps.client.issuer')}
          help={t('apps.client.issuerHelp')}
          placeholder="https://auth.example.com"
          error={problems.includes('issuer') && t('apps.client.issuerMissing')}
          value={draft.issuer}
          onChange={event => onChange({ issuer: event.target.value })}
        />
      </Stack>
    </Fold>
  );
}

const isUnprotected = ({ way, address }: ConnectionDraft) => way !== 'stdio' && URL.canParse(address)
  && ['ws:', 'http:'].includes(new URL(address).protocol) && !/^(localhost|127\.|\[::1\])|\.localhost$/i.test(new URL(address).hostname);

/** Where an app runs: a program with its words and its folder, or an address. */
export default function ConnectionFields({ draft, problems, needsClient = false, again = [], onChange }: {
  draft: ConnectionDraft;
  /** What a save would stumble over. Empty until the person tried. */
  problems: readonly ConnectionProblem[];
  needsClient?: boolean;
  /** Keys that belong to the old address and have to be entered again. */
  again?: readonly string[];
  onChange: (changes: Partial<ConnectionDraft>) => void;
}) {
  const { t, formatList } = useI18n();
  const isProgram = draft.way === 'stdio';
  useHasControl(
    'transport',
    ...(isProgram ? ['command', 'args', 'rootPath', draft.programAddress !== undefined && 'http.url'] : [draft.way === 'websocket' ? 'websocketUrl' : 'serverUrl']),
    ...(draft.way === 'streamable' ? ['oauthClientId', 'oauthClientSecret', 'oauthIssuer'] : []),
  );
  return (
    <Stack spacing={2}>
      <Field
        select
        name="transport"
        label={t('apps.way')}
        value={draft.way}
        onChange={event => onChange({ way: WAYS.find(way => way === event.target.value) ?? draft.way })}
      >
        {WAYS.map(way => <MenuItem key={way} value={way}>{t(`apps.way.${way}`)}</MenuItem>)}
      </Field>
      {isProgram ? (
        <>
          <Field
            name="command"
            label={t('apps.command')}
            placeholder="npx"
            error={problems.includes('command') && t('apps.command.missing')}
            value={draft.command}
            onChange={event => onChange({ command: event.target.value })}
          />
          <PathField
            several
            chooses="both"
            name="args"
            label={t('apps.arguments')}
            help={t('apps.arguments.help')}
            value={draft.arguments}
            onChange={value => onChange({ arguments: value })}
          />
          <PathField name="rootPath" label={t('apps.folder')} help={t('apps.folder.help')} value={draft.folder} onChange={folder => onChange({ folder })} />
          {draft.programAddress !== undefined && (
            <Field
              name="programAddress"
              label={t('apps.programAddress')}
              help={t('apps.programAddress.help', { port: '${port}' })}
              error={problems.includes('programAddress') && t('apps.address.missing')}
              value={draft.programAddress}
              onChange={event => onChange({ programAddress: event.target.value })}
            />
          )}
        </>
      ) : (
        <>
          <Field
            name="address"
            label={t('apps.address')}
            placeholder={draft.way === 'websocket' ? 'wss://example.com/mcp' : 'https://example.com/mcp'}
            error={problems.includes('address') && t('apps.address.missing')}
            value={draft.address}
            onChange={event => onChange({ address: event.target.value })}
          />
          {isUnprotected(draft) && <Alert severity="info">{t('apps.address.unprotected')}</Alert>}
          {again.length > 0 && <Alert severity="info">{t('apps.address.keysAgain', { names: formatList(again) })}</Alert>}
          {draft.way === 'streamable' && <OwnClient key={String(needsClient)} draft={draft} isOpen={needsClient} problems={problems} onChange={onChange} />}
        </>
      )}
    </Stack>
  );
}

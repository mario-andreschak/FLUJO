'use client';

import React, { useState } from 'react';
import {
  Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, Stack, Tooltip, Typography,
  useMediaQuery, useTheme,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import KeyRounded from '@mui/icons-material/KeyRounded';
import type { FleetAccountAnswer, FleetProblem, FleetProviderAccountView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { isRepeatClick } from '@/frontend/utils/repeatClick';
import { FLEET_API } from './api';
import AccountForm, { AccountIdentity } from './AccountForm';
import FleetProblemAlert from './FleetProblemAlert';
import KindLogo from './KindLogo';
import { PROVIDER_NAMES, relativeTime } from './fleetText';
import type { FleetActionRunner } from './useFleetAction';

export interface AccountsDialogProps {
  open: boolean;
  accounts: FleetProviderAccountView[];
  actions: FleetActionRunner;
  onClose: () => void;
  onChanged: () => void;
  onNotice: (text: string) => void;
}

/** A failed click on one account, kept until the account is read again after it. */
interface LocalProblem { problem: FleetProblem; checkedAt?: string }

const STATUS_COLOR = { linked: 'success', invalid: 'error', unchecked: 'default' } as const;
const STATUS_KEY = { linked: 'fleet.account.status.linked', invalid: 'fleet.account.status.invalid', unchecked: 'fleet.account.status.unchecked' } as const;

/** The cloud accounts FLUJO may start machines with: check, remove, or link another. */
export default function AccountsDialog({ open, accounts, actions, onClose, onChanged, onNotice }: AccountsDialogProps) {
  const { t, localeInfo } = useI18n();
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const [adding, setAdding] = useState(false);
  const [problems, setProblems] = useState<Record<string, LocalProblem>>({});
  const [removing, setRemoving] = useState<FleetProviderAccountView | null>(null);
  const showForm = adding || accounts.length === 0;

  const check = async (account: FleetProviderAccountView) => {
    setProblems(({ [account.accountId]: _dropped, ...rest }) => rest);
    const result = await actions.run<FleetAccountAnswer>(`check:${account.accountId}`, FLEET_API.accountCheck(account.accountId), { method: 'POST', body: {}, timeoutMs: 60_000 });
    if (!result.ok) {
      setProblems((current) => ({ ...current, [account.accountId]: { problem: result.problem, checkedAt: account.checkedAt } }));
      return;
    }
    const checked = result.data?.account;
    if (checked?.status === 'invalid' && checked.problem) {
      setProblems((current) => ({ ...current, [account.accountId]: { problem: checked.problem as FleetProblem, checkedAt: checked.checkedAt } }));
    }
    else if (!checked?.failedRead) onNotice(t('fleet.account.checked', { label: account.label }));
    onChanged();
  };

  const remove = async (account: FleetProviderAccountView) => {
    const result = await actions.run(`remove:${account.accountId}`, FLEET_API.account(account.accountId), { method: 'DELETE', body: {} });
    setRemoving(null);
    if (!result.ok) {
      setProblems((current) => ({ ...current, [account.accountId]: { problem: result.problem, checkedAt: account.checkedAt } }));
      return;
    }
    onNotice(t('fleet.account.removed', { label: account.label }));
    onChanged();
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" fullScreen={phone} aria-labelledby="fleet-accounts-title">
      <DialogTitle id="fleet-accounts-title" sx={{ fontWeight: 780, display: 'flex', alignItems: 'center', gap: 1 }}>
        <KeyRounded color="primary" />
        {t('fleet.accounts.title')}
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <DialogContentText>{t('fleet.accounts.intro')}</DialogContentText>
          {accounts.length > 0 && (
            <Stack component="ul" spacing={1} aria-label={t('fleet.accounts.listLabel')} sx={{ m: 0, p: 0, listStyle: 'none' }}>
              {accounts.map((account) => {
                const local = problems[account.accountId];
                const localStillCurrent = local && (account.checkedAt ?? '') <= (local.checkedAt ?? '');
                const problem = (localStillCurrent ? local.problem : undefined) ?? (account.status === 'invalid' ? account.problem : undefined);
                const failedRead = problem ? undefined : account.failedRead;
                const checking = actions.isPending(`check:${account.accountId}`);
                return (
                  <Box component="li" key={account.accountId} sx={{ border: 1, borderColor: 'divider', borderRadius: 3, p: 1.5 }}>
                    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
                      <KindLogo kind={account.provider} size={36} />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                          <Typography variant="body2" sx={{ fontWeight: 750 }} noWrap>{account.label}</Typography>
                          <Chip size="small" color={STATUS_COLOR[account.status]} label={t(STATUS_KEY[account.status])} />
                        </Stack>
                        <Typography variant="caption" color="text.secondary" component="div" noWrap>
                          {PROVIDER_NAMES[account.provider]}
                          {' · '}
                          <AccountIdentity account={account} />
                          {account.checkedAt ? ` · ${t('fleet.account.checkedAt', { when: relativeTime(account.checkedAt, localeInfo.languageTag, t) })}` : ''}
                        </Typography>
                      </Box>
                      <Tooltip title={t('fleet.account.check')}>
                        <span>
                          <IconButton aria-label={t('fleet.account.checkNamed', { label: account.label })} disabled={checking} onClick={() => { void check(account); }}>
                            {checking ? <CircularProgress size={18} /> : <ActionIcon.Refresh />}
                          </IconButton>
                        </span>
                      </Tooltip>
                      <Tooltip title={t('fleet.account.remove')}>
                        <IconButton aria-label={t('fleet.account.removeNamed', { label: account.label })} onClick={() => setRemoving(account)}>
                          <ActionIcon.Delete />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                    {problem && <Box sx={{ mt: 1 }}><FleetProblemAlert problem={problem} dense onRetry={() => { void check(account); }} retrying={checking} /></Box>}
                    {failedRead && (
                      <Box sx={{ mt: 1 }}>
                        <FleetProblemAlert
                          problem={failedRead.problem}
                          dense
                          severity="warning"
                          heading={t('fleet.account.readFailed', {
                            tried: relativeTime(failedRead.at, localeInfo.languageTag, t),
                            read: relativeTime(account.checkedAt, localeInfo.languageTag, t),
                          })}
                          onRetry={() => { void check(account); }}
                          retrying={checking}
                        />
                      </Box>
                    )}
                  </Box>
                );
              })}
            </Stack>
          )}
          {showForm ? (
            <Box sx={{ border: 1, borderColor: 'primary.main', borderRadius: 3, p: 2 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 760, mb: 1.5 }}>{t('fleet.accounts.add')}</Typography>
              <AccountForm
                actions={actions}
                onSaved={(account) => { onNotice(t('fleet.account.linked', { provider: PROVIDER_NAMES[account.provider] })); setAdding(false); onChanged(); }}
                onCancel={accounts.length > 0 ? () => setAdding(false) : undefined}
              />
            </Box>
          ) : (
            <Button startIcon={<AddRounded />} variant="outlined" onClick={() => setAdding(true)} sx={{ alignSelf: 'flex-start', fontWeight: 700 }}>
              {t('fleet.accounts.add')}
            </Button>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3 }}>
        <Button onClick={onClose}>{t('fleet.common.done')}</Button>
      </DialogActions>

      <Dialog open={Boolean(removing)} onClose={() => setRemoving(null)} maxWidth="xs" fullWidth aria-labelledby="fleet-remove-account-title">
        <DialogTitle id="fleet-remove-account-title" sx={{ fontWeight: 750 }}>{t('fleet.account.removeTitle', { label: removing?.label ?? '' })}</DialogTitle>
        <DialogContent><DialogContentText>{t('fleet.account.removeBody')}</DialogContentText></DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setRemoving(null)} autoFocus>{t('fleet.common.cancel')}</Button>
          <Button
            color="error"
            variant="contained"
            disabled={Boolean(removing && actions.isPending(`remove:${removing.accountId}`))}
            onClick={(event) => { if (removing && !isRepeatClick(event)) void remove(removing); }}
          >
            {t('fleet.account.remove')}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}

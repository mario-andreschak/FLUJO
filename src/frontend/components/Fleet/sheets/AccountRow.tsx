'use client';

import { useState } from 'react';
import { Box } from '@mui/material';
import { ItemRow, MoreMenu, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetAccountAnswer, FleetProblem, FleetProviderAccountView } from '@/shared/types/fleet';
import { FLEET_API } from '../api';
import FleetProblemAlert from '../FleetProblemAlert';
import { PROVIDER_NAMES, relativeTime } from '../fleetText';
import type { PageParts } from '../page/pageParts';
import type { Words } from '../page/machineWords';

const CHECK_TIMEOUT_MS = 60_000;

function aboutAccount(account: FleetProviderAccountView, { t, formatNumber, localeInfo }: Words): string {
  const when = (iso?: string) => relativeTime(iso, localeInfo.languageTag, t);
  const amount = account.balanceUsd === undefined ? null : formatNumber(account.balanceUsd, { style: 'currency', currency: 'USD' });
  const isBalanceOlder = Boolean(account.balanceReadAt && account.checkedAt && account.balanceReadAt < account.checkedAt);
  return [
    PROVIDER_NAMES[account.provider],
    account.identity && t('fleet.account.signedInAs', { identity: account.identity }),
    amount && (isBalanceOlder ? t('fleet.account.balanceFrom', { amount, when: when(account.balanceReadAt) }) : t('fleet.account.balance', { amount })),
    account.checkedAt && t('fleet.account.checkedAt', { when: when(account.checkedAt) }),
  ].filter(Boolean).join(' · ');
}

const STATES = { linked: 'done', invalid: 'needs-you', unchecked: 'paused' } as const;
const STATE_KEYS = { linked: 'fleet.account.status.linked', invalid: 'fleet.account.status.invalid', unchecked: 'fleet.account.status.unchecked' } as const;

/** One cloud account: whether it works, checked again or removed from its menu. */
export default function AccountRow({ account, page, onChanged }: { account: FleetProviderAccountView; page: PageParts; onChanged: () => Promise<unknown> }) {
  const words = useI18n();
  const { t, formatList, localeInfo } = words;
  const [failure, setFailure] = useState<{ problem: FleetProblem; checkedAt?: string } | null>(null);
  const { actions, unlessUndone, say } = page;
  const { accountId, label, status, failedRead } = account;
  const isChecking = actions.isPending(`check:${accountId}`);
  const madeWithIt = page.machines.filter(({ managed }) => managed?.accountId === accountId).map(({ name }) => name);
  const isFailureCurrent = failure && (account.checkedAt ?? '') <= (failure.checkedAt ?? '');
  const problem = (isFailureCurrent ? failure.problem : undefined) ?? (status === 'invalid' ? account.problem : undefined);

  const check = async () => {
    setFailure(null);
    const result = await actions.run<FleetAccountAnswer>(`check:${accountId}`, FLEET_API.accountCheck(accountId), { method: 'POST', body: {}, timeoutMs: CHECK_TIMEOUT_MS });
    if (!result.ok) setFailure({ problem: result.problem, checkedAt: account.checkedAt });
    else if (result.data?.account.status === 'linked' && !result.data.account.failedRead) say(t('fleet.account.checked', { label }));
    await onChanged();
  };
  const remove = () => unlessUndone.add({
    id: `account:${accountId}`,
    message: madeWithIt.length > 0 ? t('machines.accounts.removed', { machines: formatList(madeWithIt) }) : t('fleet.account.removed', { label }),
    run: async () => {
      const result = await actions.run(`remove:${accountId}`, FLEET_API.account(accountId), { method: 'DELETE', body: {}, keepalive: true });
      await onChanged();
      return result.ok ? undefined : result.problem;
    },
  });

  return (
    <li>
      <ItemRow
        primary={label}
        secondary={aboutAccount(account, words)}
        state={isChecking ? <StatusLabel state="working" label={t('machines.accounts.checking')} /> : <StatusLabel state={STATES[status]} label={t(STATE_KEYS[status])} />}
        trailing={(
          <MoreMenu
            label={t('machines.more', { name: label })}
            items={[
              { key: 'check', label: t('fleet.account.check'), onSelect: () => { void check(); } },
              { key: 'remove', label: t('fleet.account.remove'), onSelect: remove },
            ]}
          />
        )}
      />
      <Box sx={{ px: 1, pb: 1.5, typography: 'body2', color: 'text.secondary' }}>
        {madeWithIt.length > 0 && t('machines.accounts.inUse', { machines: formatList(madeWithIt) })}
        {problem && <FleetProblemAlert dense problem={problem} onRetry={() => { void check(); }} retrying={isChecking} />}
        {!problem && failedRead && (
          <FleetProblemAlert
            dense
            severity="warning"
            problem={failedRead.problem}
            heading={t('fleet.account.readFailed', { tried: relativeTime(failedRead.at, localeInfo.languageTag, t), read: relativeTime(account.checkedAt, localeInfo.languageTag, t) })}
            onRetry={() => { void check(); }}
            retrying={isChecking}
          />
        )}
      </Box>
    </li>
  );
}

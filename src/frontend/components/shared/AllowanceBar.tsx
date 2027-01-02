'use client';
import { useEffect, useId, useState, type MouseEvent } from 'react';
import { Box, Button, Collapse, IconButton, LinearProgress, Stack, Tooltip, Typography } from '@mui/material';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { useAllowance } from '@/frontend/contexts/AllowanceContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { allowanceLevel, currentAllowanceWindows, isAllowanceOutdated, isSubscriptionAllowance, tightestLimit, type ModelAllowance } from '@/shared/types/model/allowance';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useAllowanceWords } from '@/frontend/components/shared/allowanceWords';
import { serverNow } from '@/frontend/services/serverClock';

const LEVEL_COLOURS = { ok: 'success', low: 'warning', critical: 'error' } as const;

/** Account groups are alternatives, not additive balances. Never average their percentages. */
export function groupAllowances(rows: ModelAllowance[], now = serverNow()): ModelAllowance[] {
  const groups = new Map<string, ModelAllowance>();
  for (const row of rows) {
    const key = `${row.provider}:${row.accountGroup ?? row.modelId}`;
    const outdated = row.status === 'available' && isAllowanceOutdated(row.observedAt, now);
    const windows = currentAllowanceWindows(row.windows, now);
    const fresh = { ...row, status: outdated ? 'stale' as const : row.status, windows };
    const existing = groups.get(key);
    if (!existing) groups.set(key, fresh);
    else {
      if (existing.status !== fresh.status) existing.status = existing.status === 'stale' || fresh.status === 'stale' ? 'stale' : 'unknown';
      existing.windows = [...existing.windows, ...windows].filter((window, index, all) => all.findIndex(other => other.id === window.id && other.modelFamily === window.modelFamily) === index);
    }
  }
  return [...groups.values()];
}

export function expandAllowanceIds(ids: string[], rows: ModelAllowance[], visited = new Set<string>()): string[] {
  return ids.flatMap(id => {
    if (visited.has(id)) return [];
    visited.add(id);
    const policy = rows.find(row => row.modelId === id)?.policyModelIds;
    return policy ? expandAllowanceIds(policy, rows, visited) : [id];
  });
}

export interface AllowanceOf {
  modelIds?: string[];
  provider?: string;
  entity?: { kind: 'flows' | 'personas'; id: string };
}

/** The AIs of something, and the accounts they are used with. Their numbers stay fresh while somebody looks at them. */
export function useAllowanceOf({ modelIds, provider, entity }: AllowanceOf) {
  const { snapshot, now, observe, ensureFresh } = useAllowance();
  const catalogue = snapshot?.models ?? [];
  const selectedIds = (entity ? snapshot?.entities?.[entity.kind]?.[entity.id] : undefined) ?? modelIds ?? (entity ? [] : undefined);
  const ids = selectedIds ? expandAllowanceIds(selectedIds, catalogue) : undefined;
  const rows: ModelAllowance[] = (ids ? ids.map(id => catalogue.find(row => row.modelId === id) ?? { modelId: id, provider: '', status: 'unknown' as const, observedAt: null, source: null, windows: [] }) : catalogue.filter(row => !row.policyModelIds)).filter(row => !provider || row.provider === provider);
  const accounts = groupAllowances(rows.filter(isSubscriptionAllowance), now);
  const hasAccounts = accounts.length > 0;
  useEffect(() => observe(), [observe]);
  useEffect(() => { if (hasAccounts) void ensureFresh(rows.map(row => row.modelId)); }, [hasAccounts, rows, snapshot, now, ensureFresh]);
  return { rows, accounts };
}

/** `opened` is the account whose limits stand there from the start. */
export default function AllowanceBar({ opened = null, ...of }: AllowanceOf & { opened?: string | null }) {
  const { loading, failed, now, refresh } = useAllowance();
  const { rows, accounts } = useAllowanceOf(of);
  const { t, formatNumber, formatDayAndTime } = useI18n();
  const [openAccount, setOpenAccount] = useState(opened);
  const detailsId = useId();
  const { accountKey, accountName, relativeTime, windowName, outdatedSince, stateOf } = useAllowanceWords(accounts, now);
  const rateLimited = (row: ModelAllowance) => row.reason === 'rate-limited' && !!row.retryAt && Date.parse(row.retryAt) > now;
  const paused = accounts.length > 0 && accounts.every(row => rateLimited(row) || row.reason === 'unsupported');
  if (!accounts.length) return null;

  const toggle = (key: string) => (event: MouseEvent) => { event.stopPropagation(); setOpenAccount(openAccount === key ? null : key); };
  const openRow = accounts.find(row => accountKey(row) === openAccount);
  const openModels = rows.filter(row => !isSubscriptionAllowance(row) || accountKey(row) === openAccount);
  const check = (event: MouseEvent) => { event.stopPropagation(); void refresh(rows.filter(isSubscriptionAllowance).map(row => row.modelId)); };
  return <Box data-testid="allowance-summary" sx={{ minWidth: 0, px: 1.5, py: 1.25, borderTop: 1, borderColor: 'divider' }}
    onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
    <Box sx={{ display: 'flex', flexWrap: 'wrap' }} aria-label={t('models.allowance.accounts')}>
      {accounts.map(row => {
        const limiting = tightestLimit(row);
        const percent = limiting?.remainingPercent ?? null;
        const level = percent === null ? undefined : LEVEL_COLOURS[allowanceLevel(percent)];
        const state = stateOf(row);
        const since = outdatedSince(row);
        return <Box key={accountKey(row)} sx={{ minWidth: 0, flex: '1 1 240px' }}>
          <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
            <Button onClick={toggle(accountKey(row))} aria-expanded={openAccount === accountKey(row)} aria-controls={detailsId} aria-label={accountName(row) + ' · ' + t('models.allowance.title')}
              sx={{ flex: 1, minWidth: 0, p: 0, justifyContent: 'space-between', color: 'text.primary', textTransform: 'none', gap: 1, '&:hover': { bgcolor: 'action.hover' } }}>
              <Typography variant="body2" sx={{ textAlign: 'left', fontWeight: 700 }}>{accountName(row)}</Typography>
              <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                <Typography component="span" variant="body2" sx={{ fontWeight: percent === null ? 500 : 750, ...(level === 'error' ? { color: 'error.main' } : {}) }}>
                  {percent === null ? (loading ? t('models.allowance.checking') : state) : t('models.allowance.remaining', { percent: formatNumber(percent, { maximumFractionDigits: 0 }) })}
                </Typography>
                <ExpandMoreRoundedIcon fontSize="small" sx={{ transform: openAccount === accountKey(row) ? 'rotate(180deg)' : undefined }} />
              </Stack>
            </Button>
            <Tooltip title={t('models.allowance.refresh')}><span><IconButton size="small" aria-label={t('models.allowance.refresh')} onClick={check} disabled={loading || paused}><ActionIcon.Refresh fontSize="small" /></IconButton></span></Tooltip>
          </Stack>
          {percent !== null && level && <LinearProgress variant="determinate" value={percent} color={level}
            aria-label={accountName(row) + ': ' + t('models.allowance.remaining', { percent: formatNumber(percent) })}
            sx={{ height: 6, borderRadius: 4, my: 0.75, bgcolor: 'action.hover', '& .MuiLinearProgress-bar': { backgroundImage: 'none', bgcolor: level + '.main' } }} />}
          {since && <Typography variant="caption" component="div" color="text.secondary" title={formatDayAndTime(row.observedAt!)}>{since}</Typography>}
          {limiting && level !== 'success' && <Typography variant="caption" component="div" color="text.secondary">{windowName(limiting)}{limiting.resetAt ? ' · ' + t('models.allowance.resetIn', { time: relativeTime(limiting.resetAt) }) : ''}</Typography>}
          {rateLimited(row) && <Typography variant="caption" component="div" color="text.secondary">{t('models.allowance.retryIn', { time: relativeTime(row.retryAt!) })}</Typography>}
          {row.provider === 'claude' && (row.reason === 'usage-permission' || row.reason === 'rate-limited') && <Button component="a" href="https://claude.ai/settings/usage" target="_blank" rel="noopener noreferrer" size="small" endIcon={<OpenInNewRoundedIcon fontSize="small" />} sx={{ p: 0, mt: 0.5, textTransform: 'none' }}>{t('models.allowance.providerUsage')}</Button>}
        </Box>;
      })}
    </Box>
    <Collapse in={!!openRow} id={detailsId} unmountOnExit>
      <Stack spacing={1.5} sx={{ pt: 1.5, mt: 1, borderTop: 1, borderColor: 'divider' }}>
        <Typography variant="caption" color="text.secondary">{t('models.allowance.summaryNote')}</Typography>
        {openRow && [openRow].map(row => <Box key={accountKey(row)}>
          <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>{accountName(row)}</Typography>
            {row.observedAt && <Typography variant="caption" color="text.secondary" title={formatDayAndTime(row.observedAt)}>{t('models.allowance.lastChecked', { time: relativeTime(row.observedAt) })}</Typography>}
          </Stack>
          {row.reason === 'usage-permission' && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('models.allowance.setupTokenHelp')}</Typography>}
          {row.reason === 'rate-limited' && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('models.allowance.rateLimitHelp')}</Typography>}
          {row.reason === 'unsupported' && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('models.allowance.notReadableHelp')}</Typography>}
          {row.source === 'claude-rate-limit-event' && tightestLimit(row) && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t('models.allowance.rateLimitSource')}</Typography>}
          {row.refreshFailed && row.reason !== 'usage-permission' && row.reason !== 'rate-limited' && <Typography role="status" variant="body2" color="error" sx={{ mt: 0.5 }}>{t('models.allowance.failed')}</Typography>}
          {row.windows.map(window => <Stack key={window.id + ':' + (window.modelFamily ?? '')} direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 1, flexWrap: 'wrap', mt: 0.75 }}>
            <Typography variant="body2">{windowName(window)}</Typography>
            <Box sx={{ textAlign: 'right' }}><Typography variant="body2" sx={{ fontWeight: 600 }}>{window.remainingPercent === null ? t(row.status === 'stale' ? 'models.allowance.stale' : 'models.allowance.unknown') : t('models.allowance.remaining', { percent: formatNumber(window.remainingPercent) })}</Typography>
              {window.resetAt && <Typography variant="caption" color="text.secondary" title={formatDayAndTime(window.resetAt)}>{t('models.allowance.resetIn', { time: relativeTime(window.resetAt) })}</Typography>}</Box>
          </Stack>)}
        </Box>)}
        <Box component="ol" sx={{ pl: 2.5, m: 0 }}>{openModels.map(row => <Typography component="li" variant="body2" key={row.modelId} sx={{ py: 0.25 }}>
          {row.modelName ?? row.modelId} · {!row.provider ? t('models.allowance.connectionMissing') : isSubscriptionAllowance(row) ? accountName(row) : t(row.billing === 'local' ? 'models.allowance.localInference' : 'models.allowance.apiBilling')}
        </Typography>)}</Box>
      </Stack>
    </Collapse>
    {failed && <Typography role="status" color="error" variant="body2" sx={{ pb: 1 }}>{t('models.allowance.failed')}</Typography>}
  </Box>;
}

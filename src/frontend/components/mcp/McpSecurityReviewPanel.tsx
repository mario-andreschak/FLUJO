'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLatest } from '@/frontend/hooks/useLatest';
import { Fold, LongList } from '@/frontend/components/ui';
import { Alert, Box, Button, LinearProgress, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { getSelectedWorkspace, onWorkspaceChanged, withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { formatBytes } from '@/shared/chatAttachments/formats';
import type { McpSecurityReview, SourceLeftOut, SourceScannerState } from '@/shared/mcpSecurityReview';
import { useInterval } from '@/frontend/hooks/timing';
import { createDraftStore } from '@/frontend/hooks/useDrafts';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

function repositoryTarget(value: string): string | null {
  try {
    const input = value.trim();
    const url = new URL(input);
    if (!/^https:\/\/github\.com\/[^?#%\s]+$/i.test(input) || url.protocol !== 'https:' || url.host !== 'github.com'
      || url.username || url.password || url.search || url.hash || input.split('/').some(part => part === '.' || part === '..')) return null;
    const match = /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(url.pathname);
    if (!match || match[2] === '.' || match[2] === '..') return null;
    return `https://github.com/${match[1]}/${match[2]}`.toLowerCase();
  } catch { return null; }
}

function isReview(value: unknown, target: string): value is McpSecurityReview {
  if (!value || typeof value !== 'object') return false;
  const review = value as McpSecurityReview;
  if (!['reviewed', 'partial', 'unsupported', 'unavailable', 'cancelled'].includes(review.status)
    || !Array.isArray(review.limitations) || !review.limitations.every(item => typeof item === 'string')) return false;
  if ((review.status === 'reviewed' || review.status === 'partial') && (!review.source || !review.scanner)) return false;
  if (review.source && (repositoryTarget(review.source.repositoryUrl) !== target
    || typeof review.source.revision !== 'string' || typeof review.source.digest !== 'string'
    || !Number.isFinite(review.source.fileCount) || !Number.isFinite(review.source.bytes))) return false;
  if (review.scanner && (review.scanner.name !== 'SkillSpector' || review.scanner.version !== '2.12.0'
    || review.scanner.mode !== 'static' || review.scanner.dependencyLookup !== 'offline')) return false;
  if (review.leftOut && (!Array.isArray(review.leftOut) || !review.leftOut.every(item => typeof item?.path === 'string'))) return false;
  if (review.risk && (!Number.isFinite(review.risk.score) || typeof review.risk.severity !== 'string')) return false;
  if (review.findings && (!Array.isArray(review.findings) || !review.findings.every(item => item
    && typeof item.severity === 'string' && typeof item.category === 'string' && typeof item.file === 'string'
    && typeof item.message === 'string' && (item.line === undefined || Number.isFinite(item.line))))) return false;
  return true;
}

const SCANNER_TEXT = {
  'no-docker': 'mcp.securityReview.noDocker',
  'docker-stopped': 'mcp.securityReview.dockerStopped',
  'no-buildx': 'mcp.securityReview.noBuildx',
  'administrator-image-missing': 'mcp.securityReview.administratorImage',
  'not-prepared': 'mcp.securityReview.notPrepared',
  preparing: 'mcp.securityReview.preparing',
} as const;

const LEFT_OUT_TEXT = {
  link: 'mcp.securityReview.leftOut.link',
  'too-large': 'mcp.securityReview.leftOut.tooLarge',
  name: 'mcp.securityReview.leftOut.name',
  'too-many': 'mcp.securityReview.leftOut.tooMany',
  'kept-elsewhere': 'mcp.securityReview.leftOut.keptElsewhere',
  'not-delivered': 'mcp.securityReview.leftOut.notDelivered',
} as const satisfies Record<SourceLeftOut['why'], string>;
const FILES_NAMED = 10;
const FINDINGS_AT_FIRST = 10;

function LeftOut({ files }: { files: SourceLeftOut[] }) {
  const { t, formatList } = useI18n();
  const reasons = Object.keys(LEFT_OUT_TEXT) as Array<keyof typeof LEFT_OUT_TEXT>;
  return reasons.map((why) => {
    const paths = files.filter(file => file.why === why).map(({ path }) => path);
    if (paths.length === 0) return null;
    const named = formatList(paths.slice(0, FILES_NAMED));
    const more = paths.length - FILES_NAMED;
    return (
      <Typography key={why} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {t(LEFT_OUT_TEXT[why], { files: more > 0 ? t('agents.andMore', { name: paths.slice(0, FILES_NAMED).join(', '), count: more }) : named })}
      </Typography>
    );
  });
}

/** What is missing before a source can be checked here, and the one click that brings it. */
function SourceScannerSetup({ scanner, onAsk }: {
  scanner: Exclude<SourceScannerState, { state: 'ready' }>;
  onAsk: (method?: 'GET' | 'POST') => Promise<void>;
}) {
  const { t } = useI18n();
  const preparing = scanner.state === 'preparing';
  return (
    <Stack spacing={1} role="status" aria-live="polite">
      <Typography variant="body2">{t(SCANNER_TEXT[scanner.state])}</Typography>
      {preparing && <>
        <LinearProgress aria-label={t('mcp.securityReview.preparing')} />
        {scanner.steps > 0 && <Typography variant="caption">{t('mcp.securityReview.steps', { done: scanner.done, steps: scanner.steps })}</Typography>}
      </>}
      {scanner.state === 'not-prepared' && scanner.failure && (
        <Alert severity="warning">
          {t('mcp.securityReview.prepareFailed')}
          <Box component="details" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
            <summary>{t('mcp.securityReview.details')}</summary>
            {scanner.failure}
          </Box>
        </Alert>
      )}
      {!preparing && (
        <Button size="small" variant="outlined" sx={{ alignSelf: 'flex-start' }}
          onClick={() => void onAsk(scanner.state === 'not-prepared' ? 'POST' : 'GET')}>
          {t(scanner.state === 'not-prepared' ? 'mcp.securityReview.prepare' : 'mcp.securityReview.checkAgain')}
        </Button>
      )}
      <Typography variant="body2">{t('mcp.securityReview.withoutCheck')}</Typography>
    </Stack>
  );
}

const { useDraft: useSavedSecurityReview } = createDraftStore<McpSecurityReview>({ warn: false });

export function useHasSavedSecurityReview(repositoryUrl?: string): boolean {
  const target = repositoryUrl ? repositoryTarget(repositoryUrl) : null;
  const [saved] = useSavedSecurityReview(target ?? '');
  return Boolean(target && saved);
}

/** Assistive evidence only: no install, consent, model, or tool callbacks. */
export default function McpSecurityReviewPanel({ repositoryUrl, active = true }: { repositoryUrl: string; active?: boolean }) {
  const { t, formatNearTime, formatNumber } = useI18n();
  const headingId = useId();
  const target = repositoryTarget(repositoryUrl);
  const [savedReview, setSavedReview] = useSavedSecurityReview(target ?? '');
  const currentUrl = useLatest(repositoryUrl);
  const request = useRef<AbortController | null>(null);
  const activeRef = useLatest(active);
  const [state, setState] = useState<{
    url: string; workspace: string; pending?: boolean; review?: McpSecurityReview;
  } | null>(null);

  const [scanner, setScanner] = useState<SourceScannerState | null>(null);
  const askScanner = useCallback((method: 'GET' | 'POST' = 'GET') =>
    fetch('/api/mcp/security-review/scanner', { method, cache: 'no-store' })
      .then(async response => {
        if (response.ok) setScanner(await response.json() as SourceScannerState);
        else setScanner(previous => previous ?? { state: 'ready' });
      })
      .catch(() => setScanner(previous => previous ?? { state: 'ready' })), []);
  useEffect(() => { if (active && target) void askScanner(); }, [active, target, askScanner]);
  useInterval(() => void askScanner(), scanner?.state === 'preparing' ? 2000 : null);

  useResetOnChange(repositoryUrl, () => setState(null));
  useEffect(() => {
    const unsubscribe = onWorkspaceChanged(() => {
      request.current?.abort();
      request.current = null;
      setState(null);
    });
    return () => {
      unsubscribe();
      request.current?.abort();
      request.current = null;
    };
  }, [repositoryUrl]);

  // Hiding the panel stops its review and shows it as cancelled.
  useResetOnChange(active, (isActive) => {
    if (isActive) return;
    setState(previous => previous?.pending
      ? { ...previous, pending: false, review: { status: 'cancelled', message: '', limitations: [] } }
      : previous);
  });
  useEffect(() => {
    if (active) return;
    request.current?.abort();
    request.current = null;
  }, [active]);

  const visible = state?.url === repositoryUrl && state.workspace === getSelectedWorkspace() ? state : null;
  const pending = Boolean(visible?.pending);
  const review = visible ? visible.review : (target ? savedReview : undefined);

  async function startReview() {
    if (!activeRef.current || !target || scanner?.state !== 'ready' || request.current) return;
    const url = repositoryUrl;
    const workspace = getSelectedWorkspace();
    const controller = new AbortController();
    request.current = controller;
    setSavedReview(undefined);
    setState({ url, workspace, pending: true });
    const isCurrent = () => activeRef.current && request.current === controller && !controller.signal.aborted
      && currentUrl.current === url && getSelectedWorkspace() === workspace;
    try {
      const response = await fetch(withWorkspaceUrl('/api/mcp/security-review', workspace), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repositoryUrl: target }), signal: controller.signal,
      });
      const body: unknown = await response.json();
      const envelope = body as { success?: boolean; review?: unknown } | null;
      if (!response.ok || envelope?.success !== true || !isReview(envelope.review, target)) throw new Error('Review unavailable');
      if (isCurrent()) {
        if (envelope.review.status === 'reviewed' || envelope.review.status === 'partial') setSavedReview(envelope.review);
        setState({ url, workspace, review: envelope.review });
      }
    } catch {
      if (isCurrent()) setState({ url, workspace, review: { status: 'unavailable', message: '', limitations: [] } });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  function cancelReview() {
    request.current?.abort();
    request.current = null;
    setSavedReview(undefined);
    setState({ url: repositoryUrl, workspace: getSelectedWorkspace(), review: { status: 'cancelled', message: '', limitations: [] } });
  }

  const statusKeys = {
    reviewed: 'mcp.securityReview.reviewed', partial: 'mcp.securityReview.partial',
    unsupported: 'mcp.securityReview.unsupported', unavailable: 'mcp.securityReview.unavailable', cancelled: 'mcp.securityReview.cancelled',
  } as const;
  const severityLabel = (severity: string) => severity.toUpperCase() === 'SAFE' ? t('mcp.securityReview.lowestRisk') : severity;

  return (
    <Box hidden={!active} inert={!active} aria-busy={active && Boolean(target) && !scanner} component="section" aria-labelledby={headingId} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2, mb: 2 }}>
      <Stack spacing={1}>
        <Typography id={headingId} variant="subtitle2">{t('mcp.securityReview.title')}</Typography>
        <Typography variant="body2" color="text.secondary">{t('mcp.securityReview.description')}</Typography>
        {!target && <Typography variant="body2">{t('mcp.securityReview.unsupported')}</Typography>}
        {target && !scanner ? null : scanner && scanner.state !== 'ready' && SCANNER_TEXT[scanner.state] ? <SourceScannerSetup scanner={scanner} onAsk={askScanner} /> : (
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button size="small" variant="outlined" disabled={!active || !target || pending} onClick={startReview}>
              {t(pending ? 'mcp.securityReview.reviewing' : 'mcp.securityReview.button')}
            </Button>
            {pending && <Button size="small" onClick={cancelReview}>{t('mcp.securityReview.cancel')}</Button>}
          </Box>
        )}
        {pending && <Typography variant="body2" color="text.secondary">{t('mcp.securityReview.takesLonger')}</Typography>}
        <Box role="status" aria-live="polite" aria-busy={pending}>
          {review && <Alert severity={review.status === 'partial' || review.status === 'unavailable' ? 'warning' : 'info'}>
            {review.githubAgainAt
              ? t('mcp.securityReview.githubLimit', { time: formatNearTime(review.githubAgainAt) })
              : t(statusKeys[review.status])}
          </Alert>}
        </Box>
        {review?.source && <Box sx={{ overflowWrap: 'anywhere' }}>
          <Typography variant="body2">{t('mcp.securityReview.revision', { revision: review.source.revision })}</Typography>
          <Typography variant="body2">{t('mcp.securityReview.coverage', { files: formatNumber(review.source.fileCount), size: formatBytes(review.source.bytes) })}</Typography>
          <Typography variant="caption">{t('mcp.securityReview.digest', { digest: review.source.digest })}</Typography>
        </Box>}
        {review?.scanner && <Typography variant="body2">{t('mcp.securityReview.scanner', { version: review.scanner.version })}</Typography>}
        {review?.risk && <Typography variant="body2">{t('mcp.securityReview.risk', { severity: severityLabel(review.risk.severity), score: review.risk.score })}</Typography>}
        {review?.findings && <Box>
          <Typography variant="subtitle2">{t('mcp.securityReview.findings')}</Typography>
          {review.findings.length === 0 && <Typography variant="body2">{t('mcp.securityReview.noFindings')}</Typography>}
          <LongList items={review.findings.map((finding, place) => ({ ...finding, place }))} itemKey={({ place }) => String(place)} first={FINDINGS_AT_FIRST}>
            {finding => <Box sx={{ py: 1, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
              <Typography variant="body2">{severityLabel(finding.severity)} · {finding.category} · {finding.file}{finding.line === undefined ? '' : `:${finding.line}`}</Typography>
              <Typography variant="body2">{finding.message}</Typography>
            </Box>}
          </LongList>
        </Box>}
        {!!(review?.limitations.length || review?.leftOut?.length) && <Box>
          <Typography variant="subtitle2">{t('mcp.securityReview.limitations')}</Typography>
          {review.outOfTime !== undefined && <Typography variant="body2">{t('mcp.securityReview.outOfTime', { count: review.outOfTime })}</Typography>}
          <LeftOut files={review.leftOut ?? []} />
          {review.limitations.length > 0 && <Fold title={t('mcp.securityReview.details')}>
            <Box component="ul" sx={{ m: 0, pl: 2, overflowWrap: 'anywhere' }}>{review.limitations.map((limitation, index) => <Typography component="li" variant="body2" key={index}>{limitation}</Typography>)}</Box>
          </Fold>}
        </Box>}
        <Typography variant="caption" color="text.secondary">{t('mcp.securityReview.disclaimer')}</Typography>
      </Stack>
    </Box>
  );
}

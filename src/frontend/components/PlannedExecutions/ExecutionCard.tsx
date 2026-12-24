"use client";

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  alpha,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Link,
  Paper,
  Switch,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import DriveFileMoveOutlinedIcon from '@mui/icons-material/DriveFileMoveOutlined';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded';
import WebhookRoundedIcon from '@mui/icons-material/WebhookRounded';
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded';
import HubRoundedIcon from '@mui/icons-material/HubRounded';
import TravelExploreRoundedIcon from '@mui/icons-material/TravelExploreRounded';
import SyncAltRoundedIcon from '@mui/icons-material/SyncAltRounded';
import BoltRoundedIcon from '@mui/icons-material/BoltRounded';
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded';
import {
  normalizeStartRestrictions,
  PlannedExecution,
  RunRecord,
  RunRecordStatus,
} from '@/shared/types/plannedExecution';
import {
  plannedExecutionsService,
  PlannedExecutionListEntry,
} from '@/frontend/services/plannedExecutions';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import { useThemeUtils } from '@/frontend/utils/theme';
import { describeTrigger } from './triggerSummary';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

/** How many run records to show before the "Load more" button. */
const RUNS_PAGE_SIZE = 10;

/** Status → theme color, mirroring the chat sidebar's conversation dots. */
const statusColor = (status: RunRecordStatus) => {
  switch (status) {
    case 'completed': return 'success.main';
    case 'error': return 'error.main';
    case 'skipped': return 'warning.main';
    case 'capped': return 'info.main';
    default: return 'transparent';
  }
};

const formatDuration = (record: RunRecord, t: Translator, formatNumber: (value: number) => string) => {
  if (!record.finishedAt) return '';
  const ms = new Date(record.finishedAt).getTime() - new Date(record.firedAt).getTime();
  if (ms < 1000) return t('automations.card.lessThanSecond');
  const count = Math.round(ms < 60_000 ? ms / 1000 : ms / 60_000);
  return t(ms < 60_000 ? 'automations.card.seconds' : 'automations.card.minutes', {
    count: formatNumber(count),
  });
};

const runStatusLabel = (status: RunRecordStatus, t: Translator) => {
  switch (status) {
    case 'completed': return t('automations.card.status.completed');
    case 'error': return t('automations.card.status.error');
    case 'skipped': return t('automations.card.status.skipped');
    case 'capped': return t('automations.card.status.capped');
    default: return t('automations.card.status.running');
  }
};

/** Chips for what a run reported (#1701): how many problems, and whether it stalled. */
const RunReportChips = ({ record, t }: { record: RunRecord; t: Translator }) => {
  const problems = record.problemReports?.length ?? 0;
  if (problems === 0 && !record.stalled) return null;
  return (
    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mt: 0.5 }}>
      {problems > 0 && (
        <Chip size="small" color="warning" variant="outlined" label={t('automations.card.problemsReported', { count: problems })} />
      )}
      {record.stalled && <Chip size="small" color="warning" label={t('automations.card.stalled')} />}
    </Box>
  );
};

const problemDetailText = (report: NonNullable<RunRecord['problemReports']>[number], t: Translator) =>
  report.systemDetail?.kind === 'step_circle'
    ? t('automations.card.problem.stepCircle', { step: report.systemDetail.step })
    : report.detail;

/** The problems a run reported, one per line, with a link to their ticket on Home. */
const RunProblemList = ({ record, t, linksTicket }: { record: RunRecord; t: Translator; linksTicket: boolean }) => {
  if (!record.problemReports?.length) return null;
  return (
    <Box component="section" aria-label={t('automations.card.problemsTitle')} sx={{ mb: 1.5 }}>
      <Typography variant="subtitle2">{t('automations.card.problemsTitle')}</Typography>
      {record.problemReports.map((report) => (
        <Typography key={`${report.kind}:${report.detail}`} variant="body2" sx={{ whiteSpace: 'pre-wrap', mt: 0.5 }}>
          {[
            t(`automations.card.problem.kind.${report.kind}`),
            t(report.canContinue ? 'automations.card.problem.wentOn' : 'automations.card.problem.stopped'),
            ...(report.count > 1 ? [t('automations.card.problem.times', { count: report.count })] : []),
          ].join(' · ')}
          {`: ${problemDetailText(report, t)}`}
        </Typography>
      ))}
      {linksTicket && (
        <Link href="/?tickets=problem-report" variant="body2" sx={{ display: 'inline-block', mt: 0.5 }}>
          {t('automations.card.problem.ticketLink')}
        </Link>
      )}
    </Box>
  );
};

/** Why a capped run stopped, in words; nothing for any other run. */
const cappedReasonText = (record: RunRecord, t: Translator) => {
  if (record.status !== 'capped') return undefined;
  return record.cappedReason === 'runLimit'
    ? t('automations.card.capped.runLimit')
    : t('automations.card.capped.maxTurns');
};

/**
 * Truthful one-line status for the card (issue #118). Replaces the old bare
 * "Not armed", which read as "this trigger is broken" even when the only cause
 * was the global pause switch. Precedence:
 *  - a disabled execution shows nothing here (the "Off" chip already says so);
 *  - a scheduled trigger with a next fire time shows "Next run: …";
 *  - a globally-paused (but enabled) execution shows "Paused (global)";
 *  - an armed "waiting" trigger (file-watch/webhook/poll — no nextRun) shows a
 *    POSITIVE confirmation ("Watching…"/"Listening…") instead of a blank line;
 *  - anything else that is enabled but not armed falls back to "Not armed".
 */
const statusLine = (
  entry: PlannedExecutionListEntry,
  t: Translator,
  formatTime: (iso?: string) => string,
): string => {
  const { execution, status } = entry;
  if (!execution.enabled) return '';
  if (status.nextRun) return t('automations.card.nextRun', { time: formatTime(status.nextRun) });
  if (status.notArmedReason === 'paused') return t('automations.card.pausedGlobal');
  if (status.armed) {
    switch (execution.trigger.type) {
      case 'webhook':
        return t('automations.card.listeningWebhook');
      case 'file-watch':
        return t('automations.card.watchingPath', { path: execution.trigger.path });
      case 'mcp-event':
        return t('automations.card.listeningEvent');
      case 'mcp-poll':
      case 'url-watch':
        return t('automations.card.watchingChanges');
      case 'flow-event':
        return t('automations.card.waitingFlowEvent');
      default:
        return t('automations.card.armed');
    }
  }
  return t('automations.card.notArmed');
};

interface ExecutionCardProps {
  entry: PlannedExecutionListEntry;
  /** Global pause switch state — gates every trigger (issue #118). */
  paused: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onToggleEnabled: (execution: PlannedExecution, enabled: boolean) => void;
  /** Saves the automation unchanged, so it acts for the person who presses this from now on. */
  onTakeOver: (execution: PlannedExecution) => void;
  /** Existing folder names offered by the shared folder picker. */
  folders: string[];
  /** Assign or clear this execution's organizing folder. */
  onSetFolder: (execution: PlannedExecution, folder: string | undefined) => void;
  /** Called after a manual run finishes so the list can refresh lastRun. */
  onRanNow: () => void;
}

const ExecutionCard = ({
  entry,
  paused,
  folders,
  onEdit,
  onDelete,
  onToggleEnabled,
  onTakeOver,
  onSetFolder,
  onRanNow,
}: ExecutionCardProps) => {
  const { t, tp, formatDate, formatNumber } = useI18n();
  const muiTheme = useTheme();
  const { visualStyle } = useThemeUtils();
  const modern = visualStyle === 'modern';
  const { execution, status, lastRun } = entry;
  const restrictions = normalizeStartRestrictions(execution);
  const [expanded, setExpanded] = useState(false);
  const [runs, setRuns] = useState<RunRecord[] | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunRecord | null>(null);
  const [visibleCount, setVisibleCount] = useState(RUNS_PAGE_SIZE);
  const [olderRuns, setOlderRuns] = useState<number | null>(null);
  const [folderAnchorEl, setFolderAnchorEl] = useState<null | HTMLElement>(null);
  const formatTime = (iso?: string) => iso
    ? formatDate(iso, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  const fetchRuns = useCallback(() => plannedExecutionsService.loadRuns(execution.id).then((loaded) => {
    // Newest first for display.
    setRuns((shown) => loaded ? [...loaded.runs].reverse() : shown ?? []);
    if (loaded) setOlderRuns(loaded.older);
    // Start each (re)load at the first page; older runs are revealed on demand.
    setVisibleCount(RUNS_PAGE_SIZE);
    setLoadingRuns(false);
  }), [execution.id]);

  const showOlderRuns = async () => {
    if (runs && runs.length <= visibleCount && olderRuns !== null) {
      setLoadingRuns(true);
      const loaded = await plannedExecutionsService.loadRuns(execution.id, olderRuns);
      setLoadingRuns(false);
      if (!loaded) return;
      setRuns((shown) => [...(shown ?? []), ...[...loaded.runs].reverse()]);
      setOlderRuns(loaded.older);
    }
    setVisibleCount(c => c + RUNS_PAGE_SIZE);
  };

  const loadRuns = () => {
    setLoadingRuns(true);
    return fetchRuns();
  };

  // Reload on expand AND whenever the list poller reports a fresh last run,
  // so an expanded history keeps up with background fires (webhooks, schedules).
  const runsDeps = [expanded, execution.id, lastRun?.runId];
  const [runsLoadedFor, setRunsLoadedFor] = useState<readonly unknown[] | null>(null);
  if (!runsLoadedFor || runsDeps.some((dep, index) => dep !== runsLoadedFor[index])) {
    setRunsLoadedFor(runsDeps);
    if (expanded) setLoadingRuns(true);
  }
  useEffect(() => {
    if (expanded) {
      void fetchRuns();
    }
  }, [expanded, fetchRuns, lastRun?.runId]);

  const handleRunNow = async (interruptedRunId?: string) => {
    setRunningNow(true);
    setRunError(null);
    const result = await plannedExecutionsService.runNow(execution.id, interruptedRunId);
    setRunningNow(false);
    if (!result.success) {
      setRunError(result.lostContact
        ? t('automations.card.runNowLostContact')
        : t('automations.card.runNowFailed', { error: result.error ?? '' }));
    }
    if (expanded) {
      void loadRuns();
    }
    onRanNow();
  };

  const triggerIcon = () => {
    switch (execution.trigger.type) {
      case 'schedule':
        return <ScheduleRoundedIcon />;
      case 'webhook':
        return <WebhookRoundedIcon />;
      case 'file-watch':
        return <FolderOpenRoundedIcon />;
      case 'mcp-poll':
      case 'mcp-event':
        return <HubRoundedIcon />;
      case 'url-watch':
        return <TravelExploreRoundedIcon />;
      case 'flow-event':
        return <SyncAltRoundedIcon />;
    }
  };

  const baseStatusText = status.running
    ? (status.runningSince
        ? t('automations.card.runningSince', { time: formatTime(status.runningSince) })
        : t('automations.card.running'))
    : !execution.enabled
      ? t('automations.card.off')
      : status.blockedByExclusive
        ? `${t('automations.card.blockedExclusive')}${status.lastTriggerError
          ? ` — ${t('automations.card.triggerError', { error: status.lastTriggerError })}`
          : ''}`
        : `${statusLine(entry, t, formatTime)}${status.lastTriggerError
          ? ` — ${t('automations.card.triggerError', { error: status.lastTriggerError })}`
          : ''}`;
  const waitingStatusText = (status.waitingStarts ?? 0) > 0
    ? t('automations.card.waitingSince', {
        count: status.waitingStarts ?? 0,
        time: formatTime(status.oldestWaitingAt),
      })
    : '';
  const currentStatusText = waitingStatusText
    ? `${baseStatusText}. ${waitingStatusText}`
    : baseStatusText;

  const currentStatusColor = status.running
    ? muiTheme.palette.primary.main
    : !execution.enabled
      ? muiTheme.palette.text.disabled
      : status.lastTriggerError
        ? muiTheme.palette.error.main
        : status.blockedByExclusive || paused
          ? muiTheme.palette.warning.main
          : muiTheme.palette.success.main;

  const lastRunColor = lastRun?.status === 'completed'
    ? muiTheme.palette.success.main
    : lastRun?.status === 'error'
      ? muiTheme.palette.error.main
      : lastRun?.status === 'skipped'
        ? muiTheme.palette.warning.main
        : lastRun?.status === 'capped'
          ? muiTheme.palette.info.main
          : muiTheme.palette.primary.main;

  return (
    <Paper
      variant="outlined"
      sx={{
        p: modern ? 0 : 2,
        position: modern ? 'relative' : undefined,
        overflow: modern ? 'hidden' : undefined,
        borderRadius: modern ? '18px' : undefined,
        border: modern
          ? `1px solid ${alpha(
              muiTheme.palette.primary.main,
              muiTheme.palette.mode === 'dark' ? 0.2 : 0.14,
            )}`
          : undefined,
        background: modern
          ? `linear-gradient(145deg, ${alpha(
              muiTheme.palette.background.paper,
              muiTheme.palette.mode === 'dark' ? 0.78 : 0.82,
            )}, ${alpha(
              muiTheme.palette.background.paper,
              muiTheme.palette.mode === 'dark' ? 0.62 : 0.68,
            )} 62%, ${alpha(muiTheme.palette.primary.main, 0.055)})`
          : undefined,
        backdropFilter: modern ? 'blur(18px) saturate(135%)' : undefined,
        WebkitBackdropFilter: modern ? 'blur(18px) saturate(135%)' : undefined,
        boxShadow: modern
          ? `0 16px 45px ${alpha(
              muiTheme.palette.common.black,
              muiTheme.palette.mode === 'dark' ? 0.2 : 0.07,
            )}`
          : undefined,
        transition: modern
          ? 'transform 220ms cubic-bezier(0.2, 0.75, 0.2, 1), box-shadow 220ms ease, border-color 180ms ease'
          : undefined,
        '&::before': modern
          ? {
              content: '""',
              position: 'absolute',
              inset: '0 0 auto 0',
              height: 2,
              zIndex: 1,
              background: `linear-gradient(90deg, ${muiTheme.palette.primary.main}, ${muiTheme.palette.secondary.main}, transparent 82%)`,
              opacity: 0.68,
            }
          : undefined,
        '&:hover': modern
          ? {
              borderColor: alpha(muiTheme.palette.primary.main, 0.38),
              boxShadow: `0 24px 64px ${alpha(
                muiTheme.palette.primary.main,
                muiTheme.palette.mode === 'dark' ? 0.18 : 0.13,
              )}`,
              transform: 'translateY(-4px)',
            }
          : undefined,
      }}
    >
      {modern ? (
        <>
          <Box sx={{ p: 2, pb: 1.5 }}>
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.4, minWidth: 0 }}>
              <Box
                aria-hidden="true"
                sx={{
                  width: 50,
                  height: 50,
                  borderRadius: 3,
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0,
                  color: muiTheme.palette.primary.main,
                  border: `1px solid ${alpha(muiTheme.palette.primary.main, 0.18)}`,
                  background: `linear-gradient(145deg, ${alpha(
                    muiTheme.palette.primary.main,
                    0.16,
                  )}, ${alpha(muiTheme.palette.secondary.main, 0.09)})`,
                  boxShadow: `inset 0 1px 0 ${alpha(muiTheme.palette.common.white, 0.35)}`,
                  '& svg': { fontSize: 25 },
                }}
              >
                {triggerIcon()}
              </Box>

              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="h6" component="h3" noWrap title={execution.name}>
                  {execution.name}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  component="div"
                  noWrap
                  title={describeTrigger(execution.trigger, t)}
                  sx={{ mt: 0.15 }}
                >
                  {describeTrigger(execution.trigger, t)}
                </Typography>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.55,
                    mt: 0.65,
                    flexWrap: 'wrap',
                    '& .MuiChip-root': { height: 22, fontSize: '0.7rem' },
                  }}
                >
                  {restrictions.startRestriction !== 'unrestricted' && (
                    <Tooltip
                      title={t(`automations.modal.restriction.${restrictions.startRestriction}.description`)}
                    >
                      <Chip
                        size="small"
                        color="secondary"
                        variant="outlined"
                        label={t(`automations.modal.restriction.${restrictions.startRestriction}.title`)}
                      />
                    </Tooltip>
                  )}
                  {restrictions.superExclusive && (
                    <Chip
                      size="small"
                      color="secondary"
                      variant="outlined"
                      label={t('automations.modal.superExclusiveTitle')}
                    />
                  )}
                  {restrictions.emergency && (
                    <Chip
                      size="small"
                      color="error"
                      variant="outlined"
                      label={t('automations.modal.emergencyTitle')}
                    />
                  )}
                  {!execution.enabled && (
                    <Chip size="small" label={t('automations.card.off')} variant="outlined" />
                  )}
                  {execution.folder && (
                    <Chip
                      size="small"
                      variant="outlined"
                      icon={<FolderOutlinedIcon />}
                      label={execution.folder}
                      title={execution.folder}
                      sx={{
                        maxWidth: 180,
                        '& .MuiChip-label': {
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        },
                      }}
                    />
                  )}
                </Box>
              </Box>
            </Box>

            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: lastRun
                  ? { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }
                  : '1fr',
                overflow: 'hidden',
                mt: 1.5,
                borderRadius: 3,
                border: `1px solid ${alpha(muiTheme.palette.primary.main, 0.12)}`,
                bgcolor: alpha(
                  muiTheme.palette.background.default,
                  muiTheme.palette.mode === 'dark' ? 0.38 : 0.34,
                ),
              }}
            >
              <Box
                sx={{
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.85,
                  px: 1.15,
                  py: 0.9,
                  borderRight: lastRun
                    ? { sm: `1px solid ${alpha(muiTheme.palette.divider, 0.75)}` }
                    : undefined,
                }}
              >
                <Box
                  sx={{
                    width: 28,
                    height: 28,
                    borderRadius: 2,
                    display: 'grid',
                    placeItems: 'center',
                    flexShrink: 0,
                    color: currentStatusColor,
                    bgcolor: alpha(currentStatusColor, 0.1),
                  }}
                >
                  {status.running
                    ? <CircularProgress size={15} thickness={6} color="inherit" />
                    : <BoltRoundedIcon sx={{ fontSize: 17 }} />}
                </Box>
                <Typography
                  variant="caption"
                  title={currentStatusText}
                  sx={{ flex: 1, minWidth: 0, fontWeight: 650, color: 'text.secondary', overflowWrap: 'anywhere' }}
                >
                  {currentStatusText}
                </Typography>
              </Box>

              {lastRun && (
                <Box
                  sx={{
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.85,
                    px: 1.15,
                    py: 0.9,
                    borderTop: { xs: `1px solid ${alpha(muiTheme.palette.divider, 0.75)}`, sm: 0 },
                  }}
                >
                  <Tooltip title={runStatusLabel(lastRun.status, t)}>
                    <Box
                      sx={{
                        width: 28,
                        height: 28,
                        borderRadius: 2,
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                        color: lastRunColor,
                        bgcolor: alpha(lastRunColor, 0.1),
                      }}
                    >
                      <HistoryRoundedIcon sx={{ fontSize: 17 }} />
                    </Box>
                  </Tooltip>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    noWrap
                    title={`${t('automations.card.lastRun', { time: formatTime(lastRun.firedAt) })}${
                      lastRun.status === 'error' && lastRun.error ? ` — ${lastRun.error}` : ''
                    }`}
                    sx={{ flex: 1, minWidth: 0, fontWeight: 650 }}
                  >
                    {t('automations.card.lastRun', { time: formatTime(lastRun.firedAt) })}
                    {lastRun.status === 'error' && lastRun.error ? ` — ${lastRun.error}` : ''}
                  </Typography>
                </Box>
              )}
            </Box>
          </Box>

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              px: 1.25,
              py: 0.7,
              borderTop: `1px solid ${alpha(muiTheme.palette.divider, 0.72)}`,
              bgcolor: alpha(muiTheme.palette.background.paper, 0.28),
            }}
          >
            <Tooltip
              title={
                paused
                  ? t('automations.card.pausedHelp')
                  : execution.enabled
                    ? t('automations.card.turnOff')
                    : t('automations.card.turnOn')
              }
            >
              <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                <Switch
                  checked={execution.enabled}
                  onChange={(event) => onToggleEnabled(execution, event.target.checked)}
                  size="small"
                  slotProps={{ input: {
                    'aria-label': execution.enabled
                      ? t('automations.card.turnOff')
                      : t('automations.card.turnOn'),
                  } }}
                />
                <Typography
                  variant="caption"
                  noWrap
                  sx={{ fontWeight: 650, color: execution.enabled ? 'primary.main' : 'text.secondary' }}
                >
                  {execution.enabled ? t('automations.list.active') : t('automations.card.off')}
                </Typography>
              </Box>
            </Tooltip>

            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.15 }}>
              <Tooltip title={t('automations.card.runNow')}>
                <span>
                  <IconButton
                    size="small"
                    onClick={() => void handleRunNow()}
                    aria-label={t('automations.card.runNow')}
                    sx={{ color: 'primary.main' }}
                  >
                    {runningNow ? <CircularProgress size={18} /> : <ActionIcon.Run fontSize="small" />}
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title={t('automations.card.edit')}>
                <IconButton
                  size="small"
                  onClick={onEdit}
                  aria-label={t('automations.card.edit')}
                  sx={{ color: 'text.secondary' }}
                >
                  <ActionIcon.Edit fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title={execution.folder
                ? t('automations.card.folder', { folder: execution.folder })
                : t('automations.card.moveFolder')}>
                <IconButton
                  size="small"
                  onClick={(event) => setFolderAnchorEl(event.currentTarget)}
                  aria-label={t('automations.card.moveFolderAria')}
                  sx={{ color: execution.folder ? 'primary.main' : 'text.secondary' }}
                >
                  <DriveFileMoveOutlinedIcon fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title={t('automations.card.delete')}>
                <IconButton
                  size="small"
                  onClick={onDelete}
                  aria-label={t('automations.card.delete')}
                  sx={{
                    color: 'text.secondary',
                    '&:hover': {
                      color: 'error.main',
                      bgcolor: alpha(muiTheme.palette.error.main, 0.08),
                    },
                  }}
                >
                  <ActionIcon.Delete fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title={expanded
                ? t('automations.card.hideHistory')
                : t('automations.card.showHistory')}>
                <IconButton
                  size="small"
                  onClick={() => setExpanded(value => !value)}
                  aria-label={expanded
                    ? t('automations.card.hideHistory')
                    : t('automations.card.showHistory')}
                  sx={{ color: expanded ? 'primary.main' : 'text.secondary' }}
                >
                  {expanded
                    ? <ExpandLessIcon fontSize="small" />
                    : <ExpandMoreIcon fontSize="small" />}
                </IconButton>
              </Tooltip>
            </Box>
          </Box>
        </>
      ) : (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box sx={{ flexGrow: 1, minWidth: 220 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              {execution.name}
            </Typography>
            <Chip size="small" label={describeTrigger(execution.trigger, t)} />
            {restrictions.startRestriction !== 'unrestricted' && (
              <Tooltip
                title={t(`automations.modal.restriction.${restrictions.startRestriction}.description`)}
              >
                <Chip
                  size="small"
                  color="secondary"
                  label={t(`automations.modal.restriction.${restrictions.startRestriction}.title`)}
                />
              </Tooltip>
            )}
            {restrictions.superExclusive && (
              <Chip size="small" color="secondary" label={t('automations.modal.superExclusiveTitle')} />
            )}
            {restrictions.emergency && (
              <Chip size="small" color="error" label={t('automations.modal.emergencyTitle')} />
            )}
            {!execution.enabled && <Chip size="small" label={t('automations.card.off')} variant="outlined" />}
            {execution.folder && (
              <Chip
                size="small"
                variant="outlined"
                icon={<FolderOutlinedIcon />}
                label={execution.folder}
              />
            )}
          </Box>
          {status.running ? (
            // Live "in flight" state (issue #50): shown as soon as a run starts,
            // independent of saveConversations, and cleared within a poll of it
            // finishing. Takes precedence over the "Next run" line.
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.5 }}>
              <CircularProgress size={12} thickness={6} />
              <Typography variant="body2" color="text.secondary">
                {status.runningSince
                  ? t('automations.card.runningSince', { time: formatTime(status.runningSince) })
                  : t('automations.card.running')}
              </Typography>
            </Box>
          ) : status.blockedByExclusive ? (
            // A non-exclusive execution held off because an exclusive one holds
            // (or is waiting for) the scheduler-global lock (issue #171).
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {t('automations.card.blockedExclusive')}
              {status.lastTriggerError
                ? ` — ${t('automations.card.triggerError', { error: status.lastTriggerError })}`
                : ''}
            </Typography>
          ) : (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {statusLine(entry, t, formatTime)}
              {status.lastTriggerError
                ? ` — ${t('automations.card.triggerError', { error: status.lastTriggerError })}`
                : ''}
            </Typography>
          )}
          {waitingStatusText && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {waitingStatusText}
            </Typography>
          )}
          {lastRun && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.5 }}>
              <Tooltip title={runStatusLabel(lastRun.status, t)}>
                <Box
                  sx={{
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    bgcolor: statusColor(lastRun.status),
                    flexShrink: 0,
                  }}
                />
              </Tooltip>
              <Typography variant="body2" color="text.secondary">
                {t('automations.card.lastRun', { time: formatTime(lastRun.firedAt) })}
                {lastRun.status === 'error' && lastRun.error ? ` — ${lastRun.error}` : ''}
              </Typography>
            </Box>
          )}
        </Box>

        <Tooltip title={t('automations.card.runNow')}>
          <span>
            <IconButton onClick={() => void handleRunNow()} color="primary" aria-label={t('automations.card.runNow')}>
              {runningNow ? <CircularProgress size={20} /> : <ActionIcon.Run />}
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip
          title={
            paused
              ? t('automations.card.pausedHelp')
              : execution.enabled
                ? t('automations.card.turnOff')
                : t('automations.card.turnOn')
          }
        >
          <Switch
            checked={execution.enabled}
            onChange={(e) => onToggleEnabled(execution, e.target.checked)}
          />
        </Tooltip>
        <Tooltip title={t('automations.card.edit')}>
          <IconButton onClick={onEdit}>
            <ActionIcon.Edit />
          </IconButton>
        </Tooltip>
        <Tooltip title={execution.folder
          ? t('automations.card.folder', { folder: execution.folder })
          : t('automations.card.moveFolder')}>
          <IconButton
            onClick={(event) => setFolderAnchorEl(event.currentTarget)}
            color={execution.folder ? 'primary' : 'default'}
            aria-label={t('automations.card.moveFolderAria')}
          >
            <DriveFileMoveOutlinedIcon />
          </IconButton>
        </Tooltip>
        <Tooltip title={t('automations.card.delete')}>
          <IconButton onClick={onDelete}>
            <ActionIcon.Delete />
          </IconButton>
        </Tooltip>
        <Tooltip title={expanded
          ? t('automations.card.hideHistory')
          : t('automations.card.showHistory')}>
          <IconButton onClick={() => setExpanded(v => !v)}>
            {expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          </IconButton>
        </Tooltip>
      </Box>
      )}

      {entry.needsStarter && (
        <Alert
          severity="info"
          sx={{ mx: modern ? 2 : 0, mb: 1, mt: modern ? 0 : 1 }}
          action={(
            <Button color="inherit" size="small" sx={{ whiteSpace: 'nowrap' }} onClick={() => onTakeOver(execution)}>
              {t('automations.card.takeOver')}
            </Button>
          )}
        >
          {t('automations.card.needsStarter')}
        </Alert>
      )}

      {runError && (
        <Alert severity="error" onClose={() => setRunError(null)} sx={{ mx: modern ? 2 : 0, mb: 1 }}>
          {runError}
        </Alert>
      )}

      <Collapse in={expanded} timeout="auto" unmountOnExit>
        <Box
          sx={{
            mt: modern ? 0 : 2,
            borderTop: 1,
            borderColor: 'divider',
            pt: modern ? 1.25 : 1.5,
            px: modern ? 2 : 0,
            pb: modern ? 1.5 : 0,
            bgcolor: modern ? alpha(muiTheme.palette.background.default, 0.18) : undefined,
          }}
        >
          {loadingRuns && !runs && (
            <Typography variant="body2" color="text.secondary">{t('automations.card.loadingRuns')}</Typography>
          )}
          {runs && runs.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              {t('automations.card.noRuns')}
            </Typography>
          )}
          {runs?.slice(0, visibleCount).map(record => (
            <Box
              key={record.runId}
              sx={{
                display: 'flex',
                gap: 1,
                py: 0.75,
                alignItems: 'flex-start',
                '&:hover .run-detail-button': { opacity: 1 },
              }}
            >
              <Box
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  bgcolor: statusColor(record.status),
                  mt: '5px',
                  flexShrink: 0,
                }}
              />
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                <Typography variant="body2">
                  {formatTime(record.firedAt)}
                  {formatDuration(record, t, formatNumber) ? ` · ${formatDuration(record, t, formatNumber)}` : ''}
                  {' · '}{record.triggerSummary}
                  {record.usage?.totalTokens
                    ? ` · ${t('automations.card.tokens', { count: formatNumber(record.usage.totalTokens) })}`
                    : ''}
                </Typography>
                {record.error && (
                  <Typography variant="body2" color="error">
                    {record.interrupted ? t('automations.card.interrupted') : record.error}
                  </Typography>
                )}
                {record.interrupted && (
                  <Button size="small" startIcon={<ActionIcon.Run />} onClick={() => void handleRunNow(record.runId)}>
                    {t('automations.card.runAgain')}
                  </Button>
                )}
                {cappedReasonText(record, t) && (
                  <Typography variant="body2" color="info.main">
                    {cappedReasonText(record, t)}
                  </Typography>
                )}
                <RunReportChips record={record} t={t} />
                {record.outputText && (
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{
                      whiteSpace: 'pre-wrap',
                      display: '-webkit-box',
                      WebkitLineClamp: 3,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {record.outputText}
                  </Typography>
                )}
              </Box>
              <Tooltip title={t('automations.card.fullOutput')}>
                <IconButton
                  className="run-detail-button"
                  size="small"
                  onClick={() => setDetail(record)}
                  sx={{ opacity: { xs: 1, md: 0.35 }, transition: 'opacity 120ms', flexShrink: 0 }}
                >
                  <OpenInFullIcon fontSize="inherit" />
                </IconButton>
              </Tooltip>
            </Box>
          ))}
          {runs && (runs.length > visibleCount || olderRuns !== null) && (
            <Button
              size="small"
              onClick={() => void showOlderRuns()}
              disabled={loadingRuns}
              sx={{ mt: 1 }}
            >
              {olderRuns === null ? tp('automations.card.loadOlder', runs.length - visibleCount) : t('automations.card.showOlderRuns')}
            </Button>
          )}
        </Box>
      </Collapse>

      <FolderAssignMenu
        anchorEl={folderAnchorEl}
        open={Boolean(folderAnchorEl)}
        currentFolder={execution.folder}
        folders={folders}
        onClose={() => setFolderAnchorEl(null)}
        onAssign={(folder) => onSetFolder(execution, folder)}
      />

      <Dialog open={detail !== null} onClose={() => setDetail(null)} maxWidth="md" fullWidth>
        <DialogTitle component="div">
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box
              sx={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                bgcolor: detail ? statusColor(detail.status) : 'transparent',
                flexShrink: 0,
              }}
            />
            <Typography variant="h6">
              {execution.name} — {detail ? formatTime(detail.firedAt) : ''}
            </Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          {detail && (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                {runStatusLabel(detail.status, t)}
                {formatDuration(detail, t, formatNumber) ? ` · ${formatDuration(detail, t, formatNumber)}` : ''}
                {' · '}{detail.triggerSummary}
                {detail.usage?.totalTokens
                  ? ` · ${t('automations.card.tokenBreakdown', {
                      total: formatNumber(detail.usage.totalTokens),
                      input: formatNumber(detail.usage.promptTokens),
                      output: formatNumber(detail.usage.completionTokens),
                    })}`
                  : ''}
              </Typography>
              {detail.error && (
                <Typography variant="body2" color="error" sx={{ mb: 1.5, whiteSpace: 'pre-wrap' }}>
                  {detail.interrupted ? t('automations.card.interrupted') : detail.error}
                </Typography>
              )}
              {cappedReasonText(detail, t) && (
                <Typography variant="body2" color="info.main" sx={{ mb: 1.5 }}>
                  {cappedReasonText(detail, t)}
                </Typography>
              )}
              <RunProblemList record={detail} t={t} linksTicket={execution.saveConversations === true} />
              {detail.outputText ? (
                <Box
                  sx={{
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    bgcolor: 'action.hover',
                    borderRadius: 1,
                    p: 2,
                    fontSize: 14,
                    maxHeight: '55vh',
                    overflow: 'auto',
                  }}
                >
                  {detail.outputText}
                </Box>
              ) : (
                !detail.error && (
                  <Typography variant="body2" color="text.secondary">
                    {t('automations.card.noOutput')}
                  </Typography>
                )
              )}
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDetail(null)}>{t('automations.card.close')}</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
};

export default ExecutionCard;

'use client';

import { distinctModelNames } from '@/utils/shared/distinctNames';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  Link,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import CloudDoneRoundedIcon from '@mui/icons-material/CloudDoneRounded';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import GitHubIcon from '@mui/icons-material/GitHub';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import type { Model } from '@/shared/types/model';
import type { McpAssistantCandidate, McpAssistantResearchResult } from '@/shared/types/mcp/assistant';
import { isAutomaticMcpOAuth } from '@/shared/types/mcp/assistant';
import { modelService } from '@/frontend/services/model';
import { installMcpRecommendation, researchMcpConnection } from '@/frontend/services/mcp/assistant';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { supportsMcpModelRiskAssessment } from '@/shared/mcpModelRiskAssessment';

interface McpAiConnectionPanelProps {
  titleId?: string;
  onInstalled: (serverName: string) => void | Promise<void>;
  onAuthenticate: (serverName: string) => Promise<void>;
  onManual: () => void;
  onConfigureExisting?: (serverName: string) => void | Promise<void>;
  onInstallingChange?: (installing: boolean) => void;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat(undefined, { notation: value >= 10_000 ? 'compact' : 'standard' }).format(value);
}

function planText(candidate: McpAssistantCandidate): string {
  if (candidate.plan.transport === 'stdio') {
    return [candidate.plan.command, ...(candidate.plan.args ?? [])].filter(Boolean).join(' ');
  }
  return candidate.plan.serverUrl ?? '';
}

export default function McpAiConnectionPanel({
  titleId,
  onInstalled,
  onAuthenticate,
  onManual,
  onConfigureExisting,
  onInstallingChange,
}: McpAiConnectionPanelProps) {
  const theme = useTheme();
  const { t } = useI18n();
  const [models, setModels] = useState<Model[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [modelLoadAttempt, setModelLoadAttempt] = useState(0);
  const [modelId, setModelId] = useState('');
  const [query, setQuery] = useState('');
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);
  const [result, setResult] = useState<McpAssistantResearchResult | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [serverName, setServerName] = useState('');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [approved, setApproved] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [existingConflict, setExistingConflict] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const installingRef = useRef(false);
  const modelsLoadingRef = useRef(true);

  // Loading starts claimed (initial state, or the retry button), so a request
  // cannot be submitted against a missing model while this runs.
  useEffect(() => {
    let cancelled = false;
    modelService.tryLoadModels()
      .then((loaded) => {
        if (cancelled) return;
        if (loaded === null) {
          setModelsFailed(true);
          return;
        }
        const textModels = loaded.filter(supportsMcpModelRiskAssessment);
        setModels(textModels);
        setModelId((current) => textModels.some((model) => model.id === current) ? current : textModels[0]?.id ?? '');
      })
      .catch(() => {
        if (!cancelled) setModelsFailed(true);
      })
      .finally(() => {
        if (!cancelled) {
          modelsLoadingRef.current = false;
          setModelsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [modelLoadAttempt]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const selected = useMemo(
    () => result?.candidates.find((candidate) => candidate.id === selectedId) ?? null,
    [result, selectedId],
  );

  const startResearch = async () => {
    if (!query.trim() || modelsLoading || modelsLoadingRef.current || installingRef.current || abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    const ownsResearch = () => mountedRef.current && abortRef.current === controller && !controller.signal.aborted;
    setWorking(true);
    setError(null);
    setSuccess(null);
    setExistingConflict(null);
    setResult(null);
    setSelectedId('');
    setServerName('');
    setApproved(false);
    setInputs({});
    setProgress([]);
    try {
      const next = await researchMcpConnection(
        { query: query.trim(), modelId },
        (event) => {
          if (ownsResearch() && event.type === 'progress') {
            setProgress((current) => [...current.filter((message) => message !== event.message), event.message].slice(-5));
          }
        },
        controller.signal,
      );
      if (!ownsResearch()) return;
      setResult(next);
      const nextSelectedId = next.recommendedId ?? next.candidates[0]?.id ?? '';
      const nextSelected = next.candidates.find((candidate) => candidate.id === nextSelectedId);
      setSelectedId(nextSelectedId);
      setServerName(nextSelected?.plan.serverName ?? '');
    } catch (cause) {
      if (ownsResearch()) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (ownsResearch()) {
        abortRef.current = null;
        setWorking(false);
      }
    }
  };

  const selectCandidate = (candidate: McpAssistantCandidate) => {
    if (installingRef.current) return;
    setSelectedId(candidate.id);
    setServerName(candidate.plan.serverName);
    setApproved(false);
    setInputs({});
    setError(null);
    setExistingConflict(null);
  };

  const openManual = () => {
    if (!mountedRef.current || installingRef.current || abortRef.current) return;
    onManual();
  };

  const configureExisting = async (name: string) => {
    if (!mountedRef.current || !onConfigureExisting || installingRef.current || abortRef.current) return;
    installingRef.current = true;
    onInstallingChange?.(true);
    setInstalling(true);
    try { await onConfigureExisting(name); }
    catch { if (mountedRef.current) setError(t('mcp.ai.existingUnavailable')); }
    finally {
      installingRef.current = false;
      if (mountedRef.current) { onInstallingChange?.(false); setInstalling(false); }
    }
  };

  const install = async () => {
    if (!selected || selected.action === 'configure-existing' || !approved || installingRef.current || abortRef.current) return;
    installingRef.current = true;
    onInstallingChange?.(true);
    setInstalling(true);
    setError(null);
    setSuccess(null);
    try {
      const installResult = await installMcpRecommendation({
        registryName: selected.registryName,
        transport: selected.plan.transport,
        serverName,
        reviewedPlan: { ...selected.plan, serverName },
        approved: true,
        inputs,
        authMode: selected.authMode,
      });
      if (!mountedRef.current) return;
      if (installResult.needsConfiguration && installResult.existingServerName === serverName) {
        setExistingConflict(serverName);
        setApproved(false);
        setError(t('mcp.ai.existingHelp', { name: serverName }));
        return;
      }
      if (!installResult.installed || !installResult.serverName) {
        throw new Error(installResult.error || t('mcp.ai.installFailed'));
      }
      if (installResult.needsAuthentication) await onAuthenticate(installResult.serverName);
      if (!mountedRef.current) return;
      await onInstalled(installResult.serverName);
      if (!mountedRef.current) return;
      // Saving the connection alone does not complete sign-in or its handoff.
      setSuccess(installResult.alreadyExisted
        ? t('mcp.ai.alreadyConnected', { name: installResult.serverName })
        : t('mcp.ai.connected', { name: installResult.serverName }));
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      installingRef.current = false;
      if (mountedRef.current) {
        setInstalling(false);
        onInstallingChange?.(false);
      }
    }
  };

  return (
    <Stack spacing={2.2}>
      <Box>
        <Typography variant="overline" color="primary.main">{t('mcp.ai.eyebrow')}</Typography>
        <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('mcp.ai.title')}</Typography>
        <Typography color="text.secondary" sx={{ mt: 0.7, maxWidth: 760 }}>
          {t('mcp.ai.description')}
        </Typography>
      </Box>

      <Paper
        variant="outlined"
        sx={{
          p: { xs: 1.6, sm: 2 },
          borderRadius: 3,
          bgcolor: alpha(theme.palette.primary.main, 0.035),
        }}
      >
        <Stack spacing={1.5}>
          <TextField
            autoFocus
            multiline
            minRows={2}
            maxRows={5}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void startResearch();
              }
            }}
            placeholder={t('mcp.ai.placeholder')}
            label={t('mcp.ai.requestLabel')}
            disabled={working || installing}
            slotProps={{ htmlInput: { maxLength: 400 } }}
          />
          <Box sx={{ display: 'flex', gap: 1.2, alignItems: 'center', flexWrap: 'wrap' }}>
            <FormControl size="small" sx={{ minWidth: 230, flex: { xs: '1 1 100%', sm: '0 1 300px' } }}>
              <InputLabel id="mcp-ai-model-label">{t('mcp.ai.model')}</InputLabel>
              <Select
                labelId="mcp-ai-model-label"
                label={t('mcp.ai.model')}
                value={modelId}
                onChange={(event) => setModelId(event.target.value)}
                disabled={working || installing || modelsLoading || models.length === 0}
              >
                {[...distinctModelNames(models)].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
              </Select>
            </FormControl>
            <Button
              variant="contained"
              size="large"
              sx={{ minHeight: 48 }}
              startIcon={working ? <CircularProgress size={18} color="inherit" /> : <SearchRoundedIcon />}
              onClick={() => void startResearch()}
              disabled={working || installing || modelsLoading || !query.trim()}
            >
              {working ? t('mcp.ai.researching') : modelId ? t('mcp.ai.research') : t('mcp.ai.findBundled')}
            </Button>
          </Box>
        </Stack>
      </Paper>

      {!modelsLoading && (modelsFailed || models.length === 0) ? (
        <Alert severity={modelsFailed ? 'error' : 'info'}>
          {t(modelsFailed ? 'mcp.ai.modelsFailed' : 'mcp.ai.noTextModels')}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 1 }}>
            <Button variant="outlined" onClick={() => {
              if (modelsLoadingRef.current || installingRef.current || abortRef.current) return;
              // Claim loading before the effect so Enter in the same update
              // cannot submit a missing model while the retry is starting.
              modelsLoadingRef.current = true;
              setModelsLoading(true);
              setModelsFailed(false);
              setModelLoadAttempt((attempt) => attempt + 1);
            }} disabled={working || installing} sx={{ minHeight: 44 }}>
              {t('mcp.ai.retryModels')}
            </Button>
            <Button onClick={openManual} disabled={working || installing} sx={{ minHeight: 44 }}>{t('mcp.ai.openManual')}</Button>
          </Stack>
        </Alert>
      ) : null}

      {working ? (
        <Paper variant="outlined" sx={{ p: 2, borderRadius: 3 }} aria-live="polite">
          <Stack spacing={1.2}>
            {progress.length === 0 ? <Typography color="text.secondary">{t('mcp.ai.starting')}</Typography> : null}
            {progress.map((message, index) => (
              <Box key={message} sx={{ display: 'flex', alignItems: 'center', gap: 1.2, opacity: index === progress.length - 1 ? 1 : 0.6 }}>
                {index === progress.length - 1 ? <CircularProgress size={17} /> : <CheckCircleRoundedIcon color="success" fontSize="small" />}
                <Typography variant="body2">{message}</Typography>
              </Box>
            ))}
          </Stack>
        </Paper>
      ) : null}

      {error ? <Alert severity="error" onClose={() => setError(null)}>{error}</Alert> : null}
      {existingConflict ? <Button variant="outlined" disabled={!onConfigureExisting || installing} onClick={() => void configureExisting(existingConflict)}>{t('mcp.ai.configureExisting')}</Button> : null}
      {success ? <Alert severity="success" icon={<CloudDoneRoundedIcon />}>{success}</Alert> : null}

      {result ? (
        <Stack spacing={1.5}>
          <Alert severity={result.candidates.length ? 'info' : 'warning'}>{result.summary}</Alert>

          {result.candidates.length === 0 ? (
            <Button variant="outlined" onClick={openManual} disabled={working || installing}>{t('mcp.ai.openManual')}</Button>
          ) : (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, .9fr) minmax(0, 1.1fr)' }, gap: 1.5 }}>
              <Stack spacing={1}>
                {result.candidates.map((candidate) => {
                  const active = candidate.id === selectedId;
                  return (
                    <Paper
                      key={candidate.id}
                      component="button"
                      type="button"
                      variant="outlined"
                      onClick={() => selectCandidate(candidate)}
                      disabled={installing}
                      sx={{
                        p: 1.5,
                        borderRadius: 2.5,
                        textAlign: 'left',
                        font: 'inherit',
                        color: 'text.primary',
                        cursor: 'pointer',
                        bgcolor: active ? alpha(theme.palette.primary.main, 0.09) : 'background.paper',
                        borderColor: active ? 'primary.main' : 'divider',
                        transition: 'border-color 150ms ease, transform 150ms ease',
                        '&:hover': { borderColor: 'primary.main', transform: 'translateY(-1px)' },
                      }}
                    >
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="subtitle1" sx={{ fontWeight: 720 }}>{candidate.title}</Typography>
                          <Typography variant="caption" color="text.secondary">{candidate.registryName}</Typography>
                        </Box>
                        {candidate.recommended ? <Chip size="small" color="primary" label={t('mcp.ai.bestMatch')} /> : null}
                      </Box>
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.8, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                        {candidate.description}
                      </Typography>
                      <Box sx={{ display: 'flex', gap: 0.7, mt: 1.1, flexWrap: 'wrap' }}>
                        <Chip size="small" variant="outlined" label={candidate.plan.transport === 'stdio' ? t('mcp.ai.local') : t('mcp.ai.remote')} />
                        {candidate.recommendationTier ? <Chip size="small" variant="outlined" label={t(`mcp.ai.tier.${candidate.recommendationTier}`)} /> : null}
                        {candidate.cost ? <Chip size="small" variant="outlined" label={t(`mcp.ai.cost.${candidate.cost.kind}`)} /> : null}
                        {candidate.githubStars !== undefined ? <Chip size="small" icon={<GitHubIcon />} label={formatCount(candidate.githubStars)} /> : null}
                        {candidate.weeklyDownloads !== undefined ? <Chip size="small" icon={<DownloadRoundedIcon />} label={`${formatCount(candidate.weeklyDownloads)}/wk`} /> : null}
                        {isAutomaticMcpOAuth(candidate.authMode) ? <Chip size="small" color="success" label={t('mcp.ai.signIn')} /> : null}
                        {candidate.authMode === 'none' && candidate.plan.transport !== 'stdio' ? <Chip size="small" color="success" label={t('mcp.ai.noOAuth')} /> : null}
                      </Box>
                    </Paper>
                  );
                })}
              </Stack>

              {selected ? (
                <Paper variant="outlined" sx={{ p: { xs: 1.6, sm: 2 }, borderRadius: 3 }}>
                  <Stack spacing={1.4}>
                    <Box>
                      <Typography variant="h6">{t('mcp.ai.reviewTitle')}</Typography>
                      <Typography variant="body2" color="text.secondary">{selected.freeNote}</Typography>
                      {selected.cost?.evidence && selected.cost.evidence !== selected.freeNote ? <Typography variant="body2" color="text.secondary">{selected.cost.evidence}</Typography> : null}
                    </Box>
                    <Box component="ul" sx={{ pl: 2.4, my: 0 }}>
                      {selected.reasons.map((reason) => <Typography component="li" variant="body2" key={reason}>{reason}</Typography>)}
                    </Box>
                    {selected.warnings.length ? <Alert severity="warning">{selected.warnings.join(' ')}</Alert> : null}
                    {selected.authHelp ? <Alert severity="info">{selected.authHelp}</Alert> : null}
                    <Divider />
                    {selected.action === 'configure-existing' && selected.existingServerName ? (
                      <>
                        <Typography variant="body2">{t('mcp.ai.existingHelp', { name: selected.existingServerName })}</Typography>
                        <Button variant="contained" disabled={!onConfigureExisting || installing} onClick={() => {
                          if (selected.existingServerName) void configureExisting(selected.existingServerName);
                        }}>{t('mcp.ai.configureExisting')}</Button>
                      </>
                    ) : <>
                    <TextField
                      size="small"
                      label={t('mcp.ai.connectionName')}
                      disabled={installing}
                      value={serverName}
                      onChange={(event) => {
                        setServerName(event.target.value);
                        setApproved(false);
                        if (existingConflict) setError(null);
                        setExistingConflict(null);
                      }}
                      error={!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(serverName)}
                      helperText={t('mcp.ai.connectionNameHelper')}
                      slotProps={{ htmlInput: { maxLength: 64 } }}
                    />
                    <Box>
                      <Typography variant="caption" color="text.secondary">
                        {selected.plan.transport === 'stdio' ? t('mcp.ai.commandToRun') : t('mcp.ai.endpointToConnect')}
                      </Typography>
                      <Box component="pre" sx={{ m: 0, mt: 0.5, p: 1.2, borderRadius: 1.5, bgcolor: 'action.hover', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 }}>
                        {planText(selected)}
                      </Box>
                    </Box>
                    {selected.requiredInputs.map((name) => (
                      <TextField
                        key={name}
                        type="password"
                        disabled={installing}
                        size="small"
                        label={name}
                        value={inputs[name] ?? ''}
                        onChange={(event) => setInputs((current) => ({ ...current, [name]: event.target.value }))}
                        helperText={t('mcp.ai.secretHelper')}
                        autoComplete="off"
                      />
                    ))}
                    <FormControlLabel
                      control={<Checkbox disabled={installing} checked={approved} onChange={(event) => setApproved(event.target.checked)} />}
                      label={selected.plan.transport === 'stdio'
                        ? t('mcp.ai.approveLocal')
                        : t('mcp.ai.approveRemote')}
                    />
                    <Button
                      variant="contained"
                      size="large"
                      startIcon={installing ? <CircularProgress size={18} color="inherit" /> : <AutoAwesomeRoundedIcon />}
                      disabled={
                        installing
                        || !approved
                        || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(serverName)
                        || selected.requiredInputs.some((name) => !inputs[name]?.trim())
                      }
                      onClick={() => void install()}
                    >
                      {installing ? t('mcp.ai.installing') : t('mcp.ai.connectBest')}
                    </Button>
                    </>}
                    {selected.repositoryUrl ? (
                      <Link href={selected.repositoryUrl} target="_blank" rel="noreferrer" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 13 }}>
                        {t('mcp.ai.inspectSource')} <OpenInNewRoundedIcon fontSize="inherit" />
                      </Link>
                    ) : null}
                  </Stack>
                </Paper>
              ) : null}
            </Box>
          )}

          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {result.sources.map((source) => (
              <Chip
                key={source.id}
                component="a"
                clickable
                href={source.url}
                target="_blank"
                rel="noreferrer"
                size="small"
                color={source.status === 'searched' ? 'default' : 'warning'}
                label={`${source.label}: ${source.detail ?? source.status}`}
              />
            ))}
          </Box>
        </Stack>
      ) : null}
    </Stack>
  );
}

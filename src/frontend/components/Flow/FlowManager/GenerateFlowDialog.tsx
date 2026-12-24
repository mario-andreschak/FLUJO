"use client";

/**
 * Chat-shaped Flow Generator.
 *
 * A UI layer over the proven deterministic generate and improve endpoints.
 */
import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
} from '@mui/material';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import BugReportButton from '@/frontend/components/BugReport/BugReportButton';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Model } from '@/shared/types/model';
import { MainButton } from '@/frontend/components/ui';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { startVisualGeneration } from '@/frontend/services/flow/visualGeneration';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { DEFAULT_VISUAL_GENERATION_DEPTH } from '@/shared/types/flow/visualGeneration';
import VisualGenerationCanvas, {
  initialVisualGenerationState,
  visualGenerationReducer,
} from './VisualGenerationCanvas';

const log = createLogger('frontend/components/Flow/FlowManager/GenerateFlowDialog');

interface InstalledServerInfo {
  name: string;
  tools: string[];
  alreadyExisted?: boolean;
  command?: string;
  args?: string[];
  verificationStatus?: string;
}

export interface GeneratedFlowInfo {
  flow: Flow;
  flows: Flow[];
  rootFlowId: string;
  errorCount: number;
  warningCount: number;
  attempts: number;
  installedServers: InstalledServerInfo[];
}

interface GenerateFlowDialogProps {
  open: boolean;
  onClose: () => void;
  onGenerated: (result: GeneratedFlowInfo) => void;
}

type DraftPayload = GeneratedFlowInfo;

const GenerateFlowDialog = ({ open, onClose, onGenerated }: GenerateFlowDialogProps) => {
  const { t, tp } = useI18n();
  const [models, setModels] = useState<Model[]>([]);
  const [modelId, setModelId] = useState('');
  const [wish, setWish] = useState('');
  const [draft, setDraft] = useState<DraftPayload | null>(null);
  const [allowInstall, setAllowInstall] = useState(false);
  const [maxDepth, setMaxDepth] = useState(DEFAULT_VISUAL_GENERATION_DEPTH);
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visualState, dispatchVisual] = useReducer(
    visualGenerationReducer,
    initialVisualGenerationState,
  );
  const generationAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    modelService.loadModels()
      .then((loaded) => {
        if (cancelled) return;
        setModels(loaded);
        setModelId((current) => loaded.some((model) => model.id === current)
          ? current
          : loaded[0]?.id ?? '');
      })
      .catch((cause) => {
        log.warn('Failed to load generator models', cause);
        if (!cancelled) setError(t('flows.generator.modelsFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [open, t]);

  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setWish('');
      setDraft(null);
      setAllowInstall(false);
      setMaxDepth(DEFAULT_VISUAL_GENERATION_DEPTH);
      dispatchVisual({ type: 'reset' });
      setError(null);
    }
  }

  const handleSend = useCallback(async () => {
    const trimmed = wish.trim();
    if (!trimmed || isWorking || !modelId) return;

    setWish('');
    setError(null);
    setIsWorking(true);

    try {
      if (!draft) {
        const controller = new AbortController();
        generationAbortRef.current = controller;
        dispatchVisual({
          type: 'session-started',
          sessionId: 'starting',
          maxDepth,
          message: t('flows.generator.visualStarting'),
        });
        const result = await startVisualGeneration({
          description: trimmed,
          modelId,
          maxDepth,
          allowInstall,
        }, async (event) => {
          dispatchVisual(event);
          const animate = event.type === 'agent-created'
            || event.type === 'step-added'
            || event.type === 'suggestion-decision';
          if (animate && process.env.NODE_ENV !== 'test') {
            // eslint-disable-next-line flujo/no-raw-timers -- paces the live build animation: the stream reader waits for each step to show, and a hook cannot be awaited
            await new Promise((resolve) => window.setTimeout(resolve, 140));
          }
        }, controller.signal);
        const generated: DraftPayload = {
          flow: result.flow,
          flows: result.flows,
          rootFlowId: result.rootFlowId,
          errorCount: result.validation.errorCount,
          warningCount: result.validation.warningCount,
          attempts: result.attempts,
          installedServers: result.installedServers,
        };
        log.info('Draft flow generated', {
          flowId: generated.rootFlowId,
          flowCount: generated.flows.length,
          attempts: generated.attempts,
          errors: generated.errorCount,
          warnings: generated.warningCount,
          installedServers: generated.installedServers.length,
        });
        setDraft(generated);
        return;
      }

      // Chat follow-ups use the existing AI-improve implementation. Unsaved
      // descendants are supplied as compile-time references and remain in the bundle.
      const relatedFlows = draft.flows.filter((flow) => flow.id !== draft.rootFlowId);
      const result = await flowService.improveFlow(draft.flow, trimmed, modelId, {
        allowInstall,
        relatedFlows,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      const revised: DraftPayload = {
        flow: result.flow,
        flows: result.flows.map((entry) => entry.flow),
        rootFlowId: result.rootFlowId,
        errorCount: result.validation.errorCount,
        warningCount: result.validation.warningCount,
        attempts: draft.attempts + result.attempts,
        installedServers: [...draft.installedServers, ...result.installedServers],
      };
      log.info('Draft flow improved', {
        flowId: revised.rootFlowId,
        flowCount: revised.flows.length,
        attempts: revised.attempts,
        errors: revised.errorCount,
        warnings: revised.warningCount,
        installedServers: revised.installedServers.length,
      });
      setDraft(revised);
    } catch (cause) {
      if ((cause as { name?: string } | null)?.name === 'AbortError') {
        setError(t('flows.generator.cancelled'));
      } else {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      generationAbortRef.current = null;
      setIsWorking(false);
    }
  }, [
    allowInstall,
    draft,
    isWorking,
    maxDepth,
    modelId,
    t,
    wish,
  ]);

  const handleOpenDraft = useCallback(() => {
    if (draft) onGenerated(draft);
  }, [draft, onGenerated]);

  const handleClose = useCallback(() => {
    if (isWorking) return;
    setWish('');
    setDraft(null);
    setAllowInstall(false);
    setMaxDepth(DEFAULT_VISUAL_GENERATION_DEPTH);
    dispatchVisual({ type: 'reset' });
    setError(null);
    onClose();
  }, [isWorking, onClose]);

  const handleCancelGeneration = useCallback(() => {
    generationAbortRef.current?.abort();
  }, []);

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth={visualState.started ? 'xl' : 'md'}
      fullWidth
      slotProps={{ paper: { sx: { overflow: 'hidden', transition: 'max-width 240ms ease, width 240ms ease' } } }}
    >
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <AutoAwesomeIcon color="primary" />
        <Box sx={{ flex: 1 }}>
          {t('flows.generator.title')}
          <Typography variant="body2" color="text.secondary">
            {t('flows.generator.description')}
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
          <BugReportButton variant="icon" />
        </Box>
      </DialogTitle>
      <DialogContent dividers sx={{ p: 0, overflowX: 'hidden' }}>
        <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>
          {error && (
            <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setError(null)}>
              {error}
            </Alert>
          )}
          <Box
            component="details"
            sx={{
              mt: error ? 1.5 : 0,
              border: 1,
              borderColor: 'divider',
              borderRadius: 2.5,
              '&[open]': { p: 1.5 },
              '&[open] > summary': { mb: 1.5 },
            }}
          >
            <Box
              component="summary"
              sx={{
                px: 1.5,
                py: 1.1,
                cursor: 'pointer',
                color: 'text.secondary',
                fontSize: '0.86rem',
                fontWeight: 700,
              }}
            >
              {t('flows.generator.advanced')}
            </Box>
            <FormControl
              size="small"
              fullWidth
              disabled={isWorking}
            >
              <InputLabel id="flow-generator-model-label">{t('flows.generator.model')}</InputLabel>
              <Select
                labelId="flow-generator-model-label"
                label={t('flows.generator.model')}
                value={modelId}
                onChange={(event) => setModelId(event.target.value)}
              >
                {[...distinctModelNames(models)].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControlLabel
              sx={{ mt: 1 }}
              control={
                <Checkbox
                  checked={allowInstall}
                  onChange={(event) => setAllowInstall(event.target.checked)}
                  disabled={isWorking}
                />
              }
              label={t('flows.generator.allowTools')}
            />
            <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
              {t('flows.generator.allowToolsHelp')}
            </Typography>
            <TextField
              type="number"
              label={t('flows.generator.maxDepth')}
              helperText={t('flows.generator.maxDepthHelp')}
              value={maxDepth || ''}
              onChange={(event) => setMaxDepth(Math.floor(Number(event.target.value)))}
              onBlur={() => setMaxDepth((depth) => depth >= 1 ? depth : DEFAULT_VISUAL_GENERATION_DEPTH)}
              disabled={isWorking}
              slotProps={{ htmlInput: { min: 1, step: 1 } }}
              sx={{ mt: 2 }}
            />
            {allowInstall && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                {t('flows.generator.installWarning')}
              </Alert>
            )}
          </Box>
        </Box>

        {visualState.started ? (
          <VisualGenerationCanvas
            state={visualState}
            working={isWorking}
            onSelectAgent={(agentId) => dispatchVisual({ type: 'focus', agentId })}
          />
        ) : (
          <Box sx={{ py: 10, px: 2, textAlign: 'center', color: 'text.secondary' }}>
            <Typography variant="h6">{t('flows.generator.question')}</Typography>
            <Typography variant="body2">
              {t('flows.generator.example')}
            </Typography>
          </Box>
        )}

        {draft && (
          <Alert severity={draft.errorCount ? 'warning' : 'success'} sx={{ mx: 2, mb: 1 }}>
            {draft.errorCount
              ? tp('flows.generator.draftAttention', draft.errorCount)
              : t('flows.generator.draftReady')}
          </Alert>
        )}

        <Box
          component="form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSend();
          }}
          sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 1, p: 1.5, borderTop: 1, borderColor: 'divider' }}
        >
          <TextField
            multiline
            autoFocus
            maxRows={8}
            value={wish}
            onChange={(event) => setWish(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void handleSend();
            }}
            placeholder={t('flows.generator.placeholder')}
            slotProps={{ htmlInput: { 'aria-label': t('flows.generator.question') } }}
            sx={{ flex: '1 1 260px', minWidth: 0 }}
          />
          <MainButton type="submit" disabled={!wish.trim() || isWorking || !modelId}>{t('chat.box.send')}</MainButton>
          {isWorking && (
            <Typography variant="caption" color="text.secondary" sx={{ flexBasis: '100%' }}>
              {draft
                ? t('flows.generator.applying')
                : t('flows.generator.building')}
            </Typography>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        {isWorking && (
          <Button color="warning" onClick={handleCancelGeneration}>
            {t('flows.generator.cancel')}
          </Button>
        )}
        <Button onClick={handleClose} disabled={isWorking}>{t('flows.generator.close')}</Button>
        <Button
          variant="contained"
          onClick={handleOpenDraft}
          disabled={!draft || isWorking}
          startIcon={<AutoAwesomeIcon />}
        >
          {t('flows.generator.continue')}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default GenerateFlowDialog;

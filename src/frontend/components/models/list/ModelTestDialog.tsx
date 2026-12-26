"use client";

import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  Alert,
  AlertTitle,
  Chip,
  CircularProgress,
  Collapse,
  Divider,
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { ModelTestAttempt, ModelTestResult } from '@/shared/types/model/response';
import { fleetErrorWords } from '@/frontend/components/Chat/fleetTexts';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';

export interface ModelTestDialogProps {
  open: boolean;
  modelLabel: string;
  loading: boolean;
  result: ModelTestResult | null;
  error: string | null;
  onClose: () => void;
  onRetry: () => void;
}

/** Why the first check that got no answer failed; `own` when FLUJO says it in the person's language. */
function firstFailure(
  attempts: Array<ModelTestAttempt | undefined>, t: Translator, locale: SupportedLocale,
): { reason: string; own?: true } | undefined {
  const error = attempts.find(attempt => attempt && !attempt.ok && !attempt.skipped)?.error;
  const words = fleetErrorWords(error?.fleet, t, locale);
  if (words) return { reason: [words.message, words.said].filter(Boolean).join(' '), own: true };
  const reason = error?.message?.trim();
  return reason ? { reason } : undefined;
}

const AttemptBlock = ({ title, attempt }: { title: string; attempt: ModelTestAttempt }) => {
  const { t, formatNumber } = useI18n();
  return <Box sx={{ mb: 2 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
      {attempt.skipped ? (
        <Chip size="small" label={t('models.test.skipped')} />
      ) : attempt.ok ? (
        <CheckCircleIcon color="success" fontSize="small" />
      ) : (
        <ErrorIcon color="error" fontSize="small" />
      )}
      <Typography variant="subtitle2">{title}</Typography>
      {typeof attempt.status === 'number' && (
        <Chip size="small" label={`HTTP ${attempt.status}`} />
      )}
      <Chip size="small" variant="outlined" label={`${formatNumber(attempt.durationMs)} ms`} />
    </Box>

    {attempt.skipped ? (
      <Typography variant="body2" color="text.secondary" sx={{ pl: 3 }}>{attempt.content}</Typography>
    ) : attempt.ok ? (
      <Typography variant="body2" color="text.secondary" sx={{ pl: 3 }}>
        {t('models.test.response', { response: attempt.content ? `"${attempt.content}"` : t('models.test.empty') })}
      </Typography>
    ) : (
      <Box sx={{ pl: 3 }}>
        <Typography variant="body2" color="error.main">
          {attempt.error?.message}
        </Typography>
        {(attempt.error?.code || attempt.error?.type) && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            {attempt.error?.type ? `type: ${attempt.error.type}` : ''}
            {attempt.error?.type && attempt.error?.code ? ' · ' : ''}
            {attempt.error?.code ? `code: ${attempt.error.code}` : ''}
          </Typography>
        )}
        {attempt.error?.retryAfter && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            retry-after: {attempt.error.retryAfter}s
          </Typography>
        )}
        {attempt.error?.body !== undefined && (
          <Box
            component="pre"
            sx={{
              mt: 0.5,
              p: 1,
              bgcolor: 'action.hover',
              borderRadius: 1,
              fontSize: '0.7rem',
              overflowX: 'auto',
              maxHeight: 160,
            }}
          >
            {JSON.stringify(attempt.error.body, null, 2)}
          </Box>
        )}
      </Box>
    )}
  </Box>;
};

const Outcome = ({ result }: { result: ModelTestResult }) => {
  const { t, locale } = useI18n();
  // The adapter round-trip is the path agents take; older results only have the SDK check.
  const main = result.adapter ?? result.sdk;
  if (!main.ok) {
    const failure = firstFailure([result.adapter, result.sdk, result.axios], t, locale);
    return (
      <Alert severity="error" sx={{ mb: 2 }}>
        <AlertTitle>{t('models.test.notAnswered')}</AlertTitle>
        {failure?.own ? failure.reason : failure ? t('models.test.providerReason', { reason: failure.reason }) : t('models.test.noReason')}
      </Alert>
    );
  }
  const answer = main.content?.trim();
  const toolProblem = result.tool && !result.tool.ok && !result.tool.skipped
    ? firstFailure([result.tool], t, locale)?.reason ?? t('models.test.noReason')
    : undefined;
  return (
    <Alert severity={toolProblem || !result.ok ? 'warning' : 'success'} sx={{ mb: 2 }}>
      <AlertTitle>{t('models.test.answered')}</AlertTitle>
      {answer && <Box>{t('models.test.answer', { answer })}</Box>}
      {toolProblem
        ? <Box sx={{ mt: 0.5 }}>{t('models.test.toolsFailed', { reason: toolProblem })}</Box>
        : !result.ok && <Box sx={{ mt: 0.5 }}>{result.diagnosis}</Box>}
    </Alert>
  );
};

const ModelTestDialog = ({
  open,
  modelLabel,
  loading,
  result,
  error,
  onClose,
  onRetry,
}: ModelTestDialogProps) => {
  const { t } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  // The resolved route owns transport selection; a gateway's provider label
  // does not establish that this check used the OpenAI SDK.
  const adapterId = result?.adapterRoute?.adapterId;
  const sdkTitle = adapterId === 'codex-cli'
    ? t('models.test.codexSdk')
    : adapterId === 'antigravity-cli'
      ? t('models.test.antigravityCli')
      : adapterId === 'openai' || adapterId === 'openai-responses'
        ? t('models.test.openaiSdk')
        : adapterId
          ? t('models.test.resolvedTransport', { adapter: adapterId })
          : t('models.test.connectionAttempt');

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogHeaderActions title={t('models.test.title', { model: modelLabel })} onClose={onClose} />
      <DialogContent dividers>
        {loading ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 3 }}>
            <CircularProgress size={24} />
            <Typography variant="body2">
              {t('models.test.sending')}
            </Typography>
          </Box>
        ) : error ? (
          <Alert severity="error">{error}</Alert>
        ) : result ? (
          <>
            <Outcome result={result} />
            <Button
              size="small"
              onClick={() => setDetailsOpen(value => !value)}
              aria-expanded={detailsOpen}
              endIcon={<ExpandMoreRoundedIcon sx={{ transform: detailsOpen ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />}
            >
              {detailsOpen ? t('models.test.hideDetails') : t('models.test.showDetails')}
            </Button>
            <Collapse in={detailsOpen} unmountOnExit>
              <Box sx={{ pt: 2 }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  {result.diagnosis}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 2 }}>
                  {t('models.test.modelLabel', { model: result.model })}
                  {result.baseUrl ? ` · ${result.baseUrl}` : ''}
                  {result.provider ? ` · ${result.provider}` : ''}
                </Typography>
                {result.adapterRoute && (
                  <Box sx={{ mb: 2 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                      <Typography variant="caption" color="text.secondary">
                        {t('models.test.adapterRoute')}:
                      </Typography>
                      <Chip size="small" label={result.adapterRoute.adapterId} />
                      <Chip
                        size="small"
                        variant="outlined"
                        label={t('models.test.adapterEndpoint', { endpoint: result.adapterRoute.endpoint })}
                      />
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                      {t('models.test.adapterReason', { reason: result.adapterRoute.reason })}
                    </Typography>
                  </Box>
                )}
                <Divider sx={{ mb: 2 }} />
                <AttemptBlock title={sdkTitle} attempt={result.sdk} />
                <AttemptBlock title={t('models.test.axios')} attempt={result.axios} />
                {result.adapter && (
                  <AttemptBlock title={t('models.test.adapterAttempt')} attempt={result.adapter} />
                )}
                {result.tool && (
                  <AttemptBlock title={t('models.test.toolAttempt')} attempt={result.tool} />
                )}
              </Box>
            </Collapse>
          </>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onRetry} disabled={loading}>
          {t('models.test.runAgain')}
        </Button>
        <Button onClick={onClose} variant="contained">
          {t('common.close')}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ModelTestDialog;

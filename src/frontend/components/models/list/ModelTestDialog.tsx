"use client";

import React, { useState } from 'react';
import {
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
import { antigravityRunSays } from '../antigravityProblemText';
import { ButtonRow, MainButton, QuietButton, Raw, Reason, Sheet } from '@/frontend/components/ui';
import { toldReason } from '@/frontend/utils/request';
import type { TestOutcome } from '../page/modelState';

export interface ModelTestDialogProps {
  open: boolean;
  modelLabel: string;
  /** Something was typed that is not part of what is tested. */
  isUnsaved?: boolean;
  loading: boolean;
  result: ModelTestResult | null;
  error: string | null;
  onClose: () => void;
  onRetry: () => void;
}

const saysWhy = (error: NonNullable<ModelTestAttempt['error']>, t: Translator) => toldReason(error) ?? antigravityRunSays(error, t);

/** Why the first check that got no answer failed; `own` when FLUJO says it in the person's language. */
function firstFailure(
  attempts: Array<ModelTestAttempt | undefined>, t: Translator, locale: SupportedLocale,
): { reason: string; own?: true } | undefined {
  const error = attempts.find(attempt => attempt && !attempt.ok && !attempt.skipped)?.error;
  const words = fleetErrorWords(error?.fleet, t, locale);
  if (words) return { reason: [words.message, words.said].filter(Boolean).join(' '), own: true };
  const told = error && saysWhy(error, t);
  if (told) return { reason: told, own: true };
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
      <Chip size="small" variant="outlined" label={formatNumber(attempt.durationMs, { style: 'unit', unit: 'millisecond' })} />
    </Box>

    {attempt.skipped ? (
      <Typography variant="body2" color="text.secondary" sx={{ pl: 3 }}>{(attempt.error && saysWhy(attempt.error, t)) ?? attempt.content}</Typography>
    ) : attempt.ok ? (
      <Typography variant="body2" color="text.secondary" sx={{ pl: 3 }}>
        {t('models.test.response', { response: attempt.content ? `"${attempt.content}"` : t('models.test.empty') })}
      </Typography>
    ) : (
      <Box sx={{ pl: 3 }}>
        <Typography component="div" variant="body2" color="error.main">
          <Raw text={attempt.error?.message ?? ''} />
        </Typography>
        {(attempt.error?.code || attempt.error?.type) && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            {[attempt.error.type, attempt.error.code].filter(Boolean).join(' · ')}
          </Typography>
        )}
        {attempt.error?.retryAfter && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            {t('models.test.retryAfter', { time: Number(attempt.error.retryAfter) ? formatNumber(Number(attempt.error.retryAfter), { style: 'unit', unit: 'second' }) : attempt.error.retryAfter })}
          </Typography>
        )}
        {attempt.error?.body !== undefined && (
          <Raw scrolls text={JSON.stringify(attempt.error.body)} />
        )}
      </Box>
    )}
  </Box>;
};

/** The adapter round-trip is the path agents take; older results only have the SDK check. */
const mainOf = (result: ModelTestResult) => result.adapter ?? result.sdk;

/** The service answered, but the AI said nothing: mostly the wrong kind of service for this address. */
const saidNothing = (result: ModelTestResult) => mainOf(result).ok && !mainOf(result).content?.trim() && !result.tool?.ok;

export function outcomeOf(result: ModelTestResult): TestOutcome {
  if (!mainOf(result).ok || saidNothing(result)) return 'fails';
  return result.tool && !result.tool.ok && !result.tool.skipped ? 'noTools' : 'works';
}

const Outcome = ({ result }: { result: ModelTestResult }) => {
  const { t, locale } = useI18n();
  const outcome = outcomeOf(result);
  if (saidNothing(result)) {
    return (
      <Alert severity="warning" sx={{ mb: 2 }}>
        <AlertTitle>{t('models.test.noWords')}</AlertTitle>
        {t('models.test.noWords.advice')}
      </Alert>
    );
  }
  if (outcome === 'fails') {
    const failure = firstFailure([result.adapter, result.sdk, result.axios], t, locale);
    return (
      <Alert severity="error" sx={{ mb: 2 }}>
        <AlertTitle>{t('models.test.notAnswered')}</AlertTitle>
        {failure?.own ? failure.reason : failure ? t('models.test.providerReason', { reason: failure.reason }) : t('models.test.noReason')}
      </Alert>
    );
  }
  const answer = mainOf(result).content?.trim();
  const toolProblem = outcome === 'noTools'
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
  isUnsaved = false,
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
    <Sheet open={open} title={t('models.test.title', { model: modelLabel })} onClose={onClose}>
      {isUnsaved && <Typography sx={{ mb: 2 }}>{t('models.test.unsaved')}</Typography>}
      {loading ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 3 }}>
          <CircularProgress size={24} />
          <Typography variant="body2">
            {t('models.test.sending')}
          </Typography>
        </Box>
      ) : error ? (
        <Alert severity="error"><Reason says={t('models.test.failed')}>{error}</Reason></Alert>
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
      <ButtonRow style={{ marginTop: 16 }}>
        <MainButton onClick={onClose}>{t('common.close')}</MainButton>
        <QuietButton onClick={onRetry} disabled={loading}>{t('models.test.runAgain')}</QuietButton>
      </ButtonRow>
    </Sheet>
  );
};

export default ModelTestDialog;

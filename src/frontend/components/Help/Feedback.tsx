'use client';

import { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import SentimentDissatisfiedOutlinedIcon from '@mui/icons-material/SentimentDissatisfiedOutlined';
import SentimentSatisfiedAltOutlinedIcon from '@mui/icons-material/SentimentSatisfiedAltOutlined';
import { openGitHubNewIssue } from '@/frontend/utils/openGitHubIssue';
import { Field, MainButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOf, refusalIn } from '@/frontend/utils/request';

type Sentiment = 'happy' | 'unhappy';

const ratingFor = (sentiment: Sentiment): 1 | 5 => sentiment === 'happy' ? 5 : 1;

export default function Feedback() {
  const { t } = useI18n();
  const [sentiment, setSentiment] = useState<Sentiment | null>(null);
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackAvailable, setFallbackAvailable] = useState(false);

  const characterCount = Array.from(notice).length;
  const trimmedCharacterCount = Array.from(notice.trim()).length;
  // Issue #377: the message is optional — only the sentiment is required.
  const canSubmit = sentiment !== null && trimmedCharacterCount <= 255;

  const handleSubmit = async () => {
    if (!sentiment || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    setFallbackAvailable(false);
    try {
      const response = await fetch('/api/registry/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notice: notice.trim(),
          rating: ratingFor(sentiment),
        }),
      });
      if (!response.ok) {
        setError((await refusalIn(response)) ?? '');
        setFallbackAvailable(response.status >= 500);
        return;
      }
      setSubmitted(true);
    } catch (error) {
      setError(reasonOf(error));
      setFallbackAvailable(true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGitHubFallback = () => {
    if (!sentiment) return;
    openGitHubNewIssue({
      // eslint-disable-next-line flujo/ui-text-from-catalogs -- a report on GitHub is written for the developers of FLUJO
      title: 'FLUJO feedback',
      body: `Sentiment: ${sentiment === 'happy' ? 'Happy' : 'Not really'}\n\n${notice.trim()}`,
    });
  };

  if (submitted) {
    return (
      <Alert severity="success">
        {t('feedback.thanks')}
      </Alert>
    );
  }

  return (
    <Box sx={{ display: 'grid', gap: 1.5, justifyItems: 'start' }}>
      <ToggleButtonGroup
        exclusive
        value={sentiment}
        onChange={(_, value: Sentiment | null) => {
          if (value) setSentiment(value);
        }}
        aria-label={t('feedback.title')}
        size="small"
      >
        <ToggleButton value="happy" aria-label={t('feedback.yesAria')}>
          <SentimentSatisfiedAltOutlinedIcon sx={{ mr: 0.75 }} />
          {t('feedback.yes')}
        </ToggleButton>
        <ToggleButton value="unhappy" aria-label={t('feedback.noAria')}>
          <SentimentDissatisfiedOutlinedIcon sx={{ mr: 0.75 }} />
          {t('feedback.no')}
        </ToggleButton>
      </ToggleButtonGroup>
      <Field
        isLabelHidden
        label={t('feedback.inputAria')}
        value={notice}
        onChange={(event) => setNotice(event.target.value)}
        placeholder={t('feedback.placeholder')}
        size="small"
        multiline
        fullWidth
        maxRows={3}
        slotProps={{ htmlInput: { maxLength: 255 } }}
        help={`${characterCount}/255`}
      />
      <MainButton onClick={() => void handleSubmit()} disabled={!canSubmit} loading={submitting}>{t('feedback.send')}</MainButton>
      {error && (
        <Alert
          severity="error"
          sx={{ width: '100%' }}
          onClose={() => {
            setError(null);
            setFallbackAvailable(false);
          }}
          action={fallbackAvailable ? (
            <Button color="inherit" size="small" onClick={handleGitHubFallback}>
              {t('feedback.openGitHub')}
            </Button>
          ) : undefined}
        >
          <Reason says={t('feedback.submitFailed')}>{error}</Reason>
          {fallbackAvailable && ` ${t('feedback.githubFallback')}`}
        </Alert>
      )}
    </Box>
  );
}

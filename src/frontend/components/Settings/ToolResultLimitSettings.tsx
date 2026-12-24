"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  CircularProgress,
  FormControl,
  Slider,
  Typography,
} from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { SavedValueRow } from './SavedContextValues';
import {
  autoToolResultBytes,
  sameToolResultLimitChoice,
  toolResultBytesToKilobytes,
  toolResultLimitChoice,
  toolResultLimitChoicePatch,
  toolResultLimitChoices,
  type ToolResultLimitChoice,
  type ToolResultLimitPatch,
  type ToolResultLimitSettings as ToolResultLimitValues,
} from '@/shared/toolResultLimit';

const ENDPOINT = '/api/tool-result-limit';
/** The example model in the 'auto' explanation. */
const EXAMPLE_CONTEXT_WINDOW = 200_000;
const KB_PER_MB = 1024;

type Status = 'loading' | 'idle' | 'saving' | 'saved' | 'load-failed' | 'save-failed';

/**
 * Tool result size limit (issues #1226 and #1491): one slider from "Off" (the
 * default: results go to the model whole) over "Automatic" to 1 MB. It saves
 * when it is let go. A line limit somebody saved is shown and can be removed.
 * A newer save always wins over an older answer still on its way.
 */
export default function ToolResultLimitSettings() {
  const { t, formatNumber } = useI18n();
  const [saved, setSaved] = useState<ToolResultLimitValues | null>(null);
  const [position, setPosition] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const latestSave = useRef(0);
  const latestSliderSave = useRef(0);
  const confirmed = useRef<ToolResultLimitValues | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const requestedChoice = useRef<ToolResultLimitChoice | null>(null);

  const showValues = useCallback((values: ToolResultLimitValues) => {
    const choice = toolResultLimitChoice(values);
    confirmed.current = values;
    requestedChoice.current = null;
    setSaved(values);
    setPosition(Math.max(0, toolResultLimitChoices(choice).findIndex((stop) => sameToolResultLimitChoice(stop, choice))));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(ENDPOINT);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as { settings?: ToolResultLimitValues };
        if (!data.settings) throw new Error('No settings in the answer');
        if (!cancelled) {
          showValues(data.settings);
          setStatus('idle');
        }
      } catch {
        if (!cancelled) setStatus('load-failed');
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [showValues]);

  const send = async (patch: ToolResultLimitPatch, attempt: number) => {
    try {
      const response = await fetch(ENDPOINT, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { settings?: ToolResultLimitValues };
      if (!data.settings) throw new Error('No settings in the answer');
      if (attempt !== latestSave.current) {
        confirmed.current = data.settings;
        return;
      }
      showValues(data.settings);
      setStatus('saved');
    } catch {
      if (attempt !== latestSave.current) return;
      if (confirmed.current) showValues(confirmed.current);
      setStatus('save-failed');
    }
  };

  const save = (patch: ToolResultLimitPatch, fromSlider = false) => {
    const attempt = ++latestSave.current;
    const sliderAttempt = fromSlider ? ++latestSliderSave.current : 0;
    setStatus('saving');
    saveQueue.current = saveQueue.current.then(() => (
      fromSlider && sliderAttempt !== latestSliderSave.current ? undefined : send(patch, attempt)
    ));
  };

  if (status === 'loading') {
    return <CircularProgress size={18} aria-label={t('settings.limits.toolResultLimitLoading')} />;
  }
  if (!saved) {
    return <Alert severity="error">{t('settings.limits.toolResultLimitLoadFailed')}</Alert>;
  }

  const savedChoice = toolResultLimitChoice(saved);
  const choices = toolResultLimitChoices(savedChoice);
  const shown = choices[Math.min(position, choices.length - 1)] ?? choices[0];

  const sizeText = (bytes: number) => {
    const kb = toolResultBytesToKilobytes(bytes);
    return kb >= KB_PER_MB && kb % KB_PER_MB === 0
      ? t('settings.limits.toolResultLimitMb', { size: formatNumber(kb / KB_PER_MB) })
      : t('settings.limits.toolResultLimitKb', { size: formatNumber(kb) });
  };
  const choiceText = (choice: ToolResultLimitChoice) => {
    if (choice.kind === 'off') return t('settings.limits.toolResultLimitOff');
    if (choice.kind === 'auto') return t('settings.limits.toolResultLimitAuto');
    return sizeText(choice.bytes);
  };
  const choiceExplanation = (choice: ToolResultLimitChoice) => {
    if (choice.kind === 'off') return t('settings.limits.toolResultLimitOffNow');
    if (choice.kind === 'auto') {
      return t('settings.limits.toolResultLimitAutoDescription', {
        autoKb: formatNumber(toolResultBytesToKilobytes(autoToolResultBytes(EXAMPLE_CONTEXT_WINDOW))),
        fallbackKb: formatNumber(toolResultBytesToKilobytes(autoToolResultBytes())),
      });
    }
    return t('settings.limits.toolResultLimitSizeNow', { size: sizeText(choice.bytes) });
  };
  const last = choices.length - 1;
  const marks = choices.map((choice, index) => ({
    value: index,
    ...(index === 0 || index === last ? { label: choiceText(choice) } : {}),
  }));

  return (
    <FormControl fullWidth component="fieldset">
      <Typography id="tool-result-limit-label" variant="body1">
        {t('settings.limits.toolResultLimit')}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {t('settings.limits.toolResultLimitDescription')}
      </Typography>

      <Box sx={{ mt: 2, px: 2 }}>
        <Slider
          aria-labelledby="tool-result-limit-label"
          name="toolResultLimit"
          value={Math.min(position, last)}
          min={0}
          max={last}
          step={1}
          marks={marks}
          valueLabelDisplay="auto"
          valueLabelFormat={(index) => choiceText(choices[index] ?? choices[0])}
          getAriaValueText={(index) => choiceText(choices[index] ?? choices[0])}
          onChange={(_event, value) => setPosition(Array.isArray(value) ? value[0] : value)}
          onChangeCommitted={(_event, value) => {
            const choice = choices[Array.isArray(value) ? value[0] : value];
            if (choice && !sameToolResultLimitChoice(choice, requestedChoice.current ?? savedChoice)) {
              requestedChoice.current = choice;
              save(toolResultLimitChoicePatch(choice), true);
            }
          }}
        />
      </Box>
      <Typography variant="body2" aria-live="polite" sx={{ mt: 0.5 }}>
        {choiceExplanation(shown)}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        {t('settings.limits.toolResultLimitSafetyNet')}
      </Typography>

      {saved.toolResultMaxLines > 0 && (
        <Box sx={{ mt: 2 }}>
          <SavedValueRow
            text={t('settings.limits.toolResultMaxLines', { count: formatNumber(saved.toolResultMaxLines) })}
            disabled={status === 'saving'}
            onRemove={() => save({ toolResultMaxLines: 0 })}
          />
        </Box>
      )}
      {status === 'saved' && <Alert severity="success" sx={{ mt: 2 }}>{t('settings.limits.toolResultLimitSaved')}</Alert>}
      {status === 'save-failed' && <Alert severity="error" sx={{ mt: 2 }}>{t('settings.limits.toolResultLimitSaveFailed')}</Alert>}
    </FormControl>
  );
}

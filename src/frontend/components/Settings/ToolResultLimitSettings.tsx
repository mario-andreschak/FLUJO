"use client";

import React from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  toolResultBytesToKilobytes,
  toolResultLimitChoice,
  toolResultLimitChoicePatch,
  toolResultLimitChoices,
  type ToolResultLimitChoice,
  type ToolResultLimitSettings as Limit,
} from '@/shared/toolResultLimit';
import { request, useReading } from './api';
import { ChoiceRow } from './SavedRow';

const ADDRESS = '/api/tool-result-limit';
const KB_PER_MB = 1024;

const keyOf = (choice: ToolResultLimitChoice) => (choice.kind === 'size' ? String(choice.bytes) : choice.kind);

/** From which size on the AI gets a link to the result of a tool instead of all of it. */
export default function ToolResultLimitSettings() {
  const { t, formatNumber } = useI18n();
  const { value: answer, show } = useReading<{ settings: Limit }>(ADDRESS);
  if (!answer) return null;
  const stored = toolResultLimitChoice(answer.settings);
  const choices = toolResultLimitChoices(stored);

  const nameOf = (choice: ToolResultLimitChoice) => {
    if (choice.kind === 'off') return t('settings.limits.toolResultLimitOff');
    if (choice.kind === 'auto') return t('settings.limits.toolResultLimitAuto');
    const kilobytes = toolResultBytesToKilobytes(choice.bytes);
    return kilobytes % KB_PER_MB === 0
      ? t('settings.limits.toolResultLimitMb', { size: formatNumber(kilobytes / KB_PER_MB) })
      : t('settings.limits.toolResultLimitKb', { size: formatNumber(kilobytes) });
  };

  return (
    <ChoiceRow
      name="tool-result-limit"
      label={t('settings.limits.toolResultLimit')}
      description={t('settings.limits.toolResultLimitDescription')}
      stored={keyOf(stored)}
      save={async (key) => {
        const choice = choices.find((candidate) => keyOf(candidate) === key) ?? stored;
        show(await request(ADDRESS, 'PATCH', toolResultLimitChoicePatch(choice)));
      }}
      options={choices.map((choice) => ({ value: keyOf(choice), label: nameOf(choice) }))}
    />
  );
}

"use client";

import React, { useState } from 'react';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { newestMessagesInFull } from '@/shared/config/savedSettings';
import type { ToolResultLimitSettings } from '@/shared/toolResultLimit';
import type { SnapshotRetentionPolicy } from '@/shared/types/snapshot';
import { request, useReading } from './api';
import { useSize } from './useSize';

const DAY_MS = 24 * 60 * 60 * 1000;

interface EarlierValue {
  name: string;
  text: string;
  forget: () => Promise<unknown>;
}

/** Numbers and switches somebody set before FLUJO decided them by itself. They count until they are given back. */
export default function EarlierValuesSettings() {
  const { settings, updateSettings } = useStorage();
  const { t, formatNumber } = useI18n();
  const size = useSize();
  const limit = useReading<{ settings: ToolResultLimitSettings }>('/api/tool-result-limit');
  const fileStates = useReading<{ policy: SnapshotRetentionPolicy | null }>('/api/snapshots?saved');
  const { context, mcp, chatAttachments } = settings;

  const values: EarlierValue[] = [];
  const add = (name: string, isSet: unknown, text: () => string, forget: () => Promise<unknown>) => {
    if (isSet) values.push({ name, text: text(), forget });
  };
  const forgetContext = (name: keyof NonNullable<typeof context>) => () => (
    updateSettings({ ...settings, context: { ...context, [name]: undefined } })
  );
  for (const name of ['toolDescriptionMaxChars', 'compactionThresholdPercent', 'compactionKeepTokens'] as const) {
    add(name, context?.[name], () => t(`settings.limits.${name}`, { count: formatNumber(context?.[name] ?? 0) }), forgetContext(name));
  }
  const inFull = newestMessagesInFull(context?.historyKeepRecentMessages);
  add('historyKeepRecentMessages', inFull,
    () => t('settings.limits.historyKeepRecentMessages', { count: formatNumber(inFull ?? 0) }),
    forgetContext('historyKeepRecentMessages'));

  const lines = limit.value?.settings.toolResultMaxLines;
  add('toolResultMaxLines', lines,
    () => t('settings.limits.toolResultMaxLines', { count: formatNumber(lines ?? 0) }),
    async () => limit.show(await request('/api/tool-result-limit', 'PATCH', { toolResultMaxLines: 0 })));

  const characters = chatAttachments?.maxTextCharacters;
  add('maxTextCharacters', characters,
    () => t('settings.earlier.textCharacters', { count: formatNumber(characters ?? 0) }),
    () => updateSettings({ ...settings, chatAttachments: undefined }));

  const minutes = mcp?.idleCloseMinutes;
  add('idleCloseMinutes', minutes !== undefined,
    () => (minutes === 0 ? t('settings.earlier.appsNeverClose') : t('settings.earlier.appsCloseAfter', { count: formatNumber(minutes ?? 0) })),
    () => updateSettings({ ...settings, mcp: { ...mcp, idleCloseMinutes: undefined } }));
  add('lazyStart', mcp?.lazyStart, () => t('settings.earlier.appsStartLate'),
    () => updateSettings({ ...settings, mcp: { ...mcp, lazyStart: undefined } }));

  const policy = fileStates.value?.policy;
  add('fileStates', policy,
    () => (policy?.enabled && policy.automaticCleanup
      ? t('settings.earlier.fileStates', {
        size: size(policy.maxBytes), days: formatNumber(policy.maxAgeMs / DAY_MS), count: formatNumber(policy.maxCapturesPerRoot),
      })
      : t('settings.earlier.fileStatesNeverTidied')),
    async () => {
      await request('/api/snapshots', 'PATCH', { automatic: true });
      fileStates.show({ policy: null });
    });

  return values.map((value) => <Row key={value.name} {...value} />);
}

function Row({ text, forget }: EarlierValue) {
  const { t } = useI18n();
  const [hasFailed, setHasFailed] = useState(false);
  return (
    <SettingRow label={text} description={t(hasFailed ? 'settings.save.failed' : 'settings.earlier.help')}>
      {({ id, labelId, descriptionId }) => (
        <QuietButton
          id={id}
          aria-describedby={`${labelId} ${descriptionId}`}
          onClick={() => void forget().then(() => setHasFailed(false), () => setHasFailed(true))}
        >
          {t('settings.earlier.letFlujoDecide')}
        </QuietButton>
      )}
    </SettingRow>
  );
}

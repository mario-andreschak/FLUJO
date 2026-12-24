"use client";

import React, { useState } from 'react';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { newestMessagesInFull } from '@/shared/config/savedSettings';
import type { ToolResultLimitSettings } from '@/shared/toolResultLimit';
import type { SnapshotRetentionPolicy } from '@/shared/types/snapshot';
import type { Settings } from '@/shared/types/storage';
import { useSize } from './useSize';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A number or switch somebody set before FLUJO decided it by itself. It counts until it is given back. */
function EarlierValue({ text, forget }: { text: string; forget: () => Promise<unknown> }) {
  const { t } = useI18n();
  const [hasFailed, setHasFailed] = useState(false);
  return (
    <SettingRow label={text} description={t(hasFailed ? 'settings.save.failed' : 'settings.earlier.help')}>
      {({ labelId, descriptionId }) => (
        <QuietButton
          aria-describedby={`${labelId} ${descriptionId}`}
          onClick={() => void forget().then(() => setHasFailed(false), () => setHasFailed(true))}
        >
          {t('settings.earlier.letFlujoDecide')}
        </QuietButton>
      )}
    </SettingRow>
  );
}

/** How much the AI gets to read. */
export function EarlierReadingValues() {
  const { settings: { context, chatAttachments }, updateSettings } = useStorage();
  const { t, formatNumber } = useI18n();
  const limit = useReading<{ settings: ToolResultLimitSettings }>('/api/tool-result-limit');
  const forget = (name: keyof NonNullable<Settings['context']>) => () => (
    updateSettings((now) => ({ ...now, context: { ...now.context, [name]: undefined } }))
  );
  const inFull = newestMessagesInFull(context?.historyKeepRecentMessages);
  const lines = limit.value?.settings.toolResultMaxLines;
  const characters = chatAttachments?.maxTextCharacters;
  return (
    <>
      {(['toolDescriptionMaxChars', 'compactionThresholdPercent', 'compactionKeepTokens'] as const).map((name) => {
        const count = context?.[name];
        return count ? <EarlierValue key={name} text={t(`settings.limits.${name}`, { count: formatNumber(count) })} forget={forget(name)} /> : null;
      })}
      {inFull ? (
        <EarlierValue
          text={t('settings.limits.historyKeepRecentMessages', { count: formatNumber(inFull) })}
          forget={forget('historyKeepRecentMessages')}
        />
      ) : null}
      {lines ? (
        <EarlierValue
          text={t('settings.limits.toolResultMaxLines', { count: formatNumber(lines) })}
          forget={async () => limit.show(await request('/api/tool-result-limit', 'PATCH', { toolResultMaxLines: 0 }))}
        />
      ) : null}
      {characters ? (
        <EarlierValue
          text={t('settings.earlier.textCharacters', { count: formatNumber(characters) })}
          forget={() => updateSettings((now) => ({ ...now, chatAttachments: undefined }))}
        />
      ) : null}
    </>
  );
}

/** When apps close and start. */
export function EarlierAppValues() {
  const { settings: { mcp }, updateSettings } = useStorage();
  const { t, formatNumber } = useI18n();
  const minutes = mcp?.idleCloseMinutes;
  return (
    <>
      {minutes !== undefined && (
        <EarlierValue
          text={minutes === 0 ? t('settings.earlier.appsNeverClose') : t('settings.earlier.appsCloseAfter', { count: formatNumber(minutes) })}
          forget={() => updateSettings((now) => ({ ...now, mcp: { ...now.mcp, idleCloseMinutes: undefined } }))}
        />
      )}
      {mcp?.lazyStart && (
        <EarlierValue
          text={t('settings.earlier.appsStartLate')}
          forget={() => updateSettings((now) => ({ ...now, mcp: { ...now.mcp, lazyStart: undefined } }))}
        />
      )}
    </>
  );
}

/** How long and how many earlier states of files stay. */
export function EarlierFileStateValues() {
  const { t, formatNumber } = useI18n();
  const size = useSize();
  const { value, show } = useReading<{ policy: SnapshotRetentionPolicy | null }>('/api/snapshots?saved');
  if (!value?.policy) return null;
  const { enabled, automaticCleanup, maxBytes, maxAgeMs, maxCapturesPerRoot } = value.policy;
  return (
    <EarlierValue
      text={enabled && automaticCleanup
        ? t('settings.earlier.fileStates', { size: size(maxBytes), days: formatNumber(maxAgeMs / DAY_MS), count: formatNumber(maxCapturesPerRoot) })
        : t('settings.earlier.fileStatesNeverTidied')}
      forget={async () => {
        await request('/api/snapshots', 'PATCH', { automatic: true });
        show({ policy: null });
      }}
    />
  );
}

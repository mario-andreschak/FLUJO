"use client";

import React, { useState } from 'react';
import { Alert, CircularProgress } from '@mui/material';
import { MainButton, QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useReloadWhenServerReturns } from '@/frontend/hooks/useReloadWhenServerReturns';
import { SwitchRow } from './SavedRow';

const LATEST_VERSION = 'https://github.com/mario-andreschak/FLUJO/releases/latest';

/** What each install that cannot update itself from this page is told instead. */
const OTHER_WAYS = {
  container: 'settings.update.container',
  npm: 'settings.update.npm',
  desktop: 'settings.update.desktop',
  pinned: 'settings.update.pinned',
  none: 'settings.update.notGit',
} as const;

interface UpdateAnswer {
  success?: boolean;
  updateMode?: string;
  updateAvailable?: boolean;
  isGitRepo?: boolean;
  canApply?: boolean;
  behindBy?: number;
  currentVersion?: string;
  sourceRef?: string;
  revision?: string;
  message?: string;
  error?: string;
  restarting?: boolean;
}

interface Outcome {
  severity: 'success' | 'info' | 'warning' | 'error';
  text: string;
  next?: 'apply' | 'download';
}

export default function UpdateSettings() {
  const { settings, updateSettings } = useStorage();
  const { t, tp } = useI18n();
  const [work, setWork] = useState<'checking' | 'applying' | 'restarting'>();
  const [outcome, setOutcome] = useState<Outcome>();
  useReloadWhenServerReturns(work === 'restarting');

  const outcomeOf = (answer: UpdateAnswer): Outcome => {
    const otherWay = OTHER_WAYS[answer.updateMode as keyof typeof OTHER_WAYS];
    if (answer.success === false) return { severity: 'error', text: answer.error || t('settings.update.checkFailed') };
    if (otherWay) return { severity: 'info', text: t(otherWay), next: answer.updateMode === 'pinned' ? 'download' : undefined };
    if (answer.updateMode === 'blocked' || (answer.canApply === false && answer.isGitRepo)) {
      return { severity: 'warning', text: answer.message || t('settings.update.checkFailed') };
    }
    if (answer.isGitRepo === false) return { severity: 'info', text: t('settings.update.notGit') };
    if (answer.updateAvailable) return { severity: 'info', text: tp('settings.update.available', answer.behindBy ?? 1), next: 'apply' };
    return { severity: 'success', text: t('settings.update.current', { version: answer.currentVersion ?? '' }) };
  };

  const check = async () => {
    setWork('checking');
    setOutcome(undefined);
    try {
      const response = await fetch('/api/update');
      const answer = await response.json() as UpdateAnswer;
      const next = outcomeOf(response.ok ? answer : { ...answer, success: false });
      const source = answer.sourceRef && answer.revision
        ? ` ${t('settings.update.source', { ref: answer.sourceRef, revision: answer.revision.slice(0, 12) })}`
        : '';
      setOutcome({ ...next, text: next.text + source });
    } catch {
      setOutcome({ severity: 'error', text: t('settings.update.checkFailed') });
    }
    setWork(undefined);
  };

  const apply = async () => {
    setWork('applying');
    setOutcome({ severity: 'info', text: t('settings.update.progress') });
    try {
      const response = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply' }),
      });
      const answer = await response.json() as UpdateAnswer;
      const worked = response.ok && answer.success !== false;
      setOutcome(worked
        ? { severity: 'success', text: answer.message || t('settings.update.complete') }
        : { severity: 'error', text: answer.error || t('home.updateFailed'), next: 'apply' });
      setWork(worked && answer.restarting ? 'restarting' : undefined);
    } catch {
      setOutcome({ severity: 'error', text: t('home.updateFailed'), next: 'apply' });
      setWork(undefined);
    }
  };

  const isBusy = work !== undefined;
  return (
    <>
      <SwitchRow
        name="check-for-updates"
        label={t('settings.update.checkStartup')}
        stored={settings.update?.checkOnStartup === true}
        save={(checkOnStartup) => updateSettings((now) => ({ ...now, update: { ...now.update, checkOnStartup } }))}
      />
      <SettingRow label={t('settings.update.version')} description={t('settings.update.versionHelp')}>
        {({ labelId, descriptionId }) => (
          <QuietButton
            aria-describedby={`${labelId} ${descriptionId}`}
            onClick={() => void check()}
            disabled={isBusy}
            startIcon={work === 'checking' ? <CircularProgress size={16} aria-hidden /> : undefined}
          >
            {t('settings.update.checkNow')}
          </QuietButton>
        )}
      </SettingRow>
      {outcome && (
        <Alert
          severity={outcome.severity}
          role={outcome.severity === 'error' ? 'alert' : 'status'}
          action={outcome.next === 'apply' ? (
            <MainButton onClick={() => void apply()} disabled={isBusy}>{t('home.updateNow')}</MainButton>
          ) : outcome.next === 'download' ? (
            <MainButton href={LATEST_VERSION} target="_blank" rel="noreferrer">{t('settings.update.downloadInstaller')}</MainButton>
          ) : undefined}
        >
          {outcome.text}
        </Alert>
      )}
    </>
  );
}

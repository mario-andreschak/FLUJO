"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import WorkspacePremiumRoundedIcon from '@mui/icons-material/WorkspacePremiumRounded';

import type { Model } from '@/shared/types';
import type {
  DetectedSubscription,
  SubscriptionDetectionResponse,
  SubscriptionModelSuggestion,
  SubscriptionProvider,
} from '@/shared/types/model/subscriptions';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { GuidedConnectionKind } from './connectionWizardCatalog';

const NAMES: Record<SubscriptionProvider, string> = {
  codex: 'Codex',
  'claude-subscription': 'Claude',
  'antigravity-cli': 'Antigravity',
};

const SETUP_STEPS: Record<SubscriptionProvider, GuidedConnectionKind> = {
  codex: 'codex-subscription',
  'claude-subscription': 'claude-subscription',
  'antigravity-cli': 'antigravity-cli',
};

/** The subscription wizard step named in a link such as `/models?add=1&setup=claude-subscription`, if it is one. */
export function subscriptionSetupStep(value: string | null): GuidedConnectionKind | undefined {
  return Object.values(SETUP_STEPS).find(step => step === value);
}

const USE_LABELS: Record<SubscriptionProvider, TranslationKey> = {
  codex: 'models.subscriptions.useCodex',
  'claude-subscription': 'models.subscriptions.useClaude',
  'antigravity-cli': 'models.subscriptions.useAntigravity',
};

function statusKey(subscription: DetectedSubscription): TranslationKey {
  if (subscription.ready) return 'models.subscriptions.ready';
  switch (subscription.next) {
    case 'paste-token': return 'models.subscriptions.pasteToken';
    case 'check-sign-in': return 'models.subscriptions.checkSignIn';
    case 'not-allowed': return 'models.subscriptions.notAllowed';
    default: return 'models.subscriptions.repair';
  }
}

export interface SubscriptionShortcutsProps {
  /** Save a ready subscription's model, like a model the wizard made. */
  onUseModel: (model: Model) => Promise<unknown> | void;
  /** Open the wizard step of a subscription that needs one more step. */
  onOpenSetup: (kind: GuidedConnectionKind) => void;
  /** FLUJO added models on its own while this loaded (#1740). */
  onModelsAdded?: () => void;
}

/** The AI subscriptions already set up on the computer running FLUJO, each one click away (#1740). */
export default function SubscriptionShortcuts({ onUseModel, onOpenSetup, onModelsAdded }: SubscriptionShortcutsProps) {
  const { t } = useI18n();
  const [found, setFound] = useState<DetectedSubscription[]>([]);
  const [busy, setBusy] = useState<SubscriptionProvider | null>(null);
  const [failed, setFailed] = useState(false);
  const modelsAdded = useRef(onModelsAdded);
  useEffect(() => { modelsAdded.current = onModelsAdded; }, [onModelsAdded]);

  useEffect(() => {
    let active = true;
    void fetch('/api/model/subscriptions', { cache: 'no-store' })
      .then(response => response.ok ? response.json() as Promise<SubscriptionDetectionResponse> : null)
      .then(body => {
        if (!active || !Array.isArray(body?.subscriptions)) return;
        setFound(body.subscriptions.filter(subscription => subscription.found));
        if (Array.isArray(body.added) && body.added.length) modelsAdded.current?.();
      })
      .catch(() => { /* Every subscription keeps its own wizard step. */ });
    return () => { active = false; };
  }, []);

  const use = async (subscription: DetectedSubscription) => {
    // Antigravity's sign-in shows only when agy lists its models, which the request does.
    if (!subscription.ready && subscription.next !== 'check-sign-in') {
      onOpenSetup(SETUP_STEPS[subscription.provider]);
      return;
    }
    setBusy(subscription.provider);
    setFailed(false);
    try {
      const response = await fetch('/api/model/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: subscription.provider }),
      });
      if (response.status === 409) {
        onOpenSetup(SETUP_STEPS[subscription.provider]);
        return;
      }
      if (!response.ok) throw new Error(`Subscription model unavailable (${response.status})`);
      const { model } = await response.json() as SubscriptionModelSuggestion;
      await onUseModel(model);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };

  if (!found.length) return null;

  return (
    <Paper
      component="section"
      variant="outlined"
      aria-labelledby="subscription-shortcuts-title"
      sx={{ p: 2, mb: 3, borderRadius: 3, textAlign: 'left', bgcolor: 'transparent' }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <WorkspacePremiumRoundedIcon color="primary" fontSize="small" />
        <Typography id="subscription-shortcuts-title" variant="subtitle1" sx={{ fontWeight: 700 }}>
          {t('models.subscriptions.title')}
        </Typography>
      </Box>
      <Stack spacing={1.4} sx={{ mt: 1.2 }}>
        {found.map(subscription => {
          const name = NAMES[subscription.provider];
          return (
            <Box key={subscription.provider} sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <Box sx={{ minWidth: 0, flex: '1 1 260px' }}>
                <Typography variant="body2" sx={{ fontWeight: 650 }}>{name}</Typography>
                <Typography variant="body2" color="text.secondary">{t(statusKey(subscription), { name })}</Typography>
              </Box>
              {subscription.next !== 'not-allowed' ? (
                <Button
                  variant={subscription.ready ? 'contained' : 'outlined'}
                  disabled={Boolean(busy)}
                  startIcon={busy === subscription.provider ? <CircularProgress size={16} /> : undefined}
                  onClick={() => void use(subscription)}
                >
                  {t(USE_LABELS[subscription.provider])}
                </Button>
              ) : null}
            </Box>
          );
        })}
      </Stack>
      {failed ? <Alert severity="error" sx={{ mt: 1.5 }}>{t('models.subscriptions.failed')}</Alert> : null}
    </Paper>
  );
}

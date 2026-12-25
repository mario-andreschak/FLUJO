"use client";

import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Container,
  IconButton,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  AccountTreeRounded,
  ArrowForwardRounded,
  AutoAwesomeRounded,
  ChatBubbleRounded,
  CloseRounded,
  HubRounded,
  LockRounded,
  MemoryRounded,
  ShieldRounded,
} from '@mui/icons-material';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';

import { PageHead, QuietButton } from '@/frontend/components/ui';
import FeedbackBanner from '@/frontend/components/FeedbackBanner';
import { TicketsSection } from '@/frontend/components/Tickets/TicketsSection';
import { useI18n } from '@/frontend/contexts/I18nContext';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useTour } from '@/frontend/contexts/TourContext';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import {
  DASHBOARD_CARD_IDS,
  LEGACY_HIDDEN_DASHBOARD_CARD_IDS,
  isDashboardCardId,
  type DashboardCardId,
} from '@/shared/types/storage';
import { createLogger } from '@/utils/logger';
import { useReloadWhenServerReturns } from '@/frontend/hooks/useReloadWhenServerReturns';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';

const log = createLogger('app/page');
const HOME_PASSWORD_HINT_DISMISSED_KEY = 'flujo-ui:home:password-hint-dismissed';

interface SetupStep {
  id: Exclude<DashboardCardId, 'connectedApps'>;
  number: number;
  title: string;
  description: string;
  icon: typeof MemoryRounded;
  complete: boolean;
  available: boolean;
  status: string;
  href?: string;
  action: string;
}

interface WorkspaceStatus {
  /** null means the encrypted/local model store could not be checked. */
  models: number | null;
  assistants: number;
  /** Agents the person made, without the FLUJO agent every workspace ships with. */
  ownAssistants: number;
  conversations: number;
  loading: boolean;
  conversationsLoading: boolean;
}

export default function HomePage() {
  const { t, tp } = useI18n();
  const [passwordHintDismissed, setPasswordHintDismissed] = useUiPreference(HOME_PASSWORD_HINT_DISMISSED_KEY, false);
  const { settings } = useStorage();
  const { startTour, canStartTour, saveDashboardDismissals, isActive: tourActive = false, dashboardRestoreId = 0 } = useTour();
  const [encryptionKeySet, setEncryptionKeySet] = useState(true);
  const [isUserEncryption, setIsUserEncryption] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{ behindBy: number; branch: string } | null>(null);
  const [updateNotice, setUpdateNotice] = useState<{ message: string; pinned: boolean } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [restarting, setRestarting] = useState(false);
  useReloadWhenServerReturns(restarting);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatus>({
    models: null,
    assistants: 0,
    ownAssistants: 0,
    conversations: 0,
    loading: true,
    conversationsLoading: true,
  });
  const updateChecked = useRef(false);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([modelService.tryLoadModels(), flowService.loadFlows()]).then(([models, flows]) => {
      if (!active) return;
      setWorkspaceStatus((current) => ({
        ...current,
        models: models.status === 'fulfilled' && models.value !== null ? models.value.length : null,
        assistants: flows.status === 'fulfilled' ? flows.value.length : 0,
        ownAssistants: flows.status === 'fulfilled' ? flows.value.filter((flow) => flow.id !== DEFAULT_FLUJO_AGENT_ID).length : 0,
        loading: false,
      }));
    });
    void chatService.countConversations()
      .then((count) => {
        if (!active) return;
        setWorkspaceStatus((current) => ({
          ...current,
          conversations: count,
          conversationsLoading: false,
        }));
      })
      .catch((error) => {
        log.warn('Conversation presence check failed', error);
        if (!active) return;
        setWorkspaceStatus((current) => ({ ...current, conversationsLoading: false }));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!settings?.update?.checkOnStartup || updateChecked.current) return;
    updateChecked.current = true;
    void fetch('/api/update')
      .then(async (response) => response.ok ? response.json() : null)
      .then((data) => {
        if (data?.updateAvailable) {
          setUpdateInfo({ behindBy: data.behindBy, branch: data.branch });
        } else if (data?.message && (data.updateMode === 'pinned' || data.updateMode === 'blocked')) {
          setUpdateNotice({ message: data.message, pinned: data.updateMode === 'pinned' });
        }
      })
      .catch((error) => log.warn('Update check failed', error));
  }, [settings?.update?.checkOnStartup]);

  useEffect(() => {
    const checkEncryptionStatus = async () => {
      try {
        const response = await fetch('/api/encryption/secure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'status' }),
        });
        if (!response.ok) {
          setEncryptionKeySet(false);
          return;
        }
        const status = await response.json();
        // A fresh install on a computer with a protected key store is protected by the system key on first save (#1443).
        const systemKeyAhead = status.protection === 'uninitialized' && Boolean(status.systemKey?.available);
        setEncryptionKeySet(status.initialized === true || systemKeyAhead);
        setIsUserEncryption(systemKeyAhead || ['passphrase', 'operator-file', 'os-store'].includes(status.protection));
      } catch (error) {
        log.error('Error checking encryption status', error);
        setEncryptionKeySet(false);
      }
    };
    void checkEncryptionStatus();
  }, []);

  const handleUpdateNow = async () => {
    setUpdating(true);
    setUpdateError(null);
    try {
      const response = await fetch('/api/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply' }),
      });
      const data = await response.json();
      if (!response.ok || data.success === false) {
        setUpdateInfo(null);
        setUpdateError(data.error || t('home.updateFailed'));
        setUpdating(false);
        return;
      }
      if (data.restarting) {
        setRestarting(true);
      } else {
        setUpdating(false);
        setUpdateInfo(null);
      }
    } catch (error) {
      log.error('Update failed', error);
      setUpdateError(t('home.updateFailed'));
      setUpdating(false);
    }
  };

  // Saved records establish configuration, not successful model or agent use.
  const aiReady = workspaceStatus.models !== null && workspaceStatus.models > 0;
  const aiCheckUnavailable = !workspaceStatus.loading && workspaceStatus.models === null;
  const assistantReady = workspaceStatus.assistants > 0;
  const ownAssistantReady = workspaceStatus.ownAssistants > 0;
  const talkReady = workspaceStatus.conversations > 0;
  const setupSteps: SetupStep[] = [
    {
      id: 'ai',
      number: 1,
      title: t('home.connectAi.title'),
      description: aiReady ? t('home.connectAi.savedDescription') : t('home.connectAi.description'),
      icon: MemoryRounded,
      complete: aiReady,
      available: true,
      status: workspaceStatus.loading
        ? t('home.checking')
        : aiReady
          ? t('home.saved')
          : aiCheckUnavailable
            ? t('home.openToCheck')
            : t('home.required'),
      href: aiReady || aiCheckUnavailable ? '/models' : '/models?add=1',
      action: aiReady ? t('home.connectAi.test') : aiCheckUnavailable ? t('home.connectAi.open') : t('home.connectAi.action'),
    },
    {
      id: 'assistant',
      number: 2,
      title: t('home.agent.title'),
      description: t('home.agent.description'),
      icon: AutoAwesomeRounded,
      complete: ownAssistantReady,
      available: aiReady,
      status: ownAssistantReady
        ? tp('home.createdCount', workspaceStatus.ownAssistants)
        : assistantReady
          ? t('home.agent.builtInIncluded')
          : aiReady ? t('home.next') : t('home.afterAi'),
      href: aiReady ? '/flows?create=assistant' : undefined,
      action: !aiReady ? t('home.agent.connectFirst') : ownAssistantReady ? t('home.agent.another') : t('home.agent.openBuilder'),
    },
    {
      id: 'talk',
      number: 3,
      title: t('home.talk.title'),
      description: t('home.talk.description'),
      icon: ChatBubbleRounded,
      complete: talkReady,
      available: aiReady && assistantReady,
      status: workspaceStatus.conversationsLoading
        ? t('home.checking')
        : talkReady
        ? t('home.started')
        : !aiReady
          ? t('home.afterAi')
          : assistantReady
            ? t('home.notStarted')
            : t('home.afterAgent'),
      href: aiReady && assistantReady ? '/chat' : undefined,
      action: !aiReady ? t('home.talk.finishAi') : assistantReady ? t('home.talk.start') : t('home.talk.createFirst'),
    },
  ];
  const persistedDismissedCards = useMemo<DashboardCardId[]>(() => {
    const onboarding = settings.onboarding;
    const stored = onboarding?.dashboardDismissedCards;
    if (Array.isArray(stored)) {
      // Explicit per-card state always wins; unknown values are ignored so a
      // future or corrupted entry cannot hide an unrelated card.
      return stored.filter(isDashboardCardId);
    }
    // Legacy collective flag only ever hid the three setup cards.
    return onboarding?.dashboardCardsHidden === true ? [...LEGACY_HIDDEN_DASHBOARD_CARD_IDS] : [];
  }, [settings.onboarding]);

  // Dismissals applied in this session are merged with the persisted list so a
  // quick sequence of clicks cannot overwrite an earlier dismissal while the
  // asynchronous settings write is still in flight.
  const [sessionDismissals, setSessionDismissals] = useState<{ restoreId: number; cards: DashboardCardId[] }>({
    restoreId: dashboardRestoreId,
    cards: [],
  });
  const dismissedCards = useMemo(
    () => new Set<DashboardCardId>([
      // Replay can navigate here before the settings write finishes.
      ...persistedDismissedCards.filter((id) => !tourActive || !LEGACY_HIDDEN_DASHBOARD_CARD_IDS.includes(id)),
      ...sessionDismissals.cards.filter((id) => sessionDismissals.restoreId === dashboardRestoreId
        || !LEGACY_HIDDEN_DASHBOARD_CARD_IDS.includes(id)),
    ]),
    [persistedDismissedCards, sessionDismissals, tourActive, dashboardRestoreId],
  );

  const persistDismissedCards = (nextDismissed: Set<DashboardCardId>) => {
    saveDashboardDismissals(DASHBOARD_CARD_IDS.filter((id) => nextDismissed.has(id)));
  };

  const dismissDashboardCard = (cardId: DashboardCardId) => {
    if (dismissedCards.has(cardId)) return;
    setSessionDismissals((current) => ({
      restoreId: dashboardRestoreId,
      cards: [...new Set([
        ...current.cards.filter((id) => current.restoreId === dashboardRestoreId
          || !LEGACY_HIDDEN_DASHBOARD_CARD_IDS.includes(id)),
        cardId,
      ])],
    }));
    persistDismissedCards(new Set<DashboardCardId>([...dismissedCards, cardId]));
  };

  const setupChecked = !workspaceStatus.loading
    && (!aiReady || !ownAssistantReady || !workspaceStatus.conversationsLoading);
  const setupFinished = setupSteps.every((step) => step.complete);
  const visibleSetupSteps = tourActive || (setupChecked && !setupFinished)
    ? setupSteps.filter((step) => !dismissedCards.has(step.id))
    : [];
  const showsSetup = visibleSetupSteps.length > 0;
  const showConnectedAppsCard = !dismissedCards.has('connectedApps');

  return (
    <Container maxWidth={false} disableGutters>
      <Box sx={{ width: 'min(100%, 1320px)', mx: 'auto', px: { xs: 2, sm: 3, lg: 5 }, pb: { xs: 7, md: 10 } }}>
        <Box sx={{ pt: { xs: 3, md: 4 }, pb: 3, visibility: showsSetup || setupChecked ? 'visible' : 'hidden', '& [data-menu-button]': { visibility: 'visible' } }}>
          <PageHead
            title={t(showsSetup ? 'home.heading' : 'home.readyHeading')}
            description={t(showsSetup ? 'home.intro' : 'home.readyIntro')}
            action={(
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <QuietButton onClick={startTour} disabled={!canStartTour} startIcon={<AutoAwesomeRounded />}>
                  {t('home.openGuide')}
                </QuietButton>
                {!showsSetup && (
                  <Button component={Link} href="/chat" variant="contained">{t('home.talk.start')}</Button>
                )}
              </Stack>
            )}
          />
        </Box>

        <Stack spacing={1.2} sx={{ pb: 3, '&:empty': { display: 'none' } }}>
          {!tourActive && <UsageSignalNotice />}
          {updateNotice && (
            <Alert severity="info" action={updateNotice.pinned ? <Button color="inherit" size="small" href="https://github.com/mario-andreschak/FLUJO/releases/latest" target="_blank" rel="noreferrer">{t('settings.update.downloadInstaller')}</Button> : undefined}>
              {updateNotice.pinned ? t('settings.update.pinned') : updateNotice.message}
            </Alert>
          )}
          {updateInfo && (
            <Alert
              severity="info"
              action={
                <Button
                  color="inherit"
                  size="small"
                  onClick={handleUpdateNow}
                  disabled={updating}
                  startIcon={updating ? <CircularProgress size={16} color="inherit" /> : undefined}
                >
                  {updating ? t('home.updating') : t('home.updateNow')}
                </Button>
              }
            >
              {updating
                ? t('home.updateProgress')
                : tp('home.updateReady', updateInfo.behindBy)}
            </Alert>
          )}

          {updateError && <Alert severity="error" onClose={() => setUpdateError(null)}>{updateError}</Alert>}

          {!encryptionKeySet ? (
            <Alert severity="warning" icon={<ShieldRounded />}>
              {t('home.passwordRequired')}{' '}
              <Link href="/settings?section=encryption" style={{ fontWeight: 700 }}>{t('common.settings')}</Link>.
            </Alert>
          ) : !isUserEncryption && !passwordHintDismissed ? (
            <Alert severity="info" icon={<LockRounded />} onClose={() => setPasswordHintDismissed(true)} closeText={t('common.close')}>
              {t('home.passwordOptional')}{' '}
              <Link href="/settings?section=encryption" style={{ fontWeight: 700 }}>{t('common.settings')}</Link>.
            </Alert>
          ) : null}
        </Stack>

        {showsSetup && (
        <Box
          component="section"
          aria-label={t('home.gettingStarted')}
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', lg: `repeat(${Math.min(visibleSetupSteps.length, 3)}, minmax(0, 1fr))` },
            gap: 2,
          }}
        >
          {visibleSetupSteps.map((step) => {
            const Icon = step.icon;
            const highlighted = step.available && !step.complete;
            return (
              <Paper
                key={step.id}
                component="article"
                elevation={0}
                aria-current={highlighted ? 'step' : undefined}
                sx={{
                  display: 'flex',
                  minHeight: { xs: 200, lg: 240 },
                  p: 2.5,
                  flexDirection: 'column',
                  border: 1,
                  borderColor: highlighted ? 'primary.main' : 'divider',
                }}
              >
                <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "center" }} spacing={1}>
                  <Box
                    sx={{
                      display: 'grid',
                      width: 36,
                      height: 36,
                      placeItems: 'center',
                      borderRadius: 1,
                      color: step.available ? 'primary.main' : 'text.secondary',
                      bgcolor: step.available ? 'var(--accent-soft)' : 'var(--sunken)',
                    }}
                  >
                    <Icon />
                  </Box>
                  <Stack direction="row" sx={{ alignItems: "center" }} spacing={0.5}>
                    <Chip
                      size="small"
                      color={highlighted ? 'primary' : 'default'}
                      variant="outlined"
                      label={step.status}
                    />
                    <Tooltip title={t(`home.dismissCard.${step.id}`)} disableInteractive>
                      <IconButton
                        size="small"
                        aria-label={t(`home.dismissCard.${step.id}`)}
                        onClick={() => dismissDashboardCard(step.id)}
                        sx={{ color: 'text.secondary' }}
                      >
                        <CloseRounded fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                </Stack>

                <Typography variant="caption" color="textSecondary" sx={{ mt: 2.5 }}>
                  {t('home.step', { number: step.number })}
                </Typography>
                <Typography component="h2" variant="h3">{step.title}</Typography>
                <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>
                  {step.description}
                </Typography>

                <Box sx={{ mt: 'auto', pt: 3 }}>
                  {step.href ? (
                    <Button
                      component={Link}
                      href={step.href}
                      data-tour={step.id === 'ai'
                        ? 'manage-ai-setup'
                        : step.id === 'assistant'
                          ? 'dashboard-create-flow'
                          : undefined}
                      variant={highlighted ? 'contained' : 'outlined'}
                      endIcon={<ArrowForwardRounded />}
                      fullWidth
                    >
                      {step.action}
                    </Button>
                  ) : (
                    <Button
                      variant="outlined"
                      disabled
                      fullWidth
                      data-tour={step.id === 'assistant' ? 'dashboard-create-flow' : undefined}
                    >
                      {step.action}
                    </Button>
                  )}
                </Box>
              </Paper>
            );
          })}
        </Box>
        )}

        <TicketsSection />

        {showConnectedAppsCard && (
        <Paper
          component="section"
          elevation={0}
          sx={{
            mt: 2,
            p: 2.5,
            display: 'flex',
            flexDirection: { xs: 'column', sm: 'row' },
            alignItems: { xs: 'flex-start', sm: 'center' },
            gap: 2,
            border: 1,
            borderColor: 'divider',
          }}
        >
          <Box
            sx={{
              display: 'grid',
              width: 36,
              height: 36,
              flexShrink: 0,
              placeItems: 'center',
              borderRadius: 1,
              color: 'primary.main',
              bgcolor: 'var(--accent-soft)',
            }}
          >
            <HubRounded />
          </Box>
          <Box sx={{ flex: 1 }}>
            <Typography component="h2" variant="h3">{t('home.apps.title')}</Typography>
            <Typography variant="body2" color="text.secondary">
              {t('home.apps.description')}
            </Typography>
          </Box>
          <Stack direction="row" sx={{ alignItems: "center" }} spacing={0.5}>
            <Button component={Link} href="/mcp" variant="text" endIcon={<ArrowForwardRounded />}>
              {t('nav.connectedApps')}
            </Button>
            <Tooltip title={t('home.dismissCard.connectedApps')} disableInteractive>
              <IconButton
                size="small"
                aria-label={t('home.dismissCard.connectedApps')}
                onClick={() => dismissDashboardCard('connectedApps')}
                sx={{ color: 'text.secondary' }}
              >
                <CloseRounded fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        </Paper>
        )}

        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={{ xs: 1, sm: 3 }}
          sx={{ mt: 3.5, color: 'text.secondary' }}
        >
          <Stack direction="row" spacing={0.8} sx={{ alignItems: "center" }}>
            <LockRounded sx={{ fontSize: 17, color: 'primary.main' }} />
            <Typography variant="caption">{t('home.trait.private')}</Typography>
          </Stack>
          <Stack direction="row" spacing={0.8} sx={{ alignItems: "center" }}>
            <AccountTreeRounded sx={{ fontSize: 17, color: 'primary.main' }} />
            <Typography variant="caption">{t('home.trait.simple')}</Typography>
          </Stack>
          <Stack direction="row" spacing={0.8} sx={{ alignItems: "center" }}>
            <ShieldRounded sx={{ fontSize: 17, color: 'primary.main' }} />
            <Typography variant="caption">{t('home.trait.expert')}</Typography>
          </Stack>
        </Stack>

        <Box sx={{ mt: { xs: 5, md: 7 } }}>
          <FeedbackBanner />
        </Box>
      </Box>
    </Container>
  );
}

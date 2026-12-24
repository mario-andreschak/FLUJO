"use client";

import React, { Suspense } from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import LivingWorldGate from './AmbientWorld/LivingWorldGate';
import { HealAfterChunkFailure, isChunkLoadError, lazyEssential, lazyOptional } from '@/frontend/lazy';
import { createLogger } from '@/utils/logger';
import { I18nProvider, useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { AskFlujoProvider } from '@/frontend/contexts/AskFlujoContext';
import WorkspaceBootstrap from './WorkspaceBootstrap';
import { AllowanceProvider } from '@/frontend/contexts/AllowanceContext';
import PhoneHostBoundary from './PhoneHostBoundary';
import AvatarPanelBridge from './AvatarWorld/AvatarPanelBridge';
import './AvatarWorld/embed.css';
import { usesNewFrame } from '@/frontend/chat/addresses';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import MainButton from './ui/MainButton';

const log = createLogger('frontend/components/AppWrapper');

function AppLoading({ message = 'shell.loading.preparing', compact = false }: { message?: TranslationKey; compact?: boolean }) {
  const { t } = useI18n();
  const label = t(message);
  if (compact) {
    return (
      <div
        aria-label={label}
        style={{
          height: 'var(--app-bar-height)',
          borderBottom: '1px solid var(--border)',
          background: 'var(--side)',
        }}
      />
    );
  }

  return (
    <div className="app-loading" role="status" aria-live="polite">
      <div className="app-loading__content">
        <div className="app-loading__mark" aria-hidden="true"><span>F</span></div>
        <span>{label}</span>
      </div>
    </div>
  );
}

const ThemeProvider = lazyEssential(() => import('../contexts/ThemeContext').then(mod => mod.ThemeProvider), {
  name: 'ThemeProvider',
  loading: () => <AppLoading message="shell.loading.theme" />,
});

const StorageProvider = lazyEssential(() => import('../contexts/StorageContext').then(mod => mod.StorageProvider), {
  name: 'StorageProvider',
  loading: () => <AppLoading message="shell.loading.workspace" />,
});

const Navigation = lazyEssential(() => import('./Navigation'), {
  name: 'Navigation',
  loading: () => <AppLoading message="shell.loading.navigation" compact />,
});

const ChatFrame = lazyEssential(() => import('@/frontend/chat/ChatFrame'), {
  name: 'ChatFrame',
  loading: () => <AppLoading message="shell.loading.navigation" />,
});

const TourProvider = lazyEssential(() => import('../contexts/TourContext').then(mod => mod.TourProvider), {
  name: 'TourProvider',
  loading: () => null,
});

const EncryptionAuthDialog = lazyOptional(() => import('./EncryptionAuthDialog'), { name: 'EncryptionAuthDialog' });
const TourOverlay = lazyOptional(() => import('./Tour/TourOverlay'), { name: 'TourOverlay' });
const StorageNotice = lazyOptional(() => import('./StorageNotice'), { name: 'StorageNotice' });
const WorkspaceElsewhereNotice = lazyOptional(() => import('./WorkspaceElsewhereNotice'), { name: 'WorkspaceElsewhereNotice' });
const BigTutorialOverlay = lazyOptional(() => import('./Tour/BigTutorialOverlay'), { name: 'BigTutorialOverlay' });
const AskFlujoDock = lazyOptional(() => import('./AskFlujo/AskFlujoDock'), { name: 'AskFlujoDock' });
const UsageSignal = lazyOptional(() => import('./UsageSignal'), { name: 'UsageSignal' });
const ChatNotifier = lazyOptional(() => import('@/frontend/notifications/ChatNotifier'), { name: 'ChatNotifier' });
const GlobalMcpAppsHost = lazyOptional(() => import('./mcp/GlobalMcpAppsHost'), { name: 'GlobalMcpAppsHost' });

interface ErrorBoundaryState {
  failure: { error: unknown } | null;
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failure: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { failure: { error } };
  }

  componentDidCatch(error: unknown) {
    log.error('AppWrapper error boundary caught an error:', error);
  }

  private healed = () => {
    log.info('The workspace loaded again after a chunk failed to load');
    this.setState({ failure: null });
  };

  render() {
    const { failure } = this.state;
    if (!failure) return this.props.children;
    return (
      <>
        <AppErrorFallback healing={isChunkLoadError(failure.error)} />
        {isChunkLoadError(failure.error) && <HealAfterChunkFailure onHealed={this.healed} />}
      </>
    );
  }
}

/** `healing`: the page brings the workspace back by itself, and says so. */
export function AppErrorFallback({ healing }: { healing: boolean }) {
  const { t } = useI18n();
  return (
    <Box className="app-loading" role="alert">
      <Paper variant="outlined" sx={{ width: 'min(92vw, 520px)', p: 4, textAlign: 'center' }}>
        <Stack spacing={2} sx={{ alignItems: 'center' }}>
          <Box className="app-loading__mark" aria-hidden="true"><span>!</span></Box>
          <Typography component="h2" variant="h2">
            {t('shell.error.title')}
          </Typography>
          <Typography color="text.secondary">
            {t(healing ? 'shell.error.healing' : 'shell.error.body')}
          </Typography>
          <MainButton onClick={() => window.location.reload()}>
            {t('shell.error.reload')}
          </MainButton>
        </Stack>
      </Paper>
    </Box>
  );
}

interface AppWrapperProps {
  children: React.ReactNode;
  phoneHost?: boolean;
}

export default function AppWrapper({ children, phoneHost = false }: AppWrapperProps) {
  const pathname = usePathname();
  // Sign-in must render before workspace/storage providers make protected requests.
  if (pathname === '/owner/login') return <>{children}</>;
  log.debug('Rendering AppWrapper');
  return (
    <I18nProvider>
      <ErrorBoundary>
        <Suspense fallback={<AppLoading />}>
          <PhoneHostBoundary enabled={phoneHost} fallback={<AppLoading message="shell.loading.workspace" />}>
          <WorkspaceBootstrap fallback={<AppLoading message="shell.loading.workspace" />}>
            <ThemeProvider>
              <StorageProvider>
                <AllowanceProvider>
                <AskFlujoProvider>
                  <TourProvider>
                    <LocalizedAppShell>
                      {children}
                    </LocalizedAppShell>
                  </TourProvider>
                </AskFlujoProvider>
                </AllowanceProvider>
              </StorageProvider>
            </ThemeProvider>
          </WorkspaceBootstrap>
          </PhoneHostBoundary>
        </Suspense>
      </ErrorBoundary>
    </I18nProvider>
  );
}

const isAvatarPanelFrame = () => window.frameElement?.getAttribute('data-flujo-avatar-panel') === 'true';

function LocalizedAppShell({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const embedded = useBrowserValue(isAvatarPanelFrame, false);
  const world = pathname === '/world';
  const alone = world || embedded;
  const framed = !alone && usesNewFrame(pathname);
  const page = <main id="main-content" className="app-main" tabIndex={-1}>{children}</main>;
  const notices = (
    <>
      <EncryptionAuthDialog />
      {!alone && <StorageNotice />}
      {!embedded && <WorkspaceElsewhereNotice />}
      {!alone && <AskFlujoDock />}
      {!embedded && <UsageSignal />}
      {!embedded && <ChatNotifier />}
    </>
  );
  return (
    <div className={`app-shell ${world ? 'avatar-world-shell' : ''} ${embedded ? 'avatar-panel-shell' : ''}`}>
      <Link
        className="skip-link"
        href="#main-content"
        replace
        onNavigate={() => document.getElementById('main-content')?.focus()}
      >
        {t('shell.skipToContent')}
      </Link>
      {framed ? <ChatFrame>{notices}{page}</ChatFrame> : (
        <>
          {!alone && <LivingWorldGate />}
          <Suspense fallback={<AppLoading message="shell.loading.navigation" compact />}>
            {!alone && <Navigation />}
            {notices}
          </Suspense>
          {embedded && <AvatarPanelBridge />}
          {page}
        </>
      )}
      {/* Persistent owner for Quick Actions MCP Apps. It remains mounted across
          route changes, so a live iframe/bridge is never reparented or lost. */}
      <GlobalMcpAppsHost />
      {!alone && <TourOverlay />}
      {!alone && <BigTutorialOverlay />}
    </div>
  );
}

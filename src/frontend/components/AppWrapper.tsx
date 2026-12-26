"use client";

import React, { Suspense } from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import LivingWorldGate from './AmbientWorld/LivingWorldGate';
import ChatFrame from '@/frontend/chat/ChatFrame';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { HealAfterChunkFailure, isChunkLoadError, lazyOptional } from '@/frontend/lazy';
import { createLogger } from '@/utils/logger';
import { I18nProvider, useI18n } from '@/frontend/contexts/I18nContext';
import { AskFlujoProvider } from '@/frontend/contexts/AskFlujoContext';
import WorkspaceBootstrap from './WorkspaceBootstrap';
import { AllowanceProvider } from '@/frontend/contexts/AllowanceContext';
import { StorageProvider } from '@/frontend/contexts/StorageContext';
import { ThemeProvider } from '@/frontend/contexts/ThemeContext';
import { TourProvider } from '@/frontend/contexts/TourContext';
import PhoneHostBoundary from './PhoneHostBoundary';
import AvatarPanelBridge from './AvatarWorld/AvatarPanelBridge';
import { isChatPage } from '@/frontend/utils/chatAddresses';
import { isInsideOtherPage } from '@/frontend/utils/insideOtherPage';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useMovedPresses } from '@/frontend/hooks/useMovedPresses';
import AppLoading from './AppLoading';
import MainPart from './MainPart';
import { WORLD } from './ui/columnWidth';
import MainButton from './ui/MainButton';
import PageRoom from './ui/PageRoom';

const log = createLogger('frontend/components/AppWrapper');

const EncryptionAuthDialog = lazyOptional(() => import('./EncryptionAuthDialog'), { name: 'EncryptionAuthDialog' });
const TourOverlay = lazyOptional(() => import('./Tour/TourOverlay'), { name: 'TourOverlay' });
const StorageNotice = lazyOptional(() => import('./StorageNotice'), { name: 'StorageNotice' });
const RenewedNotice = lazyOptional(() => import('./NewVersion/RenewedNotice'), { name: 'RenewedNotice' });
const WorkspaceElsewhereNotice = lazyOptional(() => import('./WorkspaceElsewhereNotice'), { name: 'WorkspaceElsewhereNotice' });
const BigTutorialOverlay = lazyOptional(() => import('./Tour/BigTutorialOverlay'), { name: 'BigTutorialOverlay' });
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
  useMovedPresses();
  // Sign-in must render before workspace/storage providers make protected requests.
  if (pathname === '/owner/login') return <>{children}</>;
  log.debug('Rendering AppWrapper');
  return (
    <I18nProvider fallback={<AppLoading />}>
      <ErrorBoundary>
        <Suspense fallback={<AppLoading />}>
          <PhoneHostBoundary enabled={phoneHost} fallback={<AppLoading />}>
          <WorkspaceBootstrap fallback={<AppLoading />}>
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

function LocalizedAppShell({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const isAlone = useBrowserValue(isInsideOtherPage, false);
  const pathname = usePathname();
  const isWorld = pathname === WORLD;
  const knowsChats = !isAlone || isChatPage(pathname);
  const page = <MainPart knowsChats={knowsChats}>{children}</MainPart>;
  if (isAlone) {
    return (
      <div className="app-shell">
        <EncryptionAuthDialog />
        <AvatarPanelBridge />
        <PageRoom below={<GlobalMcpAppsHost />}>
          {knowsChats ? <ChatStoreProvider>{page}</ChatStoreProvider> : page}
        </PageRoom>
      </div>
    );
  }
  return (
    <div className="app-shell">
      <Link
        className="skip-link"
        href="#main-content"
        replace
        onNavigate={() => document.getElementById('main-content')?.focus()}
      >
        {t('shell.skipToContent')}
      </Link>
      <ChatFrame
        above={(
          <>
            <StorageNotice />
            <RenewedNotice />
            <WorkspaceElsewhereNotice />
          </>
        )}
        below={<GlobalMcpAppsHost />}
      >
        {!isWorld && <LivingWorldGate />}
        {page}
        <EncryptionAuthDialog />
        <UsageSignal />
        <ChatNotifier />
        {!isWorld && <TourOverlay />}
        {!isWorld && <BigTutorialOverlay />}
      </ChatFrame>
    </div>
  );
}

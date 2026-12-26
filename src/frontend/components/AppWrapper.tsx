"use client";

import React, { Suspense } from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import LivingWorldGate from './AmbientWorld/LivingWorldGate';
import { HealAfterChunkFailure, isChunkLoadError, lazyEssential, lazyOptional } from '@/frontend/lazy';
import { createLogger } from '@/utils/logger';
import { I18nProvider, useI18n } from '@/frontend/contexts/I18nContext';
import { AskFlujoProvider } from '@/frontend/contexts/AskFlujoContext';
import WorkspaceBootstrap from './WorkspaceBootstrap';
import { AllowanceProvider } from '@/frontend/contexts/AllowanceContext';
import PhoneHostBoundary from './PhoneHostBoundary';
import AvatarPanelBridge from './AvatarWorld/AvatarPanelBridge';
import { isChatPage } from '@/frontend/utils/chatAddresses';
import { isInsideOtherPage } from '@/frontend/utils/insideOtherPage';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useMovedPresses } from '@/frontend/hooks/useMovedPresses';
import AppLoading from './AppLoading';
import { WORLD } from './ui/columnWidth';
import AccessEnded from '@/frontend/access/AccessEnded';
import LookOnly, { ForOneself, LookOnlyNotice } from '@/frontend/access/LookOnly';
import MainButton from './ui/MainButton';
import PageRoom from './ui/PageRoom';

const log = createLogger('frontend/components/AppWrapper');

const ThemeProvider = lazyEssential(() => import('../contexts/ThemeContext').then(mod => mod.ThemeProvider), {
  name: 'ThemeProvider',
  loading: () => <AppLoading />,
});

const StorageProvider = lazyEssential(() => import('../contexts/StorageContext').then(mod => mod.StorageProvider), {
  name: 'StorageProvider',
  loading: () => <AppLoading />,
});

const ChatFrame = lazyEssential(() => import('@/frontend/chat/ChatFrame'), {
  name: 'ChatFrame',
  loading: () => <AppLoading />,
});

const TourProvider = lazyEssential(() => import('../contexts/TourContext').then(mod => mod.TourProvider), {
  name: 'TourProvider',
  loading: () => <AppLoading />,
});

const ChatStoreProvider = lazyEssential(() => import('@/frontend/chat/store/react').then(mod => mod.ChatStoreProvider), {
  name: 'ChatStoreProvider',
  loading: () => null,
});

const EncryptionAuthDialog = lazyOptional(() => import('./EncryptionAuthDialog'), { name: 'EncryptionAuthDialog' });
const TourOverlay = lazyOptional(() => import('./Tour/TourOverlay'), { name: 'TourOverlay' });
const StorageNotice = lazyOptional(() => import('./StorageNotice'), { name: 'StorageNotice' });
const HeldBackNotice = lazyOptional(() => import('./HeldBackNotice'), { name: 'HeldBackNotice' });
const LeftOutNotice = lazyOptional(() => import('./LeftOutNotice'), { name: 'LeftOutNotice' });
const OtherFolderNotice = lazyOptional(() => import('./OtherFolderNotice'), { name: 'OtherFolderNotice' });
const RenewedNotice = lazyOptional(() => import('./NewVersion/RenewedNotice'), { name: 'RenewedNotice' });
const NotReachedNotice = lazyOptional(() => import('./NotReachedNotice'), { name: 'NotReachedNotice' });
const WorkspaceElsewhereNotice = lazyOptional(() => import('./WorkspaceElsewhereNotice'), { name: 'WorkspaceElsewhereNotice' });
const BigTutorialOverlay = lazyOptional(() => import('./Tour/BigTutorialOverlay'), { name: 'BigTutorialOverlay' });
const CopyByHand = lazyOptional(() => import('./shared/CopyByHand'), { name: 'CopyByHand' });
const UsageSignal = lazyOptional(() => import('./UsageSignal'), { name: 'UsageSignal' });
const ChatNotifier = lazyOptional(() => import('@/frontend/notifications/ChatNotifier'), { name: 'ChatNotifier' });
const PhoneUpkeep = lazyOptional(() => import('@/frontend/phone/PhoneUpkeep'), { name: 'PhoneUpkeep' });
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
  /** Other computers were meant to open FLUJO, but nobody could sign in when it started. */
  isHeldBack?: boolean;
  /** FLUJO started without something chosen in Settings, or with another folder for the data. */
  hasStartNews?: boolean;
}

export default function AppWrapper({ children, phoneHost = false, isHeldBack = false, hasStartNews = false }: AppWrapperProps) {
  const pathname = usePathname();
  useMovedPresses();
  // Sign-in must render before workspace/storage providers make protected requests.
  if (pathname === '/owner/login') return <>{children}</>;
  log.debug('Rendering AppWrapper');
  return (
    <I18nProvider>
      <ErrorBoundary>
        <Suspense fallback={<AppLoading />}>
          <PhoneHostBoundary enabled={phoneHost} fallback={<AppLoading />}>
          <WorkspaceBootstrap fallback={<AppLoading />} isHeldBack={isHeldBack}>
            <ThemeProvider>
              <StorageProvider>
                <AllowanceProvider>
                <AskFlujoProvider>
                  <TourProvider>
                    <LocalizedAppShell isHeldBack={isHeldBack} hasStartNews={hasStartNews}>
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

function LocalizedAppShell({ children, isHeldBack, hasStartNews }: { children: React.ReactNode; isHeldBack: boolean; hasStartNews: boolean }) {
  const { t } = useI18n();
  const isAlone = useBrowserValue(isInsideOtherPage, false);
  const pathname = usePathname();
  const isWorld = pathname === WORLD;
  const page = <main id="main-content" className="app-main" tabIndex={-1}>{children}</main>;
  if (isAlone) {
    return (
      <div className="app-shell">
        <EncryptionAuthDialog />
        <AvatarPanelBridge />
        <NotReachedNotice />
        <LookOnly>
          <PageRoom below={<GlobalMcpAppsHost />}>
            {isChatPage(pathname) ? <ChatStoreProvider>{page}</ChatStoreProvider> : page}
          </PageRoom>
        </LookOnly>
        <AccessEnded />
        <CopyByHand />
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
      <LookOnly>
        <ChatFrame
          above={(
            <>
              <NotReachedNotice />
              <EncryptionAuthDialog />
              <LookOnlyNotice />
              {isHeldBack && <HeldBackNotice />}
              {hasStartNews && <LeftOutNotice />}
              {hasStartNews && <OtherFolderNotice />}
              <StorageNotice />
              <RenewedNotice />
              <WorkspaceElsewhereNotice />
            </>
          )}
          below={<GlobalMcpAppsHost />}
        >
          {!isWorld && <LivingWorldGate />}
          {page}
          <UsageSignal />
          <ChatNotifier />
          <PhoneUpkeep />
          {!isWorld && <TourOverlay />}
          {!isWorld && <BigTutorialOverlay />}
        </ChatFrame>
        <AccessEnded />
        <ForOneself><CopyByHand /></ForOneself>
      </LookOnly>
    </div>
  );
}

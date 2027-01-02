"use client";

import React, { Suspense } from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import LivingWorldGate from './AmbientWorld/LivingWorldGate';
import ChatFrame from '@/frontend/chat/ChatFrame';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { useAppViews } from '@/frontend/appViews/useAppViews';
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
import { MESSAGE_FIELD } from '@/frontend/utils/messageField';
import { isChatPage } from '@/frontend/utils/chatAddresses';
import { isInsideOtherPage } from '@/frontend/utils/insideOtherPage';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useMovedPresses } from '@/frontend/hooks/useMovedPresses';
import { useTimeout } from '@/frontend/hooks/timing';
import { forgetEarlyAnswers } from '@/frontend/utils/earlyAnswers';
import AppLoading from './AppLoading';
import MainPart from './MainPart';
import MonthAmountNotice from './MonthAmountNotice';
import { WORLD } from './ui/columnWidth';
import AccessEnded from '@/frontend/access/AccessEnded';
import LookOnly, { ForOneself, LookOnlyNotice } from '@/frontend/access/LookOnly';
import MainButton from './ui/MainButton';
import PageRoom from './ui/PageRoom';

const log = createLogger('frontend/components/AppWrapper');

const EncryptionAuthDialog = lazyOptional(() => import(/* webpackChunkName: "beside" */ './EncryptionAuthDialog'), { name: 'EncryptionAuthDialog' });
const TourOverlay = lazyOptional(() => import(/* webpackChunkName: "beside" */ './Tour/TourOverlay'), { name: 'TourOverlay' });
const StorageNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './StorageNotice'), { name: 'StorageNotice' });
const HeldBackNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './HeldBackNotice'), { name: 'HeldBackNotice' });
const LeftOutNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './LeftOutNotice'), { name: 'LeftOutNotice' });
const OtherFolderNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './OtherFolderNotice'), { name: 'OtherFolderNotice' });
const RenewedNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './NewVersion/RenewedNotice'), { name: 'RenewedNotice' });
const NotReachedNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './NotReachedNotice'), { name: 'NotReachedNotice' });
const WorkspaceElsewhereNotice = lazyOptional(() => import(/* webpackChunkName: "beside" */ './WorkspaceElsewhereNotice'), { name: 'WorkspaceElsewhereNotice' });
const BigTutorialOverlay = lazyOptional(() => import(/* webpackChunkName: "beside" */ './Tour/BigTutorialOverlay'), { name: 'BigTutorialOverlay' });
const CopyByHand = lazyOptional(() => import(/* webpackChunkName: "beside" */ './shared/CopyByHand'), { name: 'CopyByHand' });
const UsageSignal = lazyOptional(() => import(/* webpackChunkName: "beside" */ './UsageSignal'), { name: 'UsageSignal' });
const ChatNotifier = lazyOptional(() => import(/* webpackChunkName: "beside" */ '@/frontend/notifications/ChatNotifier'), { name: 'ChatNotifier' });
const PhoneUpkeep = lazyOptional(() => import(/* webpackChunkName: "beside" */ '@/frontend/phone/PhoneUpkeep'), { name: 'PhoneUpkeep' });
const LivingViews = lazyOptional(() => import(/* webpackChunkName: "beside" */ '@/frontend/appViews/LivingViews'), { name: 'LivingViews' });
const GlobalMcpAppsHost = lazyOptional(() => import(/* webpackChunkName: "beside" */ './mcp/GlobalMcpAppsHost'), { name: 'GlobalMcpAppsHost' });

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
    <I18nProvider fallback={<AppLoading />}>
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
  const knowsChats = !isAlone || isChatPage(pathname);
  const hasViews = useAppViews(({ views }) => views.length > 0);
  useTimeout(forgetEarlyAnswers, 0);
  const page = <MainPart knowsChats={knowsChats}>{children}</MainPart>;
  if (isAlone) {
    return (
      <div className="app-shell">
        <EncryptionAuthDialog />
        <AvatarPanelBridge />
        <NotReachedNotice />
        <LookOnly>
          <PageRoom below={<GlobalMcpAppsHost />}>
            <ChatStoreProvider isNeeded={knowsChats || hasViews}>
              {page}
              <LivingViews />
            </ChatStoreProvider>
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
      {isChatPage(pathname) && (
        <Link
          className="skip-link"
          href={`#${MESSAGE_FIELD}`}
          replace
          onNavigate={() => document.getElementById(MESSAGE_FIELD)?.focus()}
        >
          {t('shell.skipToMessageBox')}
        </Link>
      )}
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
              <MonthAmountNotice />
              <RenewedNotice />
              <WorkspaceElsewhereNotice />
            </>
          )}
          below={<GlobalMcpAppsHost />}
        >
          {!isWorld && <LivingWorldGate />}
          {page}
          <LivingViews />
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

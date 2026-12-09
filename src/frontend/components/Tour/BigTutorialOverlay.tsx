"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  LinearProgress,
  Paper,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { usePathname, useRouter } from 'next/navigation';
import { useTour } from '@/frontend/contexts/TourContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  BIG_TUTORIAL_STEPS,
  BIG_TUTORIAL_STEP_BY_ID,
  resolveBigTutorialTarget,
  resolveBigTutorialText,
  type BigTutorialStep,
} from './bigTutorialSteps';
import { emitBigTutorialEvent } from './bigTutorialEvents';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useInterval, useLater, useTimeout } from '@/frontend/hooks/timing';

const SPOTLIGHT_PADDING = 8;
const CARD_WIDTH = 390;
const CARD_GAP = 16;

interface Rect { top: number; left: number; width: number; height: number }

function clampLeft(left: number, transform: string, viewportWidth: number): number {
  const half = CARD_WIDTH / 2;
  if (transform.includes('-50%')) return Math.min(Math.max(left, half + 8), viewportWidth - half - 8);
  if (transform.includes('-100%')) return Math.min(Math.max(left, CARD_WIDTH + 8), viewportWidth - 8);
  return Math.min(Math.max(left, 8), viewportWidth - CARD_WIDTH - 8);
}

function cardPosition(rect: Rect | null, placement: BigTutorialStep['placement']): React.CSSProperties {
  if (!rect || placement === 'center') {
    return { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };
  }
  const vw = typeof window === 'undefined' ? 1024 : window.innerWidth;
  if (placement === 'top') {
    const transform = 'translate(-50%, -100%)';
    return { top: rect.top - CARD_GAP, left: clampLeft(rect.left + rect.width / 2, transform, vw), transform };
  }
  if (placement === 'left') {
    const transform = 'translate(-100%, -50%)';
    return { top: rect.top + rect.height / 2, left: clampLeft(rect.left - CARD_GAP, transform, vw), transform };
  }
  if (placement === 'right') {
    const transform = 'translate(0, -50%)';
    return { top: rect.top + rect.height / 2, left: clampLeft(rect.left + rect.width + CARD_GAP, transform, vw), transform };
  }
  const transform = 'translate(-50%, 0)';
  return { top: rect.top + rect.height + CARD_GAP, left: clampLeft(rect.left + rect.width / 2, transform, vw), transform };
}

function visibleTargets(selector: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(candidate => {
    const rect = candidate.getBoundingClientRect();
    const style = window.getComputedStyle(candidate);
    return rect.width > 0 && rect.height > 0
      && rect.right > 0 && rect.bottom > 0
      && rect.left < window.innerWidth && rect.top < window.innerHeight
      && style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function unionRect(elements: HTMLElement[]): Rect | null {
  if (elements.length === 0) return null;
  const rects = elements.map(element => element.getBoundingClientRect());
  const top = Math.min(...rects.map(rect => rect.top));
  const left = Math.min(...rects.map(rect => rect.left));
  const right = Math.max(...rects.map(rect => rect.right));
  const bottom = Math.max(...rects.map(rect => rect.bottom));
  return { top, left, width: right - left, height: bottom - top };
}

export default function BigTutorialOverlay() {
  const {
    isBigTutorialActive,
    bigTutorialProgress,
    bigTutorialBusy,
    bigTutorialError,
    bigTutorialRunStatus,
    bigTutorialConnectedServer,
    nextBigTutorial,
    backBigTutorial,
    runBigTutorialAction,
    pauseBigTutorial,
    restartBigTutorial,
  } = useTour();
  const { t } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [rect, setRect] = useState<Rect | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [failedRunStep, setFailedRunStep] = useState<string | null>(null);
  const step = isBigTutorialActive ? BIG_TUTORIAL_STEP_BY_ID.get(bigTutorialProgress.stepId) : undefined;
  const target = step ? resolveBigTutorialTarget(step, bigTutorialProgress) : undefined;

  const mainSteps = useMemo(() => BIG_TUTORIAL_STEPS.filter(candidate => !candidate.nested), []);
  const mainIndex = step ? Math.max(0, mainSteps.findIndex(candidate => candidate.id === step.id)) : 0;

  useResetOnChange(step?.id, () => setFailedRunStep(null));
  // A failed answer run stays failed for its step, even if the live status moves on.
  const waitingForAnswer = Boolean(step?.waitFor) && pathname === step?.path
    && (step.id === 'wait-for-first-answer' || step.id === 'wait-for-second-answer');
  if (waitingForAnswer && step && bigTutorialRunStatus === 'error' && failedRunStep !== step.id) setFailedRunStep(step.id);

  useEffect(() => {
    if (!step) return;
    const destination = step.route?.(bigTutorialProgress) ?? step.path;
    const currentRoute = typeof window === 'undefined' ? pathname : `${pathname}${window.location.search}`;
    const routeChanged = step.route ? currentRoute !== destination : pathname !== step.path;
    if (routeChanged) router.push(destination);
  }, [bigTutorialProgress, pathname, router, step]);

  // A step's page action runs shortly after the page opened, once it settled.
  useTimeout(() => {
    if (!step?.onEnter) return;
      if (step.onEnter === 'filter-chat-agent') {
        emitBigTutorialEvent({ type: 'filter-agent-search', query: 'Chat' });
      } else if (step.onEnter === 'open-chat-flow-picker') {
        emitBigTutorialEvent({ type: 'open-chat-flow-picker', query: 'Chat' });
      } else if (
        step.onEnter === 'prepare-app-picker'
        && bigTutorialProgress.processNodeId
        && bigTutorialProgress.recommendedServerName
      ) {
        emitBigTutorialEvent({
          type: 'prepare-app-picker',
          processNodeId: bigTutorialProgress.processNodeId,
          query: bigTutorialProgress.recommendedServerName,
        });
      } else if (step.onEnter === 'open-app-marketplace') {
        emitBigTutorialEvent({ type: 'open-app-marketplace' });
      }
  }, step?.onEnter && pathname === step.path ? 350 : null, `${step?.id}:${pathname}:${bigTutorialProgress.recommendedServerName}`);

  // The spotlight follows its target: measured at once, then every 200 ms.
  const remeasure = useRef<(() => void) | undefined>(undefined);
  const spotlightActive = Boolean(step && pathname === step.path && target);
  useLayoutEffect(() => {
    if (!step || pathname !== step.path || !target) return;
    let scrolled = false;
    const measure = () => {
      const elements = visibleTargets(target);
      if (elements[0] && !scrolled) {
        elements[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
        scrolled = true;
      }
      setRect(unionRect(elements));
    };
    measure();
    remeasure.current = measure;
    return () => { remeasure.current = undefined; };
  }, [pathname, step, target]);
  useInterval(() => remeasure.current?.(), spotlightActive ? 200 : null);

  // A click on the target reaches it first; the tutorial moves on afterwards.
  const advanceLater = useLater();

  useEffect(() => {
    if (!step?.advanceOnTargetClick || pathname !== step.path || !target) return;
    let handled = false;
    const handler = (event: MouseEvent) => {
      if (handled || !(event.target instanceof Element)) return;
      const element = event.target.closest<HTMLElement>(target);
      if (!element || !visibleTargets(target).includes(element)) return;
      handled = true;
      if (element.matches('a[href]')) {
        event.preventDefault();
        event.stopPropagation();
        void nextBigTutorial();
        return;
      }
      advanceLater(() => void nextBigTutorial(), 0);
    };
    document.addEventListener('click', handler, { capture: true });
    return () => document.removeEventListener('click', handler, { capture: true });
  }, [advanceLater, nextBigTutorial, pathname, step, target]);

  // Waiting steps look again every 200 ms until what they wait for shows up.
  // Live events own app connections and in-flight or finished answer runs.
  const recheckWait = useRef<(() => void) | undefined>(undefined);
  const answerStep = step?.id === 'wait-for-first-answer' || step?.id === 'wait-for-second-answer';
  const waitPolling = Boolean(step?.waitFor) && pathname === step?.path && step?.id !== 'wait-for-app-connection'
    && !(answerStep && bigTutorialRunStatus !== null);
  useInterval(() => recheckWait.current?.(), waitPolling ? 200 : null);

  useEffect(() => {
    if (!step?.waitFor || pathname !== step.path) return;
    const stopWaiting = () => { recheckWait.current = undefined; };
    const waitFor = (check: () => void) => {
      recheckWait.current = check;
      check();
      return stopWaiting;
    };
    if (
      step.id === 'wait-for-app-connection'
      && bigTutorialConnectedServer === bigTutorialProgress.recommendedServerName
    ) {
      void nextBigTutorial();
      return;
    }
    if (step.id === 'wait-for-app-connection') return;
    if (
      (step.id === 'wait-for-first-answer' || step.id === 'wait-for-second-answer')
      && bigTutorialRunStatus === 'completed'
    ) {
      void nextBigTutorial();
      return;
    }
    if (step.id === 'wait-for-first-answer' || step.id === 'wait-for-second-answer') {
      if (bigTutorialRunStatus === 'error') return;
      // Live events own an in-flight run. Only use durable DOM status when
      // restoring a tutorial; a previous answer must not finish the new run.
      if (bigTutorialRunStatus === 'running') return;
      // A completion event can be missed when the tutorial is restored after a
      // reload or when settings persistence and the chat response finish in the
      // same render. The Chat root exposes its durable status, so use that as a
      // fallback instead of leaving the tutorial on "Waiting" forever.
      const checkChat = () => {
        const chat = Array.from(document.querySelectorAll('[data-tutorial-chat-status]')).find(element =>
          element.getAttribute('data-tutorial-conversation-id') === bigTutorialProgress.conversationId,
        );
        const status = chat?.getAttribute('data-tutorial-chat-status');
        if (status !== 'completed' && status !== 'error') return;
        stopWaiting();
        if (status === 'completed') void nextBigTutorial();
        else setFailedRunStep(step.id);
      };
      return waitFor(checkChat);
    }
    const check = () => {
      if (!document.querySelector(step.waitFor!)) return;
      stopWaiting();
      void nextBigTutorial();
    };
    return waitFor(check);
  }, [
    bigTutorialConnectedServer,
    bigTutorialProgress.recommendedServerName,
    bigTutorialProgress.conversationId,
    bigTutorialRunStatus,
    nextBigTutorial,
    pathname,
    step,
  ]);

  if (!isBigTutorialActive || !step) return null;

  const onRightPage = pathname === step.path;
  // The measured spotlight only belongs to a step whose target is on this page.
  const showSpotlight = onRightPage && Boolean(target) && rect !== null;
  const position = cardPosition(showSpotlight ? rect : null, step.placement);
  const hasBack = !!step.back;
  const waiting = !!step.waitFor;
  const runFailed = waiting && (failedRunStep === step.id || bigTutorialRunStatus === 'error');
  const titleText = resolveBigTutorialText(step.title, bigTutorialProgress);
  const bodyText = resolveBigTutorialText(step.body, bigTutorialProgress);
  const title = t(titleText.key, titleText.values);
  const body = t(bodyText.key, bodyText.values);

  return createPortal((
    <Box sx={{ position: 'fixed', inset: 0, zIndex: theme => theme.zIndex.modal + 220, pointerEvents: 'none' }}>
      {!showSpotlight && (
        <Box sx={{ position: 'absolute', inset: 0, bgcolor: 'rgba(0,0,0,.58)', pointerEvents: 'auto' }} />
      )}
      {showSpotlight && rect && (
        <Box sx={{
          position: 'absolute',
          top: rect.top - SPOTLIGHT_PADDING,
          left: rect.left - SPOTLIGHT_PADDING,
          width: rect.width + SPOTLIGHT_PADDING * 2,
          height: rect.height + SPOTLIGHT_PADDING * 2,
          borderRadius: 2,
          boxShadow: '0 0 0 9999px rgba(0,0,0,.58)',
          outline: theme => `2px solid ${theme.palette.primary.main}`,
          transition: 'all 180ms ease',
          pointerEvents: 'none',
        }} />
      )}

      <Paper
        elevation={10}
        data-tutorial-app-connected={
          bigTutorialConnectedServer === bigTutorialProgress.recommendedServerName ? 'true' : undefined
        }
        sx={{
        position: 'absolute', width: CARD_WIDTH, maxWidth: 'calc(100vw - 28px)', p: 2.5,
        pointerEvents: 'auto', borderRadius: 3, ...position,
      }}>
        <IconButton aria-label={t('tour.big.continueLater')} size="small" onClick={pauseBigTutorial}
          sx={{ position: 'absolute', top: 6, right: 6 }}>
          <CloseIcon fontSize="small" />
        </IconButton>

        <Typography variant="overline" color="primary.main" sx={{ fontWeight: 800 }}>
          {step.nested
            ? t(step.nested === 'install-web-app' ? 'tour.big.nested.installWebApp' : 'tour.big.nested.enableWebApp')
            : t('tour.big.stage')}
        </Typography>
        <Typography variant="h6" sx={{ pr: 3, mb: 1 }}>{title}</Typography>
        {body.split('\n\n').map((paragraph, index) => (
          <Typography key={index} variant="body2" color="text.secondary" sx={{ mb: 1.25 }}>
            {paragraph}
          </Typography>
        ))}

        {bigTutorialError && <Alert severity="warning" sx={{ mt: 1, mb: 1 }}>{bigTutorialError}</Alert>}
        {runFailed && (
          <Alert severity="error" sx={{ mt: 1, mb: 1 }}>
            {t('tour.big.runFailed')}
            <Button size="small" onClick={() => void pauseBigTutorial().then(() => router.push('/models'))}>
              {t('tour.big.checkAiSetup')}
            </Button>
            {bigTutorialProgress.flowId && (
              <Button size="small" onClick={() => void pauseBigTutorial().then(() => router.push(`/flows?flow=${encodeURIComponent(bigTutorialProgress.flowId!)}&mode=edit`))}>
                {t('tour.big.editAgentApps')}
              </Button>
            )}
          </Alert>
        )}

        {!step.nested && (
          <Box sx={{ mt: 1.5 }}>
            <LinearProgress variant="determinate" value={Math.min(100, ((mainIndex + 1) / mainSteps.length) * 100)} />
            <Typography variant="caption" color="text.secondary">
              {t('tour.big.progress', { current: mainIndex + 1, total: mainSteps.length })}
            </Typography>
          </Box>
        )}

        <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mt: 1.5 }}>
          <Button size="small" onClick={() => void backBigTutorial()} disabled={!hasBack || bigTutorialBusy}>{t('common.back')}</Button>
          {step.advanceOnTargetClick ? (
            <Typography variant="caption" color="primary.main" sx={{ alignSelf: 'center', fontWeight: 750 }}>
              {t('tour.big.clickHighlighted')}
            </Typography>
          ) : runFailed ? (
            <Button size="small" variant="contained" onClick={() => void backBigTutorial()}>{t('tour.big.retryQuestion')}</Button>
          ) : waiting ? (
            <Button size="small" disabled startIcon={<CircularProgress size={14} />}>{t('tour.big.waiting')}</Button>
          ) : step.action ? (
            <Button size="small" variant="contained" disabled={bigTutorialBusy} onClick={() => void runBigTutorialAction()}
              startIcon={bigTutorialBusy ? <CircularProgress size={14} color="inherit" /> : undefined}>
              {t(step.actionLabel ?? 'tour.big.continue')}
            </Button>
          ) : (
            <Button size="small" variant="contained" disabled={bigTutorialBusy} onClick={() => void nextBigTutorial()}>{t('common.next')}</Button>
          )}
        </Box>

        <Box sx={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 0.5, mt: 1 }}>
          <Button size="small" color="inherit" onClick={() => void pauseBigTutorial()} sx={{ opacity: 0.75 }}>
            {t('tour.big.continueLater')}
          </Button>
          <Button size="small" color="inherit" onClick={() => setConfirmRestart(true)}>
            {t('tour.big.restart')}
          </Button>
          <Button size="small" color="inherit" disabled={!step.next || bigTutorialBusy || waiting || step.action === 'start' || step.action === 'send-example'} onClick={() => void nextBigTutorial()}>
            {t('tour.big.skip')}
          </Button>
        </Box>
      </Paper>

      <Dialog open={confirmRestart} onClose={() => setConfirmRestart(false)} sx={{ pointerEvents: 'auto' }}>
        <DialogTitle>{t('tour.big.restartTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('tour.big.restartBody')}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmRestart(false)}>{t('tour.big.keepTutorial')}</Button>
          <Button
            color="primary"
            variant="contained"
            onClick={() => {
              setConfirmRestart(false);
              void restartBigTutorial();
            }}
          >
            {t('tour.big.restartConfirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  ), document.body);
}

"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Paper, Typography, MobileStepper } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import IconButton from '@mui/material/IconButton';
import { usePathname, useRouter } from 'next/navigation';
import { useTour } from '@/frontend/contexts/TourContext';
import { TOUR_STEPS, TourStep } from '@/frontend/components/Tour/tourSteps';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { followLayout, SPOTLIGHT_PADDING, useCardPlacement, type Rect } from './cardPlacement';

const CARD_WIDTH = 360;

export default function TourOverlay() {
  const { isActive, stepIndex, next, back, endTour } = useTour();
  const { t } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [rect, setRect] = useState<Rect | null>(null);

  const step = isActive ? TOUR_STEPS[stepIndex] : undefined;
  // The step whose page the tour last opened, and whether that navigation is still on its way.
  const openedStep = useRef<TourStep | undefined>(undefined);
  const awaitingStepPage = useRef(false);

  // The tour opens a step's page once, when it moves to that step. When the user
  // then leaves the page themselves (often by using the very control the step
  // points at), the tour stops instead of pulling them back.
  useEffect(() => {
    if (!step) {
      openedStep.current = undefined;
      awaitingStepPage.current = false;
      return;
    }
    if (openedStep.current !== step) {
      openedStep.current = step;
      const destination = step.route ?? step.path;
      const currentRoute = typeof window === 'undefined'
        ? pathname
        : `${pathname}${window.location.search}`;
      awaitingStepPage.current = pathname !== step.path;
      if (pathname !== step.path || currentRoute !== destination) router.push(destination);
      return;
    }
    if (pathname === step.path) {
      awaitingStepPage.current = false;
    } else if (!awaitingStepPage.current) {
      endTour();
    }
  }, [step, pathname, router, endTour]);

  // Track the target element's position. Polls while the step is active so the
  // spotlight follows layout shifts, scrolling, and post-navigation mounts.
  // Off the step's page no spotlight is drawn, so a rect measured earlier is ignored.
  // The target is measured at once, on every scroll and resize, and every 200 ms.
  const remeasure = useRef<(() => void) | undefined>(undefined);
  useInterval(() => remeasure.current?.(), step && pathname === step.path ? 200 : null);
  useLayoutEffect(() => {
    // Don't try to locate the target until we're on the right page.
    if (!step || pathname !== step.path) return;

    let scrolledIntoView = false;

    const measure = () => {
      if (step.target) {
        const el = Array.from(document.querySelectorAll<HTMLElement>(step.target)).find((candidate) => {
          const candidateRect = candidate.getBoundingClientRect();
          const style = window.getComputedStyle(candidate);
          return candidateRect.width > 0
            && candidateRect.height > 0
            && candidateRect.right > 0
            && candidateRect.bottom > 0
            && candidateRect.left < window.innerWidth
            && candidateRect.top < window.innerHeight
            && style.display !== 'none'
            && style.visibility !== 'hidden';
        }) ?? null;
        if (el) {
          if (!scrolledIntoView) {
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            scrolledIntoView = true;
          }
          const r = el.getBoundingClientRect();
          setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
        } else {
          setRect(null);
        }
      } else {
        setRect(null);
      }
    };

    remeasure.current = measure;
    const stopFollowing = followLayout(measure);
    return () => {
      stopFollowing();
      remeasure.current = undefined;
    };
  }, [step, pathname, stepIndex]);

  const showSpotlight = pathname === step?.path && rect !== null;
  const { cardRef, cardStyle } = useCardPlacement(showSpotlight ? rect : null, step?.placement);

  if (!isActive || !step) {
    return null;
  }

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  return createPortal((
    <Box
      sx={{
        position: 'fixed',
        inset: 0,
        zIndex: (theme) => theme.zIndex.modal + 200,
        pointerEvents: 'none',
      }}
    >
      {/* Backdrop. When a target is spotlit we use the box-shadow cutout below
          instead, so this full-screen dim only shows for centered steps. */}
      {!showSpotlight && (
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.55)',
            pointerEvents: 'auto',
          }}
        />
      )}

      {/* Spotlight cutout around the target element. */}
      {showSpotlight && rect && (
        <Box
          sx={{
            position: 'absolute',
            top: rect.top - SPOTLIGHT_PADDING,
            left: rect.left - SPOTLIGHT_PADDING,
            width: rect.width + SPOTLIGHT_PADDING * 2,
            height: rect.height + SPOTLIGHT_PADDING * 2,
            borderRadius: 1.5,
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
            outline: (theme) => `2px solid ${theme.palette.primary.main}`,
            transition: 'all 0.2s ease',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* Step card */}
      <Paper
        ref={cardRef}
        elevation={8}
        style={cardStyle}
        sx={{
          position: 'absolute',
          width: CARD_WIDTH,
          maxWidth: 'calc(100vw - 16px)',
          maxHeight: 'calc(100dvh - 16px)',
          overflowY: 'auto',
          p: 2.5,
          pointerEvents: 'auto',
        }}
      >
        <IconButton
          aria-label={t('tour.close')}
          size="small"
          onClick={endTour}
          sx={{ position: 'absolute', top: 6, right: 6 }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>

        <Typography variant="h6" gutterBottom sx={{ pr: 3 }}>
          {t(step.title)}
        </Typography>

        {t(step.body).split('\n\n').map((para, i) => (
          <Typography key={i} variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {para}
          </Typography>
        ))}

        <MobileStepper
          variant="dots"
          steps={TOUR_STEPS.length}
          position="static"
          activeStep={stepIndex}
          sx={{ background: 'transparent', px: 0, mt: 1 }}
          nextButton={
            <Button size="small" variant="contained" onClick={next}>
              {isLast ? t('common.finish') : t('common.next')}
            </Button>
          }
          backButton={
            <Button size="small" onClick={back} disabled={isFirst}>
              {t('common.back')}
            </Button>
          }
        />

        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 0.5 }}>
          {!isLast && (
            <Button size="small" color="inherit" onClick={endTour} sx={{ opacity: 0.7 }}>
              {t('tour.skip')}
            </Button>
          )}
        </Box>
      </Paper>
    </Box>
  ), document.body);
}

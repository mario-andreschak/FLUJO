import { useTour } from '@/frontend/contexts/TourContext';
import { BIG_TUTORIAL_STEP_BY_ID, resolveBigTutorialTarget } from './bigTutorialSteps';
import { TOUR_STEPS } from './tourSteps';

/** What the guide that is open points at now. */
export function useGuideTarget(): string | undefined {
  const { isActive, stepIndex, isBigTutorialActive, bigTutorialProgress } = useTour();
  if (!isBigTutorialActive) return isActive ? TOUR_STEPS[stepIndex]?.target : undefined;
  const step = BIG_TUTORIAL_STEP_BY_ID.get(bigTutorialProgress.stepId);
  return step && resolveBigTutorialTarget(step, bigTutorialProgress);
}

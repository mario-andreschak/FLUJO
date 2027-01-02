import { usePathname } from 'next/navigation';
import { useTour } from '@/frontend/contexts/TourContext';
import { BIG_TUTORIAL_STEP_BY_ID, resolveBigTutorialTarget } from './bigTutorialSteps';
import { TOUR_STEPS } from './tourSteps';

/** What the guide that is open points at, once its page is there. */
export function useGuideTarget(): string | undefined {
  const { isActive, stepIndex, isBigTutorialActive, bigTutorialProgress } = useTour();
  const pathname = usePathname();
  if (!isBigTutorialActive) {
    const step = isActive ? TOUR_STEPS[stepIndex] : undefined;
    return step?.path === pathname ? step.target : undefined;
  }
  const step = BIG_TUTORIAL_STEP_BY_ID.get(bigTutorialProgress.stepId);
  return step?.path === pathname ? resolveBigTutorialTarget(step, bigTutorialProgress) : undefined;
}

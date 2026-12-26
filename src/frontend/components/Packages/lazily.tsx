import Spinner from '@/frontend/components/shared/Spinner';
import { lazyOptional } from '@/frontend/lazy';

export const PackageWizard = lazyOptional(() => import('./PackageWizard'), {
  name: 'PackageWizard',
  fallback: () => <Spinner />,
});

export const PackageFlowPreview = lazyOptional(() => import('./PackageFlowPreview'), {
  name: 'PackageFlowPreview',
  fallback: () => <Spinner />,
});

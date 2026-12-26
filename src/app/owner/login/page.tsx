'use client';

import AppLoading from '@/frontend/components/AppLoading';
import { useRouter } from 'next/navigation';
import { useWayIn } from '@/frontend/access/useWayIn';
import WaitingRoom from '@/frontend/access/WaitingRoom';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

function returnDestination(): string {
  const returnTo = new URLSearchParams(window.location.search).get('returnTo');
  if (returnTo && /^\/(?![\\/])/.test(returnTo) && !/[\x00-\x1f\x7f]/.test(returnTo)) {
    const target = new URL(returnTo, window.location.origin);
    if (target.origin === window.location.origin && target.pathname !== '/owner/login') {
      return target.pathname + target.search + target.hash;
    }
  }
  return '/';
}

/** The app shell skips its providers on this page, so the page brings its own language. */
export default function OwnerLoginPage() {
  return <I18nProvider fallback={<AppLoading />}><SignIn /></I18nProvider>;
}

/** Whoever may open FLUJO already goes on to the page they wanted. */
function SignIn() {
  const router = useRouter();
  const { notInYet, lookAgain } = useWayIn(() => { router.replace(returnDestination()); router.refresh(); });
  return <WaitingRoom notInYet={notInYet} lookAgain={lookAgain} />;
}

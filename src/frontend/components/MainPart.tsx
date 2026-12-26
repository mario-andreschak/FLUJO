import { Suspense, useLayoutEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useTimeout } from '@/frontend/hooks/timing';
import { useGoingTo } from '@/frontend/hooks/useOnTheWay';
import { useSearchOf } from '@/frontend/hooks/useSearchOf';
import { isChatPage } from '@/frontend/utils/chatAddresses';
import ComingPage from './ComingPage';
import { pageAt } from './ui/places';

/** Below this a person sees one change, not the old page, an empty one and the new one. */
const AT_ONCE_MS = 80;

const isSame = (one: string, other: string) => one === other || (isChatPage(one) && isChatPage(other));

/** The page. From the click on a link until the next one is there, the head of the next one stands in its place. */
export default function MainPart({ knowsChats, children }: { knowsChats: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchOf(pathname);
  const goingTo = useGoingTo();
  const canShow = (to: string) => !isSame(to, pathname) && (isChatPage(to) ? knowsChats : pageAt(to) !== undefined);
  const next = goingTo && canShow(goingTo.pathname) ? goingTo : undefined;
  const [scrolledTo, setScrolledTo] = useState<number>();
  if (!next && scrolledTo !== undefined) setScrolledTo(undefined);
  useTimeout(() => setScrolledTo(window.scrollY), next ? AT_ONCE_MS : null);
  const comes = scrolledTo === undefined ? undefined : next;
  useLayoutEffect(
    () => scrolledTo === undefined ? undefined : () => window.scrollTo(0, scrolledTo),
    [scrolledTo],
  );
  return (
    <main id="main-content" className="app-main" tabIndex={-1} data-next-comes={comes && true}>
      {comes && <div><ComingPage address={comes} /></div>}
      <Suspense fallback={<ComingPage address={{ pathname, searchParams }} />}>{children}</Suspense>
    </main>
  );
}

'use client';

import PageCrash from '@/frontend/components/PageCrash';

export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  return <PageCrash error={error} retry={retry} />;
}

'use client';

import WavesManager from '@/frontend/components/Waves';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/waves/page');

export default function WavesPage() {
  log.debug('Rendering WavesPage');
  return <WavesManager height="var(--page-height)" />;
}

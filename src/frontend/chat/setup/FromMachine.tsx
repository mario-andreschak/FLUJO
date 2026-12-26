'use client';

import RemoteAndA2APicker from '@/frontend/components/Chat/RemoteAndA2APicker';
import type { Answerer } from './answerers';
import { NotTaken } from './NotTaken';
import { useFromMachine } from './useFromMachine';
import styles from './Setup.module.css';

/** What linked machines and outside agents share. The one that is chosen becomes an AI of this installation. */
export function FromMachine({ onConnected }: { onConnected: (answerer: Answerer) => void }) {
  const { take, takenKey, ...trouble } = useFromMachine(onConnected);
  return (
    <div className={styles.chooser}>
      <NotTaken {...trouble} />
      <RemoteAndA2APicker purpose="lead" pendingKey={takenKey} onPickFleet={take} onPickA2A={take} />
    </div>
  );
}

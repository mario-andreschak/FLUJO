'use client';
import { WorldScene as Scene, type WorldSceneProps } from '@flujo-ai/avatar-sdk/world';
import type { AvatarWorldSnapshot } from '@/shared/types/avatar';
import FarLights from './FarLights';
import '@flujo-ai/avatar-sdk/world.css';

export default function WorldScene({ snapshot, ...scene }: Omit<WorldSceneProps, 'snapshot'> & { snapshot: AvatarWorldSnapshot | null }) {
  const all = Object.values(snapshot?.counts ?? {}).reduce((sum, count) => sum + count, 0);
  return (
    <>
      <Scene {...scene} snapshot={snapshot && { ...snapshot, truncated: [], workModel: snapshot.workModel && { ...snapshot.workModel, ready: true, verifiedAt: snapshot.checkedAt } }} />
      <FarLights count={all - (snapshot?.objects.length ?? 0)} />
    </>
  );
}

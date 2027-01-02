'use client';

import { useCallback, useEffect, useRef } from 'react';
import { MiniMap, useNodesInitialized, useNodesStore, useReactFlow, useViewportStore } from '@xyflow/react';
import { useTheme } from '@mui/material/styles';
import { isStepKind, useStepColors } from '@/frontend/components/Agents/steps/stepLook';
import { readableView, seesOf, type Room } from '../utils/readableView';

/** On a phone, or beside a try and the settings of a step. */
const NARROW = 600;

/** Shows the whole agent, or, when its names were too small to read then, the part around a step. */
export function useReadableView(focus: string | undefined, room?: Room): () => void {
  const { getNodesBounds, getNodes, setViewport } = useReactFlow();
  const width = useViewportStore(state => state.width);
  const height = useViewportStore(state => state.height);
  return useCallback(() => {
    const steps = getNodes();
    if (!steps.length || !width || !height) return;
    const at = steps.some(({ id }) => id === focus) ? getNodesBounds([focus!]) : undefined;
    void setViewport(readableView(getNodesBounds(steps), at, { width, height }, room));
  }, [getNodesBounds, getNodes, setViewport, width, height, focus, room]);
}

/** Keeps an agent readable: when it opens, when its space changes, and when nothing of it would be seen any more, such as after an undo. */
export default function ReadableView({ focus, room }: { focus?: string; room?: Room }) {
  const { getNodesBounds, getNodes, getViewport } = useReactFlow();
  const isReady = useNodesInitialized();
  const width = useViewportStore(state => state.width);
  const height = useViewportStore(state => state.height);
  const places = useNodesStore(({ nodes }) => nodes.map(({ id, position }) => `${id}:${position.x},${position.y}`).join());
  const show = useReadableView(focus, room);
  const shownIn = useRef('');
  useEffect(() => {
    if (!isReady || !width || !height) return;
    const space = `${width}x${height}`;
    const steps = getNodes();
    const mustSee = steps.filter(({ id }) => id === focus);
    const isSeen = (mustSee.length ? mustSee : steps).some(({ id }) => seesOf(getViewport(), { width, height }, getNodesBounds([id])));
    if (shownIn.current === space && isSeen) return;
    shownIn.current = space;
    show();
  }, [isReady, width, height, places, focus, show, getNodes, getNodesBounds, getViewport]);
  return null;
}

/** Where one is, as long as a part of the agent is out of sight. */
export function Overview() {
  const { palette } = useTheme();
  const colors = useStepColors();
  const { getNodesBounds, getNodes } = useReactFlow();
  const viewport = useViewportStore(state => state);
  useNodesStore(({ nodes }) => nodes);
  const steps = getNodes();
  if (!steps.length || !viewport.width) return null;
  const { x, y, width, height } = getNodesBounds(steps);
  const [left, top, zoom] = viewport.transform;
  const isWhole = x * zoom + left >= 0 && y * zoom + top >= 0 && (x + width) * zoom + left <= viewport.width && (y + height) * zoom + top <= viewport.height;
  if (isWhole) return null;
  return (
    <MiniMap
      pannable
      nodeColor={({ type }) => isStepKind(type) ? colors[type] : palette.text.disabled}
      maskColor={palette.mode === 'dark' ? 'rgba(0, 0, 0, 0.4)' : 'rgba(255, 255, 255, 0.6)'}
      style={{ ...(viewport.width < NARROW ? { width: 96, height: 72 } : { width: 152, height: 114 }), border: `1px solid ${palette.divider}`, borderRadius: 8, overflow: 'hidden' }}
    />
  );
}

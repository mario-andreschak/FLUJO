"use client";

import { useEffect, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';

import { useTheme } from '@/frontend/contexts/ThemeContext';

import {
  cameraForScene,
  canvasPixelRatioForViewport,
  renderRiverWorld,
  type RiverCamera,
  type RiverPointer,
} from './riverRenderer';
import { RIVER_SCENES, resolveRiverScene, type RiverScene } from './sceneMap';
import { frameLoop } from '@/frontend/hooks/timing';

const WORLD_SCENES = Object.values(RIVER_SCENES) as RiverScene[];
const STILL_POINTER: RiverPointer = { x: 0, y: 0 };
const AMBIENT_FRAME_INTERVAL_MS = 100;

const clamp = (value: number, minimum: number, maximum: number) => (
  Math.min(maximum, Math.max(minimum, value))
);

const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;

export default function RiverWorld() {
  const pathname = usePathname();
  const { isDarkMode } = useTheme();
  const scene = useMemo(() => resolveRiverScene(pathname), [pathname]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef(scene);
  const darkRef = useRef(isDarkMode);
  const cameraRef = useRef<RiverCamera>(cameraForScene(scene));
  const pointerRef = useRef<RiverPointer>({ ...STILL_POINTER });
  const pointerTargetRef = useRef<RiverPointer>({ ...STILL_POINTER });
  const requestDrawRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    darkRef.current = isDarkMode;
    requestDrawRef.current?.();
  }, [isDarkMode]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('living-world-active');
    root.dataset.livingScene = scene.id;
    return () => {
      root.classList.remove('living-world-active');
      delete root.dataset.livingScene;
    };
  }, [scene.id]);

  useEffect(() => {
    sceneRef.current = scene;
    cameraRef.current = cameraForScene(scene);
    requestDrawRef.current?.();
  }, [scene]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || /jsdom/i.test(window.navigator.userAgent)) return;

    let context: CanvasRenderingContext2D | null = null;
    try {
      context = canvas.getContext('2d', { alpha: true });
    } catch {
      return;
    }
    if (!context) return;

    let width = 1;
    let height = 1;
    let pixelRatio = 1;
    let lastPaint = 0;
    let reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const finePointerQuery = window.matchMedia('(hover: hover) and (pointer: fine)');

    const resize = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      pixelRatio = canvasPixelRatioForViewport(width, height, window.devicePixelRatio);
      canvas.width = Math.max(1, Math.floor(width * pixelRatio));
      canvas.height = Math.max(1, Math.floor(height * pixelRatio));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      context?.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    };

    const paint = (now: number) => {
      if (!context) return;
      pointerRef.current.x = mix(pointerRef.current.x, pointerTargetRef.current.x, 0.055);
      pointerRef.current.y = mix(pointerRef.current.y, pointerTargetRef.current.y, 0.055);

      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      renderRiverWorld(context, {
        width,
        height,
        time: reducedMotion ? 0 : now,
        dark: darkRef.current,
        camera: cameraRef.current,
        pointer: reducedMotion ? STILL_POINTER : pointerRef.current,
        activeScene: sceneRef.current.id,
        scenes: WORLD_SCENES,
      });
      lastPaint = now;
    };

    const loop = frameLoop((now) => {
      if (document.hidden || reducedMotion) return false;
      // The idle scene is capped at 10 fps. Painting a full-window canvas at
      // display refresh speed while the user reads a chat wastes an entire
      // renderer core for imperceptible background motion.
      if (now - lastPaint >= AMBIENT_FRAME_INTERVAL_MS) paint(now);
      return true;
    });

    const requestDraw = () => {
      if (reducedMotion) {
        paint(performance.now());
        return;
      }
      if (!document.hidden) loop.start();
    };

    const handleResize = () => {
      resize();
      requestDraw();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!finePointerQuery.matches) return;
      pointerTargetRef.current.x = clamp((event.clientX / width - 0.5) * 2, -1, 1);
      pointerTargetRef.current.y = clamp((event.clientY / height - 0.5) * 2, -1, 1);
    };

    const resetPointer = () => {
      pointerTargetRef.current = { ...STILL_POINTER };
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        loop.stop();
      } else {
        requestDraw();
      }
    };

    const handleMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      loop.stop();
      requestDraw();
    };

    resize();
    requestDrawRef.current = requestDraw;
    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('blur', resetPointer);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    motionQuery.addEventListener('change', handleMotionChange);
    requestDraw();

    return () => {
      requestDrawRef.current = null;
      loop.stop();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('blur', resetPointer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      motionQuery.removeEventListener('change', handleMotionChange);
    };
  }, []);

  return (
    <div className="living-watershed" aria-hidden="true" data-living-world>
      <canvas ref={canvasRef} className="living-watershed__canvas" />
    </div>
  );
}

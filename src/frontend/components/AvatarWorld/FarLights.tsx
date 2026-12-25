'use client';
import { useEffect, useRef } from 'react';
import styles from './world.module.css';

/** Always the same number between 0 and 1 for the same light. */
const chance = (light: number, of: number): number => {
  const value = Math.sin(light * 12.9898 + of * 78.233) * 43758.5453;
  return value - Math.floor(value);
};

function paint(element: HTMLCanvasElement, count: number): void {
  const context = element.getContext('2d');
  if (!context) return;
  const { clientWidth: width, clientHeight: height } = element;
  element.width = width * devicePixelRatio;
  element.height = height * devicePixelRatio;
  context.scale(devicePixelRatio, devicePixelRatio);
  context.fillStyle = getComputedStyle(element).color;
  for (let light = 0; light < count; light += 1) {
    const near = chance(light, 1) ** 2;
    context.globalAlpha = 0.12 + near * 0.3;
    context.fillRect(chance(light, 2) * width, height * (0.55 + near * 0.2 + chance(light, 3) * 0.04), 1 + near, 1 + near);
  }
}

/** The things that stand far away, each a small light. They are painted once and stand still, so thousands cost nothing. */
export default function FarLights({ count }: { count: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element || count <= 0) return undefined;
    const observer = new ResizeObserver(() => paint(element, count));
    observer.observe(element);
    return () => observer.disconnect();
  }, [count]);
  return count > 0 ? <canvas ref={canvas} className={styles.farLights} aria-hidden="true" /> : null;
}

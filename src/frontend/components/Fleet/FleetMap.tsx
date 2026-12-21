'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, IconButton, Stack, Tooltip, useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import AddRounded from '@mui/icons-material/AddRounded';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import FitScreenRounded from '@mui/icons-material/FitScreenRounded';
import RemoveRounded from '@mui/icons-material/RemoveRounded';
import type { FleetEvent, FleetOverview } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { frameLoop } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import {
  MACHINE_GROUPS,
  NO_INSETS,
  arrivedMachines,
  fitCamera,
  flightDuration,
  focusCamera,
  hitTest,
  interpolateCamera,
  layoutFleet,
  machineBounds,
  minimapToWorld,
  minimapTransform,
  panBy,
  screenToWorld,
  starfield,
  zoomAround,
  type Camera,
  type FleetLayout,
  type Insets,
  type MachineGroup,
  type MapNode,
  type Vec,
  type Viewport,
} from './layout';
import { drawMinimap, drawScene, mapPalette, type Arrival, type NodeLabel, type Pulse, type Scene } from './mapRender';
import { MEMBER_STATE_KEYS, groupName, machineSubtitle } from './fleetText';
import { pulseColor } from './visuals';
import type { FleetEventListener } from './useFleetOverview';

export interface FleetMapProps {
  overview: FleetOverview;
  selectedId: string | null;
  focusMachineId: string | null;
  onSelect: (node: MapNode | null) => void;
  onFocusMachine: (machineId: string | null) => void;
  subscribe: (listener: FleetEventListener) => () => void;
  /** Screen space covered by panels, so focused things land in the visible part. */
  insets?: Insets;
  showMinimap?: boolean;
  /** Draws only this machine with empty rings (the empty state's backdrop). */
  backdrop?: boolean;
}

const MINIMAP: Viewport = { width: 168, height: 112 };
const PULSE_MS = 1_300;
const ARRIVAL_MS = 1_500;
const AMBIENT_FRAME_MS = 40;
const DRAG_THRESHOLD = 4;
const MAX_PULSES = 60;
const STARS = starfield(260);

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function canvasSupported(): boolean {
  return typeof window !== 'undefined' && !/jsdom/i.test(window.navigator.userAgent);
}

/** Pulses for one live event: along the link(s) the call travelled, or from a machine to its swarm. */
export function pulsesFor(event: FleetEvent, layout: FleetLayout, now: number): Pulse[] {
  const color = pulseColor(event);
  const center = layout.centerId;
  const pulse = (linkId: string, reverse: boolean, delay = 0): Pulse => ({ linkId, reverse, color, startedAt: now + delay, duration: PULSE_MS });
  if (event.kind === 'swarm' && event.machineId && event.swarmId) {
    return [pulse(`tether:swarm:${event.machineId}:${event.swarmId}`, false)];
  }
  if (event.kind !== 'rpc' && event.kind !== 'copy' && event.kind !== 'problem' && event.kind !== 'machine.state') return [];
  const from = event.machineId ?? center;
  const to = event.toMachineId ?? (from === center ? undefined : center);
  if (!to || from === to) return from !== center && layout.byId.has(from) ? [pulse(`link:${from}`, true)] : [];
  if (from === center) return layout.byId.has(to) ? [pulse(`link:${to}`, false)] : [];
  if (to === center) return layout.byId.has(from) ? [pulse(`link:${from}`, true)] : [];
  return [
    ...(layout.byId.has(from) ? [pulse(`link:${from}`, true)] : []),
    ...(layout.byId.has(to) ? [pulse(`link:${to}`, false, PULSE_MS * 0.85)] : []),
  ];
}

/**
 * The fleet as a navigable space map. Drag to move, scroll or pinch to zoom, click to select, double-click to fly
 * into a machine. Animates only while it is on screen and the tab is visible, and holds still for reduced motion.
 */
export default function FleetMap({
  overview, selectedId, focusMachineId, onSelect, onFocusMachine, subscribe, insets = NO_INSETS, showMinimap = true, backdrop = false,
}: FleetMapProps) {
  const theme = useTheme();
  const { t, tp } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ width: 0, height: 0 });

  const layout = useMemo(
    () => layoutFleet(overview.thisMachine, backdrop ? [] : overview.machines, backdrop ? [] : overview.swarms),
    [overview, backdrop],
  );

  const labels = useMemo(() => {
    const map = new Map<string, NodeLabel>();
    for (const node of layout.nodes) {
      if (node.kind === 'machine') {
        const machine = node.machine;
        const subtitle = machine.isThis || machine.state !== 'online' ? machineSubtitle(machine, t) : undefined;
        map.set(node.id, { title: machine.name, subtitle, tone: machine.state === 'failed' ? 'problem' : 'state' });
      } else if (node.kind === 'swarm') {
        const working = node.swarm.members.filter((member) => member.state === 'working').length;
        map.set(node.id, {
          title: node.swarm.title,
          subtitle: working > 0 ? tp('fleet.map.working', working) : tp('fleet.map.agents', node.swarm.members.length),
        });
      } else {
        map.set(node.id, { title: node.member.name, subtitle: t(MEMBER_STATE_KEYS[node.member.state]) });
      }
    }
    return map;
  }, [layout, t, tp]);

  const ringLabels = useMemo(
    () => Object.fromEntries(MACHINE_GROUPS.map((group) => [group, groupName(group, t)])) as Record<MachineGroup, string>,
    [t],
  );

  const camera = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const flight = useRef<{ from: Camera; to: Camera; startedAt: number; duration: number } | null>(null);
  const userMoved = useRef(false);
  const hoverId = useRef<string | null>(null);
  const pulses = useRef<Pulse[]>([]);
  const arrivals = useRef<Arrival[]>([]);
  const knownMachines = useRef<Set<string> | null>(null);
  const dragging = useRef(false);
  const requestDraw = useRef<() => void>(() => undefined);
  const sceneInputs = useLatest({ layout, labels, ringLabels, selectedId, focusMachineId, insets });
  const reducedMotion = useRef(false);
  const palette = useMemo(
    () => mapPalette(theme.palette.mode === 'dark', theme.palette.primary.main, theme.palette.secondary.main),
    [theme.palette.mode, theme.palette.primary.main, theme.palette.secondary.main],
  );
  const paletteRef = useLatest(palette);

  const flyTo = useCallback((target: Camera) => {
    const now = performance.now();
    if (reducedMotion.current) {
      camera.current = target;
      flight.current = null;
    } else {
      flight.current = { from: { ...camera.current }, to: target, startedAt: now, duration: flightDuration(camera.current, target, viewport) };
    }
    requestDraw.current();
  }, [viewport]);

  const fitAll = useCallback((animate: boolean) => {
    if (viewport.width === 0) return;
    const target = fitCamera(sceneInputs.current.layout.bounds, viewport, { insets: sceneInputs.current.insets, padding: 36 });
    if (animate) flyTo(target);
    else {
      camera.current = target;
      requestDraw.current();
    }
  }, [flyTo, viewport]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight });
    if (typeof ResizeObserver !== 'function') {
      void Promise.resolve().then(measure);
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const arrived = arrivedMachines(knownMachines.current, layout);
    knownMachines.current = new Set(layout.nodes.filter((node) => node.kind === 'machine').map((node) => node.id));
    if (arrived.length > 0 && !reducedMotion.current) {
      const now = performance.now();
      arrivals.current = [...arrivals.current, ...arrived.map((machineId, index) => ({ machineId, startedAt: now + index * 220, duration: ARRIVAL_MS }))];
    }
    if (!userMoved.current) fitAll(false);
    requestDraw.current();
  }, [layout, fitAll]);

  useEffect(() => {
    if (viewport.width > 0 && !userMoved.current) fitAll(false);
  }, [viewport, fitAll]);

  useEffect(() => {
    if (!selectedId || viewport.width === 0) {
      requestDraw.current();
      return;
    }
    const node = sceneInputs.current.layout.byId.get(selectedId);
    if (!node || focusMachineId) {
      requestDraw.current();
      return;
    }
    userMoved.current = true;
    flyTo(focusCamera(node, viewport, camera.current, sceneInputs.current.insets));
  }, [selectedId, focusMachineId, flyTo, viewport]);

  const focusedBefore = useRef<string | null>(null);
  useEffect(() => {
    if (viewport.width === 0) return;
    if (focusMachineId) {
      const bounds = machineBounds(sceneInputs.current.layout, focusMachineId);
      if (bounds) {
        userMoved.current = true;
        flyTo(fitCamera(bounds, viewport, { insets: sceneInputs.current.insets, maxZoom: 2.8, padding: 48 }));
      }
    } else if (focusedBefore.current) {
      fitAll(true);
    }
    focusedBefore.current = focusMachineId;
  }, [focusMachineId, flyTo, fitAll, viewport]);

  useEffect(() => subscribe((event) => {
    if (reducedMotion.current) return;
    const next = pulsesFor(event, sceneInputs.current.layout, performance.now());
    if (next.length === 0) return;
    pulses.current = [...pulses.current, ...next].slice(-MAX_PULSES);
    requestDraw.current();
  }), [subscribe]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || !canvasSupported() || viewport.width === 0) return undefined;
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    const minimapContext = minimapRef.current?.getContext('2d') ?? null;
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(viewport.width * pixelRatio);
    canvas.height = Math.round(viewport.height * pixelRatio);
    if (minimapRef.current) {
      minimapRef.current.width = Math.round(MINIMAP.width * pixelRatio);
      minimapRef.current.height = Math.round(MINIMAP.height * pixelRatio);
    }
    const fontFamily = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
    const motionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    reducedMotion.current = prefersReducedMotion();
    let visible = true;
    let lastPaint = 0;

    const paint = (now: number) => {
      const inputs = sceneInputs.current;
      const active = flight.current;
      if (active) {
        const progress = (now - active.startedAt) / active.duration;
        camera.current = progress >= 1 ? active.to : interpolateCamera(active.from, active.to, progress, viewport);
        if (progress >= 1) flight.current = null;
      }
      pulses.current = pulses.current.filter((pulse) => now - pulse.startedAt < pulse.duration);
      arrivals.current = arrivals.current.filter((arrival) => now - arrival.startedAt < arrival.duration * 1.75);
      const scene: Scene = {
        layout: inputs.layout,
        camera: camera.current,
        viewport,
        time: now,
        palette: paletteRef.current,
        stars: STARS,
        selectedId: inputs.selectedId,
        hoverId: hoverId.current,
        focusMachineId: inputs.focusMachineId,
        pulses: pulses.current,
        arrivals: arrivals.current,
        reducedMotion: reducedMotion.current,
        labels: inputs.labels,
        ringLabels: inputs.ringLabels,
        fontFamily,
      };
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      drawScene(context, scene);
      if (minimapContext) {
        minimapContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        drawMinimap(minimapContext, scene, MINIMAP, minimapTransform(inputs.layout.bounds, MINIMAP));
      }
      lastPaint = now;
    };

    const busy = () => Boolean(flight.current) || dragging.current || pulses.current.length > 0 || arrivals.current.length > 0;
    const loop = frameLoop((now) => {
      if (!visible || document.hidden) return false;
      if (reducedMotion.current) {
        paint(now);
        return Boolean(flight.current);
      }
      if (busy() || now - lastPaint >= AMBIENT_FRAME_MS) paint(now);
      return true;
    });
    requestDraw.current = () => {
      if (visible && !document.hidden) loop.start();
    };

    const onVisibility = () => (document.hidden ? loop.stop() : requestDraw.current());
    const onMotion = () => {
      reducedMotion.current = prefersReducedMotion();
      if (reducedMotion.current) {
        pulses.current = [];
        arrivals.current = [];
      }
      requestDraw.current();
    };
    document.addEventListener('visibilitychange', onVisibility);
    motionQuery?.addEventListener('change', onMotion);
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        visible = entries.some((entry) => entry.isIntersecting);
        if (visible) requestDraw.current();
        else loop.stop();
      });
      observer.observe(container);
    }
    requestDraw.current();
    return () => {
      loop.stop();
      requestDraw.current = () => undefined;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      motionQuery?.removeEventListener('change', onMotion);
    };
  }, [viewport]);

  useEffect(() => { requestDraw.current(); }, [palette, labels, selectedId, focusMachineId, insets]);

  // Pointer input: pan, pinch, click, hover.
  const pointers = useRef(new Map<number, Vec>());
  const pressStart = useRef<Vec | null>(null);
  const localPoint = (event: { clientX: number; clientY: number }): Vec => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (backdrop) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = localPoint(event);
    pointers.current.set(event.pointerId, point);
    if (pointers.current.size === 1) pressStart.current = point;
    flight.current = null;
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (backdrop) return;
    const point = localPoint(event);
    const previous = pointers.current.get(event.pointerId);
    if (!previous) {
      const hit = hitTest(sceneInputs.current.layout, screenToWorld(point, camera.current, viewport), camera.current.zoom);
      const next = hit?.id ?? null;
      if (next !== hoverId.current) {
        hoverId.current = next;
        event.currentTarget.style.cursor = next ? 'pointer' : 'grab';
        requestDraw.current();
      }
      return;
    }
    if (pointers.current.size >= 2) {
      const others = [...pointers.current.entries()].filter(([id]) => id !== event.pointerId).map(([, at]) => at);
      const other = others[0];
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(point.x - other.x, point.y - other.y);
      const middle = { x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 };
      if (before > 0) camera.current = zoomAround(camera.current, after / before, middle, viewport);
      camera.current = panBy(camera.current, (point.x - previous.x) / 2, (point.y - previous.y) / 2);
      dragging.current = true;
    } else {
      const start = pressStart.current;
      if (!dragging.current && start && Math.hypot(point.x - start.x, point.y - start.y) < DRAG_THRESHOLD) return;
      dragging.current = true;
      event.currentTarget.style.cursor = 'grabbing';
      camera.current = panBy(camera.current, point.x - previous.x, point.y - previous.y);
    }
    userMoved.current = true;
    pointers.current.set(event.pointerId, point);
    requestDraw.current();
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (backdrop) return;
    const wasDragging = dragging.current;
    const single = pointers.current.size === 1;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) {
      dragging.current = false;
      event.currentTarget.style.cursor = hoverId.current ? 'pointer' : 'grab';
    }
    if (!wasDragging && single) {
      const hit = hitTest(sceneInputs.current.layout, screenToWorld(localPoint(event), camera.current, viewport), camera.current.zoom);
      onSelect(hit);
    }
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (backdrop) return;
    const hit = hitTest(sceneInputs.current.layout, screenToWorld(localPoint(event), camera.current, viewport), camera.current.zoom);
    if (!hit) {
      onFocusMachine(null);
      fitAll(true);
      return;
    }
    if (hit.kind === 'machine') onFocusMachine(hit.machineId);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || backdrop) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const factor = Math.exp(-event.deltaY * scale * (event.ctrlKey ? 0.01 : 0.0016));
      const rect = canvas.getBoundingClientRect();
      flight.current = null;
      userMoved.current = true;
      camera.current = zoomAround(camera.current, factor, { x: event.clientX - rect.left, y: event.clientY - rect.top }, viewport);
      requestDraw.current();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [viewport, backdrop]);

  const zoomBy = (factor: number) => {
    userMoved.current = true;
    const visibleCenter = { x: (viewport.width + insets.left - insets.right) / 2, y: (viewport.height + insets.top - insets.bottom) / 2 };
    flyTo(zoomAround(camera.current, factor, visibleCenter, viewport));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const step = 80;
    const moves: Record<string, () => void> = {
      '+': () => zoomBy(1.3),
      '=': () => zoomBy(1.3),
      '-': () => zoomBy(1 / 1.3),
      '0': () => { onFocusMachine(null); fitAll(true); },
      ArrowLeft: () => flyTo(panBy(camera.current, step, 0)),
      ArrowRight: () => flyTo(panBy(camera.current, -step, 0)),
      ArrowUp: () => flyTo(panBy(camera.current, 0, step)),
      ArrowDown: () => flyTo(panBy(camera.current, 0, -step)),
      Escape: () => { if (focusMachineId) onFocusMachine(null); else onSelect(null); },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    userMoved.current = true;
    move();
  };

  const onMinimapPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.type === 'pointermove' && event.buttons === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const world = minimapToWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }, minimapTransform(layout.bounds, MINIMAP));
    userMoved.current = true;
    flight.current = null;
    camera.current = { ...camera.current, x: world.x, y: world.y };
    requestDraw.current();
  };

  const machineCount = overview.machines.filter((machine) => !machine.isThis).length;
  const summary = t('fleet.map.summary', { machines: machineCount, swarms: overview.swarms.length });
  const focusedName = focusMachineId ? layout.byId.get(focusMachineId) : undefined;
  const glass = {
    bgcolor: alpha('#0a0f24', 0.62),
    color: '#eef1ff',
    border: '1px solid',
    borderColor: alpha('#c7d2fe', 0.22),
    backdropFilter: 'blur(10px)',
    '&:hover': { bgcolor: alpha('#141b3d', 0.82) },
  } as const;

  return (
    <Box
      ref={containerRef}
      role={backdrop ? 'presentation' : 'application'}
      aria-roledescription={backdrop ? undefined : t('fleet.map.roleDescription')}
      aria-label={backdrop ? undefined : `${t('fleet.map.label')}. ${summary}`}
      aria-describedby={backdrop ? undefined : 'fleet-map-help'}
      tabIndex={backdrop ? -1 : 0}
      onKeyDown={backdrop ? undefined : onKeyDown}
      data-testid="fleet-map"
      sx={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        bgcolor: palette.skyOuter,
        outline: 'none',
        '&:focus-visible': { boxShadow: `inset 0 0 0 2px ${theme.palette.secondary.main}` },
      }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        style={{ width: viewport.width, height: viewport.height, display: 'block', touchAction: 'none', cursor: backdrop ? 'default' : 'grab' }}
      />
      {!backdrop && (
        <>
          <Box id="fleet-map-help" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {t('fleet.map.keyboardHelp')}
          </Box>
          {focusMachineId && focusedName?.kind === 'machine' && (
            <Button
              size="small"
              startIcon={<ArrowBackRounded />}
              onClick={() => onFocusMachine(null)}
              sx={{ ...glass, position: 'absolute', top: 12 + insets.top, left: 12 + insets.left, borderRadius: 99, px: 1.6, textTransform: 'none', fontWeight: 650 }}
            >
              {t('fleet.map.backToFleet')}
            </Button>
          )}
          <Stack
            spacing={0.75}
            sx={{ position: 'absolute', right: 12 + insets.right, bottom: 12 + insets.bottom + (showMinimap ? MINIMAP.height + 10 : 0), transition: 'right 220ms ease' }}
          >
            <Tooltip title={t('fleet.map.zoomIn')} placement="left">
              <IconButton size="small" aria-label={t('fleet.map.zoomIn')} onClick={() => zoomBy(1.35)} sx={glass}><AddRounded fontSize="small" /></IconButton>
            </Tooltip>
            <Tooltip title={t('fleet.map.zoomOut')} placement="left">
              <IconButton size="small" aria-label={t('fleet.map.zoomOut')} onClick={() => zoomBy(1 / 1.35)} sx={glass}><RemoveRounded fontSize="small" /></IconButton>
            </Tooltip>
            <Tooltip title={t('fleet.map.fit')} placement="left">
              <IconButton size="small" aria-label={t('fleet.map.fit')} onClick={() => { onFocusMachine(null); fitAll(true); }} sx={glass}><FitScreenRounded fontSize="small" /></IconButton>
            </Tooltip>
          </Stack>
          {showMinimap && (
            <Box
              sx={{
                position: 'absolute',
                right: 12 + insets.right,
                bottom: 12 + insets.bottom,
                width: MINIMAP.width,
                height: MINIMAP.height,
                borderRadius: 2,
                overflow: 'hidden',
                border: '1px solid',
                borderColor: alpha('#c7d2fe', 0.2),
                bgcolor: alpha('#060a1c', 0.7),
                backdropFilter: 'blur(8px)',
                boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
                transition: 'right 220ms ease',
              }}
            >
              <canvas
                ref={minimapRef}
                aria-hidden="true"
                onPointerDown={onMinimapPointer}
                onPointerMove={onMinimapPointer}
                style={{ width: MINIMAP.width, height: MINIMAP.height, display: 'block', cursor: 'crosshair', touchAction: 'none' }}
              />
            </Box>
          )}
        </>
      )}
    </Box>
  );
}

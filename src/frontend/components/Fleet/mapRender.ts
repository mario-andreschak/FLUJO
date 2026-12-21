/**
 * Draws the Fleet map on a 2D canvas: a deep-space sky, orbit rings, links with travelling pulses, machines as
 * glowing planets, swarms as constellations. Positions come from layout.ts; this file only paints.
 */
import type { FleetMachineState, FleetMachineView } from '@/shared/types/fleet';
import {
  easeOutBack,
  levelOfDetail,
  machineGroup,
  pointOnCurve,
  worldToScreen,
  type Camera,
  type FleetLayout,
  type MachineGroup,
  type MapAgentNode,
  type MapLink,
  type MapMachineNode,
  type MapNode,
  type MapSwarmNode,
  type MinimapTransform,
  type Star,
  type Vec,
  type Viewport,
  viewportOnMinimap,
  worldToMinimap,
} from './layout';
import { GROUP_COLORS, KIND_GLYPHS, MEMBER_COLORS, STATE_COLORS, THIS_GLYPH, isTransition } from './visuals';
import { isBuilding } from './creations';
import { buildProgress, progressArc, ringLabelPoint, wakeBrightness, wakeRipples } from './mapMotion';

export interface MapPalette {
  dark: boolean;
  skyInner: string;
  skyOuter: string;
  nebulae: string[];
  ring: string;
  ringLabel: string;
  label: string;
  labelSoft: string;
  /** Behind machine names, so stars and glow never show through the letters. */
  labelBackdrop: string;
  sunCore: string;
  sunEdge: string;
  selection: string;
  starAlpha: number;
}

export function mapPalette(dark: boolean, primary: string, secondary: string): MapPalette {
  return {
    dark,
    skyInner: dark ? '#0d1433' : '#25306e',
    skyOuter: dark ? '#03050c' : '#0f1535',
    nebulae: [primary, secondary, '#ff7ab8'],
    ring: dark ? 'rgba(190, 205, 255, 0.16)' : 'rgba(214, 222, 255, 0.24)',
    ringLabel: dark ? 'rgba(200, 212, 255, 0.62)' : 'rgba(228, 233, 255, 0.78)',
    label: '#f4f6ff',
    labelSoft: 'rgba(214, 222, 255, 0.72)',
    labelBackdrop: 'rgba(4, 7, 22, 0.62)',
    sunCore: primary,
    sunEdge: secondary,
    selection: '#ffffff',
    starAlpha: dark ? 1 : 0.85,
  };
}

export interface Pulse {
  linkId: string;
  startedAt: number;
  duration: number;
  color: string;
  /** Travels from the far end towards this machine. */
  reverse: boolean;
}

export interface Arrival {
  machineId: string;
  startedAt: number;
  duration: number;
}

export interface NodeLabel {
  title: string;
  subtitle?: string;
  tone?: 'problem' | 'state';
}

export interface Scene {
  layout: FleetLayout;
  camera: Camera;
  viewport: Viewport;
  time: number;
  palette: MapPalette;
  stars: Star[];
  selectedId: string | null;
  hoverId: string | null;
  focusMachineId: string | null;
  pulses: Pulse[];
  arrivals: Arrival[];
  reducedMotion: boolean;
  labels: Map<string, NodeLabel>;
  ringLabels: Record<MachineGroup, string>;
  /** The page's own font, resolved (a canvas cannot read CSS variables). */
  fontFamily: string;
}

// ---------- Small helpers ----------

export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (!hex) return color;
  const value = Number.parseInt(hex[1], 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${Math.max(0, Math.min(1, alpha))})`;
}

export function mixColor(a: string, b: string, t: number): string {
  const pa = /^#([0-9a-f]{6})$/i.exec(a);
  const pb = /^#([0-9a-f]{6})$/i.exec(b);
  if (!pa || !pb) return a;
  const va = Number.parseInt(pa[1], 16);
  const vb = Number.parseInt(pb[1], 16);
  const channel = (shift: number) => Math.round(((va >> shift) & 255) * (1 - t) + ((vb >> shift) & 255) * t);
  return `#${[channel(16), channel(8), channel(0)].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function hash(text: string): number {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) value = (value * 31 + text.charCodeAt(index)) | 0;
  return Math.abs(value % 1000) / 1000;
}

const sprites = new Map<string, HTMLCanvasElement>();

/** A soft round glow, rendered once per colour and reused. */
function glowSprite(color: string): HTMLCanvasElement {
  const cached = sprites.get(color);
  if (cached) return cached;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, withAlpha(color, 0.95));
    gradient.addColorStop(0.18, withAlpha(color, 0.55));
    gradient.addColorStop(0.45, withAlpha(color, 0.16));
    gradient.addColorStop(1, withAlpha(color, 0));
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  sprites.set(color, canvas);
  return canvas;
}

function drawGlow(context: CanvasRenderingContext2D, color: string, at: Vec, radius: number, alpha = 1): void {
  if (radius <= 0.5 || alpha <= 0.01) return;
  const previous = context.globalAlpha;
  context.globalAlpha = previous * Math.min(1, alpha);
  context.drawImage(glowSprite(color), at.x - radius, at.y - radius, radius * 2, radius * 2);
  context.globalAlpha = previous;
}

const paths = new Map<string, Path2D>();
function glyph(data: string): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  let path = paths.get(data);
  if (!path) {
    path = new Path2D(data);
    paths.set(data, path);
  }
  return path;
}

function drawGlyph(context: CanvasRenderingContext2D, data: string, at: Vec, size: number, color: string): void {
  const path = glyph(data);
  if (!path || size < 6) return;
  context.save();
  context.translate(at.x - size / 2, at.y - size / 2);
  context.scale(size / 24, size / 24);
  context.fillStyle = color;
  context.fill(path, 'evenodd');
  context.restore();
}

let moonSprite: HTMLCanvasElement | null = null;
function moon(): HTMLCanvasElement {
  if (moonSprite) return moonSprite;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#eef2ff';
    context.beginPath();
    context.arc(32, 32, 26, 0, Math.PI * 2);
    context.fill();
    context.globalCompositeOperation = 'destination-out';
    context.beginPath();
    context.arc(44, 22, 23, 0, Math.PI * 2);
    context.fill();
  }
  moonSprite = canvas;
  return canvas;
}

// ---------- Positions while machines fly in ----------

const ARRIVAL_DISTANCE = 1100;

function arrivalPath(target: Vec): { start: Vec; control: Vec } {
  const length = Math.max(1, Math.hypot(target.x, target.y));
  const ux = target.x / length;
  const uy = target.y / length;
  return {
    start: { x: target.x + ux * ARRIVAL_DISTANCE - uy * 420, y: target.y + uy * ARRIVAL_DISTANCE + ux * 420 },
    control: { x: target.x + ux * 380 + uy * 260, y: target.y + uy * 380 - ux * 260 },
  };
}

/** Where each arriving machine is right now, as an offset from its place on the ring. */
export function arrivalOffsets(layout: FleetLayout, arrivals: Arrival[], time: number): Map<string, Vec> {
  const offsets = new Map<string, Vec>();
  for (const arrival of arrivals) {
    const node = layout.byId.get(arrival.machineId);
    if (!node) continue;
    const progress = (time - arrival.startedAt) / arrival.duration;
    if (progress >= 1) continue;
    const eased = easeOutBack(Math.max(0, progress));
    const { start, control } = arrivalPath(node);
    const at = pointOnCurve({ from: start, control, to: node }, Math.min(1.08, eased));
    offsets.set(arrival.machineId, { x: at.x - node.x, y: at.y - node.y });
  }
  return offsets;
}

function displayed(node: { x: number; y: number; machineId: string }, offsets: Map<string, Vec>): Vec {
  const offset = offsets.get(node.machineId);
  return offset ? { x: node.x + offset.x, y: node.y + offset.y } : { x: node.x, y: node.y };
}

// ---------- The sky ----------

function drawSky(context: CanvasRenderingContext2D, scene: Scene): void {
  const { width, height } = scene.viewport;
  const { camera, palette } = scene;
  const sky = context.createRadialGradient(width * 0.5, height * 0.45, 0, width * 0.5, height * 0.5, Math.hypot(width, height) * 0.62);
  sky.addColorStop(0, palette.skyInner);
  sky.addColorStop(1, palette.skyOuter);
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);

  const nebulae: Array<{ x: number; y: number; r: number; alpha: number }> = [
    { x: -520, y: -300, r: 760, alpha: palette.dark ? 0.2 : 0.3 },
    { x: 640, y: 260, r: 680, alpha: palette.dark ? 0.13 : 0.22 },
    { x: 80, y: 620, r: 560, alpha: palette.dark ? 0.07 : 0.12 },
  ];
  nebulae.forEach((nebula, index) => {
    const at = { x: width / 2 + (nebula.x - camera.x * 0.35) * Math.sqrt(camera.zoom) * 0.7, y: height / 2 + (nebula.y - camera.y * 0.35) * Math.sqrt(camera.zoom) * 0.7 };
    drawGlow(context, palette.nebulae[index % palette.nebulae.length], at, nebula.r * (0.55 + Math.sqrt(camera.zoom) * 0.35), nebula.alpha);
  });

  const tile = 960;
  const twinkle = !scene.reducedMotion;
  for (const star of scene.stars) {
    const baseX = (((star.x * tile - camera.x * camera.zoom * star.depth) % tile) + tile) % tile;
    const baseY = (((star.y * tile - camera.y * camera.zoom * star.depth) % tile) + tile) % tile;
    const alpha = star.brightness * palette.starAlpha * (twinkle ? 0.72 + 0.28 * Math.sin(scene.time * 0.0011 * (0.6 + star.phase / 7) + star.phase) : 0.9);
    for (let x = baseX; x < width; x += tile) {
      for (let y = baseY; y < height; y += tile) {
        if (star.size > 1.5) {
          drawGlow(context, '#dbe4ff', { x, y }, star.size * 4, alpha * 0.55);
        }
        context.fillStyle = `rgba(235, 240, 255, ${alpha})`;
        context.fillRect(x - star.size / 2, y - star.size / 2, star.size, star.size);
      }
    }
  }
}

// ---------- Rings and links ----------

function drawRings(context: CanvasRenderingContext2D, scene: Scene, center: Vec): void {
  const { camera, palette } = scene;
  context.save();
  for (const ring of scene.layout.rings) {
    const radius = ring.radius * camera.zoom;
    const color = GROUP_COLORS[ring.group];
    context.lineWidth = Math.max(6, 18 * camera.zoom);
    context.strokeStyle = withAlpha(color, palette.dark ? 0.035 : 0.05);
    context.setLineDash([]);
    context.beginPath();
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
    context.stroke();
    context.lineWidth = 1;
    context.strokeStyle = palette.ring;
    context.setLineDash([2, 7]);
    context.beginPath();
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
    context.stroke();

    if (camera.zoom >= 0.3) {
      const text = `${scene.ringLabels[ring.group].toUpperCase()} · ${ring.count}`;
      context.setLineDash([]);
      context.font = '700 10px ' + scene.fontFamily;
      const width = context.measureText(text).width + 16;
      const at = ringLabelPoint(center, radius, ring.labelAngle, { width, height: 18 }, scene.viewport);
      context.fillStyle = 'rgba(6, 9, 24, 0.66)';
      context.strokeStyle = withAlpha(color, 0.45);
      context.beginPath();
      context.roundRect(at.x - width / 2, at.y - 9, width, 18, 9);
      context.fill();
      context.stroke();
      context.fillStyle = withAlpha(color, 0.95);
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(text, at.x, at.y + 0.5);
    }
  }
  context.restore();
}

const ROUTE_DASH: Record<string, number[]> = { direct: [], local: [], reverse: [7, 6], relay: [2, 6], none: [1, 9] };

function linkAlpha(state: FleetMachineState): number {
  if (state === 'online') return 0.62;
  if (state === 'failed') return 0.5;
  if (state === 'sleeping') return 0.26;
  if (state === 'offline' || state === 'unknown') return 0.16;
  return 0.42;
}

function screenLink(link: MapLink, scene: Scene, offsets: Map<string, Vec>): MapLink {
  const fromNode = scene.layout.byId.get(link.fromId);
  const toNode = scene.layout.byId.get(link.toId);
  const from = fromNode ? displayed(fromNode, offsets) : link.from;
  const to = toNode ? displayed(toNode, offsets) : link.to;
  const shift = { x: to.x - link.to.x, y: to.y - link.to.y };
  const control = { x: link.control.x + shift.x * 0.6, y: link.control.y + shift.y * 0.6 };
  return {
    ...link,
    from: worldToScreen(from, scene.camera, scene.viewport),
    control: worldToScreen(control, scene.camera, scene.viewport),
    to: worldToScreen(to, scene.camera, scene.viewport),
  };
}

function dimFor(scene: Scene, machineId: string): number {
  return scene.focusMachineId && scene.focusMachineId !== machineId && machineId !== scene.layout.centerId ? 0.22 : 1;
}

function drawLinks(context: CanvasRenderingContext2D, scene: Scene, offsets: Map<string, Vec>): Map<string, MapLink> {
  const onScreen = new Map<string, MapLink>();
  const { palette, time } = scene;
  context.save();
  context.lineCap = 'round';
  for (const link of scene.layout.links) {
    const curve = screenLink(link, scene, offsets);
    onScreen.set(link.id, curve);
    const target = scene.layout.byId.get(link.toId);
    if (link.kind === 'swarm') {
      context.globalAlpha = 0.4 * dimFor(scene, target?.machineId ?? '');
      context.strokeStyle = 'rgba(196, 181, 253, 0.55)';
      context.lineWidth = 1;
      context.setLineDash([1.5, 4]);
      context.beginPath();
      context.moveTo(curve.from.x, curve.from.y);
      context.quadraticCurveTo(curve.control.x, curve.control.y, curve.to.x, curve.to.y);
      context.stroke();
      continue;
    }
    if (target?.kind !== 'machine') continue;
    const machine = target.machine;
    const color = machine.state === 'failed' ? '#f87171' : GROUP_COLORS[machineGroup(machine.kind)];
    const gradient = context.createLinearGradient(curve.from.x, curve.from.y, curve.to.x, curve.to.y);
    gradient.addColorStop(0, withAlpha(palette.sunCore, 0.9));
    gradient.addColorStop(1, withAlpha(color, 0.95));
    const selected = scene.selectedId === machine.machineId;
    context.globalAlpha = (selected ? 1 : linkAlpha(machine.state)) * dimFor(scene, machine.machineId);
    context.strokeStyle = gradient;
    context.lineWidth = selected ? 2.4 : 1.5;
    context.setLineDash(ROUTE_DASH[machine.route] ?? []);
    context.lineDashOffset = scene.reducedMotion ? 0 : (machine.route === 'reverse' ? time * 0.012 : -time * 0.012);
    context.beginPath();
    context.moveTo(curve.from.x, curve.from.y);
    context.quadraticCurveTo(curve.control.x, curve.control.y, curve.to.x, curve.to.y);
    context.stroke();
    if (!scene.reducedMotion && machine.state === 'online' && machine.route === 'direct') {
      context.globalAlpha *= 0.65;
      context.strokeStyle = withAlpha('#ffffff', 0.7);
      context.lineWidth = 1.2;
      context.setLineDash([2, 30]);
      context.lineDashOffset = -time * 0.03;
      context.stroke();
    }
  }
  context.restore();
  return onScreen;
}

function drawPulses(context: CanvasRenderingContext2D, scene: Scene, curves: Map<string, MapLink>): void {
  for (const pulse of scene.pulses) {
    const curve = curves.get(pulse.linkId);
    if (!curve) continue;
    const progress = (scene.time - pulse.startedAt) / pulse.duration;
    if (progress < 0 || progress > 1) continue;
    for (let step = 6; step >= 0; step -= 1) {
      const t = progress - step * 0.022;
      if (t < 0) continue;
      const at = pointOnCurve(curve, pulse.reverse ? 1 - t : t);
      const fade = 1 - step / 7;
      drawGlow(context, pulse.color, at, (step === 0 ? 16 : 10) * fade + 3, fade * (step === 0 ? 1 : 0.5));
    }
    const head = pointOnCurve(curve, pulse.reverse ? 1 - progress : progress);
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.arc(head.x, head.y, 2.2, 0, Math.PI * 2);
    context.fill();
  }
}

// ---------- Swarms ----------

function drawSwarm(context: CanvasRenderingContext2D, scene: Scene, swarm: MapSwarmNode, agents: MapAgentNode[], offsets: Map<string, Vec>): void {
  const { camera, viewport, time } = scene;
  const center = worldToScreen(displayed(swarm, offsets), camera, viewport);
  const points = agents.map((agent) => ({ agent, at: worldToScreen(displayed(agent, offsets), camera, viewport) }));
  const selected = scene.selectedId === swarm.id || agents.some((agent) => agent.id === scene.selectedId);
  const hovered = scene.hoverId === swarm.id;
  context.save();
  context.globalAlpha = dimFor(scene, swarm.machineId);

  drawGlow(context, '#8b7cff', center, swarm.r * camera.zoom * 1.9, selected ? 0.42 : 0.2);
  if (selected || hovered) {
    context.strokeStyle = withAlpha('#c4b5fd', selected ? 0.85 : 0.45);
    context.lineWidth = 1.2;
    context.setLineDash([3, 4]);
    context.beginPath();
    context.arc(center.x, center.y, swarm.r * camera.zoom + 8, 0, Math.PI * 2);
    context.stroke();
    context.setLineDash([]);
  }

  const lead = points.find((point) => point.agent.lead);
  const ring = points.filter((point) => !point.agent.lead);
  context.strokeStyle = 'rgba(214, 222, 255, 0.22)';
  context.lineWidth = 1;
  if (ring.length > 2) {
    context.beginPath();
    ring.forEach((point, index) => (index === 0 ? context.moveTo(point.at.x, point.at.y) : context.lineTo(point.at.x, point.at.y)));
    context.closePath();
    context.stroke();
  }
  if (lead) {
    context.strokeStyle = 'rgba(214, 222, 255, 0.34)';
    for (const point of ring) {
      context.beginPath();
      context.moveTo(lead.at.x, lead.at.y);
      context.lineTo(point.at.x, point.at.y);
      context.stroke();
    }
  }

  for (const { agent, at } of points) {
    const color = MEMBER_COLORS[agent.member.state];
    const radius = Math.max(agent.lead ? 3 : 2.2, agent.r * camera.zoom);
    const working = agent.member.state === 'working' && !scene.reducedMotion;
    const beat = working ? 1 + 0.35 * Math.sin(time * 0.006 + hash(agent.id) * 6) : 1;
    drawGlow(context, color, at, radius * 4.2 * beat, agent.member.state === 'stopped' || agent.member.state === 'paused' ? 0.35 : 0.85);
    context.fillStyle = mixColor(color, '#ffffff', 0.45);
    context.beginPath();
    context.arc(at.x, at.y, radius, 0, Math.PI * 2);
    context.fill();
    if (agent.lead || scene.selectedId === agent.id) {
      context.strokeStyle = scene.selectedId === agent.id ? '#ffffff' : 'rgba(255, 255, 255, 0.7)';
      context.lineWidth = scene.selectedId === agent.id ? 2 : 1;
      context.beginPath();
      context.arc(at.x, at.y, radius + 3, 0, Math.PI * 2);
      context.stroke();
    }
    if (agent.member.state === 'failed') {
      context.strokeStyle = 'rgba(248, 113, 113, 0.9)';
      context.lineWidth = 1.4;
      context.beginPath();
      context.arc(at.x, at.y, radius + 4 + (scene.reducedMotion ? 0 : Math.sin(time * 0.008) * 1.5), 0, Math.PI * 2);
      context.stroke();
    }
  }
  context.restore();
}

// ---------- Machines ----------

function machineVisual(machine: FleetMachineView): { color: string; alpha: number } {
  const base = GROUP_COLORS[machineGroup(machine.kind)];
  if (machine.state === 'sleeping') return { color: mixColor(base, '#8a96c4', 0.65), alpha: 0.6 };
  if (machine.state === 'offline' || machine.state === 'unknown') return { color: mixColor(base, '#6b7280', 0.75), alpha: 0.45 };
  if (isBuilding(machine) && machine.state !== 'failed') return { color: mixColor(base, '#c7f9ff', 0.35), alpha: 0.72 };
  return { color: base, alpha: 1 };
}

function drawWaking(context: CanvasRenderingContext2D, at: Vec, radius: number, time: number, still: boolean): void {
  const glow = wakeBrightness(time, still);
  drawGlow(context, STATE_COLORS.waking, at, radius * 3.2 * glow, 0.34 * glow);
  context.lineWidth = 1.4;
  for (const ripple of wakeRipples(time, still)) {
    context.strokeStyle = withAlpha(STATE_COLORS.waking, ripple.alpha);
    context.beginPath();
    context.arc(at.x, at.y, radius * ripple.scale, 0, Math.PI * 2);
    context.stroke();
  }
}

function drawBuilding(context: CanvasRenderingContext2D, machine: FleetMachineView, at: Vec, radius: number, time: number, still: boolean): void {
  if (!isBuilding(machine) || machine.state === 'failed') return;
  const ring = radius + 6;
  context.save();
  context.strokeStyle = withAlpha(STATE_COLORS.creating, 0.45);
  context.lineWidth = 1.4;
  context.setLineDash([3, 4]);
  context.lineDashOffset = still ? 0 : -time * 0.01;
  context.beginPath();
  context.arc(at.x, at.y, ring, 0, Math.PI * 2);
  context.stroke();
  const arc = progressArc(buildProgress(machine.creation.step));
  context.setLineDash([]);
  context.strokeStyle = withAlpha(STATE_COLORS.creating, 0.95);
  context.lineWidth = 2.6;
  context.lineCap = 'round';
  context.beginPath();
  context.arc(at.x, at.y, ring, arc.start, arc.end);
  context.stroke();
  context.restore();
}

function drawMachine(context: CanvasRenderingContext2D, scene: Scene, node: MapMachineNode, offsets: Map<string, Vec>): void {
  const { camera, viewport, time, palette } = scene;
  const machine = node.machine;
  const at = worldToScreen(displayed(node, offsets), camera, viewport);
  const isThis = node.ring < 0;
  const radius = Math.max(isThis ? 15 : 8, node.r * camera.zoom);
  const selected = scene.selectedId === node.id;
  const hovered = scene.hoverId === node.id;
  const { color, alpha } = isThis ? { color: palette.sunCore, alpha: 1 } : machineVisual(machine);
  const still = scene.reducedMotion;
  context.save();
  context.globalAlpha = alpha * dimFor(scene, node.machineId);

  if (isThis) {
    const breathe = still ? 1 : 1 + 0.04 * Math.sin(time * 0.0016);
    drawGlow(context, palette.sunEdge, at, radius * 5.2 * breathe, 0.42);
    drawGlow(context, palette.sunCore, at, radius * 3.6 * breathe, 0.75);
    if (!still) {
      for (let index = 0; index < 3; index += 1) {
        const angle = time * 0.00035 * (index % 2 ? -1 : 1) + (index * Math.PI * 2) / 3;
        const orbit = radius * 1.55;
        drawGlow(context, '#ffffff', { x: at.x + Math.cos(angle) * orbit, y: at.y + Math.sin(angle) * orbit }, 6, 0.75);
      }
    }
  } else {
    const breathe = still ? 1 : 1 + 0.07 * Math.sin(time * 0.0012 + hash(node.id) * 6);
    const haloColor = machine.state === 'failed' ? '#f87171' : color;
    drawGlow(context, haloColor, at, radius * 3.4 * breathe, machine.state === 'online' ? 0.62 : 0.38);
  }

  if (machine.state === 'failed') {
    const swell = still ? 0 : Math.sin(time * 0.005) * 3;
    drawGlow(context, '#ef4444', at, radius * 4.4 + swell * 3, 0.5);
    context.strokeStyle = 'rgba(248, 113, 113, 0.92)';
    context.lineWidth = 2;
    context.beginPath();
    context.arc(at.x, at.y, radius + 6 + swell, 0, Math.PI * 2);
    context.stroke();
  }

  const body = context.createRadialGradient(at.x - radius * 0.35, at.y - radius * 0.4, radius * 0.1, at.x, at.y, radius);
  if (isThis) {
    body.addColorStop(0, '#ffffff');
    body.addColorStop(0.35, mixColor(palette.sunCore, '#ffffff', 0.35));
    body.addColorStop(1, palette.sunEdge);
  } else {
    body.addColorStop(0, mixColor(color, '#ffffff', 0.55));
    body.addColorStop(0.6, color);
    body.addColorStop(1, mixColor(color, '#0b1020', 0.45));
  }
  context.fillStyle = body;
  context.beginPath();
  context.arc(at.x, at.y, radius, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = 'rgba(255, 255, 255, 0.42)';
  context.lineWidth = 1.2;
  context.stroke();

  drawGlyph(context, isThis ? THIS_GLYPH : KIND_GLYPHS[machine.kind], at, radius * (isThis ? 1.1 : 1.08), isThis ? 'rgba(255, 255, 255, 0.95)' : 'rgba(8, 11, 26, 0.74)');

  if (machine.state === 'waking') drawWaking(context, at, radius, time, still);
  drawBuilding(context, machine, at, radius, time, still);

  if (isTransition(machine.state) && machine.state !== 'waking' && !isBuilding(machine)) {
    const start = still ? 0 : time * 0.005;
    context.strokeStyle = withAlpha(STATE_COLORS[machine.state], 0.95);
    context.lineWidth = 2.2;
    context.lineCap = 'round';
    context.beginPath();
    context.arc(at.x, at.y, radius + 6, start, start + Math.PI * 1.25);
    context.stroke();
  }

  if (machine.state === 'sleeping') {
    const size = Math.max(9, radius * 0.72);
    context.globalAlpha = Math.min(1, context.globalAlpha * 1.5);
    context.drawImage(moon(), at.x + radius * 0.55, at.y - radius * 1.25, size, size);
    context.fillStyle = 'rgba(230, 236, 255, 0.85)';
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    for (let index = 0; index < 3; index += 1) {
      const phase = still ? index / 3 : ((time / 1700) + index / 3) % 1;
      const fade = still ? 0.8 : Math.sin(phase * Math.PI);
      context.globalAlpha = fade * 0.9 * dimFor(scene, node.machineId);
      context.font = `700 ${8 + index * 2}px ${scene.fontFamily}`;
      context.fillText('z', at.x + radius * 1.05 + phase * 10 + index * 3, at.y - radius * 1.35 - phase * 16 - index * 4);
    }
    context.globalAlpha = alpha * dimFor(scene, node.machineId);
  }

  if (selected || hovered) {
    context.strokeStyle = selected ? palette.selection : 'rgba(255, 255, 255, 0.45)';
    context.lineWidth = selected ? 2 : 1.2;
    context.beginPath();
    context.arc(at.x, at.y, radius + (selected ? 10 : 7), 0, Math.PI * 2);
    context.stroke();
    if (selected) {
      drawGlow(context, '#ffffff', at, radius * 2.4, 0.18);
    }
  }
  context.restore();
}

// ---------- Labels ----------

type LabelSize = 'machine' | 'swarm' | 'agent';
interface LabelBox { left: number; top: number; right: number; bottom: number }

const TITLE_SIZE: Record<LabelSize, number> = { machine: 13, swarm: 11.5, agent: 10.5 };

function labelLines(label: NodeLabel, size: LabelSize): { title: string; subtitle: string | null } {
  return { title: truncate(label.title, size === 'machine' ? 26 : 24), subtitle: label.subtitle ? truncate(label.subtitle, 40) : null };
}

/** The screen box a label covers, with or without its second line. */
function labelBox(context: CanvasRenderingContext2D, label: NodeLabel, at: Vec, scene: Scene, size: LabelSize, withSubtitle: boolean): LabelBox {
  const { title, subtitle } = labelLines(label, size);
  const titleSize = TITLE_SIZE[size];
  context.font = `${size === 'agent' ? 600 : 700} ${titleSize}px ${scene.fontFamily}`;
  let width = context.measureText(title).width;
  let height = titleSize + 2;
  if (withSubtitle && subtitle) {
    context.font = `600 ${size === 'machine' ? 11 : 10}px ${scene.fontFamily}`;
    width = Math.max(width, context.measureText(subtitle).width);
    height += titleSize + 1;
  }
  return { left: at.x - width / 2 - 3, top: at.y - 1, right: at.x + width / 2 + 3, bottom: at.y + height };
}

const overlaps = (box: LabelBox, others: LabelBox[]) => others.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top);

function drawLabel(context: CanvasRenderingContext2D, label: NodeLabel, at: Vec, scene: Scene, size: LabelSize, alpha: number, box: LabelBox, withSubtitle = true): void {
  const { title, subtitle } = labelLines(label, size);
  context.save();
  context.globalAlpha = alpha;
  if (size === 'machine') {
    context.fillStyle = scene.palette.labelBackdrop;
    context.beginPath();
    context.roundRect(box.left - 3, box.top - 2, box.right - box.left + 6, box.bottom - box.top + 4, 7);
    context.fill();
  }
  context.textAlign = 'center';
  context.textBaseline = 'top';
  context.shadowColor = 'rgba(0, 0, 0, 0.75)';
  context.shadowBlur = 6;
  const titleSize = TITLE_SIZE[size];
  context.font = `${size === 'agent' ? 600 : 700} ${titleSize}px ${scene.fontFamily}`;
  context.fillStyle = scene.palette.label;
  context.fillText(title, at.x, at.y);
  if (withSubtitle && subtitle) {
    context.font = `600 ${size === 'machine' ? 11 : 10}px ${scene.fontFamily}`;
    context.fillStyle = label.tone === 'problem' ? '#fca5a5' : scene.palette.labelSoft;
    context.fillText(subtitle, at.x, at.y + titleSize + 3);
  }
  context.restore();
}

/** Which label wins a spot when two would overlap: this machine, the chosen one, machines with a problem, then inner rings. */
function labelRank(node: MapNode, scene: Scene): number {
  if (node.kind === 'machine' && node.ring < 0) return 0;
  if (node.id === scene.selectedId) return 1;
  if (node.kind === 'machine') return (node.machine.state === 'failed' || node.machine.problem ? 2 : 3) + node.ring * 0.01;
  return node.kind === 'swarm' ? 4 : 5;
}

/**
 * Names under machines, swarms and agents, as many as fit: a label that would cover another one drops its second line,
 * and if that is not enough it waits until the user zooms in. This machine and the chosen node always keep theirs.
 */
function drawLabels(context: CanvasRenderingContext2D, scene: Scene, offsets: Map<string, Vec>): void {
  const { camera, viewport } = scene;
  const detail = levelOfDetail(camera.zoom);
  const wanted: Array<{ node: MapNode; label: NodeLabel; at: Vec; size: LabelSize; alpha: number }> = [];
  for (const node of scene.layout.nodes) {
    const label = scene.labels.get(node.id);
    if (!label) continue;
    const at = worldToScreen(displayed(node, offsets), camera, viewport);
    const alpha = dimFor(scene, node.machineId);
    if (node.kind === 'machine') {
      const isThis = node.ring < 0;
      if (!detail.machineLabels && !isThis && scene.selectedId !== node.id) continue;
      const radius = Math.max(isThis ? 15 : 8, node.r * camera.zoom);
      wanted.push({ node, label, at: { x: at.x, y: at.y + radius + (node.machine.state === 'failed' ? 14 : 10) }, size: 'machine', alpha });
    } else if (node.kind === 'swarm') {
      if (!detail.swarmLabels && scene.selectedId !== node.id) continue;
      const belowAgents = detail.agentLabels ? 22 : 0;
      wanted.push({ node, label, at: { x: at.x, y: at.y + node.r * camera.zoom + 8 + belowAgents }, size: 'swarm', alpha: alpha * 0.95 });
    } else if (detail.agentLabels || scene.selectedId === node.id) {
      wanted.push({ node, label, at: { x: at.x, y: at.y + Math.max(3, node.r * camera.zoom) + 5 }, size: 'agent', alpha: alpha * 0.9 });
    }
  }
  wanted.sort((a, b) => labelRank(a.node, scene) - labelRank(b.node, scene));
  const machines = scene.layout.nodes.filter((node): node is MapMachineNode => node.kind === 'machine' && node.ring >= 0).map((node) => {
    const at = worldToScreen(displayed(node, offsets), camera, viewport);
    const radius = Math.max(8, node.r * camera.zoom);
    return { id: node.id, box: { left: at.x - radius, top: at.y - radius, right: at.x + radius, bottom: at.y + radius } };
  });
  const placed: LabelBox[] = [];
  const blocked = (box: LabelBox, own: string) => overlaps(box, placed) || overlaps(box, machines.filter((machine) => machine.id !== own).map((machine) => machine.box));
  for (const entry of wanted) {
    const always = labelRank(entry.node, scene) < 2;
    const full = labelBox(context, entry.label, entry.at, scene, entry.size, true);
    if (!blocked(full, entry.node.id)) {
      placed.push(full);
      drawLabel(context, entry.label, entry.at, scene, entry.size, entry.alpha, full);
      continue;
    }
    const short = labelBox(context, entry.label, entry.at, scene, entry.size, false);
    if (!always && blocked(short, entry.node.id)) continue;
    placed.push(short);
    drawLabel(context, entry.label, entry.at, scene, entry.size, entry.alpha, short, false);
  }
}

// ---------- Arrivals ----------

function drawArrivals(context: CanvasRenderingContext2D, scene: Scene): void {
  for (const arrival of scene.arrivals) {
    const node = scene.layout.byId.get(arrival.machineId);
    if (!node || node.kind !== 'machine') continue;
    const progress = (scene.time - arrival.startedAt) / arrival.duration;
    const color = GROUP_COLORS[machineGroup(node.machine.kind)];
    if (progress < 1) {
      const { start, control } = arrivalPath(node);
      for (let step = 1; step <= 14; step += 1) {
        const t = easeOutBack(Math.max(0, progress - step * 0.018));
        const at = worldToScreen(pointOnCurve({ from: start, control, to: node }, Math.min(1.08, t)), scene.camera, scene.viewport);
        drawGlow(context, color, at, 18 * (1 - step / 15), 0.7 * (1 - step / 15));
      }
    } else if (progress < 1.7) {
      const burst = (progress - 1) / 0.7;
      const at = worldToScreen(node, scene.camera, scene.viewport);
      const radius = node.r * scene.camera.zoom;
      context.save();
      context.globalAlpha = 1 - burst;
      context.strokeStyle = color;
      context.lineWidth = 2.5;
      context.beginPath();
      context.arc(at.x, at.y, radius + burst * radius * 3.2, 0, Math.PI * 2);
      context.stroke();
      for (let index = 0; index < 12; index += 1) {
        const angle = (index / 12) * Math.PI * 2 + hash(node.id);
        const distance = radius + burst * radius * (2.4 + (index % 3) * 0.6);
        drawGlow(context, index % 2 ? '#ffffff' : color, { x: at.x + Math.cos(angle) * distance, y: at.y + Math.sin(angle) * distance }, 7, 1);
      }
      context.restore();
    }
  }
}

/** Paints one frame of the map. */
export function drawScene(context: CanvasRenderingContext2D, scene: Scene): void {
  const offsets = arrivalOffsets(scene.layout, scene.arrivals, scene.time);
  drawSky(context, scene);
  const center = worldToScreen({ x: 0, y: 0 }, scene.camera, scene.viewport);
  drawRings(context, scene, center);
  const curves = drawLinks(context, scene, offsets);
  if (!scene.reducedMotion) drawPulses(context, scene, curves);

  const agentsBySwarm = new Map<string, MapAgentNode[]>();
  for (const node of scene.layout.nodes) {
    if (node.kind !== 'agent') continue;
    const list = agentsBySwarm.get(node.swarmNodeId) ?? [];
    list.push(node);
    agentsBySwarm.set(node.swarmNodeId, list);
  }
  for (const node of scene.layout.nodes) {
    if (node.kind === 'swarm') drawSwarm(context, scene, node, agentsBySwarm.get(node.id) ?? [], offsets);
  }
  const machines = scene.layout.nodes.filter((node): node is MapMachineNode => node.kind === 'machine');
  for (const node of [...machines].reverse()) drawMachine(context, scene, node, offsets);
  if (!scene.reducedMotion) drawArrivals(context, scene);
  drawLabels(context, scene, offsets);
}

/** The minimap: every machine as a dot and the part of the map in view as a frame. */
export function drawMinimap(context: CanvasRenderingContext2D, scene: Scene, size: Viewport, transform: MinimapTransform): void {
  context.clearRect(0, 0, size.width, size.height);
  const center = worldToMinimap({ x: 0, y: 0 }, transform);
  context.save();
  context.strokeStyle = 'rgba(200, 212, 255, 0.14)';
  context.lineWidth = 1;
  for (const ring of scene.layout.rings) {
    context.beginPath();
    context.arc(center.x, center.y, ring.radius * transform.scale, 0, Math.PI * 2);
    context.stroke();
  }
  for (const node of scene.layout.nodes) {
    if (node.kind === 'agent') continue;
    const at = worldToMinimap(node, transform);
    const color = node.kind === 'swarm'
      ? '#c4b5fd'
      : node.ring < 0
        ? scene.palette.sunCore
        : node.machine.state === 'failed' ? '#f87171' : GROUP_COLORS[machineGroup(node.machine.kind)];
    context.fillStyle = color;
    context.globalAlpha = node.kind === 'machine' && (node.machine.state === 'sleeping' || node.machine.state === 'offline') ? 0.5 : 1;
    context.beginPath();
    context.arc(at.x, at.y, node.kind === 'swarm' ? 1.6 : node.ring < 0 ? 3.6 : 2.6, 0, Math.PI * 2);
    context.fill();
    if (scene.selectedId === node.id) {
      context.strokeStyle = '#ffffff';
      context.beginPath();
      context.arc(at.x, at.y, 5, 0, Math.PI * 2);
      context.stroke();
    }
  }
  context.globalAlpha = 1;
  const frame = viewportOnMinimap(scene.camera, scene.viewport, transform);
  context.fillStyle = 'rgba(255, 255, 255, 0.06)';
  context.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(frame.minX, frame.minY, frame.maxX - frame.minX, frame.maxY - frame.minY, 3);
  context.fill();
  context.stroke();
  context.restore();
}

/** Whether a node is drawn as a planet (used by the list to mirror the map). */
export function isMachineNode(node: MapNode): node is MapMachineNode {
  return node.kind === 'machine';
}

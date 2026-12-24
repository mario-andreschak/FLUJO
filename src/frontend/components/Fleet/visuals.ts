import type { FleetEvent, FleetMachineKind, FleetMachineState, FleetSwarmMemberState } from '@/shared/types/fleet';
import { machineGroup, type MachineGroup } from './layout';

/** One colour per place a machine runs; the same colour on the map, the list and the badges. */
export const GROUP_COLORS: Record<MachineGroup, string> = {
  desktop: '#fcc95c',
  docker: '#3b9eff',
  modal: '#7fee64',
  runpod: '#b38bff',
  fly: '#ff7ab8',
};

export function machineColor(kind: FleetMachineKind): string {
  return GROUP_COLORS[machineGroup(kind)];
}

/** Glyphs in a 24×24 box, drawn on the map (Path2D) and in the page (inline SVG). */
export const KIND_GLYPHS: Record<FleetMachineKind, string> = {
  desktop: 'M4 4.5h16A1.5 1.5 0 0 1 21.5 6v10a1.5 1.5 0 0 1-1.5 1.5h-5.6l.9 2h1.7V21H7v-1.5h1.7l.9-2H4A1.5 1.5 0 0 1 2.5 16V6A1.5 1.5 0 0 1 4 4.5zm.5 2v9h15v-9h-15z',
  server: 'M5 3.5h14A1.5 1.5 0 0 1 20.5 5v4A1.5 1.5 0 0 1 19 10.5H5A1.5 1.5 0 0 1 3.5 9V5A1.5 1.5 0 0 1 5 3.5zm0 10h14a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19v-4A1.5 1.5 0 0 1 5 13.5zM6.5 6v2h2.5V6H6.5zm0 10v2h2.5v-2H6.5z',
  docker: 'M2.6 11.6h17.6c.6-1.5 1.8-2.2 2.6-2.4-.4-.9-1.4-1.4-2.5-1.2-.2-1.1-.9-1.9-1.7-2.3l-.4.6c.6.7.8 1.6.6 2.6H2.6c-.3 2.7.6 5.4 2.9 7 1.7 1.1 3.8 1.5 5.9 1.4 3.8-.2 7.1-2.1 8.8-5.7zM4.8 8.6h2.3v2.1H4.8zm3 0h2.3v2.1H7.8zm3 0h2.3v2.1h-2.3zm3 0h2.3v2.1h-2.3zm-6-2.9h2.3v2.1H7.8zm3 0h2.3v2.1h-2.3zm0-2.9h2.3v2.1h-2.3z',
  modal: 'M2.4 17.5 8 6.5h3.7L6.1 17.5H2.4zm7.1 0 5.6-11h3.7l-5.6 11H9.5zm-.6-11h3.7l3.1 5.9-1.9 3.6-4.9-9.5z',
  runpod: 'M12 2.3 20.6 7.3v9.4L12 21.7l-8.6-5V7.3L12 2.3zm0 4.4-4.8 2.8v5.1l4.8 2.8 4.8-2.8V9.5L12 6.7z',
  fly: 'M12 2.4c4 0 7.1 3 7.1 6.9 0 3.3-2.5 6.2-4.7 7.8l-.9 2.3H10.5l-.9-2.3C7.4 15.5 4.9 12.6 4.9 9.3c0-3.9 3.1-6.9 7.1-6.9zm-1.6 18.2h3.2v1.6h-3.2v-1.6z',
};

/** Glyph of the FLUJO in the middle. */
export const THIS_GLYPH = 'M12 2.8 14.1 9.9 21.2 12l-7.1 2.1L12 21.2l-2.1-7.1L2.8 12l7.1-2.1L12 2.8z';

export const STATE_COLORS: Record<FleetMachineState, string> = {
  online: '#4ade80',
  offline: '#7c8599',
  sleeping: '#9aa7c7',
  waking: '#fbbf24',
  starting: '#fbbf24',
  creating: '#67e8f9',
  stopping: '#fbbf24',
  deleting: '#fb923c',
  failed: '#f87171',
  unknown: '#94a3b8',
};

export type StateTone = 'success' | 'info' | 'warning' | 'error' | 'default';

export function stateTone(state: FleetMachineState): StateTone {
  if (state === 'online') return 'success';
  if (state === 'failed') return 'error';
  if (state === 'waking' || state === 'starting' || state === 'creating' || state === 'stopping' || state === 'deleting') return 'warning';
  if (state === 'sleeping') return 'info';
  return 'default';
}

/** States in which the machine is on its way somewhere (a spinning arc on the map). */
export function isTransition(state: FleetMachineState): boolean {
  return state === 'waking' || state === 'starting' || state === 'creating' || state === 'stopping' || state === 'deleting';
}

export const MEMBER_COLORS: Record<FleetSwarmMemberState, string> = {
  working: '#4ade80',
  waiting: '#fbbf24',
  idle: '#93c5fd',
  paused: '#a1a1aa',
  failed: '#f87171',
  stopped: '#71717a',
  done: '#c4b5fd',
  unknown: '#94a3b8',
};

export function memberTone(state: FleetSwarmMemberState): StateTone {
  if (state === 'working') return 'success';
  if (state === 'failed') return 'error';
  if (state === 'waiting') return 'warning';
  if (state === 'done') return 'info';
  return 'default';
}

export function pulseColor(event: FleetEvent): string {
  if (event.problem || event.kind === 'problem') return '#fb7185';
  if (event.kind === 'swarm') return '#c4b5fd';
  if (event.kind === 'copy' || event.kind === 'in-step' || event.kind === 'change') return '#fde68a';
  if (event.kind === 'machine.reachable') return '#4ade80';
  return '#67e8f9';
}

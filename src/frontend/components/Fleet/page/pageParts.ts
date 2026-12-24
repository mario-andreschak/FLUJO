import type { Matter } from '@/shared/types/chatPage';
import type { FleetEvent, FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import type { OpenWindow } from '../openMachine';
import type { FleetActionRunner } from '../useFleetAction';
import type { FleetEventListener } from '../useFleetOverview';
import type { Opened } from './useMachinesAddress';
import type { UnlessUndone } from './useUnlessUndone';

/** What the parts of the page share. */
export interface PageParts {
  thisMachine: FleetMachineView;
  machines: readonly FleetMachineView[];
  teams: readonly FleetSwarmSummary[];
  /** Oldest first. */
  events: readonly FleetEvent[];
  subscribe: (listener: FleetEventListener) => () => void;
  actions: FleetActionRunner;
  unlessUndone: UnlessUndone;
  nameOf: (machineId: string) => string | null;
  /** What waits for the person on a machine. */
  mattersOf: (machineId: string) => readonly Matter[];
  open: (opened: Opened, part?: string) => void;
  close: () => void;
  refresh: (options?: { fresh?: boolean }) => Promise<unknown>;
  /** One quiet line at the top of the page. */
  say: (text: string) => void;
  openWindow: OpenWindow;
}

import type { ConversationListItem } from '@/shared/types/chatPage';
import type { FleetEvent, FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import type { OpenWindow } from '../openMachine';
import type { FleetActionRunner } from '../useFleetAction';
import type { FleetEventListener } from '../useFleetOverview';
import type { Shown } from './machineWords';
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
  /** The chats of a machine that wait for the person. */
  waitingOn: (machineId: string) => readonly ConversationListItem[];
  /** Until then the details show nothing that the chats that wait would push away. */
  isWaitingKnown: boolean;
  /** What a machine does now; while it was told to do something here, that. */
  stateOf: (machine: FleetMachineView) => Shown;
  hrefOf: (opened: Opened) => string;
  open: (opened: Opened, part?: string) => void;
  /** Closes the details of something that is gone. */
  leave: (id: string) => void;
  /** Answers whether the machines could be read. */
  refresh: (options?: { fresh?: boolean }) => Promise<boolean>;
  /** One quiet line at the top of the page. */
  say: (text: string) => void;
  openWindow: OpenWindow;
}

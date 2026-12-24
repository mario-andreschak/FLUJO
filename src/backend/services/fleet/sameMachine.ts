import type { FleetMachineView } from '@/shared/types/fleet';

/** What a machine says about itself, without the times that are different on every answer. */
export function lasting({ lastSeenAt: _seen, routes: _routes, slowDescriptionAt: _slow, ...view }: FleetMachineView) {
  return view;
}

export const isSameMachine = (one: FleetMachineView, other: FleetMachineView): boolean =>
  JSON.stringify(lasting(one)) === JSON.stringify(lasting(other));

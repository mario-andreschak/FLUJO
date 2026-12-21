import type { FleetInvite, FleetLinkRecord, FleetLinkRequest, FleetScope } from '@/shared/types/fleet';
import { FleetError } from './errors';

/** Owner: #1883 (fleet core). Replaced by the real store; these signatures are the contract other parts build on. */

export async function listLinks(): Promise<FleetLinkRecord[]> {
  return [];
}

export async function getLink(machineId: string): Promise<FleetLinkRecord | null> {
  void machineId;
  return null;
}

export async function createInvite(options: { address?: string; ttlMinutes?: number; scopes?: FleetScope[] } = {}): Promise<FleetInvite> {
  void options;
  throw FleetError.of('INTERNAL', 'Fleet invites are not built yet.');
}

export async function linkWithInvite(request: FleetLinkRequest & { managed?: FleetLinkRecord['managed'] }): Promise<FleetLinkRecord> {
  void request;
  throw FleetError.of('INTERNAL', 'Fleet linking is not built yet.');
}

export async function updateLink(machineId: string, change: (link: FleetLinkRecord) => FleetLinkRecord): Promise<FleetLinkRecord> {
  void machineId; void change;
  throw FleetError.of('NOT_LINKED', 'This machine is not linked.');
}

export async function unlink(machineId: string): Promise<void> {
  void machineId;
}

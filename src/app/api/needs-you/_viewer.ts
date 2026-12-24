import { decideRouteAccess } from '@/backend/services/accounts/access';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import { loadEnabledAccounts } from '@/backend/services/accounts/store';
import { linkedMachineCaller } from '@/backend/services/fleet/fleetCaller';
import type { MatterViewer } from '@/backend/services/pendingInputs/matterNews';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** Whether this person may use every workspace: with several people only an admin. */
export async function mayUseEveryWorkspace(): Promise<boolean> {
  const route = { kind: 'admin', workspace: null, workspaceAction: 'edit' } as const;
  return decideRouteAccess(await loadEnabledAccounts(), currentAccountPrincipal(), route, Date.now()).allowed;
}

/** Whether this person may use the linked machines, as on the Machines page: at this computer or behind its sign-in, and with several people only an admin. */
async function mayUseMachines(request: Request): Promise<boolean> {
  if (linkedMachineCaller() || assertLocalRequest(request, { strictLoopback: true, ownerGate: true })) return false;
  return mayUseEveryWorkspace();
}

/** Which open matters the person behind this request sees and answers. A linked machine never reaches the machines this one is linked with. */
export async function matterViewer(request: Request): Promise<MatterViewer> {
  return {
    personas: assertLocalRequest(request, { strictLoopback: true }) === null,
    machines: await mayUseMachines(request),
  };
}

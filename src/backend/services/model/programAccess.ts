import { mayStartHostProgram, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import { isHostedCustomer } from '@/backend/services/security/hostedCustomer';

export interface ProgramAccess {
  /** AIs may run through Claude Code, Codex or Antigravity on this computer. */
  programs: boolean;
  /** They may use the sign-in of this computer, and this person may sign in on it. */
  signIn: boolean;
}

/** What the current person may do with the AI programs of the computer FLUJO runs on. */
export async function programAccess(): Promise<ProgramAccess> {
  const programs = !isHostedCustomer() && await mayStartHostProgram();
  return { programs, signIn: programs && await mayUseComputerSignIn() };
}

import type { BesideMember } from 'flujo-factory/team';

/** A member reads what another one handed in. The board finds it only by its own id, which it seldom shows. */

type BoardReader = Pick<BesideMember, 'call'>;
interface HandedIn { taskId: string; candidate?: { id: string; manifestRef?: string } | null }

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const withoutKind = (ref: string): string => ref.replace(/^sha256:/, '');

export const readsHandIn = (toolName: string, args: Record<string, unknown>): boolean =>
  toolName === 'factory_candidate_files' || (toolName === 'factory_workflow' && args.action === 'packet');

/** Reads a hand-in that is named by its id, its task or the checksum the board shows for it. */
export async function readHandIn(board: BoardReader, toolName: string, { taskId, ...args }: Record<string, unknown>): Promise<unknown> {
  let problem = 'Say with candidateId which hand-in you mean.';
  if (isText(args.candidateId)) {
    try {
      return await board.call(toolName, args);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      if (!/candidate not found/i.test(problem)) throw error;
    }
  }
  const { tasks }: { tasks: HandedIn[] } = await board.call('factory_workflow', { action: 'list' });
  const handedIn = tasks.flatMap(({ taskId: task, candidate }) => candidate ? [{ task, id: candidate.id, ref: withoutKind(candidate.manifestRef ?? '') }] : []);
  const names = [args.candidateId, taskId].filter(isText).map(withoutKind);
  const meant = handedIn.find(({ task, ref }) => names.includes(task) || names.includes(ref));
  if (meant) return board.call(toolName, { ...args, candidateId: meant.id });
  const known = handedIn.map(({ task, id }) => `candidateId "${id}" (task ${task})`).join(', ');
  throw new Error(`${problem} ${known ? `Handed in now: ${known}.` : 'Nothing is handed in now.'}`);
}

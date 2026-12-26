import type { BesideMember, BesideTeam } from 'flujo-factory/team';
import { looksLikeText } from '@/shared/chatAttachments/formats';
import type { UltrateamHandIn, UltrateamView } from '@/shared/types/ultrateam';
import { createLogger } from '@/utils/logger';

/** What the members of a team handed in, read from its board. */

const log = createLogger('backend/services/ultrateam/handIn');

/** What a person or an AI is shown of it at once; longer files are named. */
export const SHOWN_CHARACTERS = 60_000;

type BoardReader = Pick<BesideMember, 'call'>;

export async function readBoardFile(root: BoardReader, candidateId: string, filePath: string): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for (let offset = 0; ;) {
    const read = await root.call('factory_candidate_files', { candidateId, path: filePath, offset });
    pieces.push(Buffer.from(read.base64, 'base64'));
    if (read.done) return Buffer.concat(pieces);
    offset = read.nextOffset;
  }
}

export async function boardFiles(root: BoardReader, candidateId: string): Promise<string[]> {
  const paths: string[] = [];
  for (let after: number | null = 0; after !== null;) {
    const page: { files?: Array<{ path: string }>; next?: number | null } = await root.call('factory_candidate_files', { candidateId, after });
    paths.push(...(page.files ?? []).map((file) => file.path));
    after = page.next ?? null;
  }
  return paths;
}

/** Adds to one task of the view what was handed in for it last: the words of the member, and each file with its text. */
export async function addHandIn(view: UltrateamView, team: BesideTeam, taskId: string): Promise<void> {
  const task = [...view.tasks, ...(view.takenBack ?? [])].find((one) => one.taskId === taskId);
  if (!task?.handedIn) return;
  const root = team.supervisor();
  const { candidate } = await root.call('factory_workflow', { action: 'get', taskId });
  if (!candidate) return;
  const handIn: UltrateamHandIn = { summary: String(candidate.summary ?? '').trim(), files: [] };
  let shown = 0;
  for (const path of await boardFiles(root, candidate.id)) {
    const bytes = shown < SHOWN_CHARACTERS ? await readBoardFile(root, candidate.id, path).catch((error) => {
      log.warn('A file that was handed in could not be read; the task shows its name', { taskId, path, error });
      return undefined;
    }) : undefined;
    const text = bytes && looksLikeText(bytes) && shown + bytes.length <= SHOWN_CHARACTERS ? bytes.toString('utf8') : undefined;
    shown += text?.length ?? 0;
    handIn.files.push({ path, ...(text === undefined ? {} : { text }) });
  }
  task.handIn = handIn;
}

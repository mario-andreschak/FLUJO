import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { fleetReadDenied } from '@/app/api/fleet/_access';
import { matterViewer } from '@/app/api/needs-you/_viewer';
import { followPages } from '@/backend/execution/flow/chatPageWindow';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { areConversationIds, openChats } from '@/backend/execution/flow/conversationList';
import {
  createExecutionStream, executionStreamAdmission, executionStreamCapacityResponse, EXECUTION_SSE_HEADERS,
} from '@/backend/execution/flow/engine/executionStream';
import { followChanges } from '@/backend/services/changes/changeFeed';
import { followFleet } from '@/backend/services/fleet/followFleet';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { assertLocalRequest } from '@/utils/http/localRequest';

export const dynamic = 'force-dynamic';

/**
 * The page says within about five seconds that FLUJO cannot be reached, so the signs of life come closer together than
 * that where somebody listens for it.
 */
const PING_EVERY_MS = { withChanges: 2_000, without: 15_000 };
const isNumber = (value: string) => /^(?:-1|\d{1,16})$/.test(value);

/**
 * The one stream of all windows of a browser. Its words are described in `src/shared/types/chatPage.ts`. `chat` stands
 * once for each chat they show, each followed by its `from`, which is empty while its copy is not read yet; a chat this
 * person may not see is left out. With `changes=too` it also says which other parts of the workspace changed
 * (`src/shared/types/changes.ts`), and with `changes=only` it leaves out the chats. `fleet` adds what happens on the
 * linked machines, after the event it names. While the keys are locked it still says what changed, because that is how
 * a window hears that they are open, and `hello` names what it leaves out until then.
 */
async function GET_handler(request: NextRequest) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const { searchParams } = request.nextUrl;
  const changes = searchParams.get('changes');
  const locked = changes === 'only' ? null : await assertUnlocked({ openai: true, toRead: true });
  if (locked && changes === null) return locked;
  const viewer = await matterViewer(request);
  const ids = searchParams.getAll('chat');
  const froms = searchParams.getAll('from');
  const asked = { list: searchParams.get('list') ?? '', matters: searchParams.get('matters') ?? '' };
  if ([...Object.values(asked), ...froms].some(value => value !== '' && !isNumber(value)) || (ids.length > 0 && !areConversationIds(ids))) {
    return NextResponse.json({ error: 'The stream does not know this list or chat.' }, { status: 400 });
  }
  if (changes !== null && changes !== 'only' && changes !== 'too') {
    return NextResponse.json({ error: 'The stream says changes only, or changes too.' }, { status: 400 });
  }
  const numberOf = (value: string | undefined) => value ? Number(value) : undefined;
  const open = ids.length > 0 && !locked ? await openChats(viewer.personas) : undefined;
  const page = changes === 'only' || locked ? undefined : {
    viewer, list: numberOf(asked.list), matters: numberOf(asked.matters),
    chats: ids.map((id, at) => ({ id, from: numberOf(froms[at]) })).filter(({ id }) => !open!.isHidden(id)),
  };
  const isFleetLocked = searchParams.has('fleet') && await assertUnlocked() !== null;
  const leftOut = [...(locked ? ['page' as const] : []), ...(isFleetLocked ? ['fleet' as const] : [])];
  const fleet = searchParams.has('fleet') && !isFleetLocked && !await fleetReadDenied(request) ? searchParams.getAll('fleet').filter(Boolean) : undefined;
  const release = executionStreamAdmission.reserve();
  if (!release) return executionStreamCapacityResponse();
  const stream = createExecutionStream(request.signal, release,
    () => ({ nextSeq: touchConversationsInIndex([]) }),
    async session => {
      await followPages(page, { leftOut, pingEvery: changes ? PING_EVERY_MS.withChanges : PING_EVERY_MS.without }, session);
      if (changes) followChanges(session);
      if (fleet) await followFleet(fleet, session);
    });
  return new Response(stream, { headers: EXECUTION_SSE_HEADERS });
}

export const GET = withWorkspaceRoute(GET_handler);

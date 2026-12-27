/** Work that lasts goes on for the person who set it going, whoever or whatever wakes it up. */
import fs from 'node:fs';
import path from 'node:path';
import { continueWorkOf, currentAccountPrincipal, currentStarter, runForAutomationStarter, runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { mutateAccounts } from '@/backend/services/accounts/store';
import { unusableTests } from '@/backend/services/ultrateam/teamGates';
import { runWithWorkspace } from '@/utils/workspace';
import { accountsFixture, ids, people } from './fixtures';
import { useTemporaryDataDir } from './helpers';

describe('work that goes on', () => {
  it('is for the one who began it when somebody else, or nobody, lets it go on', () => {
    expect(continueWorkOf({ startedBy: ids.cleo }, currentStarter)).toBe(ids.cleo);
    expect(runWithAccountPrincipal(people.admin, () => continueWorkOf({ startedBy: ids.cleo }, currentStarter))).toBe(ids.cleo);
    expect(runForAutomationStarter(ids.ben, () => continueWorkOf({}, currentStarter))).toBe(ids.ben);
  });

  it('keeps the sign-in of the person who began it while that person is there', () => {
    expect(runWithAccountPrincipal(people.cleo, () => continueWorkOf({ startedBy: ids.cleo }, currentAccountPrincipal))).toBe(people.cleo);
  });
});

/** Everything that can bring words into work that is under way, and how it asks whose work that is. */
const WAYS_INTO_RUNNING_WORK: Readonly<Record<string, { asks: RegExp; in?: string } | { needsNoQuestion: string }>> = {
  'src/app/v1/chat/conversations/[conversationId]/inject/route.ts': { asks: /isForSomebodyElse\(whoseWorkNow\(\), sharedState\)/ },
  'src/backend/execution/flow/chatDelivery.ts': { asks: /isForSomebodyElse\(\{ startedBy: sentBy, linkedMachine \}, state\)/ },
  'src/backend/execution/flow/subflowCommunication.ts': { needsNoQuestion: 'agents of the same work among themselves' },
  'src/backend/execution/meeting/MeetingEngine.ts': { asks: /isFromSomebodyElse\(run, wish\)\) return undefined/ },
  'src/backend/execution/meeting/chatConsult.ts': { asks: /isForSomebodyElse\(isFor, chat\) \? 'waiting'/ },
  'src/backend/services/enduringAgents/personaDispatcher.ts': {
    asks: /candidate\.mailboxItem\.startedBy === startedBy/, in: 'src/backend/services/enduringAgents/activityRuntime.ts',
  },
  'src/backend/services/scheduler/eventSteering.ts': { asks: /isForSomebodyElse\(whoseWorkNow\(\), live\)/ },
  'src/app/v1/meetings/[meetingId]/private-notes/route.ts': { needsNoQuestion: 'a note no agent reads' },
  'src/backend/execution/meeting/meetingTeams.ts': { needsNoQuestion: 'FLUJO says that a team did not start' },
  'src/backend/execution/meeting/room/roomDelivery.ts': { needsNoQuestion: 'FLUJO says who is not there, before the meeting begins' },
  'src/backend/services/ultrateam/meetingSink.ts': {
    asks: /\(meeting\) => meetingEngine\.worksForSomebodyElse\(meeting, whoseSavedWork\(record\)\)/,
  },
  'src/backend/services/ultrateam/chatDelivery.ts': { asks: /isForSomebodyElse\(whoseSavedWork\(record\), live\)/ },
};

describe('words of somebody else', () => {
  const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

  it('never enter work under way without the question whose work it is', () => {
    const ways = fs.readdirSync(path.join(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })
      .map(file => `src/${file.replaceAll(path.sep, '/')}`)
      .filter(file => /\.tsx?$/.test(file) && !file.endsWith('/steeringInbox.ts') && /\benqueueSteeringMessage\(|\bmeetingEventBus\.emit\(/.test(read(file)));
    const unknown = ways.filter(file => !(file in WAYS_INTO_RUNNING_WORK));
    if (unknown.length) {
      throw new Error('These files bring words into work that is under way. That work has the rights of the person it is done for, so ask '
        + '`isForSomebodyElse` and let words of somebody else wait for work of their own. '
        + `Then add the file to WAYS_INTO_RUNNING_WORK: ${unknown.join(', ')}`);
    }
    expect(ways.sort()).toEqual(Object.keys(WAYS_INTO_RUNNING_WORK).sort());
    for (const [file, way] of Object.entries(WAYS_INTO_RUNNING_WORK)) if ('asks' in way) expect(read(way.in ?? file)).toMatch(way.asks);
  });
});

describe('the work of a team', () => {
  let restore: () => Promise<void>;
  beforeEach(async () => {
    ({ restore } = await useTemporaryDataDir());
    await mutateAccounts(() => accountsFixture());
  });
  afterEach(() => restore());

  it.each([[ids.anna, false], [ids.ben, true]])('reads a project folder of the computer only for somebody who may: %s', async (person, may) => {
    const refusal = await runWithWorkspace('sales-ws', () => runForAutomationStarter(person, () => (
      unusableTests('factory_verification', { action: 'capture', cwd: '/somewhere' }))));
    expect(refusal === undefined).toBe(may);
  });
});

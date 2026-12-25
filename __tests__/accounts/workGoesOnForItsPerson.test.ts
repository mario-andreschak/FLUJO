/** Work that lasts goes on for the person who set it going, whoever or whatever wakes it up. */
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

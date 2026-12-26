import { whyItAsks } from '@/frontend/components/approvals/words';
import type { AskedCall } from '@/shared/types/approval';
import { wordsIn } from '../frontend/automations/automations';

const asks = (asked: Partial<AskedCall>) => whyItAsks(wordsIn('en').t, { tool: 'delete', reason: 'deleteForGood', ...asked });

it.each([
  [{ about: 'Alt/Vertrag A.txt', lost: { count: 1, isWhole: false } }, 'This can delete Alt/Vertrag A.txt for good.'],
  [{ about: 'Alt/Vertrag A.txt', lost: { count: 4, isWhole: false } }, 'This can delete 4 files for good, for example Alt/Vertrag A.txt.'],
  [{ about: 'Alt', lost: { count: 4, isWhole: true } }, 'This can delete the folder Alt with everything in it for good.'],
])('says how much would be lost: %j', (asked, words) => {
  expect(asks(asked)).toContain(words);
});

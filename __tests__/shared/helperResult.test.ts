/** A helper hands its result to an AI under a note. The note is for the AI alone. */
import { asResultOfHelper, withoutHelperNotes } from '@/shared/utils/helperResult';

it('takes the notes about helpers away and leaves every other word', () => {
  const found = asResultOfHelper('"Look it up"', 'Three invoices are open.\n\n[1] Miller');
  expect(withoutHelperNotes(found)).toBe('Three invoices are open.\n\n[1] Miller');
  expect(withoutHelperNotes(`Here it is:\n\n${found}`)).toBe('Here it is:\n\nThree invoices are open.\n\n[1] Miller');
  expect(withoutHelperNotes(asResultOfHelper('"Look it up"', ''))).toBe('');
  expect(withoutHelperNotes('[↩ back](https://example.org) is a link')).toBe('[↩ back](https://example.org) is a link');
});

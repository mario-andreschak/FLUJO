/** One line that says what an answer was about, in words and not in the signs of its tables and headings. */
import { plainLineOf } from '@/shared/utils/lineOf';

const table = '| Month | Planned | Spent |\n| --- | ---: | ---: |\n| January | 1,200 € | 1,184 € |';

it.each([
  [`I checked everything.\n\n## Monday meeting\n\n${table}\n\nAll is **fine**.`, 'I checked everything. All is fine.'],
  [`# Monday meeting\n\n${table}`, 'Monday meeting'],
  [table, 'Month Planned Spent January 1,200 € 1,184 €'],
  ['- [Offer](https://example.com)\n- `Bill`', 'Offer Bill'],
  ['---\n', undefined],
])('says %j as %j', (answer, line) => {
  expect(plainLineOf(answer)).toBe(line);
});

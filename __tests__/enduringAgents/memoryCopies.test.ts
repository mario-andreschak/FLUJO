import { findCopies, notesAlike } from '@/backend/services/enduringAgents/memoryCopies';

const notesOf = (...contents: string[]) => contents.map((content, index) => ({ id: `note-${index}`, content }));
const contents = (notes: readonly { content: string }[]) => notes.map(({ content }) => content);

describe('notes that may say it already', () => {
  it.each([
    ['English', "The user's flour supplier is Hollmann Mill, and they deliver on Tuesdays.", 'Flour supplier is Hollmann Mill, who deliver on Tuesdays.'],
    ['German', 'Mehllieferant ist die Mühle Hollmann, Lieferung dienstags.', 'Die Mühle Hollmann liefert das Mehl immer dienstags.'],
    ['Spanish', 'Es alérgico a las avellanas.', 'El usuario es alérgico a la avellana.'],
    ['a changed fact', 'Flour supplier Hollmann Mill delivers on Wednesdays.', 'Flour supplier Hollmann Mill delivers on Tuesdays.'],
  ])('are found: %s', (_, content, noted) => {
    expect(contents(notesAlike(content, notesOf('The bakery opens at six.', noted)))).toEqual([noted]);
  });

  it('leaves out what is about something else', () => {
    expect(notesAlike('The bakery closes on Mondays.', notesOf(
      'Flour supplier is Hollmann Mill.', 'The user is allergic to hazelnuts.', 'The bakery has three ovens.',
    ))).toEqual([]);
  });
});

describe('copies of one fact', () => {
  it('are one group, and the note that says the most comes first', async () => {
    const full = "The user's flour supplier is Hollmann Mill, and they deliver on Tuesdays. The user asked to remember this.";
    const groups = await findCopies(notesOf(
      'Flour supplier is Hollmann Mill.', full, 'The user is allergic to hazelnuts.', 'Hollmann Mill delivers flour on Tuesdays.',
    ));
    expect(groups.map(contents)).toEqual([[full, 'Hollmann Mill delivers flour on Tuesdays.', 'Flour supplier is Hollmann Mill.']]);
  });

  it.each([
    ['a small number', 'The bakery has 2 ovens.', 'The bakery has 3 ovens now.'],
    ['another number', 'Order 4711 goes to Bremen.', 'Order 4712 goes to Bremen by ship.'],
    ['the opposite', 'The user drinks coffee.', 'The user does not drink coffee.'],
    ['another word', 'The user drinks coffee.', 'The user drinks tea.'],
  ])('are not found where the notes differ in %s', async (_, one, other) => {
    expect(await findCopies(notesOf(one, other))).toEqual([]);
  });

  it('are found among thousands of notes without holding up the rest of FLUJO', async () => {
    let longestPause = 0;
    let before = performance.now();
    const watch = setInterval(() => {
      longestPause = Math.max(longestPause, performance.now() - before);
      before = performance.now();
    }, 1);
    const many = Array.from({ length: 5_000 }, (_, index) => `Customer ${index} orders ${index % 7} loaves of bread`);
    const groups = await findCopies(notesOf(...many, `${many[4_321]} every week`));
    clearInterval(watch);
    expect(groups.map(contents)).toEqual([[`${many[4_321]} every week`, many[4_321]]]);
    expect(longestPause).toBeLessThan(500);
  });
});

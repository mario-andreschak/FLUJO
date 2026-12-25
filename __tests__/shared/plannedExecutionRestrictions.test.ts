import { withStartRestrictions } from '@/shared/types/plannedExecution';

const old = (fields: Record<string, unknown>) => withStartRestrictions({ name: 'Report', ...fields });

it('names all restrictions of an automation that says nothing', () => {
  const plain = { name: 'Report', startRestriction: 'unrestricted', superExclusive: false, emergency: false };
  expect(old({})).toEqual(plain);
  expect(old({ exclusive: false })).toEqual(plain);
});

it('reads the one field of an older FLUJO as the two it stood for, and does not keep it', () => {
  expect(old({ exclusive: true })).toEqual({ name: 'Report', startRestriction: 'exclusive', superExclusive: true, emergency: false });
});

it('believes the fields of today where both are there', () => {
  expect(old({ exclusive: true, startRestriction: 'singleton', superExclusive: false, emergency: true }))
    .toEqual({ name: 'Report', startRestriction: 'singleton', superExclusive: false, emergency: true });
});

import { contradict, findContradicting, statementOf } from '@/backend/services/enduringAgents/memorySimilarity';

const doContradict = (left: string, right: string) => {
  const [a, b] = [statementOf(left), statementOf(right)];
  expect(contradict(b, a)).toBe(contradict(a, b));
  return contradict(a, b);
};

describe('notes that cannot both be true', () => {
  it.each([
    ['English', "Customer Meyer's phone number is 555-1234.", "Customer Meyer's new phone number is now 555-9876."],
    ['English', 'Jim likes coffee.', 'Jim does not like coffee.'],
    ['English', 'The office is open on Sundays.', 'The office is closed on Sundays.'],
    ['English', 'The shipping costs €30.', 'The shipping costs €45.'],
    ['Spanish', 'El teléfono del cliente Meyer es 555 1234.', 'El nuevo teléfono del cliente Meyer es 555 9876.'],
    ['Spanish', 'Ana come carne.', 'Ana no come carne.'],
    ['German', 'Die Telefonnummer von Meyer ist 030 123456.', 'Die neue Telefonnummer von Meyer lautet 030 987654.'],
    ['German', 'Jim trinkt Kaffee.', 'Jim trinkt keinen Kaffee.'],
    ['German', 'Das Backup ist aktiviert.', 'Das Backup ist deaktiviert.'],
    ['French', 'Le numéro du client Meyer est 01 23 45.', 'Le numéro du client Meyer est maintenant 01 99 88.'],
    ['French', 'Ana aime le café.', "Ana n'aime pas le café."],
    ['Italian', 'Il cliente Meyer paga 30 euro.', 'Il cliente Meyer ora paga 45 euro.'],
    ['Italian', 'Ana mangia carne.', 'Ana non mangia mai carne.'],
    ['Portuguese', 'O cliente Meyer paga 30 euros.', 'O cliente Meyer paga agora 45 euros.'],
    ['Portuguese', 'A Ana trabalha no Porto.', 'A Ana não trabalha no Porto.'],
    ['Chinese', '王先生的电话是12345678。', '王先生的新电话是87654321。'],
    ['Chinese', '王先生喜欢咖啡。', '王先生不喜欢咖啡。'],
  ])('%s: %s / %s', (_language, left, right) => {
    expect(doContradict(left, right)).toBe(true);
  });
});

describe('notes that can both be true, or where it is not certain', () => {
  it.each([
    ["Customer Meyer's phone number is 555-1234.", "Customer Schulz's phone number is 555-9876."],
    ['Customer A has a discount of 5 percent.', 'Customer B has a discount of 10 percent.'],
    ['Customer A pays 5 euros.', 'The customer pays 6 euros.'],
    ["The user's son is 5.", "The user's daughter is 7."],
    ["The user's son is 5.", 'The user is 40.'],
    ['Order 4711 is paid.', 'Order 4712 is paid.'],
    ['Customer 17 has 3 employees.', 'Customer 18 has 3 employees.'],
    ['Customer 17 has 3 employees.', 'Customer 18 has 5 employees.'],
    ['In 2023 the revenue was 5 million.', 'In 2024 the revenue was 6 million.'],
    ['Room 12 is not free.', 'Room 13 is free.'],
    ['Ann owes Bob 5 euros.', 'Bob owes Ann 6 euros.'],
    ['Meyer can be reached at +49 30 1234567.', 'Meyer can be reached at 030 1234567.'],
    ['Jim drinks only tea.', 'Jim does not drink only tea at home.'],
    ['The office is not open.', 'The office is closed.'],
    ['Der Kunde Meyer zahlt 30 Euro.', 'Der Kunde Schulz zahlt 45 Euro.'],
    ['El cliente Meyer paga 30 euros.', 'El cliente García paga 45 euros.'],
    ['王先生的电话是12345678。', '李先生的电话是87654321。'],
    ['The user is allergic to hazelnuts.', 'The user is allergic to hazelnuts.'],
    ['!!!', '???'],
  ])('%s / %s', (left, right) => {
    expect(doContradict(left, right)).toBe(false);
  });
});

it('finds the one among 10,000 notes, however old it is, without holding FLUJO up', () => {
  const notes = Array.from({ length: 10_000 }, (_, place) => ({ content: `Customer Number${place}'s phone number is 555-${10_000 + place}.` }));
  const find = () => findContradicting(notes, "Customer Number3's phone number is 555-77777.");
  expect(find()).toEqual([notes[3]]);
  const started = performance.now();
  expect(find()).toEqual([notes[3]]);
  expect(performance.now() - started).toBeLessThan(500);
});

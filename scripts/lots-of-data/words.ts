import type { Dice } from './repeatable';

const LONG_WORD = 'Donaudampfschifffahrtsgesellschaftskapitänsmützenfabrik'.repeat(4).slice(0, 200);

/** Names every list has to cope with. Each kind of thing starts with them; the last two are the same on purpose. */
const HARD_NAMES = [
  LONG_WORD,
  'A',
  'تخطيط رحلة العائلة إلى البحر',
  '🚀🎉👩‍👩‍👧‍👦 Launch party',
  'מכתב לבעל הבית',
  'Ein sehr langer Name, der erklärt, was hier alles passiert, warum es passiert und wer davon wissen muss, bevor es zu spät ist',
  '<b>Not bold</b> & "quoted" \\ {name}',
  'Weekly report',
  'Weekly report',
];

const TOPICS = [
  ['Holiday plans', 'Letter to the landlord', 'Tax return', 'Fix the garden pump', 'Compare three offers', 'Why is the build red?', 'Birthday speech', 'Meeting notes'],
  ['Urlaub an der Nordsee', 'Kündigung schreiben', 'Rechnungen prüfen', 'Übersetzung für Oma', 'Fehler in der Buchhaltung', 'Wochenplan', 'Angebot für Müller & Söhne'],
  ['Presupuesto de la reforma', 'Correo al cliente', 'Resumen del informe', 'Receta para doce personas', 'Plan de entrenamiento'],
  ['Réserver le train', 'Lettre à la mairie', 'Résumé de la réunion', "Cadeau d'anniversaire", 'Devis pour la toiture'],
  ['Controllo delle fatture', 'Ricetta della nonna', 'Viaggio in Sicilia', 'Testo per il sito'],
  ['Reunião de segunda-feira', 'Orçamento da obra', 'Tradução do contrato', 'Lista de compras'],
  ['周末旅行计划', '给房东的信', '整理发票', '网站文案', '会议记录'],
];

const SENTENCES = [
  ['I looked through all of it.', 'Two numbers do not match.', 'The rest is ready to send.', 'Do you want the short or the long version?', 'I would start with the smallest step.'],
  ['Ich habe alles durchgesehen.', 'Zwei Zahlen passen nicht zusammen.', 'Der Rest kann so verschickt werden.', 'Am besten beginnen wir mit dem kleinsten Schritt.'],
  ['He revisado todo.', 'Hay dos cifras que no coinciden.', 'El resto está listo para enviar.', '¿Prefieres la versión corta o la larga?'],
  ["J'ai tout relu.", 'Deux chiffres ne correspondent pas.', "Le reste est prêt à être envoyé.", 'Je commencerais par la plus petite étape.'],
  ['Ho controllato tutto.', 'Due numeri non tornano.', 'Il resto è pronto da inviare.', 'Comincerei dal passo più piccolo.'],
  ['Revi tudo.', 'Dois números não batem.', 'O resto está pronto para enviar.', 'Eu começaria pelo passo mais pequeno.'],
  ['我全部看过了。', '有两个数字对不上。', '其余的可以直接发送。', '建议先从最小的一步开始。'],
];

const BLOCKS = [
  '```ts\nexport function total(rows: Row[]): number {\n  return rows.reduce((sum, row) => sum + row.amount, 0);\n}\n```',
  '| Month | Planned | Spent |\n| --- | ---: | ---: |\n| January | 1,200 € | 1,184 € |\n| February | 1,200 € | 1,407 € |\n| March | 1,350 € | 990 € |',
  '1. Read the letter\n2. Check the date\n   - it is on the second page\n   - the first page has an old one\n3. Answer before Friday',
  '> The offer is valid until the end of the month.\n\nSee https://example.com/a/very/long/address/that/does/not/break/anywhere/because/it/has/no/spaces?and=many&more=things&to=come',
  '```\nerror: could not find the file\n    at read (/home/me/projects/garden/pump/src/controller/with/a/long/path/index.js:120:17)\n```',
];

/** The name of the `index`th thing of its kind. */
export function nameOf(index: number, dice: Dice): string {
  if (index < HARD_NAMES.length) return HARD_NAMES[index];
  const topics = dice.oneOf(TOPICS);
  const topic = dice.oneOf(topics);
  return dice.below(3) === 0 ? `${topic} – ${dice.oneOf(topics)}` : `${topic} ${dice.between(2, 60)}`;
}

/** The same, for kinds the app keeps apart by their name. */
export function ownNameOf(index: number, dice: Dice): string {
  return HARD_NAMES.indexOf(HARD_NAMES[index]) === index ? HARD_NAMES[index] : `${nameOf(HARD_NAMES.length, dice)} (${index + 1})`;
}

export function sentencesOf(count: number, dice: Dice): string {
  const language = dice.oneOf(SENTENCES);
  return Array.from({ length: count }, () => dice.oneOf(language)).join(language === SENTENCES[6] ? '' : ' ');
}

/** An answer as an AI writes it: some with a list, a table or code. */
export function answerOf(dice: Dice): string {
  const parts = Array.from({ length: dice.between(1, 3) }, () => sentencesOf(dice.between(1, 5), dice));
  if (dice.below(4) === 0) parts.splice(1, 0, `## ${nameOf(HARD_NAMES.length, dice)}`, dice.oneOf(BLOCKS));
  return parts.join('\n\n');
}

export function longAnswerOf(characters: number, dice: Dice): string {
  const parts: string[] = [];
  for (let length = 0; length < characters;) {
    const part = answerOf(dice);
    parts.push(part);
    length += part.length + 2;
  }
  return parts.join('\n\n');
}

export const HARD_NAME_COUNT = HARD_NAMES.length;

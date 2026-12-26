import type { MemoryItem } from '@/shared/types/enduringAgent';

interface Language {
  /** Words that change nothing about what is said. */
  small: ReadonlySet<string>;
  negations: ReadonlySet<string>;
  /** Words of a question that say nothing about what is looked for. */
  asking: ReadonlySet<string>;
  /** Words after which a number says how much or which. After any other word it may be a name, as in "order 4711". */
  beforeValue: ReadonlySet<string>;
}

const language = (small: string, negations: string, beforeValue: string, asking: string): Language => ({
  small: new Set(small.split(' ')), negations: new Set(negations.split(' ')),
  beforeValue: new Set(beforeValue.split(' ')), asking: new Set(asking.split(' ')),
});

/** Kept apart, because "son" is a child in one language and "are" in another. English comes last: its "a" and "no" are words of others too. */
const LANGUAGES = [
  language(
    'el la los las un una es son está están era ser estar ha han tiene tienen con de del al ahora actualmente nuevo nueva siempre aún todavía también muy ya puede se en y que su',
    'no nunca jamás ningún ninguno ninguna sin tampoco',
    'es son era está tiene tienen cuesta cuestan paga necesita pesa a las hasta máximo mínimo',
    'qué que cuál cuáles quién quiénes cómo cuándo dónde cuánto cuántos cuánta cuántas por para puedo puede debo debe deber tengo hay yo tú él ella nosotros me mi mis te tu tus nos nuestro nuestra lo le algo sobre sabes o si este esta esto',
  ),
  language(
    'der die das den dem des ein eine einen einem einer eines ist sind war waren sein lautet beträgt hat haben hatte mit von vom zu zum zur jetzt nun derzeit aktuell neu neue neuer neues neuen immer noch auch sehr mehr kann und im in',
    'nicht kein keine keinen keinem keiner keines nie niemals ohne',
    'ist sind war hat haben kostet kosten beträgt lautet zahlt braucht wiegt um bis auf etwa ab mindestens höchstens maximal',
    'was wer wen wem wessen wie wo wann warum wieso welche welcher welches welchen darf dürfen soll sollen sollte muss müssen kann können könnte ich du er sie es wir ihr mich mir dich dir uns mein meine meinen meiner dein deine unser unsere etwas alles über für weißt oder wenn dass dies diese dieser an auf bei als',
  ),
  language(
    'le la les l un une des du est sont était être a ont avait avec de d maintenant actuellement nouveau nouvelle nouvel toujours encore aussi très peut et en au',
    'ne n pas jamais aucun aucune sans non',
    'est sont était a ont coûte coûtent paie pèse à',
    'que quoi quel quelle quels quelles qui comment quand où combien pourquoi puis peux dois doit devoir je tu il elle nous vous on me moi mon ma mes te ton ta tes notre nos votre vos quelque chose sur sais pour ou si ce cette ces dans par qu j c',
  ),
  language(
    'il lo la i gli l un uno una è sono era essere ha hanno aveva con di del della dei al ora adesso attualmente nuovo nuova sempre ancora anche molto può si e in',
    'non mai nessun nessuno nessuna senza',
    'è sono era ha hanno costa costano paga pesa alle fino',
    'che cosa quale quali chi come quando dove quanto quanta quanti quante perché posso puoi devo deve dovere io tu lui lei noi voi mi me mio mia miei mie ti tuo tua tuoi tue ci nostro nostra qualcosa su sai per o se questo questa questi',
  ),
  language(
    'o a os as um uma é são era ser está estão tem têm tinha com de do da dos das no na em ao agora atualmente novo nova sempre ainda também muito pode se e',
    'não nunca jamais nenhum nenhuma sem',
    'é são era está tem têm custa custam paga pesa às até',
    'que quê qual quais quem como quando onde quanto quanta quantos quantas porque posso pode devo deve dever eu tu você ele ela nós me mim meu minha meus minhas te teu tua seu sua nos nosso nossa algo sobre sabe sabes por para ou se este esta isto isso',
  ),
  language(
    'the a an is are was were be been am has have had do does did doing with of to s now currently new always still longer anymore also very can will would should',
    "no not never none neither without cannot isn't aren't wasn't weren't doesn't don't didn't hasn't haven't can't won't wouldn't shouldn't",
    'is are was were be has have had costs cost needs need pays pay earns weighs takes at to until about only maximum minimum least most than',
    'what which who whom whose when where why how must shall should may might could i you he she it we they me my mine your yours his her our their them this that these those there any anything all some something tell know about for on by or if please ever',
  ),
];
const CHINESE = language(
  '的 了 是 在 有 也 很 都 就 会 能 可以 总 总是 一直 现在 目前 新 还',
  '不 没 没有 未 无 从不 从来不 从未 不再',
  '是 为 在 有 到 要 花 付',
  '什么 谁 哪 哪个 哪些 哪里 怎么 怎样 如何 为什么 多少 几 吗 呢 我 你 您 他 她 它 我们 你们 他们 这 那 应该 必须 关于 知道 请',
);

/** The language with most of its own small words in the text. */
export function languageOf(parts: readonly string[], text: string): Language {
  if (HAN.test(text)) return CHINESE;
  const known = parts.map((part) => part.toLocaleLowerCase());
  const fits = LANGUAGES.map(({ small, negations }) => known.filter((word) => small.has(word) || negations.has(word)).length);
  return LANGUAGES[fits.indexOf(Math.max(...fits))];
}

/** Each pair says the opposite. Forms that go together share a pair. */
const OPPOSITES = new Map([
  'allow allows allowed|deny denies denied forbid forbids forbidden', 'enable enables enabled|disable disables disabled',
  'increase increases increased|decrease decreases decreased', 'open|closed', 'present|absent', 'required|optional', 'true|false',
  'like likes love loves|hate hates dislike dislikes', 'active|inactive',
  'permitido permitida|prohibido prohibida proibido proibida', 'abierto abierta|cerrado cerrada', 'activo activa|inactivo inactiva',
  'erlaubt|verboten', 'offen geöffnet|geschlossen', 'aktiv|inaktiv', 'aktiviert|deaktiviert', 'ja|nein',
  'autorisé autorisée permis permise|interdit interdite', 'ouvert ouverte|fermé fermée', 'activé activée|désactivé désactivée',
  'permesso permessa|vietato vietata', 'aperto aperta|chiuso chiusa', 'attivo attiva|disattivato disattivata',
  'aberto aberta|fechado fechada', 'ativo ativa|inativo inativa',
  '允许|禁止', '打开 开启|关闭', '喜欢|讨厌', '启用|禁用',
].flatMap((pair, place) => pair.split('|').flatMap((side, isOther) => (
  side.split(' ').map((word): [string, { pair: number; isOther: boolean }] => [word, { pair: place, isOther: isOther === 1 }])
))));

/** A number with everything that belongs to it: a phone number, a date, a time or an amount. */
const TOKENS = /\+?\d(?:[\d.,:/() -]*\d)?|[\p{L}]+(?:['’]t\b)?|[:=$€£¥]/gu;
const HAN = /\p{scx=Han}/u;

let chinese: Intl.Segmenter | undefined;

/** Chinese has no spaces between its words, and writes "not" into the word it belongs to. */
export function chineseWords(text: string): string[] {
  chinese ??= new Intl.Segmenter('zh', { granularity: 'word' });
  return [...chinese.segment(text)].flatMap(({ segment }) => (
    CHINESE.negations.has(segment) || !/^[不没未无]./.test(segment) ? [segment] : [segment[0], segment.slice(1)]
  ));
}

/** "likes", "liked" and "like" in one form, so "does not like" is the opposite of "likes". */
const withoutEnding = (word: string): string =>
  word.length > 3 ? word.replace(/(?:es|ed|s|e)$/, '').replace(/y$/, 'i') : word;

export interface Statement {
  /** What it is about, word by word, with the place of the last number left open. */
  about: string;
  /** The same without endings. */
  aboutInOneForm: string;
  value?: string;
  isNegated: boolean;
}

export function statementOf(content: string): Statement {
  const text = content.normalize('NFKC');
  const parts = (text.match(TOKENS) ?? []).flatMap((token) => (HAN.test(token) ? chineseWords(token) : [token.replace('’', "'")]));
  const { small, negations, beforeValue } = languageOf(parts, text);
  const about: string[] = [];
  let value: { place: number; digits: string } | undefined;
  let isNegated = false;
  let isOpposite = false;
  let before = '';
  for (const [place, part] of parts.entries()) {
    const word = part.toLocaleLowerCase();
    const opposite = OPPOSITES.get(word);
    const isName = part !== word && place > 0;
    if (/\d/.test(word)) {
      value = beforeValue.has(before) || /^[:=$€£¥]$/.test(before) ? { place: about.length, digits: word.replace(/\D/g, '') } : undefined;
      about.push(`#${word}`);
    } else if (negations.has(word)) {
      isNegated = true;
    } else if (opposite) {
      isOpposite ||= opposite.isOther;
      about.push(`±${opposite.pair}`);
    } else if (/\p{L}/u.test(word) && (isName || !small.has(word))) {
      about.push(isName ? `=${word}` : word);
    }
    if (beforeValue.has(word) || !small.has(word)) before = word;
  }
  if (value) about[value.place] = '#';
  return {
    about: about.join(' ').replaceAll('=', ''),
    aboutInOneForm: about.map((word) => (/^[\p{L}]/u.test(word) ? withoutEnding(word) : word.replace('=', ''))).join(' '),
    ...(value ? { value: value.digits } : {}),
    isNegated: isNegated !== isOpposite,
  };
}

/** The same phone number is written with and without the code of its country. */
function isSameNumber(left: string, right: string): boolean {
  const [shorter, longer] = [left, right].map((digits) => digits.replace(/^0+/, '')).sort((a, b) => a.length - b.length);
  return shorter === longer || (shorter.length >= 6 && longer.endsWith(shorter));
}

/**
 * Whether two notes cannot both be true: they are about the same, word for word, and either only one of them says "not",
 * or they end in another number. One other word can be another customer, so whenever it is not certain the answer is no.
 */
export function contradict(left: Statement, right: Statement): boolean {
  if (!left.about || !right.about) return false;
  const isSameValue = left.value === undefined ? right.value === undefined
    : right.value !== undefined && isSameNumber(left.value, right.value);
  if (isSameValue) return left.isNegated !== right.isNegated && left.aboutInOneForm === right.aboutInOneForm;
  return left.value !== undefined && right.value !== undefined && left.isNegated === right.isNegated && left.about === right.about;
}

const statements = new WeakMap<object, { content: string; statement: Statement }>();

function statementOfNote(note: Pick<MemoryItem, 'content'>): Statement {
  const known = statements.get(note);
  if (known?.content === note.content) return known.statement;
  const statement = statementOf(note.content);
  statements.set(note, { content: note.content, statement });
  return statement;
}

export function findContradicting<Note extends Pick<MemoryItem, 'content'>>(notes: readonly Note[], content: string): Note[] {
  const statement = statementOf(content);
  return notes.filter((note) => contradict(statementOfNote(note), statement));
}

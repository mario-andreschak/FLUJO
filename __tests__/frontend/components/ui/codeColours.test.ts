import { colouredIn } from '@/frontend/components/ui/codeColours';

const coloured = (code: string, language: string) => colouredIn(code, language).map(({ kind, from, to }) => `${kind} ${code.slice(from, to)}`);

it.each([
  ['ts', 'const url = "https://example.com"; // the "page"\n/* over\ntwo */ return 12;',
    ['word const', 'text "https://example.com"', 'comment // the "page"', 'comment /* over\ntwo */', 'word return', 'number 12']],
  ['Python', "def name():  # it's one\n    return 'a # b'", ['word def', "comment # it's one", 'word return', "text 'a # b'"]],
  ['sql', "SELECT id FROM chats -- all\nWHERE name = 'x'", ['word SELECT', 'word FROM', 'comment -- all', 'word WHERE', "text 'x'"]],
  ['rust', "fn first<'a>(text: &'a str) -> char { 'x' }", ['word fn', "text 'x'"]],
  ['json', '{ "a": 1.5, "b": null }', ['text "a"', 'number 1.5', 'text "b"', 'word null']],
  ['yaml', "from: it's # said", ['comment # said']],
  ['css', 'a { width: 12px; color: #fff }', ['number 12px']],
])('colours %s', (language, code, expected) => {
  expect(coloured(code, language)).toEqual(expected);
});

it('leaves everything else as it is', () => {
  expect(colouredIn("Don't return 12 of them", 'text')).toEqual([]);
  expect(colouredIn('const a = 1;', '')).toEqual([]);
});

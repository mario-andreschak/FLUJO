import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as parts from '@mui/material';

const SOURCE = path.join(process.cwd(), 'src');
const HOW_TO_FIX = 'MUI gives no part this class name, so the style never applies. Take the name from its <part>Classes, like alertClasses.colorError.';
const classesOf = (part: string) =>
  (parts as unknown as Record<string, Record<string, string> | undefined>)[`${part[0].toLowerCase()}${part.slice(1)}Classes`] ?? {};

it('styles parts of MUI by names they have', () => {
  const unknown = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(tsx?|css)$/.test(file))
    .flatMap((file) => [...readFileSync(path.join(SOURCE, file), 'utf8').matchAll(/\.Mui([A-Z][A-Za-z]+)-([A-Za-z0-9]+)/g)]
      .filter(([, part, name]) => !(name in classesOf(part)))
      .map(([className]) => `${file}: ${className}. ${HOW_TO_FIX}`));
  expect(unknown).toEqual([]);
});

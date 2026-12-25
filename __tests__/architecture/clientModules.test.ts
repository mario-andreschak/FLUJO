import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

it('marks no code that the server uses too as code of the browser', () => {
  const src = path.resolve(__dirname, '../../src');
  const marked = ['backend', 'shared', 'utils'].flatMap(layer => readdirSync(path.join(src, layer), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file))
    .map(file => path.join(layer, file)))
    .filter(file => {
      const source = readFileSync(path.join(src, file), 'utf8');
      return /^(?:\s|\/\/.*\n)*['"]use client['"]/.test(source) && !/from ['"]react['"]/.test(source);
    });
  expect(marked).toEqual([]);
});

import { stripVTControlCharacters } from 'node:util';

const print = console.log;

/** Next.js introduces itself with `console.log` when it starts. FLUJO says itself where it can be opened; whatever else Next.js says stays. */
console.log = (...said) => {
  if (!/^\s*(▲ Next\.js|- (Local|Network):|✓ (Ready in|Running next\.config))/.test(stripVTControlCharacters(said.join(' ')))) print(...said);
};

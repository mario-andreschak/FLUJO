import { stripVTControlCharacters } from 'node:util';
import { printBesideTheWork } from './terminal-output.mjs';

// This is loaded before anything else in the server (productionNodeArgs in scripts/launch-next.mjs).
printBesideTheWork();

const INTRODUCTION = /^\s*(▲ Next\.js|- (Local|Network):|✓ (Ready in|Running next\.config))/;

/** Next.js introduces itself with `console.log` when it starts. FLUJO says itself where it can be opened; whatever else Next.js says stays. */
console.log = new Proxy(console.log, {
  apply: (print, self, said) => INTRODUCTION.test(stripVTControlCharacters(said.join(' '))) ? undefined : Reflect.apply(print, self, said),
});

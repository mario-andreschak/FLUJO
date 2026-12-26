import { ownTextIn } from '@/shared/ownTexts';
import type { Translator } from './core';

/** A saved text, or the sentence of the person's language when FLUJO wrote it itself. */
export function ownWords<Text extends string | undefined>(text: Text, t: Translator): Text | string {
  const own = ownTextIn(text);
  return own ? t(`own.${own}`) : text;
}

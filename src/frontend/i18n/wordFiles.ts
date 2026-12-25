import type { SupportedLocale } from './locales';
import de from './words/de.words';
import en from './words/en.words';
import es from './words/es.words';
import fr from './words/fr.words';
import it from './words/it.words';
import pt from './words/pt.words';
import zhCN from './words/zh-CN.words';

/** Where a page gets the words of its language. */
export const WORD_FILES: Record<SupportedLocale, string> = { en, es, de, fr, it, pt, 'zh-CN': zhCN };

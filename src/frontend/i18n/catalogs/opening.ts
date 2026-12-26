import type { MessageRow } from '../schema';

/** What stands there before the words of the page are. Every page has it in all languages. Order: en, es, de, fr, it, pt, zh. */
export const openingMessageRows = {
  'shell.loading': ['Opening your workspace', 'Abriendo tu espacio de trabajo', 'Arbeitsbereich wird geöffnet', 'Ouverture de votre espace de travail', 'Apertura dello spazio di lavoro', 'Abrindo seu espaço de trabalho', '正在打开工作区'],
} satisfies Record<string, MessageRow>;

const INSTRUCTIONS = {
  en: 'Speak natural, clear English. Keep replies brief. Do not switch languages without an explicit request.',
  es: 'Conversa siempre en español latinoamericano, claro, natural y cercano, con tono colombiano neutral. No cambies de idioma sin petición explícita.',
  de: 'Sprich immer natürliches, klares Deutsch und duze dein Gegenüber. Antworte kurz. Wechsle die Sprache nur, wenn ausdrücklich darum gebeten wird.',
  fr: 'Parle toujours un français naturel, clair et chaleureux, et tutoie la personne. Réponds brièvement. Ne change pas de langue sans demande explicite.',
  it: 'Parla sempre in un italiano naturale, chiaro e cordiale, dando del tu. Rispondi in breve. Non cambiare lingua senza una richiesta esplicita.',
  pt: 'Converse sempre em português do Brasil, com linguagem natural, clara e acolhedora. Não mude de idioma sem pedido explícito.',
  zh: '始终使用自然、清晰、亲切的普通话交谈。回答要简短。除非对方明确要求，否则不要切换语言。',
};
export const isLocale = value => typeof value === 'string' && Object.hasOwn(INSTRUCTIONS, value);
export const nativeLanguageInstruction = locale => INSTRUCTIONS[isLocale(locale) ? locale : 'en'];

const path = require('node:path');

const MESSAGES = path.join(__dirname, '../src/frontend/i18n/messages.ts');

/**
 * Turns `src/frontend/i18n/words/<language>.words` into the file with all words of that language, for every build and
 * while developing. The words come from the catalogs.
 */
module.exports = async function wordsOfALanguage(language) {
  const { wordsIn } = await this.importModule(MESSAGES);
  return JSON.stringify(wordsIn(language.trim()));
};

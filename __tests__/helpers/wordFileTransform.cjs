const path = require('node:path');

/** Tests see the address of a file with words as a page of the running app does. */
module.exports = {
  process: (_text, file) => ({ code: `module.exports = ${JSON.stringify(`/_next/static/words/${path.parse(file).name}.json?1`)};` }),
};

const PLAIN = /(@jest-environment\s+)jsdom(?![\w./-])/;

export default {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: { description: 'Page tests use the page environment of this repository, not the plain jsdom one.' },
    schema: [],
    messages: {
      plainEnvironment: 'The plain jsdom environment makes every later page test of the same worker slow. Write "@jest-environment ./jest.environment.jsdom.cjs", or no line at all in the folders of JSDOM_TEST_GLOBS (jest.testMatch.mjs); eslint --fix does the first.',
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const found = PLAIN.exec(comment.value);
          if (!found) continue;
          // A comment's value begins after its two opening characters.
          const start = comment.range[0] + 2 + found.index + found[1].length;
          context.report({
            loc: comment.loc,
            messageId: 'plainEnvironment',
            fix: fixer => fixer.replaceTextRange([start, start + 'jsdom'.length], './jest.environment.jsdom.cjs'),
          });
        }
      },
    };
  },
};

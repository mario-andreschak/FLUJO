'use strict';

// jsdom matches every CSS rule of the page for every element a role or name
// query looks at. Its selector engine, nwsapi, keeps the last 1,000 compiled
// rules. MUI pages have more, and going through them in the same order each
// time finds none of them kept, so every rule was compiled again for every
// element: four of the five minutes the Fleet page's tests took.
// This keeps all compiled rules for as long as the page of one test file lives,
// and asks `:has()`, which searches the page, only of elements with the class
// the rule names.
const { createRequire } = require('node:module');

const fromTestEnvironment = createRequire(require.resolve('jest-environment-jsdom'));
const fromJsdom = createRequire(fromTestEnvironment.resolve('jsdom'));
const createSelectorEngine = fromJsdom('nwsapi');

const CLASS_THAT_HAS = /^\.([\w-]+):has\((?:[^()]|\([^()]*\))*\)$/;

require.cache[fromJsdom.resolve('nwsapi')].exports = (host) => {
  const engine = createSelectorEngine(host);
  const compiled = new Map();
  engine.matchResolvers.get = (selector) => compiled.get(selector);
  engine.matchResolvers.set = (selector, resolver) => {
    const required = CLASS_THAT_HAS.exec(selector)?.[1];
    if (required) {
      const [matches] = resolver.factory;
      resolver.factory = [(element, ...rest) => element.classList.contains(required) && matches(element, ...rest)];
    }
    compiled.set(selector, resolver);
  };
  return engine;
};

const { TestEnvironment } = require('jest-environment-jsdom');

/** jsdom has no answer about the screen. Here the person wants less motion, so a window is gone when it closes and does not fade away under the next step of a test. */
module.exports = class PageEnvironment extends TestEnvironment {
  constructor(...settings) {
    super(...settings);
    this.global.matchMedia = (media) => ({
      media,
      matches: media.includes('prefers-reduced-motion'),
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    });
  }
};

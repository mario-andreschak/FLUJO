'use strict';

/**
 * For a test that runs FLUJO's sources in a Node process of its own. After
 * `require('…/helpers/runSources.cjs')` that process can require the TypeScript
 * files of `src`, also by their '@/' names. What one process compiled is kept
 * for the whole test run (jest.globalSetup.cjs), so only the first one pays.
 */
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { createTranspileCache } = require('../enduringAgents/fixtures/personaTranspileCache.cjs');

const root = path.resolve(__dirname, '../..');
const COMMONJS = 1;
const ES2022 = 9;
const compilerOptions = { module: COMMONJS, target: ES2022, esModuleInterop: true };
const kept = process.env.FLUJO_TEST_COMPILED_SOURCES;
const compileWith = (compiler) => kept ? createTranspileCache(compiler, kept)
  : (_kind, fileName, source, options) => compiler.transpileModule(source, { compilerOptions: options, fileName }).outputText;
let compile = compileWith({
  version: require('typescript/package.json').version,
  // Loading the compiler takes longer than reading everything it compiled before.
  transpileModule: (...args) => require('typescript').transpileModule(...args),
});

/** One source file as CommonJS. */
const compileSource = (file) => compile('ts', file, fs.readFileSync(file, 'utf8'), compilerOptions);

// These two packages can only be imported. Compiled sources use require, so the
// first is compiled like the sources and the second is imported beforehand.
const oauthPackage = path.join(path.dirname(path.dirname(require.resolve('typescript/package.json'))), 'mcp-stdio-oauth', 'dist');
const oauthFiles = new Map([
  ['mcp-stdio-oauth/client', path.join(oauthPackage, 'client', 'index.js')],
  ['mcp-stdio-oauth/client/transport', path.join(oauthPackage, 'client', 'transport.js')],
  ['mcp-stdio-oauth/protocol', path.join(oauthPackage, 'protocol', 'index.js')],
]);
const TASK_MODULES = ['@modelcontextprotocol/ext-tasks/core', '@modelcontextprotocol/ext-tasks/core/v2', '@modelcontextprotocol/ext-tasks/client'];

/**
 * Needed before the sources of the engine or of the apps are required. These are hundreds of files, so from here on they
 * are compiled the way Next does it, seven times as fast as with TypeScript itself. What they export cannot be replaced
 * afterwards.
 */
async function importTasksPackage() {
  const next = require('next/dist/build/swc');
  await next.loadBindings();
  compile = compileWith({
    version: `next ${require('next/package.json').version}`,
    transpileModule: (source, { fileName }) => ({ outputText: next.transformSync(source, {
      filename: fileName, jsc: { parser: { syntax: 'typescript' }, target: 'es2022' }, module: { type: 'commonjs' },
    }).code }),
  });
  const modules = new Map(await Promise.all(TASK_MODULES.map(async (name) => [name, await import(name)])));
  const load = Module._load;
  Module._load = function loadImported(request, ...rest) {
    return modules.has(request) ? modules.get(request) : load.call(this, request, ...rest);
  };
}

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveSource(request, ...rest) {
  const file = request.startsWith('@/') ? path.join(root, 'src', request.slice(2)) : oauthFiles.get(request) ?? request;
  return resolveFilename.call(this, file, ...rest);
};
const loadJavaScript = require.extensions['.js'];
require.extensions['.js'] = (module, file) => {
  if (!file.startsWith(oauthPackage + path.sep)) return loadJavaScript(module, file);
  return module._compile(compile('js', file, fs.readFileSync(file, 'utf8'), { ...compilerOptions, allowJs: true }), file);
};
require.extensions['.ts'] = (module, file) => module._compile(compileSource(file), file);

module.exports = { compileSource, importTasksPackage, root };

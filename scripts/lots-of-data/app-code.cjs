'use strict';
// Lets a script run FLUJO's own TypeScript modules from src/, so it writes data the way the app does and keeps working
// when the app changes how it saves something. Use: require('./app-code.cjs').load('@/backend/services/flow').
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..', '..');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  const wanted = request.startsWith('@/') ? path.join(ROOT, 'src', request.slice(2)) : request;
  try {
    return resolve.call(this, wanted, parent, isMain, options);
  } catch (error) {
    if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    return resolve.call(this, wanted, parent, isMain, { ...options, conditions: new Set(['node', 'import', 'module-sync']) });
  }
};
for (const extension of ['.ts', '.tsx']) {
  require.extensions[extension] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, filename);
}

exports.load = (request) => require(request);

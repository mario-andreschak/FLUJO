/**
 * Recognise the most common reasons a local (stdio) MCP server fails to start,
 * from the error text the server printed, so the page Apps can name the real
 * cause and the right fix.
 *
 * Python and Node.js report missing files and missing packages differently:
 *
 * | Cause                    | What the user sees                                         |
 * |--------------------------|------------------------------------------------------------|
 * | Python script missing    | `python: can't open file '…/server.py': [Errno 2] …`       |
 * | Python package missing   | `ModuleNotFoundError: No module named 'fastmcp'`           |
 * | Node.js file missing     | `Error: Cannot find module '/…/index.js'` (MODULE_NOT_FOUND) |
 * | Node.js package missing  | `Error: Cannot find module 'express'` / `Cannot find package` |
 * | Program missing          | `spawn uvx ENOENT`                                         |
 * | Port in use, Node.js     | `Error: listen EADDRINUSE: address already in use :::3000`  |
 * | Port in use, Python      | `[Errno 98] … ('0.0.0.0', 8000): address already in use`    |
 *
 * Two more come from FLUJO itself, and their sentences are made here so that they are recognised.
 *
 * `MODULE_NOT_FOUND` is a Node.js error code; Python never prints it.
 *
 * Pure (no fs, no node `path`) so it runs in the browser.
 */

export type StartupFailureKind =
  | 'pythonScriptMissing'
  | 'pythonPackageMissing'
  | 'nodeFileMissing'
  | 'nodePackageMissing'
  | 'programMissing'
  | 'portInUse'
  | 'folderTooLong'
  | 'packagesInTheWay';

export interface StartupFailureHint {
  kind: StartupFailureKind;
  /** The file path, package or program that could not be found, the port somebody else uses, or the folder that is the trouble. */
  target: string;
}

const PYTHON_SCRIPT_MISSING = /can't open file (['"])((?:\\.|(?!\1).)+)\1: \[Errno 2\]/;
const PYTHON_MODULE_MISSING = /ModuleNotFoundError: No module named (['"])([^'"\r\n]+)\1/;
const PYTHON_RUN_MODULE_MISSING = /^.*python[\w.]*(?:\.exe)?: No module named ([\w.]+)\s*$/im;
const PROGRAM_NOT_FOUND = /\bspawn ([^\r\n]+) ENOENT\b/;
const PORT_IN_USE = /EADDRINUSE\b[^\r\n]*:(\d+)|\[(?:Errno|WinError) (?:48|98|10048)\][^\r\n]*', (\d+)\)/;
const FOLDER_TOO_LONG = /Windows starts programs only in folders with up to \d+ characters\. This one has \d+: ([^\r\n]+)/;
const PACKAGES_IN_THE_WAY = /npx would find the programs in ([^\r\n]+) before the approved ones\./;
const NODE_NOT_FOUND = /Cannot find (module|package) '([^'\r\n]+)'/;

export const folderTooLong = (folder: string, longest: number): string =>
  `Windows starts programs only in folders with up to ${longest} characters. This one has ${folder.length}: ${folder}`;

export const otherPackagesInTheWay = (folder: string): string =>
  `npx would find the programs in ${folder} before the approved ones. Move that folder, or give the app a working folder outside of the one it lies in.`;

function unescapePythonRepr(text: string): string {
  return text.replace(/\\(.)/g, '$1');
}

function isPathSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('\\') ||
    /^[a-zA-Z]:[\\/]/.test(specifier) ||
    specifier.startsWith('file:')
  );
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') && parts.length > 1 ? `${parts[0]}/${parts[1]}` : parts[0];
}

function nodeHint(match: RegExpMatchArray): StartupFailureHint {
  const [, what, specifier] = match;
  if (what === 'package' || !isPathSpecifier(specifier)) {
    return { kind: 'nodePackageMissing', target: packageName(specifier) };
  }
  return { kind: 'nodeFileMissing', target: specifier };
}

/**
 * @returns the first recognised startup failure in `output`, or `null` when the
 *          text matches none of them (the caller then shows its generic message).
 */
export function findStartupFailureHint(output: string | null | undefined): StartupFailureHint | null {
  if (!output) return null;

  const longFolder = output.match(FOLDER_TOO_LONG);
  if (longFolder) return { kind: 'folderTooLong', target: longFolder[1] };

  const packages = output.match(PACKAGES_IN_THE_WAY);
  if (packages) return { kind: 'packagesInTheWay', target: packages[1] };

  const script = output.match(PYTHON_SCRIPT_MISSING);
  if (script) return { kind: 'pythonScriptMissing', target: unescapePythonRepr(script[2]) };

  const pythonModule = output.match(PYTHON_MODULE_MISSING) ?? output.match(PYTHON_RUN_MODULE_MISSING);
  if (pythonModule) {
    return { kind: 'pythonPackageMissing', target: pythonModule[pythonModule.length - 1] };
  }

  const node = output.match(NODE_NOT_FOUND);
  if (node) return nodeHint(node);

  const program = output.match(PROGRAM_NOT_FOUND);
  if (program) return { kind: 'programMissing', target: program[1] };

  const port = output.match(PORT_IN_USE);
  return port ? { kind: 'portInUse', target: port[1] ?? port[2] } : null;
}

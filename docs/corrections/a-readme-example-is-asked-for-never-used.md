# What a README only shows as an example is asked for, and words of its text are never a command

The memory app of modelcontextprotocol/servers started `node` without a file: its README
names an address first, and "node" stood somewhere in the text. An app also started with
`path/to/git/repo`. Only a block of settings with a command says how an app starts. An
example value becomes a value the app needs.

Enforced by:
- `configFromReadme` in `src/utils/mcp/configparse/readme.ts`
- `__tests__/mcp/configparseReadmeFirst.test.ts`

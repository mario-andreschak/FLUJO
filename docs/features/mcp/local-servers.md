# Connect a local MCP server

Open **Apps → Add an app** and paste the command, for example `npx -y @example/server`. For anything a command line does not say, choose **Enter everything myself** and enter the command, its arguments, the values it needs and the folder it starts in. Use an absolute executable path if it is not on the FLUJO server process's PATH.

Check the command outside FLUJO using the same operating-system user and working directory. A stdio server must use stdout for MCP protocol messages; diagnostic logs belong on stderr. Missing Node/Python/uv, incorrect working directories, or human-readable stdout banners are common startup failures.

Open the app and look at what it can do. Try a harmless tool before you give it to an agent. Keep secrets under **What the app needs to know** and use only the required filesystem roots.

Local shell and filesystem processes retain the user's operating-system permissions. Workspace roots organize permitted working locations but should not be treated as strong containment for arbitrary shell commands.

For a server launched locally but accessed over HTTP, follow [launch-and-connect](launch-and-connect.md). For Windows command issues, see [shell diagnostics](bash-shell-diagnostics.md).

## Python servers (for example FastMCP)

A [FastMCP](https://gofastmcp.com) server file such as `server.py` runs over stdio by default (`mcp.run()`). First check that it starts in a terminal:

```bash
uv run --with fastmcp python /absolute/path/to/server.py
```

Stop it once it waits for input; FLUJO starts it itself. Then, in **Apps → Add an app → Enter everything myself**:

- **Command**: only the program, for example `uv`.
- **Arguments**: one line per word: `run`, `--with`, `fastmcp`, `python`, `/absolute/path/to/server.py`. Add more `--with` and package lines before `python` if the server needs other packages.
- **Folder it starts in**: the folder that holds `server.py`.
- Put API keys under **Keys and values**, not in the command.

If the packages are already installed in a virtual environment, set **Command** to that environment's Python (for example `/path/to/.venv/bin/python` or `C:\path\to\.venv\Scripts\python.exe`) and use the path to `server.py` as the only argument.

Press **Try it first** to see whether it starts, then **Add**. When the app says **Works**, open it and try a tool.

## When the app does not start

Python and Node.js report a missing file and a missing package differently. The details of the app say what happened in plain words for these cases and show the program's own error under **What the program wrote**:

| What the program wrote | What it means | Fix |
| --- | --- | --- |
| `python: can't open file '…/server.py': [Errno 2] No such file or directory` | Python started but the script path is wrong. | Correct the `server.py` path under **Arguments**. Prefer an absolute path to a file that exists. |
| `ModuleNotFoundError: No module named 'fastmcp'` | The script started but a package is missing from the Python that ran it. | Install the package into that Python environment (`pip install …`, `uv sync`, or another `--with` row), or set **Command** to the environment's Python. |
| `python: No module named my_server` | `python -m` could not find the module. | Check the module name under **Arguments**, or install the package that provides it. |
| `Error: Cannot find module '/…/dist/index.js'` (`MODULE_NOT_FOUND`) | Node.js could not find the script file. This is a Node.js error; Python never prints it. | Check the file path under **Arguments** and the folder. If a build creates the file, enter its command under **Technical details → Install and update** and press **Install again**. |
| `Error: Cannot find module 'express'` or `Cannot find package 'express'` | A Node.js package is not installed. | Press **Install again** under **Technical details → Install and update**, or run `npm install` in the server's folder. |
| `spawn … ENOENT` or "command not found" | The program in **Command** could not be started, or the folder does not exist. | Put only the program in **Command** and everything else under **Arguments**; use an absolute program path; check that **Folder it starts in** exists. |
| Nothing yet, and the app says **Starting** on the first `uv` or `uvx` start | The package is still downloading. | Wait, or run the command once in a terminal first. |

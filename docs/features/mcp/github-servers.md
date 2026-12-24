# Connect an MCP server from GitHub

Open **Apps → Add an app** and paste the address of the repository. **Download and set up** downloads it, finds out how the app starts, installs and builds it, and adds it. What FLUJO cannot find out by itself you enter under **Enter the rest myself**. Before that, review the repository owner, source, install/build commands, and requested credentials before installation. Package installation and build scripts execute code on the FLUJO host.

Prefer a maintained server with a documented MCP transport and pinned release. Confirm that its runtime exists on the machine running FLUJO. The command, the arguments, the folder and the two commands that install and build it stand under **Technical details** of the app.

When there is a newer version, the app says so and offers **Update**. Files you changed yourself are replaced, and your version is kept in a Git branch named `before-update-…`.

Open the app and try one harmless tool. If the app does not start, its details say why and show what the program wrote; **Let an AI look at it** can find the cause. Check the runtime, the installation output, the folder and the keys rather than installing it again and again.

Avoid storing secrets inside cloned files that might be committed. See [local servers](local-servers.md), [launch-and-connect](launch-and-connect.md), and [workspaces](../workspaces.md) for execution and storage details.

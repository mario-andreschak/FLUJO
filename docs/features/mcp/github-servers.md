# Connect an MCP server from GitHub

Open **Apps → Add an app** and paste the address of the repository. **Download and set up** adds the app at once; FLUJO then downloads it, finds out how it starts, installs and builds it, and starts it. Its row says what is happening. You can close the page or FLUJO: the work goes on, after a restart too. When FLUJO cannot find out how the app starts, the row says so, and you enter the command under **Technical details**. Before that, review the repository owner, source, install/build commands, and requested credentials before installation. Package installation and build scripts execute code on the FLUJO host.

Prefer a maintained server with a documented MCP transport and pinned release. Confirm that its runtime exists on the machine running FLUJO. The command, the arguments, the folder and the two commands that install and build it stand under **Technical details** of the app.

When there is a newer version, the app says so and offers **Update**. Files you changed yourself are replaced, and your version is kept in a Git branch named `before-update-…`. The app is off while it is updated and on again afterwards. When the update does not work, or you press **Stop**, the version before comes back. If that is not possible, for example because the disk is full, the app says **The new version is here but not installed**; **Install now** tries again. Several apps can be updated at once. A chat that needs the app meanwhile says that it waits, and goes on by itself.

Open the app and try one harmless tool. If the app does not start, its details say why and show what the program wrote; **Let an AI look at it** can find the cause. Check the runtime, the installation output, the folder and the keys rather than installing it again and again.

Avoid storing secrets inside cloned files that might be committed. See [local servers](local-servers.md), [launch-and-connect](launch-and-connect.md), and [workspaces](../workspaces.md) for execution and storage details.

# Packages

Routes: `/packages`

A package is one file with agents and everything they need: helpers, AI models, apps by their address, and automations, with keys and private texts left out. Packages have no page of their own. Installing stands in "New agent" → "Install a ready-made agent" or "From a file", sharing in the tab "Share" of an agent and in "Share together" for several. The directory is the online place where people find packages; an account is only needed to publish.

## Sub-features

- `packages-create`: "Export or publish…" (or "Share together" for several agents) opens "Share as a package" with three pages. "What goes in" has the agents already chosen on top, and "Other agents", "AI models", "Apps" and "Automations" folded below to add more; "Next" is always in sight. "What stays here" shows what comes along because it is needed, the keys nobody gets with what each is for, the values others enter themselves and the private texts FLUJO found, with "Look more closely". "Name it and share it" has the name (of the agent, when it is only one), version and text, "Save as a file" and "Publish in the directory".
- `packages-open-file`: "Open an earlier package file" on the first page chooses again what went into it.
- `packages-from-file`: "New agent" → "From a file", or dropping the file on the page Agents, shows a package file somebody gave you in the same window as one from the directory. A file of a newer FLUJO works: this one leaves out the settings it does not know and says at which agents, AIs and apps; when its form is newer, it says to update FLUJO. Apps the agent uses that are neither in the file nor here are named. A different package with the same name gets a number, a newer file of the same package updates it. Several files with the same name never replace one another by accident, also when two FLUJO processes install them together. Several files dropped at once are shown one after the other.
- `packages-account`: "Your account for sharing", folded below the lists, has "Log in", "Sign up", "Continue with GitHub", "Forgot password?" and "Address of the directory". It opens by itself when the page comes back from GitHub. Publishing without an account shows it in the share sheet.
- `packages-browse`: "Search the directory" finds packages, and more of them load while scrolling (or with "Show more"). A click shows what is in it before anything is installed. The own ones have "Take it out of the directory", which asks once because it cannot be undone. Installed is exactly the version that was shown: a package that changed since is not installed and says so.
- `packages-needs-key`: "What it needs from you" asks for the keys of a package. An empty field does not stop the installation: its app waits, shows "Needs a key" on the last page and on Apps, and starts once the key is entered there. A value apps share is named the same way, and its app starts by itself once the value is saved in Settings → "Values apps share".
- `packages-installed`: "Already installed" lists what is there: its agents, AI models, apps, automations, version and day. Under it stand the apps that do not work yet, each with the reason ("Needs <name>", "Does not start", "This address does not exist any more, or it is private") and "Try again" or "Show the app".
- `packages-update`: "Update to <version>" stands on a package the directory has a newer version of. Keys stay ("Already saved. Leave it empty to keep it."), and apps and automations stay on or off. In its agents, automations, apps and AIs only what the package itself changed is taken over, and what the person changed stays. Where both changed the same setting the last page says so under "Yours stays", with "Take the package's" and then "Undo"; for an agent it leads to "Versions", where the one of the package stands. When both connected the steps of an agent in a new way, the agent of the package counts and the person's stands there. What only works together stays together: how an app starts, and which AI an AI model is. An app whose new version cannot be installed stays as it was, the last page says so, and the update is still offered. An automation the new version no longer has is switched off. When the same package is already being installed, updated, deleted or restored, the next change waits until it is finished. A restore brings back every item and its package record in that one turn.
- `packages-uninstall-in-use`: "More for <package>" → "Delete" removes the package at once, with its agents, AI models, apps and automations. A message names what outside the package needs a replacement now and offers "Undo"; "Recently deleted" restores the whole package for 30 days. When the package was installed again meanwhile, the deleted agents, AI models and apps come back beside the new ones.

## How to get to it (user POV)

- "Agents" → "New agent" → "Install a ready-made agent", or "Agents" → "More for this list" → "Ready-made agents".
- Sharing: "Edit" on an agent → "Share" → "Export or publish…". "Choose several" in the list has "Share together".
- On the World page (`/world`): "Explore my world", then "Riverside Market", then "View all" opens it inside the World.
- Open `http://127.0.0.1:<port>/flows?new=package`. `/packages` leads there.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. For sharing also one agent; the built-in "FLUJO" is enough.

- **Open the lists**: `node scripts/flujo-drive.mjs open /packages` → heading "Already installed" and the field "Search the directory", with "Nothing from the directory is installed yet." on a fresh instance.
- **Open the share sheet**: `node scripts/flujo-drive.mjs click "/flows?flow=default-agent-flujo&mode=edit&tab=share" --role button --name "Export or publish…" --then-shot packages-share.png` → "Share as a package" on "What goes in".
- **Find, install and use a package** (needs a local stand-in registry with 45 packages and an app that needs a key; `npm run journey:feature-steps` sets this up): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-install-and-use.json` scrolls down → the next packages load by themselves; searches "weather", opens "Weather package", enters its key and installs → "Weather package is installed."; asks its agent "Weather helper" in a chat → the answer comes from the package's app.
- **Install a package without its key** (needs the same stand-ins): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-needs-key.json` leaves the key empty → the last page and the row on "Apps" say that a key is missing; after entering the key there and pressing "Save" the app says "Works".
- **Update and delete a package** (needs the same stand-ins, with version 1.0.0 installed and 1.1.0 published since): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-update-uninstall.json` clicks "Update to 1.1.0" → the key says "Already saved. Leave it empty to keep it."; afterwards the list shows version 1.1.0 without an update, and the package's app has the new tool "forecast"; "Delete" removes the package with everything it brought.
- **Delete a package something else uses** (needs a package "Feature check helpers" installed from a local stand-in registry, whose agent "Package helper" is asked by an agent "Package user" outside it; `npm run journey:feature-steps` sets this up): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-uninstall-in-use.json` clicks "Delete" once, checks that no question appears and the package is gone, then uses "Undo" to restore the package and its contents.
- **Proof**: a screenshot of the lists, or of the share sheet on its first page.

## Gotchas

- "Next" stays off until something is chosen.
- An automation in which an AI works without an agent goes into the package too, with its instructions and apps. The package names the AI, and whoever installs it chooses one of theirs. An older FLUJO cannot open a package with such an automation.
- An app that exists only on this computer stays out of the package, and so does an AI of a linked computer. The second page names them, and the package is made without them.
- "Search the directory" talks to the online directory. Without internet it says that the directory did not answer and offers "Try again"; everything else works. Do not sign in, sign up or publish during a test run.
- Deleting a package puts one entry for the whole package in the trash; restoring it brings back everything in it. Running chats keep the copy they started with. What the person changed outside the package stays as it is.

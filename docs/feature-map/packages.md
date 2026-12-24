# Packages

Routes: `/packages`

Packages bundle a FLUJO setup (agents, models, tool servers by reference, and planned runs) into one shareable file with secrets kept out. On this page the user builds a package with a step-by-step wizard, browses and installs packages published to the online FLUJO package registry, sees and removes installed packages, and signs in to a registry account, which is only needed for publishing. The menu and the page both call it "Packages".

## Sub-features

- `packages-create`: "Create package" opens the "Create package" wizard with the steps "Select contents", "Resolve & validate", "Secret review", "Metadata" and "Export"; buttons "Next", "Back", "Build" (on "Metadata") and "Cancel" (or "Close" once built).
- `packages-account`: "Package registry account", folded at the bottom of the page (only publishing needs it), with the tabs "Log in" and "Sign up", "Email" and "Password" fields, "Continue with GitHub" and a "Registry URL" setting. It opens by itself when the page comes back from "Continue with GitHub", so the result shows.
- `packages-browse`: "Browse registry" searches published packages; more of them load while scrolling (or with "Load more"), and choosing one opens the install wizard. Packages published under the signed-in account show a "Delete <package name>" button. The wizard installs exactly the version and contents it showed: if the package changed on the registry after the preview, the install stops with "This package changed after you reviewed it" and nothing is installed.
- `packages-needs-key`: the step "Secrets & globals" asks for the keys a package needs. A key left blank does not stop the install: its app is started without it, shows "Needs a key" on the last screen and, when that start failed, on the Apps page, and starts again once the key is entered there.
- `packages-installed`: "Installed packages" lists what is installed, with a search box, "Refresh" and "Uninstall".
- `packages-update`: when the registry has a newer version, the package shows "Update to v<version>". It opens the same wizard. Keys that are saved stay ("Already saved. Leave blank to keep it"), and apps and automations stay on or off. Agents and apps of the package are replaced by the new ones; an app whose new version cannot be installed stays as it was, says so on the last screen, and the package goes on offering the update. An automation the new version no longer has is turned off.
- `packages-uninstall-in-use`: "Uninstall" on a package whose agents or Connected Apps are still used outside it opens "Uninstall “<name>”?" with "Some of this package’s agents or Connected Apps are still used outside it. …". Each agent ("Agent “<name>”") and app ("Connected App “<name>”") gets its own section with the same "Switch to" choices as deleting one agent or app; agents and apps that leave with the package are not offered. "Uninstall" stays off until every place has a choice; "Cancel" removes nothing. Places inside the package (its own automations, its agents calling each other, its agents using its apps) need no choice.

## How to get to it (user POV)

- On a wide window, choose "More" in the top navigation, then "Packages" in the row below (`data-tour="nav-packages"`).
- On a window 1199 px wide or narrower, choose "Open navigation menu", then "Packages".
- On the World page (`/world`): "Explore my world", then "Riverside Market", then "View all" opens this page in a panel inside the World.
- Open `http://127.0.0.1:<port>/packages`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill, and at least one agent so the wizard has something to select.

- **Open the page**: `node scripts/flujo-drive.mjs open /packages` → heading "Packages", "Browse registry", "Installed packages" and the folded "Package registry account".
- **Start the wizard**: `node scripts/flujo-drive.mjs click /packages --role button --name "Create package" --then-shot packages-wizard.png` → the "Create package" dialog on "Select contents".
- **Check installed packages**: `node scripts/flujo-drive.mjs text /packages` → "No packages installed yet." on a fresh instance.
- **Find, install and use a package** (needs a local stand-in registry with 45 packages and an app that needs a key; `npm run journey:feature-steps` sets this up): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-install-and-use.json` scrolls to "Load more" → the next packages load by themselves; searches "weather", opens "Weather package", enters its key and installs → "Installed “Weather package”: …"; asks its agent "Weather helper" in a chat → the answer comes from the package's app.
- **Install a package without its key** (needs the same stand-ins): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-needs-key.json` leaves the key blank → the last screen and the app's card on "Connected Apps" say "Needs a key"; "Enter" on the card opens the settings with the field first; after saving the key the app is connected.
- **Update and uninstall a package** (needs the same stand-ins, with version 1.0.0 installed and 1.1.0 published since): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-update-uninstall.json` clicks "Update to v1.1.0" → the key says "Already saved. Leave blank to keep it"; after "Update package" the list shows v1.1.0 without an update button, and the package's app has the new tool "forecast"; "Uninstall" removes the package with everything it brought.
- **Uninstall a package something else uses** (needs a package "Feature check helpers" installed from a local stand-in registry, whose agent "Package helper" is asked by an agent "Package user" outside it; `npm run journey:feature-steps` sets this up): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-uninstall-in-use.json` clicks "Uninstall" on the package, then "Uninstall" in "Uninstall “Feature check helpers”?" → the same dialog with "Some of this package’s agents or Connected Apps are still used outside it. …" and the section "Agent “Package helper”" with the group "Package user: Agent that calls this one in a step"; "Uninstall" is off until it has a choice. It switches "Package user" to "FLUJO" and uninstalls → "No packages installed yet.", and "Package user" now asks "FLUJO".
- **Proof**: an ARIA snapshot and a screenshot of the Packages page, or of the wizard on its first step.

## Gotchas

- There are two "Create package" buttons (page header and the middle panel); both open the same wizard. The header one has `data-tour="packages-create"`.
- "Next" on "Select contents" stays disabled until something is chosen.
- "Browse registry" talks to the online registry; without internet it shows no results or an error. Do not sign in, sign up or publish during a test run.
- Uninstall changes the places outside the package first and removes its agents and apps last. If something starts using one of them while the dialog is open, the dialog comes back with "Something changed while this was open. …", and anything already removed says so; nothing is left pointing at a removed agent or app.

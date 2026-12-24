# Packages

Routes: `/packages`

Packages bundle a FLUJO setup (agents, models, tool servers by reference, and planned runs) into one shareable file with secrets kept out. On this page the user builds a package with a step-by-step wizard, browses and installs packages published to the online FLUJO package registry, sees and removes installed packages, and signs in to a registry account, which is only needed for publishing. The menu and the page both call it "Packages"; it is marked "Experimental".

## Sub-features

- `packages-create`: "Create package" opens the "Create package" wizard with the steps "Select contents", "Resolve & validate", "Secret review", "Metadata" and "Export"; buttons "Next", "Back", "Build" (on "Metadata") and "Cancel" (or "Close" once built).
- `packages-account`: "Package registry account", folded at the bottom of the page (only publishing needs it), with the tabs "Log in" and "Sign up", "Email" and "Password" fields, "Continue with GitHub" and a "Registry URL" setting. It opens by itself when the page comes back from "Continue with GitHub", so the result shows.
- `packages-browse`: "Browse registry" searches published packages; choosing one opens the install wizard. Packages published under the signed-in account show a "Delete <package name>" button. The wizard installs exactly the version and contents it showed: if the package changed on the registry after the preview, the install stops with "This package changed after you reviewed it" and nothing is installed.
- `packages-installed`: "Installed packages" lists what is installed, with a search box, "Refresh" and "Uninstall".
- `packages-uninstall-in-use`: "Uninstall" removes the package at once without a question. Agents and Connected Apps in the package move to the workspace trash with the package. Places outside it keep working where they can; places that need a choice are marked as needing a replacement. "Undo" is available for 10 seconds, and "More options" → "Recently deleted" can restore the package for 30 days.

## How to get to it (user POV)

- On a wide window, choose "More" in the top navigation, then the "Experimental" tab in the row below, then "Packages" (`data-tour="nav-packages"`).
- On a window 1199 px wide or narrower, choose "Open navigation menu", then "Packages" under the "Experimental" heading.
- On the World page (`/world`): "Explore my world", then "Riverside Market", then "View all" opens this page in a panel inside the World.
- Open `http://127.0.0.1:<port>/packages`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill, and at least one agent so the wizard has something to select.

- **Open the page**: `node scripts/flujo-drive.mjs open /packages` → heading "Packages" with the "Experimental" badge, "Browse registry", "Installed packages" and the folded "Package registry account".
- **Start the wizard**: `node scripts/flujo-drive.mjs click /packages --role button --name "Create package" --then-shot packages-wizard.png` → the "Create package" dialog on "Select contents".
- **Check installed packages**: `node scripts/flujo-drive.mjs text /packages` → "No packages installed yet." on a fresh instance.
- **Uninstall a package something else uses** (needs a package "Feature check helpers" installed from a local stand-in registry, whose agent "Package helper" is asked by an agent "Package user" outside it; `npm run journey:feature-steps` sets this up): `node scripts/flujo-drive.mjs steps /packages --file docs/feature-map/steps/packages-uninstall-in-use.json` clicks "Uninstall" once, checks that no question appears and the package is gone, then uses "Undo" to restore the package and its contents.
- **Proof**: an ARIA snapshot and a screenshot of the Packages page, or of the wizard on its first step.

## Gotchas

- There are two "Create package" buttons (page header and the middle panel); both open the same wizard. The header one has `data-tour="packages-create"`.
- "Next" on "Select contents" stays disabled until something is chosen.
- "Browse registry" talks to the online registry; without internet it shows no results or an error. Do not sign in, sign up or publish during a test run.
- The search boxes have placeholder text but no field label, so `fill --label` cannot find them.
- Package uninstall takes a restorable snapshot before removing the package and its contents. Running work keeps the copy it started with. Outside places are repaired automatically or marked as needing a replacement, and restore puts back the package contents and saved references.

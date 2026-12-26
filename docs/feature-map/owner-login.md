# Owner sign in

Routes: `/owner/login`, `/owner/login?returnTo=<path>`

A plain sign-in page for installations where the operator has set up owner sign-in (for example when FLUJO is reached from other machines), or where sign-in for several people is turned on in Settings → "People". In that multi-user mode the page shows "Sign in to FLUJO" with a name and password instead of the owner credential. The owner pastes an owner credential to sign this browser in, or signs the browser out again. The same page can pair the very first owner, using a one-time local pairing code that the operator prepared on the machine running FLUJO; the new owner credential is then shown once. On a normal local desktop install nobody needs this page.

## Sub-features

- `owner-login-sign-in`: "Access code of the owner" field and "Sign in" button. On success the browser goes to the `returnTo` page, or to `/`.
- `owner-login-sign-out`: "Sign out" button; shows "Signed out." when it worked.
- `owner-login-errors`: status messages such as "This access code is wrong, too old or was taken back.", "This access code does not count here, or FLUJO does not know the address you opened." and "FLUJO does not answer. Check that it is still running."
- `owner-login-pair-first-owner`: "Set up the first owner" section with "One-time code", a confirmation checkbox and "Become the owner"; afterwards "New access code of the owner" and a "I saved the credential…" button.
- `owner-login-account-sign-in`: when sign-in for several people is on: heading "Sign in to FLUJO", "Name" and "Password" fields, "Sign in" and "Sign out" buttons, and the server's plain message when sign-in fails (for example "The name or password is not right."). On success the browser goes to the `returnTo` page, or to `/`.
- `owner-login-account-gate`: when sign-in for several people is on and the browser is signed out, every other page shows "Sign in to open FLUJO." with a "Sign in" link to this page. A signed-in person with no workspace sees "You do not have a workspace yet. Ask an admin to give you one."
- `owner-login-ended`: when the sign-in ends while a page is open, "Your sign-in has ended." covers it with "Name", "Password", "Sign in" and "Copy my text"; after signing in the same page goes on and saves what was typed. A person who may no longer open the workspace reads "You can no longer open <workspace>." with "To my workspace" and "Copy my text"; the page comes back by itself when they may again.
- `owner-login-look-only`: a team viewer opens every page and reads "You can look here. Ask an owner of the team if you want to change something." on top; fields and switches are off.
- `owner-login-gate`: when owner sign-in is required and missing, every other page shows "Sign in as the owner to open this workspace." with an "Owner sign in" link to this page.

## How to get to it (user POV)

- Choose the "Owner sign in" link on the "Sign in as the owner to open this workspace." screen; it returns you to the page you came from after signing in.
- With sign-in for several people turned on, choose the "Sign in" link on the "Sign in to open FLUJO." screen, or "Sign out" in Settings → "People".
- Open `http://127.0.0.1:<port>/owner/login` directly. There is no entry in the navigation.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. A real sign-in needs an instance started with owner sign-in configured and an owner credential; a default throwaway instance has neither, so only the page itself and its refusal can be checked.

- **Open the page**: `node scripts/flujo-drive.mjs open /owner/login` → heading "Owner sign in", the credential field, "Sign in", "Sign out" and the "Set up the first owner" section.
- **Check the refusal**: use `steps /owner/login --file <steps.json>`: fill "Access code of the owner" with a made-up value, click button "Sign in", `expect-text` "not authorized", then `aria` → a status message explains why sign-in was refused.
- **Two people, each in a private workspace** (needs sign-in for several people turned on with two members; `npm run journey:multi-user` sets this up): `node scripts/check-multi-user.mjs --url <throwaway FLUJO> --browser-steps <folder>` checks over HTTP that each person sees only their own workspace and that every kind of request to the other's answers like a workspace that does not exist, then signs Ben in on this page ("Sign in to FLUJO" → his own workspace) and opens Anna's workspace link as Ben → "The workspace “<Anna's workspace>” in this link was not found", with a button that opens his own workspace instead. It turns sign-in off again at the end.
- **Proof**: an ARIA snapshot and a screenshot of the page with the status message.

## Gotchas

- Multi-user sign-in is on only after someone turns it on in Settings → "People". Then the owner credential form is not shown, and every page needs a signed-in person. Turn it off again there before ending a throwaway run, or throw the instance away.
- Owner sign-in is enforced only when the operator configured it before starting FLUJO. A default install that listens only on this computer ("This computer only" in Settings → "Privacy and access") never asks for it.
- An instance that is set to open for other computers while nobody could sign in opens on its own computer only and says so on top of every page. In a container, or once sign-in is turned off while others can reach it, it answers nobody and the page names the command that sets up a sign-in.
- The page follows the app language, looks plain and has no left column, by design: it loads before the rest of the app so it can work before sign-in.
- "Become the owner" stays disabled until a correctly shaped pairing code is pasted and the checkbox is ticked. Pairing works only on a local address and only while no owner exists yet.
- Never paste a real owner credential into a run; the field is cleared after each request, but test values must stay test values.
- After pairing, the new owner credential is shown once and not stored in the browser. If pairing fails after it was saved on the server, the page points to offline recovery instead of trying again.
- On a default throwaway instance any "Sign in" attempt ends with "This access code does not count here, or FLUJO does not know the address you opened." That is the expected refusal, not a bug.

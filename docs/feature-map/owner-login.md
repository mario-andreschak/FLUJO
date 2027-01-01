# Owner sign in

Routes: `/owner/login`, `/owner/login?returnTo=<path>`

The page where somebody signs in to FLUJO, in the colours and the language of FLUJO. It is for a FLUJO where people sign in with a name and a password (Settings → "People"), or where the operator has set up the owner sign-in. Every other page shows the same form at its own address while the browser is not signed in, so nobody has to follow a link first. Whoever may open FLUJO already goes straight on to the page they wanted, so on a normal local desktop install this address opens Start.

## Sub-features

- `owner-login-account-sign-in`: heading "Sign in to FLUJO", "Name", "Password" and "Sign in", which reads "Signing in …" until FLUJO is open. Below the password stands why it did not work ("The name or password is not right."). On success the page that was asked for opens (`returnTo`, or `/`).
- `owner-login-forgotten`: "I forgot my password" opens what to do: an admin sets a new one under Settings → "People", or a command on the computer FLUJO runs on.
- `owner-login-sign-in`: with the owner sign-in, heading "Owner sign in" with "Access code of the owner" and "Sign in". Refusals read "This access code is wrong, too old or was taken back.", "This access code does not count here, or FLUJO does not know the address you opened." and "FLUJO does not answer. Check that it is still running."
- `owner-login-pair-first-owner`: "Set up the first owner" opens "One-time code", a confirmation checkbox and "Become the owner"; afterwards "New access code of the owner" and an "I have kept it…" button.
- `owner-login-sign-out`: "Sign out" is in Settings → "People", for people with accounts and for the owner. This page has none.
- `owner-login-no-workspace`: a signed-in person with no workspace sees "There is no workspace you can open at the moment.", who can help, and "Sign in as someone else".
- `owner-login-ended`: when the sign-in ends while a page is open, "Your sign-in has ended." covers it with "Name", "Password", "Sign in" and "Copy my text"; after signing in the same page goes on and saves what was typed. A person who may no longer open the workspace reads "You can no longer open <workspace>." with "To my workspace" and "Copy my text"; the page comes back by itself when they may again.
- `owner-login-look-only`: a team viewer opens every page and reads "You can look here. Ask an owner of the team if you want to change something." on top; fields and switches are off.
- `keys-locked`: while the saved keys of a workspace are locked, a window over the page says whose they are ("The keys of office are locked"), who can unlock them, and takes the password of the workspace. The menu of the workspaces leads elsewhere, and "Read the chats meanwhile" leaves one line with "Unlock" above the chats. As soon as somebody unlocks the keys, it goes in every window by itself, with nothing lost that was typed.
- `owner-login-people-list-gone`: when sign-in for several people was turned on and the list of people is missing, cannot be read or is not the one used last, every page and this one show "The list of people of this FLUJO is missing" (or "cannot be read", or "This is not the list of people this FLUJO used last") and go on by themselves once the list is back; an open page is covered and keeps what was typed. On the computer FLUJO runs on: the place where the list belongs, "Use this list" for another list, and "Make a new first person". Anywhere else and in Docker: the lines for the terminal of that computer.
- `owner-login-signed-in-before`: people signed in here with an older FLUJO and nothing says so any more: a notice above every page asks "Should people sign in again?" with "Turn on sign-in" and "Leave sign-in off". It is answered once.

## How to get to it (user POV)

- Open any page of a FLUJO that wants a sign-in, or choose "Sign out" in Settings → "People".
- Open `http://127.0.0.1:<port>/owner/login` directly. There is no entry in the navigation.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill with sign-in turned on in Settings → "People". The owner sign-in needs an instance started with it and an owner credential.

- **Open the page**: `node scripts/flujo-drive.mjs open /owner/login` → "What should we do?", because without a sign-in turned on it opens Start. With one: heading "Sign in to FLUJO", "Name", "Password", "Sign in" and "I forgot my password".
- **Check the refusal**: use `steps /owner/login --file <steps.json>`: fill "Name" and "Password" with made-up values, click button "Sign in", `expect-text` "not right", then `aria`.
- **Two people, each in a private workspace** (needs sign-in for several people turned on with two members; `npm run journey:multi-user` sets this up): `node scripts/check-multi-user.mjs --url <throwaway FLUJO> --browser-steps <folder>` checks over HTTP that each person sees only their own workspace and that every kind of request to the other's answers like a workspace that does not exist, then signs Ben in on this page ("Sign in to FLUJO" → his own workspace) and opens Anna's workspace link as Ben → "The workspace “<Anna's workspace>” in this link was not found", with a button that opens his own workspace instead. It turns sign-in off again at the end.
- **The list of people is missing**: `launch --data-dir <folder>`, turn sign-in on, then move `<folder>/accounts` away → every page says so within a few seconds; move it back → the page goes on.
- **Proof**: an ARIA snapshot and a screenshot of the page with the status message.

## Gotchas

- Multi-user sign-in is on only after someone turns it on in Settings → "People". Then the owner credential form is not shown, and every page needs a signed-in person. Turn it off again there before ending a throwaway run, or throw the instance away.
- Owner sign-in is enforced only when the operator configured it before starting FLUJO. A default install that listens only on this computer ("This computer only" in Settings → "Privacy and access") never asks for it.
- An instance that is set to open for other computers while nobody could sign in opens on its own computer only and says so on top of every page. In a container, or once sign-in is turned off while others can reach it, it answers nobody and the page names the command that sets up a sign-in.
- The page has no left column, by design: it loads before the rest of the app so it can work before sign-in. It takes the colours this browser remembers.
- "Become the owner" stays disabled until a correctly shaped pairing code is pasted and the checkbox is ticked. Pairing works only on a local address and only while no owner exists yet.
- Never paste a real owner credential into a run; the field is cleared after each request, but test values must stay test values.
- After pairing, the new owner credential is shown once and not stored in the browser. If pairing fails after it was saved on the server, the page points to offline recovery instead of trying again.

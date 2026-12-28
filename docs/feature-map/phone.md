# FLUJO on the phone

Routes: `/phone`

How FLUJO comes onto a phone: the address to scan, how to put it on the home screen, and what messages need. The switch for messages and the list of phones are in Settings (`settings-phone`).

## Sub-features

- `phone-open`: while only this computer opens FLUJO, "Open FLUJO for the home network" lets the devices at home in. Without a sign-in it asks for one first; afterwards "Start FLUJO again now" does what is left, or a sentence says how where nothing starts FLUJO again by itself. Who may not change that is told whom to ask.
- `phone-scan`: once other devices are let in and have to sign in: the code with the address, the address, which one when there are several, and who gets in. A secure address (the one this page is open at, or one a phone of the person uses) stands first.
- `phone-close`: "Close FLUJO for my home network again", here and under Settings > Privacy and access, in one question: only this computer opens FLUJO then, also without a sign-in when only one person had one, and FLUJO starts again by itself. The other devices say "closed" at once. Turning sign-in off in Settings does the same.
- `phone-home-screen`: the steps for iPhone and iPad and for Android. They name the switch for messages only for a secure address. On a phone only its own steps show.
- `phone-secure`: "For messages: a secure address" leads to the guide, above the steps, unless the chosen address is one.
- `phone-from-home-screen`: opened from the home screen there are no bars of a browser; on an iPhone or iPad "Back" stands beside the menu button. While FLUJO cannot be reached a page says so and goes on by itself.

## How to get to it (user POV)

- Help > "Use FLUJO on your phone", or Settings > Privacy and access > "Use FLUJO on your phone".
- On a computer, a line at the end of Start says it once, after the first chat. Used or closed, it is gone.
- Search Settings for "phone".
- Open `http://127.0.0.1:<port>/phone`.

## Driving it with flujo-drive

Preconditions: a throwaway instance from the verify-flujo skill. It is open for its own computer only, so the code to scan does not show.

- **Look at the page**: `node scripts/flujo-drive.mjs open /phone` → heading "Use FLUJO on your phone", "Open FLUJO for the home network", the steps and "For messages: a secure address".
- **From the home screen, and the messages**: `e2e/features/phone.spec.ts`, which stands in for the maker of the phone and hands a message to the script of the page.

## Gotchas

- A browser takes messages only on its own computer and at addresses with `https`. A test never sends to Google, Apple or Mozilla.
- In a container FLUJO does not know its address in the network; the page then asks to be opened there once.

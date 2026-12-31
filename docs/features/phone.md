# FLUJO on your phone

FLUJO opens on a phone like any other program: from an icon on the home screen, without the bars of the browser. It
also tells the phone when a chat needs you, is finished or could not go on, even while FLUJO is closed there.

FLUJO keeps running on your computer. The phone only shows it, so the computer has to be on.

## Put it on the home screen

1. On the computer, open **Help** and choose **Show me how** under "Use FLUJO on your phone". When only this computer
   opens FLUJO, the button there opens it for the home network. People then have to sign in, and FLUJO asks you to set
   that up first. After that it has to start again once; a button does that too. Chats that are working go on afterwards.
2. Point the camera of the phone at the square and sign in.
3. iPhone and iPad: in Safari tap **Share**, then **Add to Home Screen**. Android: in Chrome tap the three dots, then
   **Add to Home screen**.

The icon always opens the address it was made at. If you also want messages, set up [a secure address](#a-secure-address)
first. If you did it the other way round, open the new address on the phone, sign in there, put FLUJO on the home screen
from there and remove the old icon.

Nothing of FLUJO is stored on the phone but one page, and that only at a secure address: it says that FLUJO cannot be
reached, tries again and goes on by itself. After an update the phone shows the new version the next time you open it.

## Messages

**Settings → Notifications and sound → Tell me on this phone**, on the phone itself. The browser asks only after you
touch the switch.

- You hear "Needs you", "Finished" and "Could not go on" with the name of the chat, never what was said in it. The name
  can be left out as well. "Needs you" also comes for something that has no chat: an agent or app that was deleted
  although an automation needs it, here or on a linked machine.
- A touch opens the chat. Several at once become one message. The number on the icon is what waits for you.
- FLUJO tells you nothing about a chat you have looked at, on whatever device. While you are using FLUJO it waits; what
  you have not looked at by then it tells you as soon as you are gone.
- When somebody answered elsewhere, the message goes away on Android, at the latest when you stop using FLUJO there.
  Apple does not let a program take a message back, so on an iPhone it goes when you open FLUJO.
- Chrome on Android lets a program take messages back only a few times a day. FLUJO therefore takes several back at once,
  or together with the next message. When it was too often, Chrome shows a message of its own, that the page was updated
  in the background. It means nothing and goes when you open FLUJO.
- A choice that could not be saved yet, such as **Without the name of the chat**, says so and is tried again.
- With several people each one hears only of their own chats, and of something deleted that work in one of their workspaces needs. Signing out on the phone ends its messages.
- Every phone stands in the same place in Settings, on all your devices, with **Try it** and **Turn off**.

Google, Apple or Mozilla carry the message, because phones take none from anybody else. It is sealed on your computer
and opened on your phone. What they see is that a message comes, when, and how long it is.

Without internet FLUJO waits and tries again. A message that is no longer true is not sent at all.

## A secure address

Phones take messages only from an address that begins with `https`. The address in your home network does not, so
there FLUJO on the home screen works and messages do not. **Machines → How other machines reach this computer** is for other
FLUJOs only; it does not carry the pages of FLUJO.

With [Tailscale](https://tailscale.com/download), which is free for personal use:

1. Install it on the computer and on the phone, and sign in on both with the same account.
2. In FLUJO, choose **Settings → Privacy and access → Who can open FLUJO → The internet** and start FLUJO again.
   FLUJO then answers at any name, and everybody has to sign in. This alone puts nothing on the internet: that would
   take a router that lets strangers in.
3. On the computer, run `tailscale serve --bg 4200` (or the port your FLUJO uses). It prints an address such as
   `https://my-computer.my-network.ts.net`. Only your own devices reach it. Do not use `tailscale funnel`: that one is
   for everybody.
4. Open that address on the computer, then open **Help** and choose **Show me how** under "Use FLUJO on your phone": the square now holds it. Put FLUJO on the home screen
   of the phone from there.

Views of apps need a second address: `tailscale serve --bg --https=4201 4201`.

Any other way to an `https` address of your own works too, see [Network access](../start-here/network.md).

## When it does not work

| What you see | What helps |
| --- | --- |
| "Phones take messages only from a secure address" | See above. |
| "An iPhone takes messages only from FLUJO on the home screen" | Put it there and open it from there. |
| "This phone does not let FLUJO send messages" | Allow notifications for FLUJO, or for the browser, in the settings of the phone. |
| "The last message did not get through yet" | The computer has no internet, or the maker of the phone is busy. FLUJO goes on trying. |
| The phone is no longer in the list | Its maker said it takes no messages any more, for example because FLUJO was removed from the home screen. Turn the switch on again. |

A copy of the FLUJO folder on another computer sends nothing to your phones. Open FLUJO there on the phone and turn the
messages on.

## For developers

- `src/backend/services/phones` decides and sends. It compares what is true now with what each phone was told, so
  nothing is queued. `seal.ts` follows RFC 8291 and RFC 8292, `maker.ts` RFC 8030.
- `src/shared/chat/chatNews.ts` says what counts as "Needs you", "Finished" and "Could not go on", for the page and for
  phones.
- `public/phone-worker.js` runs on the phone. It answers to messages and touches, and shows the one kept page when
  loading a page failed. `src/frontend/phone` holds the page, the switch and what each open window does for phones.
- `node scripts/make-icons.mjs` makes all icons from `desktop/icons/icon.png`.

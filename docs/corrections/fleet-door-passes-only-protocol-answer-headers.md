# The Fleet door for other machines passes on only the answer headers the fleet protocol reads

The protocol-only listener (`listener.ts`), which the home network, Tailscale
and Cloudflare tunnels reach, used to hand callers every header of FLUJO's own
answer. A running FLUJO adds headers meant for this computer's own screen to
every protocol answer, such as `Access-Control-Allow-Origin:
http://localhost:4200`, so they left the computer too. A call's real answer
carries its own headers inside the early answer, so the door needs only the
headers in `PROTOCOL_ANSWER_HEADERS`. A protocol route that starts sending a new
header for callers adds it to that list; otherwise the header works on a direct
route and is dropped at the door.

Enforced by:
- `__tests__/fleet/fleetListener.test.ts`
- `__tests__/fleet/fleetLink.test.ts`
- `PROTOCOL_ANSWER_HEADERS` in `src/backend/services/fleet/wire.ts`

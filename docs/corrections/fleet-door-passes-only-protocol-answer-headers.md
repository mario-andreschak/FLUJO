# The Fleet door for other machines passes on only the answer headers the fleet protocol reads

The protocol-only listener (`listener.ts`), which the home network, Tailscale
and Cloudflare tunnels reach, used to hand callers every header of FLUJO's own
protocol answer. A running FLUJO adds headers meant for this computer's own
screen to every protocol answer, such as `Access-Control-Allow-Origin:
http://localhost:4200` and `Vary`, so they left through the door too, even on
the public card. The door now passes on only the headers in
`PROTOCOL_ANSWER_HEADERS`: content type, length, compression, caching,
`X-Accel-Buffering` and the four fleet marks named there. A protocol route that
starts sending a new header for callers adds it to that list; otherwise the
header works on a direct route and is dropped at the door.

This trims the protocol answer only. A call's real answer travels inside the
early answer's body with the headers its route gave, less transport ones
(`peerResponseHeaders` in `wire.ts`), cookies and the browser permission
included, because opening another FLUJO hands them to the browser; only the
linked machine that signed the call gets it. Cloud machines (RunPod, Fly) have no door: their provider's
proxy reaches FLUJO's server directly.

Enforced by:
- `__tests__/fleet/fleetListener.test.ts`
- `__tests__/fleet/fleetLink.test.ts`
- `PROTOCOL_ANSWER_HEADERS` in `src/backend/services/fleet/wire.ts`

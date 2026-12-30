# Known E2E findings

## Playback movement by sink name does not change the route

**Status:** documented; application/audio-stack fixes are outside this testing-infrastructure task.

### Observed environment

- Backend GitHub `master`, commit `282b673ac4640ded095f1b8756d1979cc35b53c8` (v1.0.1), bundled web UI.
- Arch Linux QEMU guest, PipeWire/pipewire-pulse 1.6.12 and WirePlumber 0.5.21 (confirmed during prepared-cache validation).
- Two null sinks named `e2e-output-a` and `e2e-output-b`, with independently named continuous-silence `paplay` streams.
- PipeWire, pipewire-pulse, and WirePlumber are active. Moving streams is enabled in WirePlumber.

### Evidence

The six-scenario guest run `run.BpMgxA` passed five tests. The routing test failed:

1. Browser drag completed over the second output.
2. WebSocket sent `MoveSinkInput` with the correct stream ID and destination name.
3. Backend invoked `pactl move-sink-input` with those values; no command error was reported.
4. The UI displayed the optimistic move, but independently queried audio state still placed the stream on the original sink.

Direct reproduction with `scripts/check-routing.mjs`, without the application:

- Moving the stream to the second sink **by name** returns success, but the route remains unchanged. Default metadata retains the follow-default target (`-1`).
- Moving the same stream to that sink **by its numeric pactl index** succeeds. Independent audio state and native routing metadata both change to the expected target.
- Removing `paplay --device` did not resolve name-based movement.

The first fresh-overlay host run (`host.J7mVR4`) reported two passes and four
failures. Three failures occurred before the test actions: playback started on B,
and fixture setup's name-based request did not establish its required A baseline.
The remaining failure was the known UI routing assertion. Artifacts were
collected and the owned overlay was removed after shutdown. Fixture setup now
uses the discovered numeric A index; a fresh-VM rerun is still required.

The exact underlying cause and affected versions/device types are unproven. Do not generalize this result to all PipeWire installations or hardware sinks.

### Treatment in this suite

Keep the routing assertion enabled and failing for this behaviour. Do not skip it,
mark it as an expected failure, replace the UI action with a direct CLI move, or
use numeric/native metadata movement to force a green result. A successful
command, optimistic UI update, or overall environment setup is not evidence of
successful routing.

Fixture arrangement is separate from the behaviour under test: setup uses the
discovered numeric sink index to establish and independently verify the initial
route to A, regardless of the session's default/restored target. It does not pin
playback, alter the application, or move the stream after the UI action. The UI
must still perform the tested A-to-B move itself.

The diagnostic script uses numeric/native requests only to isolate the boundary;
it exits nonzero if movement by name fails. Original run traces and logs are
local ignored artifacts under `guest-artifacts/`, not committed fixtures.

Backend compatibility changes, upstream audio-stack fixes, and workarounds are
out of scope. Continue image preparation and VM orchestration independently;
report actual counts and distinguish setup failures from the known routing failure.

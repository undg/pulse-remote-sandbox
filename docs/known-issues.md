# Known E2E findings

## Playback routing can remain unchanged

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
collected and the owned overlay was removed after shutdown.

Numeric fixture initialization did not resolve the first-stream failure:

| Run | Result | Failures |
| --- | --- | --- |
| `host.dOsEXn` | 4 passed, 2 failed | First-stream baseline; output volume 51% instead of 50%. UI routing passed. |
| `host.kJwV8S` | 4 passed, 2 failed | First-stream baseline; UI routing. Volume check passed. |
| `host.hXsU46` | 4 passed, 2 failed | Output volume 51% instead of 50%; UI routing. All fixture startups succeeded, using the local bundle. |
| `host.DSa93x` | 5 passed, 1 failed | Output A already 51% in the initial snapshot, before browser actions. UI routing passed. |
| `host.vnLIYT` | 6 passed | Corrected creation-time routing and post-stream volume baselines; test commit `f5fa617`. |
| `host.DkddSk` | 5 passed, 1 failed | Same `f5fa617`; routing failed, while startup and volume checks passed again. |

The name-vs-index comparison is one reproduction, not a proven name-only cause.
Initial numeric moves can also leave the first stream on B.

The exact underlying cause and affected versions/device types are unproven. Do not generalize this result to all PipeWire installations or hardware sinks.

### Treatment in this suite

Keep the routing assertion enabled: an unchanged route must fail the test. Do not skip it,
mark it as an expected failure, replace the UI action with a direct CLI move, or
use numeric/native metadata movement to force a green result. A successful
command, optimistic UI update, or overall environment setup is not evidence of
successful routing.

Fixture arrangement is separate from the behaviour under test: setup now declares
output A in `paplay --device` at stream creation and independently verifies the
route. It no longer relies on a post-creation move. All six fixture startups
succeeded in `host.hXsU46` and subsequent fresh-overlay runs, including both
`f5fa617` executions.

Policy review of the installed WirePlumber version corrects the earlier unproven
assumption that `--device` prevents movement: explicit node target properties
skip stored-target restoration, while move metadata can override that initial
target when `node.dont-move` is not enabled. The fixture does not enable it or
change global policy. The UI must still perform the tested A-to-B move itself.

References: WirePlumber 0.5.21
[`state-stream.lua`](https://github.com/PipeWire/wireplumber/blob/0.5.21/src/scripts/node/state-stream.lua)
and [`find-defined-target.lua`](https://github.com/PipeWire/wireplumber/blob/0.5.21/src/scripts/linking/find-defined-target.lua).

The diagnostic script uses numeric/native requests only to isolate the boundary;
it exits nonzero if movement by name fails. Original run traces and logs are
local ignored artifacts under `guest-artifacts/`, not committed fixtures.

In `host.hXsU46`, the backend logged only stream-volume/mute commands during the
application-control case, while the final sink snapshot was 51% (raw 33423).
No sink-volume command appears during that case. A before-action sink snapshot
was not yet collected in that run. The added diagnostic capture resolved this
ambiguity in `host.DSa93x`: output A is already 33423 (51%) before browser actions
and stays unchanged afterward. Outgoing frames contain only application-volume
and mute requests. This occurrence is a bad fixture baseline, not evidence that
the application action changed the sink. The precise mechanism behind the late
state is not established.

Fixture setup now initializes and independently verifies output volumes/mute
**after both playback streams have started**, rather than setting them before
stream startup. Commands are issued once and state is polled; no retry-to-green,
tolerance, or application change is introduced. Both corrected baselines and the
application-volume isolation check passed in `host.vnLIYT` and `host.DkddSk`.

In the failed routing repeat, initial/final snapshots keep App A (354) on A (337),
not destination B (345). Browser logging captures the correct MoveSinkInput
request and backend logging records matching arguments. Both guests shut down,
owned overlays were removed, and the frozen-image checksum was unchanged. Two
consecutive all-green runs have **not** been demonstrated; do not retry until green
or describe the unresolved routing layer as an established application-only cause.

Backend compatibility changes, upstream audio-stack fixes, and workarounds are
out of scope. Continue image preparation and VM orchestration independently;
report actual counts and distinguish setup failures from the known routing failure.
